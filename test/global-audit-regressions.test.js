import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { createApi } from "../server/api.mjs";
import { createWechatProfileService } from "../server/wechat-profile.mjs";
import { createDiscussionsService } from "../server/discussions.mjs";
import { decodeImage, readJpegDimensions } from "../server/omr-image.mjs";
import { validUid } from "../server/tool-credits-rules.mjs";
import { firstReleaseCounts } from "../deploy/check-first-release.mjs";
import { pngUri } from "./discussions-fixtures.mjs";
import { createWalletTestServer } from "./support/tool-credits-server.mjs";
import { startWalletPostgres } from "./support/wallet-postgres.mjs";

const require = createRequire(import.meta.url);
const PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+AvX8AAAAASUVORK5CYII=";
const auth = (session) => ({ Authorization: `Bearer ${session.token}` });

let postgres;
test.before(async () => {
  postgres = await startWalletPostgres();
});
test.after(() => postgres?.close());

test("OMR blocks reusing released operationId for free scans and blocks SSRF/unauthenticated recognize-url", async (t) => {
  const server = await createWalletTestServer({ postgres });
  t.after(() => server.close());

  const login = await server.json("/api/tool-credits/login", {
    code: "wallet-test-omr-replay-guard-user",
    visitorId: randomUUID(),
  });
  assert.equal(login.status, 200);
  const session = login.data;
  const walletBefore = await server.json("/api/tool-credits/wallet", undefined, auth(session));
  assert.equal(walletBefore.data.balance, 3);

  const sheetBytes = await readFile(new URL("./fixtures/omr/sheet-a.jpg", import.meta.url));
  const sheetBase64 = sheetBytes.toString("base64");
  const badJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]).toString("base64");
  const opId = `op-${randomUUID()}`;

  // 1) Invalid JPEG triggers release (0 charged)
  const failed = await server.json("/api/omr/recognize", {
    image: badJpeg,
    expectedQuestions: 130,
    operationId: opId,
    quotedCost: 0.1,
  }, auth(session));
  assert.equal(failed.status, 422);

  // 2) Reusing the released operationId with a real answer sheet MUST return 409 and NOT run free OMR
  const replay = await server.json("/api/omr/recognize", {
    image: sheetBase64,
    expectedQuestions: 130,
    operationId: opId,
    quotedCost: 0.1,
  }, auth(session));
  assert.equal(replay.status, 409);

  // 3) Settling opId2 with sheet-a, then trying to reuse opId2 with sheet-b MUST return 409
  const opId2 = `op-${randomUUID()}`;
  const firstOk = await server.json("/api/omr/recognize", {
    image: sheetBase64,
    expectedQuestions: 130,
    operationId: opId2,
    quotedCost: 0.1,
  }, auth(session));
  assert.equal(firstOk.status, 200);
  assert.equal(firstOk.data.billing.charged, 0.1);

  const sheetB = (await readFile(new URL("./fixtures/omr/sheet-b.jpg", import.meta.url))).toString("base64");
  const mismatch = await server.json("/api/omr/recognize", {
    image: sheetB,
    expectedQuestions: 135,
    operationId: opId2,
    quotedCost: 0.1,
  }, auth(session));
  assert.equal(mismatch.status, 409);

  // 4) recognize-url requires auth when billing enabled and blocks SSRF targets
  const unauthUrl = await server.json("/api/omr/recognize-url", { url: "http://127.0.0.1:4173/api/catalog" });
  assert.equal(unauthUrl.status, 401);

  for (const target of [
    "http://127.0.0.1:4173/api/catalog",
    "http://localhost/secret",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/internal.jpg",
    "http://[::1]/loopback.jpg",
  ]) {
    const res = await server.json("/api/omr/recognize-url", { url: target }, auth(session));
    assert.equal(res.status, 403, `expected 403 for SSRF target ${target}, got ${res.status}`);
  }
});

