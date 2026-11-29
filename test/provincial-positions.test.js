import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { createPositionsService, validatePositionsDataset, DEFAULT_MAX_CACHED_BUNDLED } from "../server/positions.mjs";
import { createFixture, guestId } from "./ios-positions-fixtures.mjs";

const EXPECTED_2027_PROVINCES = ["北京", "天津", "上海", "江苏", "浙江", "广东", "山东", "四川"];
const EXPECTED_2026_PROVINCES = [
  "河北", "山西", "内蒙古", "辽宁", "吉林", "黑龙江", "安徽", "江西", "河南", "湖北", "湖南",
  "广西", "海南", "重庆", "贵州", "云南", "西藏", "陕西", "甘肃", "青海", "宁夏", "新疆",
];

test("all 31 bundled official catalogs validate cleanly with unique identities and zero noise rows", async () => {
  const index = JSON.parse(await readFile(new URL("../data/positions/bundled-index.json", import.meta.url), "utf8"));
  assert.equal(index.schemaVersion, 1);
  assert.equal(index.catalogs.length, 31);

  const seenSources = new Set();
  const seenPositions = new Set();
  const byRegion = new Map();
  let totalPositions = 0;

  for (const entry of index.catalogs) {
    const fileUrl = new URL(`../data/positions/${entry.file}`, import.meta.url);
    const buf = await readFile(fileUrl);
    const text = entry.file.endsWith(".gz") ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
    const validated = validatePositionsDataset(JSON.parse(text));
    assert.equal(validated.source.id, entry.source.id);
    assert.equal(validated.source.count, entry.source.count);
    assert.equal(seenSources.has(validated.source.id), false, `duplicate source id: ${validated.source.id}`);
    seenSources.add(validated.source.id);
    if (validated.source.exam === "shengkao") {
      byRegion.set(validated.source.region, validated.source);
    }
    for (const p of validated.positions) {
      assert.equal(seenPositions.has(p.id), false, `cross-catalog duplicate position id: ${p.id}`);
      seenPositions.add(p.id);
      assert.notEqual(p.department, p.title, `merged banner/footer leaked into ${validated.source.id}: ${p.department}`);
      assert.equal(/^(备注|注：|说明：|填表说明|合计|总计|小计)/.test(p.department), false, `footer leaked in ${validated.source.id}: ${p.department}`);
    }
    totalPositions += validated.positions.length;
  }

  for (const region of EXPECTED_2027_PROVINCES) {
    const src = byRegion.get(region);
    assert.ok(src, `missing 2027 province: ${region}`);
    assert.equal(src.year, 2027);
    assert.ok(src.count >= 500, `${region} 2027 count unexpectedly low: ${src.count}`);
  }
  for (const region of EXPECTED_2026_PROVINCES) {
    const src = byRegion.get(region);
    assert.ok(src, `missing 2026 province: ${region}`);
    assert.equal(src.year, 2026);
    assert.ok(src.count >= 400, `${region} 2026 count unexpectedly low: ${src.count}`);
  }
  assert.ok(byRegion.get("青海").count >= 1400, "Qinghai forward-filled rows must be preserved");
  assert.ok(byRegion.get("甘肃").count >= 4500, "Gansu provincial-level sheet rows must be preserved");
  assert.ok(totalPositions >= 140000, `expected >= 140000 bundled positions, got ${totalPositions}`);

  // Regression guards for province-specific extraction edge cases audited by Carbon.
  const readCatalog = async (name) => JSON.parse(gunzipSync(await readFile(new URL(`../data/positions/${name}`, import.meta.url))).toString("utf8")).positions;
  const qinghai = await readCatalog("shengkao-qinghai-2026.json.gz");
  assert.equal(qinghai.filter((p) => !p.education).length, 0, "Qinghai must extract education from 资格条件");
  assert.equal(qinghai.filter((p) => /^(面向|定向)/.test(p.department)).length, 0, "Qinghai must not put target-group headings into department");

  const chongqing = await readCatalog("shengkao-chongqing-2026.json.gz");
  assert.equal(chongqing.filter((p) => p.department === "内设处室" || p.department === "办公室").length, 0, "Chongqing department must be 地区部门 rather than inner office");

  const sichuanDirected = (await readCatalog("shengkao-sichuan-2027.json.gz")).filter((p) => p.sourceSheet.includes("定向招考"));
  assert.ok(sichuanDirected.length >= 270);
  assert.equal(sichuanDirected.filter((p) => p.recruits === null).length, 0, "Sichuan 定向招考 must extract 录用名额");

  const anhui = await readCatalog("shengkao-anhui-2026.json.gz");
  const bengbu = anhui.filter((p) => p.sourceSheet.includes("蚌埠"));
  assert.ok(bengbu.length >= 160);
  assert.equal(bengbu.filter((p) => !p.education || !p.major).length, 0, "Anhui 蚌埠 3-row header must extract education and major");
  assert.equal(anhui.filter((p) => p.examCategory === "").length, 0, "Anhui must omit empty examCategory strings");

  const xinjiang = await readCatalog("shengkao-xinjiang-2026.json.gz");
  assert.deepEqual([...new Set(xinjiang.map((p) => p.examCategory))].sort(), ["县乡级综合管理类", "省市级综合管理类", "行政执法类"]);
});

