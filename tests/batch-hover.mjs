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
  await page.goto("https://example.test/title/example");
  const popupHtml = await readFile("src/popup/popup.html", "utf8");
  await page.evaluate(async (html) => {
    window.chrome.i18n = { getUILanguage: () => "en" };
    window.chrome.runtime = { sendMessage: (_, cb) => cb({ ok: true, savedIds: [] }) };
    window.chrome.tabs = { query: async () => [{ url: location.href }] };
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
  await page.locator(".mt-batch-empty button").click();
  const target = page.locator(".mt-batch-target select");
  const popup = page.locator("#root select[data-setting='toLang']");
  await popup.waitFor({ state: "attached" });
  await target.waitFor();
  const actions = page.locator(".mt-batch-link-group button");
  await page.setViewportSize({ width: 360, height: 640 });
  assert.deepEqual(await actions.evaluateAll((buttons) => buttons.map(b => b.offsetHeight)), [38, 38, 38]);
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
} finally {
  await browser.close();
}