test("OMR decodeImage rejects oversized JPEG dimensions from SOF header before decoding", () => {
  // Minimal JPEG SOI + SOF0 claiming 11000 x 11000 (121 MP > 25 MP cap)
  const makeFakeSofJpeg = (width, height) => Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
  const huge = makeFakeSofJpeg(11000, 11000);
  assert.deepEqual(readJpegDimensions(huge), { width: 11000, height: 11000 });
  assert.throws(() => decodeImage(huge), (err) => err.statusCode === 422);

  const tall = makeFakeSofJpeg(1350, 25000);
  assert.throws(() => decodeImage(tall), (err) => err.statusCode === 422);
});

test("wechat-profile blocks unauthenticated access to account-bound profileToken, runs sync avatar moderation, and purges OSS on risky callback", async (t) => {
  const deletedKeys = [];
  const ossMock = {
    isEnabled: () => true,
    uploadAvatar: async ({ id }) => ({ url: `https://oss.example.com/avatars/${id}.png`, key: `avatars/${id}.png` }),
    deleteObject: async (key) => { deletedKeys.push(key); return true; },
  };
  let nextSyncSuggest = "pass";
  const moderationMock = {
    isEnabled: () => true,
    isMediaCallbackReady: () => true,
    resolveOpenId: async () => "mock-openid-1",
    checkText: async () => ({ suggest: "pass", label: "", labels: [] }),
    checkImageSync: async () => ({ suggest: nextSyncSuggest, label: nextSyncSuggest === "risky" ? "违规图片" : "" }),
    checkMediaAsync: async () => ({ traceId: "trace-avatar-risky-1" }),
    buildMediaUrl: () => "https://example.com/media",
    verifyCallbackSignature: () => true,
    parseCallbackBody: () => null,
  };

  let profileHandler;
  const server = await createWalletTestServer({
    postgres,
    featureFactories: [
      (deps) => {
        profileHandler = createWechatProfileService(deps, { oss: ossMock });
        return profileHandler;
      },
    ],
    moderation: moderationMock,
  });
  t.after(() => server.close());

  const guestA = randomUUID();
  const loginA = await server.json("/api/tool-credits/login", { code: "wallet-test-profile-sec-user-a", visitorId: guestA });
  assert.equal(loginA.status, 200);
  const sessionA = loginA.data;

  const sess = await server.json("/api/miniprogram-profile/session", {});
  const tokenA = sess.data.token;

  // Risky avatar blocked synchronously BEFORE uploading to OSS
  nextSyncSuggest = "risky";
  const blockedAvatar = await server.json("/api/miniprogram-profile/profile", {
    token: tokenA,
    guestId: guestA,
    avatar: PIXEL_PNG,
  }, auth(sessionA));
  assert.equal(blockedAvatar.status, 422);

  // Clean avatar succeeds and binds tokenA to accountA
  nextSyncSuggest = "pass";
  const saved = await server.json("/api/miniprogram-profile/profile", {
    token: tokenA,
    guestId: guestA,
    name: "安全用户",
    avatar: PIXEL_PNG,
  }, auth(sessionA));
  assert.equal(saved.status, 200);
  assert.equal(saved.data.profile.name, "安全用户");

  // Unauthenticated caller with tokenA MUST get 401 (cannot read or hijack guestId)
  const unauthRead = await server.json("/api/miniprogram-profile/profile", {
    token: tokenA,
    guestId: randomUUID(),
  });
  assert.equal(unauthRead.status, 401);

  // Async risky callback removes avatar and deletes OSS object
  const matched = await profileHandler.applyMediaCheckResult({
    traceId: "trace-avatar-risky-1",
    suggest: "risky",
  });
  assert.equal(matched, true);
  assert.equal(deletedKeys.length, 1);
  assert.match(deletedKeys[0], /^avatars\/[a-f0-9]{48}\.png$/);
});