test("provincial catalog search, pagination clamping, hierarchy browsing and selection work end to end", async (t) => {
  const app = await createFixture(t);

  const summary = await app.request("positions/catalog?pageSize=1");
  assert.equal(summary.sources.length, 31);
  assert.equal(summary.sources.filter((s) => s.exam === "guokao").length, 1);
  assert.equal(summary.sources.filter((s) => s.exam === "shengkao").length, 30);
  assert.deepEqual(summary.facets.years, [2027, 2026]);
  assert.deepEqual(summary.facets.exams, ["guokao", "shengkao"]);
  assert.equal(summary.facets.regions.length, 31);

  // Filter by province and test exact search + out-of-range page clamping.
  const gdAll = await app.request("positions/catalog?exam=shengkao&year=2027&region=%E5%B9%BF%E4%B8%9C&pageSize=20");
  assert.equal(gdAll.total, 8211);
  assert.equal(gdAll.items.length, 20);
  assert.equal(gdAll.items.every((p) => p.region === "广东" && p.year === 2027), true);

  const gdSearchPage1 = await app.request("positions/catalog?exam=shengkao&year=2027&region=%E5%B9%BF%E4%B8%9C&q=%E5%B9%BF%E5%B7%9E&page=1&pageSize=10");
  assert.ok(gdSearchPage1.total > 20, `expected >20 Guangzhou positions, got ${gdSearchPage1.total}`);
  const gdSearchLast = await app.request(`positions/catalog?exam=shengkao&year=2027&region=%E5%B9%BF%E4%B8%9C&q=%E5%B9%BF%E5%B7%9E&page=99999&pageSize=10`);
  const gdSearchExactLast = await app.request(`positions/catalog?exam=shengkao&year=2027&region=%E5%B9%BF%E4%B8%9C&q=%E5%B9%BF%E5%B7%9E&page=${gdSearchPage1.pages}&pageSize=10`);
  assert.equal(gdSearchLast.page, gdSearchPage1.pages);
  assert.deepEqual(gdSearchLast.items.map((p) => p.id), gdSearchExactLast.items.map((p) => p.id));

  // Walk hierarchy through multiple provinces with differing category/unit presence and restore by positionId.
  for (const sourceId of ["shengkao-beijing-2027", "shengkao-guangdong-2027", "shengkao-qinghai-2026", "shengkao-gansu-2026"]) {
    let params = { sourceId };
    let node = await app.request(`positions/hierarchy?${new URLSearchParams(params)}`);
    assert.equal(node.level, "category");
    while (node.level !== "position") {
      assert.ok(node.options.length > 0, `${sourceId} ${node.level} should have options`);
      const field = { category: "categoryId", department: "departmentId", unit: "unitId" }[node.level];
      params = { ...params, [field]: node.options[0].id };
      node = await app.request(`positions/hierarchy?${new URLSearchParams(params)}`);
    }
    const leaf = node.options[0];
    assert.ok(leaf.position && leaf.positionId === leaf.position.id);
    const restored = await app.request(`positions/hierarchy?${new URLSearchParams({ positionId: leaf.positionId })}`);
    assert.equal(restored.level, "position");
    assert.equal(restored.source.id, sourceId);
    assert.equal(restored.breadcrumbs.at(-1).id, leaf.positionId);
  }

  // Select a provincial position and verify profile + scoped leaderboard.
  const picked = gdAll.items[0];
  const saved = await app.request("positions/selection", { guestId, positionId: picked.id });
  assert.equal(saved.positionId, picked.id);
  assert.equal(saved.position.region, "广东");
  assert.equal(saved.position.exam, "shengkao");

  const profile = await app.request(`positions/profile?guestId=${guestId}`);
  assert.equal(profile.positionId, picked.id);

  await app.receipt(guestId, "attempt-prov-gd-1111", ["A", "B"]);
  const board = await app.request(`positions/leaderboard?guestId=${guestId}&versionId=${app.version.id}&scope=selected`);
  assert.equal(board.scope, "position");
  assert.equal(board.position.id, picked.id);
  assert.equal(board.count, 1);
  assert.equal(board.rows[0].isMe, true);
});

