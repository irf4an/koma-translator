import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/src/") && path.endsWith(".js")) {
      return route.fulfill({ path: "." + path, contentType: "text/javascript" });
    }
    return route.fulfill({
      contentType: "text/html",
      body: '<h1>Example</h1><a href="/read/example/chapter-1">Chapter 1</a>',
    });
  });
  await page.goto("https://mangafire.to/manga/example.abc");
  const popupHtml = await readFile("src/popup/popup.html", "utf8");
  await page.evaluate(async (html) => {
    window.chrome.i18n = { getUILanguage: () => "en" };
    window.chrome.runtime = { sendMessage: (_, cb) => cb({ ok: true, savedIds: [] }) };
    const event = { addListener() {} };
    window.chrome.permissions = { contains: async () => true, onAdded: event, onRemoved: event };
    window.chrome.tabs = { query: async () => [{ url: location.href }], onActivated: event, onUpdated: event };
    const listeners = [];
    window.syncSettings = { toLang: "id" };
    window.chrome.storage = {
      onChanged: { addListener: (listener) => listeners.push(listener) },
      local: { get: async () => ({}) },
      sync: {
        get: async () => ({ ...window.syncSettings }),
        async set({ toLang }) {
          if (window.rejectWrite) throw new Error("storage unavailable");
          const oldValue = window.syncSettings.toLang;
          window.syncSettings.toLang = toLang;
          for (const notify of listeners) notify({ toLang: { oldValue, newValue: toLang } }, "sync");
        },
      },
    };
    const root = new DOMParser().parseFromString(html, "text/html").getElementById("root");
    root.hidden = true;
    document.body.append(root);
    await import("/src/popup/main.js");
    const { injectStyles, ensureRoot } = await import("/src/content/overlay.js");
    const { createBatchDrawer } = await import("/src/content/batch-drawer.js");
    injectStyles();
    window.drawer = createBatchDrawer(ensureRoot(), { toLang: "id" });
    chrome.storage.onChanged.addListener(({ toLang }) => window.drawer.setTargetLanguage(toLang.newValue));
    window.drawer.open();
  }, popupHtml);
  const card = page.locator(".mt-batch-card");
  assert.ok((await card.boundingBox()).width <= 290);
  await page.setViewportSize({ width: 1920, height: 960 });
  const scanWidth = (await card.boundingBox()).width;
  assert.ok(scanWidth > 290 && scanWidth < 360);
  await page.locator(".mt-batch-empty button").click();
  const target = page.locator(".mt-batch-target select");
  const popup = page.locator("#root select[data-setting='toLang']");
  await popup.waitFor({ state: "attached" });
  await target.waitFor();
  const actions = page.locator(".mt-batch-link-group button");
  await page.setViewportSize({ width: 360, height: 640 });
  const heights = await actions.evaluateAll(buttons => buttons.map(b => b.offsetHeight));
  assert.equal(heights.length, 3);
  assert.ok(heights.every(h => h === heights[0] && h >= 32));
  await actions.nth(0).click();
  assert.equal(await page.locator(".mt-batch-row").first().getAttribute("aria-checked"), "true");
  await actions.nth(1).click();
  assert.equal(await page.locator(".mt-batch-row").first().getAttribute("aria-checked"), "false");
  await actions.nth(2).click();
  await page.locator(".mt-batch-rescan:enabled").waitFor();
  assert.equal(await page.locator(".mt-batch-head button").count(), 0);
  const tab = page.locator(".mt-batch-drawer .mt-drawer-tab");
  await tab.click();
  assert.equal(await tab.getAttribute("aria-expanded"), "false");
  await tab.click();
  assert.equal(await tab.getAttribute("aria-expanded"), "true");
  await target.press("Escape");
  assert.equal(await tab.getAttribute("aria-expanded"), "false");
  assert.ok(await tab.evaluate(el => el === document.activeElement));
  await tab.click();
  await page.setViewportSize({ width: 1280, height: 720 });
  console.log("PASS narrow drawer selection controls, rescan, MANGA toggle and Escape");
  assert.equal(await target.inputValue(), "id");
  const options = (field) => field.locator("option").evaluateAll((nodes) => nodes.map((n) => [n.value, n.text]));
  assert.deepEqual(await options(target), await options(popup));
  const languages = await page.evaluate(async () => {
    const { TARGET_LANGS } = await import("/src/shared/consts.js");
    const { buildChapterStorageId, normalizeChapterId } = await import("/src/shared/chapter-db.js");
    return TARGET_LANGS.map(([code, name]) => {
      const id = buildChapterStorageId(location.href, "translated", code);
      return { code, name, id, normalized: normalizeChapterId(id) };
    });
  });
  for (const { code, name, id, normalized } of languages) {
    await target.selectOption(code);
    assert.equal(await target.locator("option:checked").textContent(), name);
    assert.equal(await popup.inputValue(), code);
    assert.equal(await page.evaluate(() => window.syncSettings.toLang), code);
    assert.equal(normalized, id, code);
  }
  assert.equal(new Set(languages.map(({ id }) => id)).size, languages.length);
  console.log("PASS batch labels and distinct storage IDs for all", languages.length, "popup languages");
  await page.locator('[data-batch-mode="original"]').click();
  assert.equal(await target.isVisible(), false);
  await popup.selectOption("ms", { force: true });
  await page.locator('[data-batch-mode="translated"]').click();
  assert.equal(await target.inputValue(), "ms");
  await page.evaluate(() => {
    window.drawer.syncBatchState({ status: "running", seriesUrl: location.href, mode: "translated", toLang: "ms", items: [] });
  });
  assert.equal(await target.isDisabled(), true);
  assert.equal(await actions.count(), 3);
  assert.ok(await actions.evaluateAll(buttons => buttons.every(b => b.disabled)));
  await popup.selectOption("id", { force: true });
  assert.equal(await target.inputValue(), "ms");
  await page.evaluate(() => window.drawer.syncBatchState({ status: "idle", items: [] }));
  assert.equal(await target.inputValue(), "id");
  await page.evaluate(() => { window.rejectWrite = true; });
  await target.selectOption("ms");
  await page.locator(".mt-batch-target-error").waitFor();
  assert.equal(await target.inputValue(), "id");
  assert.equal(await popup.inputValue(), "id");
  await page.evaluate(() => { window.rejectWrite = false; });
  await target.selectOption("ms");
  await page.locator(".mt-batch-target-error").waitFor({ state: "hidden" });
  console.log("PASS batch and popup two-way sync, active batch lock, save failure and recovery");
  await page.mouse.move(0, 0);
  const row = page.locator(".mt-batch-row").first();
  const color = () => row.evaluate((el) => getComputedStyle(el).backgroundColor);
  const idle = await color();
  await row.hover();
  await page.waitForTimeout(160);
  const hover = await color();
  assert.notEqual(hover, idle);
  await row.evaluate(async (el) => {
    window.pressedRow = el;
    await window.drawer.refreshSavedBadges();
    window.drawer.syncBatchState({ status: "idle", items: [] });
  });
  assert.ok(await row.evaluate((el) => el === window.pressedRow));
  assert.equal(await color(), hover);
  await page.mouse.down();
  await page.evaluate(() => window.drawer.refreshSavedBadges());
  await page.mouse.up();
  assert.equal(await row.getAttribute("aria-checked"), "true");
  await page.mouse.move(0, 0);
  assert.equal(await row.locator(".mt-batch-check-box svg").count(), 1);
  await row.click();
  assert.equal(await row.getAttribute("aria-checked"), "false");
  console.log("PASS chapter hover and click during status refresh");
  await page.clock.install();
  const timer = page.locator(".mt-batch-timer strong");
  for (const mode of ["translated", "original"]) {
    await page.evaluate((mode) => {
      window.job = { mode, seriesUrl: location.href, status: "running", items: [], startedAt: Date.now() };
      window.drawer.syncBatchState(window.job);
    }, mode);
    assert.ok(await timer.isVisible());
    assert.equal(await timer.textContent(), "00:00:00");
    await page.clock.fastForward(3661000);
    assert.equal(await timer.textContent(), "01:01:01");
    await page.evaluate(() => window.drawer.syncBatchState({
      ...window.job, status: "done", finishedAt: window.job.startedAt + 3662000,
    }));
    await page.clock.fastForward(5000);
    assert.equal(await timer.textContent(), "01:01:02");
  }
  console.log("PASS Translated and Original timers count, stop and reset");
  await page.evaluate(() => {
    window.drawer.syncBatchState({ status: "idle", items: [] });
    window.chrome.runtime.sendMessage = ({ payload }, cb) =>
      cb({ ok: true, savedIds: [], partialIds: payload?.chapterIds || [] });
    return window.drawer.refreshSavedBadges();
  });
  await row.click();
  const action = page.locator(".mt-batch-footer .mt-batch-primary-btn");
  assert.equal(await action.innerText(), "Resume 1 original");
  await page.locator('[data-batch-mode="translated"]').click();
  assert.equal(await action.innerText(), "Resume 1 chapter");
  console.log("PASS partial selection shows Resume in both modes");

  // Both drawers should resize in place, leaving scrolling to the lists.
  await page.evaluate(() => {
    window.chrome.runtime.sendMessage = (_, cb) => cb({ ok: true, savedIds: [] });
    document.querySelector("body > a").remove();
    for (let i = 1; i <= 15; i++) {
      const link = document.createElement("a");
      link.href = "/read/example.abc/en/chapter-" + i;
      link.textContent = "Chapter " + i + (i <= 9 ? " Unofficial" : " Official");
      document.body.append(link);
    }
  });
  await page.locator(".mt-batch-rescan").click();
  const rows = page.locator(".mt-batch-row");
  await rows.nth(14).waitFor({ state: "attached" });
  const version = page.locator(".mt-batch-toolbar > select");
  await page.evaluate(async () => {
    const { createSitesDrawer } = await import("/src/content/sites-drawer.js");
    createSitesDrawer({ systemLanguage: "en" }).open();
  });
  const sites = page.locator(".mt-rdrawer-card");
  for (const [width, height, panelWidth, chapters, siteCount] of [
    [1366, 720, 340, 8, 7],
    [1500, 800, 360, 8, 7],
    [1600, 900, 360, 9, 8],
    [1920, 960, 380, 11, 9],
    [1920, 1080, 380, 12, 10],
    [1920, 720, 340, 8, 7],
    [1093, 614, 304, 6, 6],
  ]) {
    await page.setViewportSize({ width, height });
    for (const panel of [card, sites]) {
      const bounds = await panel.boundingBox();
      assert.equal(bounds.width, panelWidth);
      assert.ok(bounds.height <= height * 0.9 && bounds.y >= 0 && bounds.y + bounds.height <= height);
    }
    const controlHeight = panelWidth >= 360 ? 36 : 32;
    const tabs = await sites.locator(".filter-tab").evaluateAll(items => items.map(el => el.getBoundingClientRect().toJSON()));
    assert.equal(tabs.length, 5);
    assert.ok(tabs.every(tab => tab.height === controlHeight && tab.y === tabs[0].y && Math.abs(tab.width - tabs[0].width) < 1));
    const modes = card.locator(".mt-batch-mode-btn");
    assert.deepEqual(await modes.allTextContents(), ["Translate", "Original"]);
    assert.equal(await version.locator("option:checked").textContent(), "All types");
    const [left, right, language, filter] = await Promise.all(
      [modes.first(), modes.last(), target, version].map(control => control.boundingBox()),
    );
    assert.equal(language.y, filter.y);
    assert.equal(left.height, controlHeight);
    assert.equal(left.x, language.x);
    assert.equal(right.x, filter.x);
    for (const control of [right, language, filter]) {
      assert.equal(control.width, left.width);
      assert.equal(control.height, left.height);
    }
    assert.ok(await card.locator(".mt-batch-body").evaluate(body => body.scrollHeight <= body.clientHeight));
    assert.ok(await sites.locator(".browse").evaluate(body => body.scrollHeight <= body.clientHeight));
    assert.ok(await sites.locator(".site-row").nth(siteCount - 1).evaluate(item =>
      item.getBoundingClientRect().bottom <= item.closest(".site-list").getBoundingClientRect().bottom));
    assert.ok(await rows.nth(chapters - 1).evaluate(item =>
      item.getBoundingClientRect().bottom <= item.parentElement.getBoundingClientRect().bottom));
  }
  await rows.first().click();
  await rows.nth(3).click({ modifiers: ["Shift"] });
  assert.equal(await page.locator(".mt-batch-row.is-selected").count(), 4);
  await version.selectOption("Official");
  assert.equal(await rows.count(), 6);
  assert.equal(await page.locator(".mt-batch-row.is-selected").count(), 0);
  console.log("PASS adaptive batch and sites layouts, range selection and chapter version filter");
} finally {
  await browser.close();
}
