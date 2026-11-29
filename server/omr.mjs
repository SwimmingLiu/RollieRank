import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { OMR_IMAGE_LIMIT, decodeImage, toPlanes } from "./omr-image.mjs";
import { detectSheet, recognizeSheet } from "./omr-recognize.mjs";

const fault = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const OMR_TOOL = "answer-sheet";
const OPERATION_ID = /^[\w:.-]{1,180}$/;

function isPrivateOrBlockedIp(address) {
  const ip = String(address || "").trim().toLowerCase();
  const family = isIP(ip);
  if (family === 4) {
    const parts = ip.split(".").map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb") || ip.startsWith("ff")) return true;
    if (ip.startsWith("::ffff:")) {
      const mapped = ip.slice("::ffff:".length);
      if (isIP(mapped) === 4) return isPrivateOrBlockedIp(mapped);
    }
    return false;
  }
  return true;
}

async function assertPublicHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw fault(400, "请提供有效的 http(s) 图片地址。");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw fault(400, "请提供 http(s) 图片地址。");
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw fault(403, "不允许访问内网图片地址。");
  }
  if (isIP(hostname)) {
    if (isPrivateOrBlockedIp(hostname)) throw fault(403, "不允许访问内网图片地址。");
    return parsed;
  }
  let records;
  try {
    records = await lookup(hostname, { all: true });
  } catch {
    throw fault(422, "图片域名解析失败。");
  }
  if (!Array.isArray(records) || !records.length || records.some((item) => isPrivateOrBlockedIp(item.address))) {
    throw fault(403, "不允许访问内网图片地址。");
  }
  return parsed;
}

async function readBoundedBytes(response, maxBytes) {
  const length = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > maxBytes) {
    throw fault(413, "图片不能超过 12 MB。");
  }
  if (!response.body) {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maxBytes) throw fault(413, "图片不能超过 12 MB。");
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      total += buf.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw fault(413, "图片不能超过 12 MB。");
      }
      chunks.push(buf);
    }
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks, total);
}

export const OMR_MAX_QUESTIONS = 300;

// 拍照答题卡的识别结果只保留答案与置信度；debug 记录是可复现的定位证据，不含任何身份信息。
export function answerList(result, expected) {
  const questions = result.questions.map(({ number, answer, confidence }) => ({ number, answer, confidence }));
  if (!Number.isInteger(expected) || expected < 1 || expected > OMR_MAX_QUESTIONS) return questions;
  const byNumber = new Map(questions.map((q) => [q.number, q]));
  return Array.from({ length: expected }, (_, i) => byNumber.get(i + 1) ?? { number: i + 1, answer: null, confidence: 0 });
}

export function summarize(result, expected) {
  const questions = answerList(result, expected);
  const answered = questions.filter((q) => q.answer).length;
  const confidences = questions.filter((q) => q.answer).map((q) => q.confidence);
  const average = confidences.length ? confidences.reduce((a, b) => a + b, 0) / confidences.length : 0;
  return {
    questions,
    recognized: answered,
    blank: questions.length - answered,
    averageConfidence: Number(average.toFixed(3)),
    layout: result.layout,
    warnings: result.warnings ?? [],
    elapsedMs: result.elapsedMs,
    imageDigest: result.imageDigest,
    ...(result.cached === undefined ? {} : { cached: result.cached }),
  };
}

