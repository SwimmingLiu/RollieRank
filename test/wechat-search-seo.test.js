import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildSearchPages,
  chunkPages,
  parseEnvFile,
  resolveWechatCredentials,
} from "../scripts/submit-wechat-search.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("miniprogram sitemap.json only allows public SEO pages and disallows private pages", () => {
  const sitemapPath = path.join(ROOT, "mini-program/sitemap.json");
  const sitemap = JSON.parse(fs.readFileSync(sitemapPath, "utf8"));
  assert.ok(Array.isArray(sitemap.rules) && sitemap.rules.length >= 6);

  const allowPages = new Set(
    sitemap.rules.filter(r => r.action === "allow").map(r => r.page),
  );
  for (const page of [
    "pages/home/home",
    "pages/catalog/catalog",
    "pages/practice/practice",
    "pages/rank/rank",
    "pages/discussion/discussion",
    "pages/positions/positions",
    "pages/timer/timer",
  ]) {
    assert.ok(allowPages.has(page), `sitemap should allow ${page}`);
  }

  for (const privatePage of [
    "pages/admin/admin",
    "pages/settings/settings",
    "pages/profile/profile",
    "pages/credits/credits",
    "pages/feedback/feedback",
    "pages/web/web",
    "pages/web-action/web-action",
    "*",
  ]) {
    assert.ok(!allowPages.has(privatePage), `sitemap should not allow ${privatePage}`);
  }

  const lastRule = sitemap.rules[sitemap.rules.length - 1];
  assert.deepEqual(lastRule, { action: "disallow", page: "*" });
});

test("core miniprogram pages define navigationBarTitleText and sharing hooks", () => {
  const titledPages = [
    "home",
    "catalog",
    "practice",
    "rank",
    "discussion",
    "positions",
    "timer",
    "report",
    "review",
    "analytics",
  ];
  for (const name of titledPages) {
    const configPath = path.join(ROOT, `mini-program/pages/${name}/${name}.json`);
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    assert.ok(
      typeof config.navigationBarTitleText === "string" && config.navigationBarTitleText.includes("卷卷小榜"),
      `${name}.json should define navigationBarTitleText including brand name`,
    );
  }

  const shareablePages = ["home", "catalog", "practice", "rank", "discussion", "report"];
  for (const name of shareablePages) {
    const jsPath = path.join(ROOT, `mini-program/pages/${name}/${name}.js`);
    const source = fs.readFileSync(jsPath, "utf8");
    assert.match(source, /onShareAppMessage\s*\(/, `${name}.js should define onShareAppMessage`);
    assert.match(source, /onShareTimeline\s*\(/, `${name}.js should define onShareTimeline`);
  }
});

test("submit-wechat-search builds deduplicated public pages and handles credentials", () => {
  const versions = [
    { id: "v1", paperId: "p1", institution: "四海", status: "published" },
    { id: "v2", paperId: "p1", institution: "四海", status: "published" },
    { id: "v3", paperId: "p2", institution: "超格", status: "published" },
    { id: "draft-1", paperId: "p3", institution: "粉笔", status: "draft" },
  ];

  const basePages = buildSearchPages(versions, { includeNewPages: false });
  assert.equal(basePages.some(p => p.query.includes("draft-1")), false);
  assert.equal(basePages.filter(p => p.path === "pages/catalog/catalog").length, 2);
  assert.equal(basePages.filter(p => p.path === "pages/practice/practice").length, 3);
  assert.equal(basePages.filter(p => p.path === "pages/rank/rank").length, 0);

  const allPages = buildSearchPages(versions, { includeNewPages: true });
  assert.equal(allPages.filter(p => p.path === "pages/rank/rank").length, 3);
  assert.equal(allPages.filter(p => p.path === "pages/discussion/discussion").length, 2);

  const batches = chunkPages(allPages, 4);
  assert.equal(batches.reduce((sum, b) => sum + b.length, 0), allPages.length);
  assert.ok(batches.every(b => b.length <= 4));

  const parsed = parseEnvFile("# comment\nweixin_app_id=wx123\nweixin_app_secret='sec456'\n");
  assert.deepEqual(parsed, { weixin_app_id: "wx123", weixin_app_secret: "sec456" });
  assert.deepEqual(resolveWechatCredentials({}, parsed), { appId: "wx123", secret: "sec456" });
  assert.deepEqual(
    resolveWechatCredentials({ ROLLIERANK_WECHAT_APP_ID: "wxOverride" }, parsed),
    { appId: "wxOverride", secret: "sec456" },
  );
});
