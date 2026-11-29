import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WXSS = fs.readFileSync(path.join(ROOT, "mini-program/components/rr-timer-sheet/rr-timer-sheet.wxss"), "utf8");
const WXML = fs.readFileSync(path.join(ROOT, "mini-program/components/rr-timer-sheet/rr-timer-sheet.wxml"), "utf8");
const JS = fs.readFileSync(path.join(ROOT, "mini-program/components/rr-timer-sheet/rr-timer-sheet.js"), "utf8");

function compiledCss() {
  return WXSS.replace(/(^|[}\s>+~,])(scroll-view|view|text|image)(?=[\s.:,{>+~\[])/gm, (_, p, tag) => {
    const map = { "scroll-view": "div", view: "div", text: "span", image: "img" };
    return p + map[tag];
  });
}

const DOT = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="5" fill="#897457"/></svg>');

function buildPreviewHtml({ expanded = false, keyboardHeight = 0, mode = "paper-modules", safeBottom = 0 }) {
  const modules = [
    ["常识判断", 8],
    ["政治理论", 12],
    ["言语理解", 27],
    ["数量关系", 13],
    ["判断推理", 33],
    ["资料分析", 27],
  ];
  const layerClass = `timer__layer ${keyboardHeight > 0 ? "timer__layer--keyboard" : ""}`;
  const bottomOverride = safeBottom && keyboardHeight === 0 ? `--timer-bottom: ${safeBottom}px;` : "";
  let bodyContent = "";
  if (mode === "picker-search") {
    bodyContent = `
      <div class="timer__switch">
        <button class="timer__switch-item timer__switch-item--on">套卷</button>
        <button class="timer__switch-item">自定义</button>
      </div>
      <div class="timer__breadcrumb">
        <button class="timer__back"><img src="${DOT}" /></button>
        <button>花生</button><img src="${DOT}" /><span>2026 下半年</span>
      </div>
      <div class="timer__search"><img src="${DOT}" /><input value="行测" /></div>
      <div class="timer__options timer__options--with-path ${expanded ? "timer__options--expanded" : ""}">
        ${Array.from({ length: 8 }, (_, i) => `<button class="timer__paper-option"><span>第1期 · 行测0${i + 1}套</span><img src="${DOT}" /></button>`).join("")}
      </div>`;
  } else if (mode === "running-modules") {
    bodyContent = `
      <div class="timer__plan-scroll timer__plan-scroll--active">
        <div class="timer__plan-content">
          <div class="timer__clock"><span class="timer__display-number">12:34</span><span>整卷 120 分</span><div class="timer__progress"><div style="width:20%;"></div></div></div>
          <div class="timer__clock-modules">
            ${modules.map(([name, min], i) => `<button class="timer__clock-module ${i === 0 ? "timer__clock-module--active" : ""}"><img src="${DOT}" /><span>${name}</span><span>02:10</span><span>/ ${min} 分</span></button>`).join("")}
          </div>
        </div>
      </div>
      <div class="timer__footer">
        <div class="timer__actions">
          <button class="timer__secondary"><img src="${DOT}" /></button>
          <button class="timer__primary">结束并录答</button>
        </div>
      </div>`;
  } else {
    const isCustom = mode === "custom-modules";
    bodyContent = `
      <div class="timer__switch">
        <button class="timer__switch-item ${!isCustom ? "timer__switch-item--on" : ""}">套卷</button>
        <button class="timer__switch-item ${isCustom ? "timer__switch-item--on" : ""}">自定义</button>
      </div>
      <div class="timer__plan-scroll timer__plan-scroll--allocated">
        <div class="timer__plan-content">
          ${isCustom
            ? `<div class="timer__duration timer__duration--compact"><span class="timer__duration-label">总时长</span><div class="timer__stepper"><button class="timer__step">−</button><div class="timer__duration-value"><input class="timer__display-number timer__total-input" value="120" /><span>分钟</span></div><button class="timer__step">+</button></div></div>`
            : `<button class="timer__selected"><img src="${DOT}" /><span>花生 · 2026 下半年 · 第1期 · 行测02套</span><img src="${DOT}" /></button>
               <div class="timer__limit"><span class="timer__duration-label">整卷</span><div class="timer__limit-value"><span class="timer__display-number">120</span><span>分钟</span></div></div>`}
          <div class="timer__module-tools">
            <button class="timer__module-toggle"><img src="${DOT}" /><span>分模块</span><img src="${DOT}" /></button>
            <button class="timer__balance"><img src="${DOT}" /></button>
          </div>
          <div class="timer__allocation">
            ${modules.map(([name, min]) => `
              <div class="timer__module-input">
                <div class="timer__module-grip"><img src="${DOT}" /></div>
                <span>${name}</span>
                <input value="${min}" />
                <span>分</span>
              </div>`).join("")}
          </div>
        </div>
      </div>
      <div class="timer__footer">
        <div class="timer__allocation-total">
          <span>合计 <span>120</span> / 120 分</span>
          <div class="timer__allocation-ok"><img src="${DOT}" /><span>已配平</span></div>
        </div>
        <div class="timer__actions">
          <button class="timer__primary">开始做题</button>
        </div>
      </div>`;
  }

  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
    html, body { margin: 0; padding: 0; background: #faf6ee; height: 100%; }
    button { border: 0; background: transparent; padding: 0; font: inherit; color: inherit; }
    .timer__plan-scroll, .timer__options { overflow-y: auto !important; }
    ${compiledCss()}
  </style></head><body>
    <div class="${layerClass}" style="--timer-keyboard: ${keyboardHeight}px; ${bottomOverride}">
      <div class="timer__shade"></div>
      <div class="timer__sheet timer__sheet--${expanded ? "expanded" : "collapsed"}">
        <div class="timer__grabber-zone"><div class="timer__grabber"></div></div>
        <div class="timer__heading"><span>做题计时</span><button class="timer__close"><img src="${DOT}" /></button></div>
        ${bodyContent}
      </div>
    </div>
  </body></html>`;
}

test("rr-timer-sheet keeps scroll areas visible and strictly above opaque footer across viewports, modes and soft keyboards", async (t) => {
  assert.match(WXML, /bindscroll="onPlanScroll"/);
  assert.match(WXML, /catchtouchstart="beginReorder"/);
  assert.match(WXML, /timer__layer--keyboard/);
  assert.match(WXML, /timer__plan-scroll--active/);
  assert.doesNotMatch(WXML, /refresher-enabled/);
  assert.match(JS, /expanded:\s*state\.mode === "modules"/);
  assert.match(JS, /expanded:\s*nextExpanded/);
  assert.match(WXSS, /\.timer__footer\s*\{[^}]*background:\s*#fffdf8/);
  assert.match(WXSS, /\.timer__footer\s*\{[^}]*border-top:/);
  assert.match(WXSS, /--timer-sheet-max/);

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const shotDir = process.env.TIMER_SHOT_DIR || "";
  if (shotDir) fs.mkdirSync(shotDir, { recursive: true });

  // 1. Standard ready-state paper & custom module plans (no keyboard) across 320 / 390 / 430.
  for (const [width, height] of [[320, 568], [390, 844], [430, 932]]) {
    for (const expanded of [false, true]) {
      for (const mode of ["paper-modules", "custom-modules", "running-modules"]) {
        const page = await browser.newPage({ viewport: { width, height } });
        await page.setContent(buildPreviewHtml({ expanded, mode, safeBottom: height >= 844 ? 34 : 12 }), { waitUntil: "load" });
        const metrics = await page.evaluate(() => {
          const sheet = document.querySelector(".timer__sheet").getBoundingClientRect();
          const scroll = document.querySelector(".timer__plan-scroll").getBoundingClientRect();
          const footer = document.querySelector(".timer__footer").getBoundingClientRect();
          const primary = document.querySelector(".timer__primary").getBoundingClientRect();
          return {
            sheetTop: sheet.top,
            sheetBottom: sheet.bottom,
            scrollHeight: scroll.height,
            scrollBottom: scroll.bottom,
            footerTop: footer.top,
            footerBottom: footer.bottom,
            primaryBottom: primary.bottom,
            viewportHeight: window.innerHeight,
          };
        });
        assert.ok(metrics.scrollHeight >= 100, `${width}x${height} ${mode} expanded=${expanded}: scrollHeight (${metrics.scrollHeight}) too small`);
        assert.ok(metrics.scrollBottom <= metrics.footerTop + 1, `${width}x${height} ${mode}: scrollBottom (${metrics.scrollBottom}) overlapped footerTop (${metrics.footerTop})`);
        assert.ok(metrics.footerBottom <= metrics.sheetBottom + 1, `${width}x${height} ${mode}: footerBottom (${metrics.footerBottom}) clipped outside sheetBottom (${metrics.sheetBottom})`);
        assert.ok(metrics.primaryBottom <= metrics.viewportHeight + 1, `${width}x${height} ${mode}: primaryBottom (${metrics.primaryBottom}) exceeded viewport`);
        if (shotDir && mode === "paper-modules") {
          await page.screenshot({ path: path.join(shotDir, `timer-${width}x${height}-${expanded ? "expanded" : "collapsed"}.png`) });
        }
        await page.close();
      }
    }
  }

  // 2. Soft-keyboard open scenarios on short 320x568 & 390x844 phones (picker search + module allocation).
  for (const [width, height, kb] of [[320, 568, 250], [320, 568, 260], [390, 844, 290]]) {
    // Picker search with keyboard open (even when collapsed) must never collapse options to 0px.
    const pickerPage = await browser.newPage({ viewport: { width, height } });
    await pickerPage.setContent(buildPreviewHtml({ expanded: false, keyboardHeight: kb, mode: "picker-search" }), { waitUntil: "load" });
    const pickerMetrics = await pickerPage.evaluate(() => {
      const sheet = document.querySelector(".timer__sheet").getBoundingClientRect();
      const opts = document.querySelector(".timer__options").getBoundingClientRect();
      return { sheetTop: sheet.top, sheetBottom: sheet.bottom, optsHeight: opts.height, optsBottom: opts.bottom };
    });
    assert.ok(pickerMetrics.optsHeight >= 52, `${width}x${height} kb=${kb} picker-search: options collapsed to ${pickerMetrics.optsHeight}px`);
    assert.ok(pickerMetrics.optsBottom <= pickerMetrics.sheetBottom + 1, `${width}x${height} kb=${kb} picker-search: options clipped past sheetBottom`);
    await pickerPage.close();

    // Module input focused with keyboard open must keep scroll area usable AND footer completely visible inside sheet.
    const modPage = await browser.newPage({ viewport: { width, height } });
    await modPage.setContent(buildPreviewHtml({ expanded: true, keyboardHeight: kb, mode: "paper-modules" }), { waitUntil: "load" });
    const modMetrics = await modPage.evaluate(() => {
      const sheet = document.querySelector(".timer__sheet").getBoundingClientRect();
      const scroll = document.querySelector(".timer__plan-scroll").getBoundingClientRect();
      const footer = document.querySelector(".timer__footer").getBoundingClientRect();
      return { sheetBottom: sheet.bottom, scrollHeight: scroll.height, scrollBottom: scroll.bottom, footerTop: footer.top, footerBottom: footer.bottom };
    });
    assert.ok(modMetrics.scrollHeight >= 44, `${width}x${height} kb=${kb} paper-modules: scrollHeight (${modMetrics.scrollHeight}) < 44px`);
    assert.ok(modMetrics.scrollBottom <= modMetrics.footerTop + 1, `${width}x${height} kb=${kb} paper-modules: scroll overlapped footer`);
    assert.ok(modMetrics.footerBottom <= modMetrics.sheetBottom + 1, `${width}x${height} kb=${kb} paper-modules: footer clipped outside sheet`);
    await modPage.close();
  }
});