// 识别过程可能超过浏览器默认等待；服务端按图片摘要缓存结果，重试同一张图不会重复计算。
export function createOmrService({ maxCache = 40, billing = null } = {}) {
  const cache = new Map();
  const remember = (key, value) => {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > maxCache) cache.delete(cache.keys().next().value);
  };

  const recognize = (bytes, options = {}) => {
    const digest = createHash("sha256").update(bytes).digest("hex");
    const cached = cache.get(digest);
    if (cached) return { ...structuredClone(cached), cached: true };
    const started = Date.now();
    const image = decodeImage(bytes);
    const planes = toPlanes(image);
    const sheet = detectSheet(planes);
    if (!sheet.found)
      throw fault(422, "没有找到答题卡的选项框。请正对整张答题卡拍摄，保证四角完整入镜、光线均匀。");
    const result = recognizeSheet(planes, sheet, { debug: options.debug === true });
    if (result.sheetValid === false)
      throw fault(422, result.rejectionReason || "没有找到答题卡的选项框。请正对整张答题卡拍摄，保证四角完整入镜、光线均匀。");
    result.imageDigest = digest;
    result.elapsedMs = Date.now() - started;
    result.cached = false;
    remember(digest, result);
    return { ...structuredClone(result), cached: false };
  };

  const executeWithBilling = async ({ bytes, input, request, send }) => {
    const shouldBill = Boolean(billing?.enabled);
    const account = shouldBill ? await billing.requireAccount(request) : null;
    if (bytes.length > OMR_IMAGE_LIMIT) throw fault(413, "图片不能超过 12 MB。");
    if (!shouldBill) {
      const result = summarize(recognize(bytes, input), input?.expectedQuestions);
      send(200, result);
      return true;
    }
    const operationId = typeof input?.operationId === "string" && OPERATION_ID.test(input.operationId)
      ? input.operationId
      : randomUUID();
    const quotedCost = input?.quotedCost !== undefined && input?.quotedCost !== null
      ? input.quotedCost
      : await billing.quote(OMR_TOOL);
    const key = { accountId: account.id, tool: OMR_TOOL, operationId };
    const reserved = await billing.reserve(key, { quotedCost, holdMs: 2 * 60 * 1000 });
    if (reserved.state === "released" || reserved.state === "expired") {
      throw fault(409, "该识别请求已失效，请重新拍照识别。");
    }
    const imageDigest = createHash("sha256").update(bytes).digest("hex");
    const expectedDeliveryRef = `${operationId}:${imageDigest.slice(0, 16) || "ok"}`;
    if (reserved.state === "settled" && reserved.deliveryRef && reserved.deliveryRef !== expectedDeliveryRef) {
      throw fault(409, "该识别请求编号已用于其他答题卡，请重新拍照识别。");
    }
    let result;
    try {
      result = summarize(recognize(bytes, input), input?.expectedQuestions);
    } catch (error) {
      if (reserved.state === "reserved") await billing.release(key).catch(() => {});
      throw error;
    }
    if (!result.recognized) {
      if (reserved.state === "reserved") await billing.release(key).catch(() => {});
      send(200, {
        ...result,
        billing: { charged: 0, cost: reserved.cost, state: "released", operationId },
      });
      return true;
    }
    const deliveryRef = `${operationId}:${String(result.imageDigest || imageDigest).slice(0, 16) || "ok"}`;
    const settled = await billing.settle(key, deliveryRef);
    await billing.recordToolUse(key).catch(() => {});
    send(200, {
      ...result,
      billing: { charged: settled.cost, cost: settled.cost, state: settled.state, operationId },
    });
    return true;
  };

  return async function handle({ pathname, method, input, send, request }) {
    if (!pathname.startsWith("/api/omr/")) return false;
    if (method === "POST" && pathname === "/api/omr/recognize") {
      const shouldBill = Boolean(billing?.enabled);
      if (shouldBill) await billing.requireAccount(request);
      const base64 = input?.image;
      if (typeof base64 !== "string" || !base64)
        throw fault(400, "请先把答题卡照片转成 base64 再上传。");
      // 允许 data URL 前缀，浏览器直接贴 canvas 输出时不必先剥壳。
      const payload = base64.replace(/^data:image\/jpeg;base64,/, "").replace(/^data:image\/jpg;base64,/, "");
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload))
        throw fault(400, "图片内容不是有效的 base64。");
      const bytes = Buffer.from(payload, "base64");
      return executeWithBilling({ bytes, input, request, send });
    }
    if (method === "POST" && pathname === "/api/omr/recognize-url") {
      if (billing?.enabled) await billing.requireAccount(request);
      if (typeof input?.url !== "string" || !/^https?:\/\//.test(input.url))
        throw fault(400, "请提供 http(s) 图片地址。");
      const targetUrl = await assertPublicHttpUrl(input.url);
      let response;
      try {
        response = await fetch(targetUrl, { signal: AbortSignal.timeout(20000), redirect: "error" });
      } catch (error) {
        if (error?.statusCode) throw error;
        throw fault(422, "图片下载失败或不允许重定向。");
      }
      if (!response.ok) throw fault(422, `图片下载失败（HTTP ${response.status}）。`);
      const bytes = await readBoundedBytes(response, OMR_IMAGE_LIMIT);
      return executeWithBilling({ bytes, input, request, send });
    }
    if (method === "GET" && pathname === "/api/omr/health") {
      send(200, { ok: true, imageLimit: OMR_IMAGE_LIMIT, maxQuestions: OMR_MAX_QUESTIONS });
      return true;
    }
    return false;
  };
}