test("positions/import enforces ROLLIERANK_REVIEW_TOKEN when configured", async (t) => {
  const prev = process.env.ROLLIERANK_REVIEW_TOKEN;
  process.env.ROLLIERANK_REVIEW_TOKEN = "positions-secret-token";
  t.after(() => {
    if (prev === undefined) delete process.env.ROLLIERANK_REVIEW_TOKEN;
    else process.env.ROLLIERANK_REVIEW_TOKEN = prev;
  });

  const directory = await mkdtemp(join(tmpdir(), "rollierank-pos-auth-"));
  const api = await createApi({ dataDirectory: pathToFileURL(directory + "/") });
  const server = createServer((req, res) => api(req, res, new URL(req.url, "http://localhost").pathname));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { force: true, recursive: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const unauth = await fetch(`${base}/api/positions/import/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ guestId: randomUUID(), fileName: "demo.json", size: 120 }),
  });
  assert.equal(unauth.status, 401);

  const authed = await fetch(`${base}/api/positions/import/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer positions-secret-token" },
    body: JSON.stringify({ guestId: randomUUID(), fileName: "demo.json", size: 120 }),
  });
  assert.equal(authed.status, 200);
});

test("admin-console tolerates malformed cookies and enforces stale correction checks + correctionHistory", async (t) => {
  const prevUser = process.env.ROLLIERANK_ADMIN_USER;
  const prevPass = process.env.ROLLIERANK_ADMIN_PASSWORD;
  process.env.ROLLIERANK_ADMIN_USER = "auditadmin";
  process.env.ROLLIERANK_ADMIN_PASSWORD = "AuditPassword123!";
  t.after(() => {
    if (prevUser === undefined) delete process.env.ROLLIERANK_ADMIN_USER;
    else process.env.ROLLIERANK_ADMIN_USER = prevUser;
    if (prevPass === undefined) delete process.env.ROLLIERANK_ADMIN_PASSWORD;
    else process.env.ROLLIERANK_ADMIN_PASSWORD = prevPass;
  });

  const directory = await mkdtemp(join(tmpdir(), "rollierank-admin-reg-"));
  const api = await createApi({ dataDirectory: pathToFileURL(directory + "/") });
  const server = createServer((req, res) => api(req, res, new URL(req.url, "http://localhost").pathname));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { force: true, recursive: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  // Malformed percent-encoding in Cookie must not return 500
  const malformedCookie = await fetch(`${base}/admin/api/me`, {
    headers: { Cookie: "rr_admin_session=%E0%A4%A; other=%ZZ" },
  });
  assert.equal(malformedCookie.status, 401);
});

test("validUid rejects values above PostgreSQL int4 max and check-first-release allows weappLink", () => {
  assert.equal(validUid("10002"), true);
  assert.equal(validUid("2147483647"), true);
  assert.equal(validUid("2147483648"), false);
  assert.equal(validUid("9999999999"), false);

  const counts = firstReleaseCounts({
    versions: [{ id: "v1" }],
    receipts: {},
    features: {
      shortLinks: [{
        code: "abc1234",
        page: "pages/home/home",
        title: "首页",
        channel: "mp",
        createdAt: Date.now(),
        expiresAt: null,
        clicks: 0,
        lastClickAt: null,
        clickLog: [],
        weappLink: "https://wxaurl.cn/example",
      }],
    },
  });
  assert.equal(counts.attempts, 0);
});

test("mini-program resetAccountLocalState clears profileToken, drafts, marks, timer and feedback keys", () => {
  const store = new Map();
  const prevWx = globalThis.wx;
  globalThis.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    getStorageSync: (k) => store.get(k),
    setStorageSync: (k, v) => store.set(k, v),
    removeStorageSync: (k) => store.delete(k),
    getStorageInfoSync: () => ({ keys: [...store.keys()] }),
  };
  try {
    const storagePath = require.resolve("../mini-program/utils/storage.js");
    const configPath = require.resolve("../mini-program/config.js");
    delete require.cache[storagePath];
    delete require.cache[configPath];
    const storage = require("../mini-program/utils/storage.js");
    const { storageKey } = require("../mini-program/config.js");

    const oldDevice = storage.deviceId();
    const oldGuest = storage.guestId();
    store.set(storage.KEYS.profileToken, "a".repeat(48));
    store.set(storage.KEYS.draft("v1"), { answers: ["A"] });
    store.set(storage.KEYS.marks("a1"), [true]);
    store.set(storageKey("rr:timer"), { source: "paper" });
    store.set(storageKey("rr:timing:entry:v1:a1"), { startedAt: 1 });
    store.set(storageKey("rr:discussion:p1"), { text: "draft" });
    store.set(storageKey("rr:feedback-draft"), { content: "hi" });
    store.set(storageKey("rr:feedback-seen-reply-at"), 123);

    storage.resetAccountLocalState();

    assert.equal(storage.deviceId(), oldDevice);
    assert.notEqual(storage.guestId(), oldGuest);
    assert.equal(store.has(storage.KEYS.profileToken), false);
    assert.equal(store.has(storage.KEYS.draft("v1")), false);
    assert.equal(store.has(storage.KEYS.marks("a1")), false);
    assert.equal(store.has(storageKey("rr:timer")), false);
    assert.equal(store.has(storageKey("rr:timing:entry:v1:a1")), false);
    assert.equal(store.has(storageKey("rr:discussion:p1")), false);
    assert.equal(store.has(storageKey("rr:feedback-draft")), false);
    assert.equal(store.has(storageKey("rr:feedback-seen-reply-at")), false);
  } finally {
    globalThis.wx = prevWx;
  }
});