test("bundled loader stays lazy at startup and enforces bounded LRU eviction", async () => {
  const store = { versions: [], receipts: {}, features: {} };
  const handle = await createPositionsService({
    readCatalog: () => store,
    mutateCatalog: (fn) => fn(store),
    maxCachedBundled: 3,
  });

  assert.equal(DEFAULT_MAX_CACHED_BUNDLED, 4);
  assert.equal(handle.cacheStats().catalogCount, 31);
  assert.equal(handle.cacheStats().size, 0, "startup must not eagerly load bundled catalogs into memory");

  const call = async (path, query = {}) => {
    let payload;
    await handle({
      request: { headers: {} },
      pathname: `/api/positions/${path}`,
      method: "GET",
      query: new URLSearchParams(query),
      send: (status, body) => {
        assert.equal(status, 200);
        payload = body;
      },
    });
    return payload;
  };

  // Root hierarchy and catalog metadata-only empty filter require zero disk loads.
  const root = await call("hierarchy");
  assert.equal(root.total, 31);
  assert.equal(handle.cacheStats().size, 0, "root hierarchy must not load position payloads");

  // Load 6 distinct provinces sequentially; cache must never exceed limit 3 and must evict LRU entries.
  const sequence = [
    "shengkao-beijing-2027",
    "shengkao-tianjin-2027",
    "shengkao-shanghai-2027",
    "shengkao-jiangsu-2027",
    "shengkao-zhejiang-2027",
    "shengkao-guangdong-2027",
  ];
  for (const sourceId of sequence) {
    const res = await call("hierarchy", { sourceId });
    assert.equal(res.source.id, sourceId);
    assert.ok(handle.cacheStats().size <= 3, `LRU cache exceeded cap: ${handle.cacheStats().size}`);
  }
  assert.deepEqual(handle.cacheStats().keys, [
    "shengkao-jiangsu-2027",
    "shengkao-zhejiang-2027",
    "shengkao-guangdong-2027",
  ]);

  // Touching jiangsu promotes it to MRU so loading sichuan evicts zhejiang (not jiangsu).
  await call("hierarchy", { sourceId: "shengkao-jiangsu-2027" });
  await call("hierarchy", { sourceId: "shengkao-sichuan-2027" });
  assert.deepEqual(handle.cacheStats().keys, [
    "shengkao-guangdong-2027",
    "shengkao-jiangsu-2027",
    "shengkao-sichuan-2027",
  ]);

  // Malformed hierarchy queries must fail BEFORE loading from disk or mutating LRU cache.
  const keysBeforeBad = [...handle.cacheStats().keys];
  await assert.rejects(
    handle({
      request: { headers: {} },
      pathname: "/api/positions/hierarchy",
      method: "GET",
      query: new URLSearchParams({ sourceId: "shengkao-shandong-2027", unknownParam: "1" }),
      send: () => {},
    }),
    (err) => err.statusCode === 400,
  );
  assert.deepEqual(handle.cacheStats().keys, keysBeforeBad);

  // Full-catalog keyword search uses streaming search-index.tsv.gz without thrashing LRU cache.
  const searchRes = await call("catalog", { q: "科员", page: "1", pageSize: "20" });
  assert.ok(searchRes.total > 40000, `expected >40000 cross-catalog matches, got ${searchRes.total}`);
  assert.equal(searchRes.items.length, 20);
  assert.ok(handle.cacheStats().size <= 3, "streaming search must keep LRU cache bounded");
  const clamped = await call("catalog", { q: "科员", page: "99999", pageSize: "20" });
  const exactLast = await call("catalog", { q: "科员", page: String(searchRes.pages), pageSize: "20" });
  assert.equal(clamped.page, searchRes.pages);
  assert.deepEqual(clamped.items.map((p) => p.id), exactLast.items.map((p) => p.id));
});