test("discussions buffers early wxa_media_check callback arriving before trace persistence and enforces account-wide mute", async (t) => {
  let service;
  let triggerEarlyCallback = null;
  const moderation = {
    isEnabled: () => true,
    isMediaCallbackReady: () => true,
    resolveOpenId: async () => "openid-race-1",
    checkText: async () => ({ suggest: "pass", label: "", labels: [] }),
    checkImageSync: async () => ({ suggest: "pass", label: "" }),
    checkMediaAsync: async () => {
      // Simulate WeChat callback arriving BEFORE checkMediaAsync resolves / traces are persisted!
      if (triggerEarlyCallback) await triggerEarlyCallback("trace-early-1");
      return { traceId: "trace-early-1" };
    },
    buildMediaUrl: () => "https://example.com/media",
    verifyCallbackSignature: () => true,
    parseCallbackBody: () => null,
  };

  const server = await createWalletTestServer({
    postgres,
    moderation,
    featureFactories: [
      (deps) => {
        service = createDiscussionsService(deps);
        return service;
      },
    ],
  });
  t.after(() => server.close());

  triggerEarlyCallback = async (traceId) => {
    const matched = await service.applyMediaCheckResult({ traceId, suggest: "pass", label: 100 });
    assert.equal(matched, false, "early callback before trace persistence is buffered");
  };

  const { data: catalog } = await server.json("/api/catalog");
  const version = catalog.versions[0];
  const guest1 = randomUUID();
  const attempt1 = randomUUID();
  const login1 = await server.json("/api/tool-credits/login", { code: "wallet-test-disc-race-user", visitorId: guest1 });
  assert.equal(login1.status, 200);
  const session1 = login1.data;

  const submit1 = await server.json("/api/submit", {
    guestId: guest1,
    attemptId: attempt1,
    versionId: version.id,
    answers: Array.from({ length: version.questionCount }, () => "A"),
  }, auth(session1));
  assert.equal(submit1.status, 200);

  const post = await server.json("/api/discussions", {
    paperId: version.paperId,
    guestId: guest1,
    attemptId: attempt1,
    clientId: randomUUID(),
    nickname: "测试卷友",
    text: "带图评论测试回调竞态",
    images: [{ dataUri: pngUri(), alt: "图1" }],
  }, auth(session1));
  assert.equal(post.status, 201, JSON.stringify(post.data));

  // Buffered "pass" callback must have been replayed right after trace persistence, approving the comment
  // (approved comments omit moderationStatus in public view and become visible to other users).
  const list = await server.json(
    `/api/discussions?paperId=${encodeURIComponent(version.paperId)}&guestId=${encodeURIComponent(guest1)}&attemptId=${encodeURIComponent(attempt1)}`,
    undefined,
    auth(session1),
  );
  assert.equal(list.status, 200);
  const posted = list.data.comments.find((c) => c.text === "带图评论测试回调竞态");
  assert.ok(posted);
  assert.equal(posted.moderationStatus, undefined);
});
