// Run after bun run build with playwright-core available and a local Chrome.
// Use a disposable profile. The driver is a packaged file so opening it doesn't
// warm the popup bundle, its fonts, or its images.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const context = await chromium.launchPersistentContext("", {
  executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--enable-unsafe-extension-debugging"],
  ignoreDefaultArgs: ["--disable-extensions", "--hide-scrollbars"],
});
try {
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const driver = await context.newPage();
  await driver.goto(`chrome-extension://${id}/manifest.json`);
  await context.pages()[0].bringToFront();

  const samples = [];
  for (let i = 0; i < 21; i++) {
    const sample = await driver.evaluate(async () => {
      const start = performance.timeOrigin + performance.now();
      await chrome.action.openPopup();
      const [popup] = chrome.extension.getViews({ type: "popup" });
      if (!popup) throw new Error("Popup did not open");
      try {
        const doc = popup.document;
        const clock = popup.performance;
        for (let attempt = 0; attempt < 200; attempt++) {
          const [paint] = clock.getEntriesByName("first-contentful-paint");
          const [controls] = clock.getEntriesByName("koma-popup-controls-ready");
          const [preferences] = clock.getEntriesByName("koma-popup-preferences-ready");
          if (paint && controls && preferences && doc.querySelectorAll(".field select:enabled").length === 2 &&
              doc.querySelector(".library-row:enabled")?.offsetWidth) {
            return {
              paint: clock.timeOrigin + paint.startTime - start,
              total: clock.timeOrigin + Math.max(paint.startTime, controls.startTime, preferences.startTime) - start,
              tabsVisible: doc.querySelector(".tabs").getBoundingClientRect().bottom <= popup.innerHeight,
              render: paint.startTime,
              languages: doc.querySelectorAll(".field option").length,
            };
          }
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error("Popup did not paint or controls were missing");
      } finally {
        popup.close();
      }
    });
    assert.equal(sample.languages, 26);
    assert.ok(sample.tabsVisible, "Native popup tabs fit inside Chrome");
    samples.push(sample);
    await driver.waitForFunction(() => !chrome.extension.getViews({ type: "popup" }).length);
  }
  const [first, ...repeat] = samples;
  const sorted = repeat.map(s => s.total).sort((a, b) => a - b);
  console.log("First open to first contentful paint (ms)", Math.round(first.paint));
  console.log("First open to paint and synced controls (ms)", Math.round(first.total));
  console.log("Repeat opens to paint and synced controls (ms)", {
    median: Math.round((sorted[9] + sorted[10]) / 2),
    p90: Math.round(sorted[17]),
    under100: sorted.filter(ms => ms < 100).length + "/" + sorted.length,
  });
  console.log("Repeat navigation to paint (ms)", repeat.map(s => s.render));

  // Exercise the same packaged document in a stable tab so a focus change
  // cannot dismiss the popup midway through editing a setting.
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const resources = new Set();
  page.on("request", request => resources.add(new URL(request.url()).pathname));
  await driver.evaluate(() => chrome.storage.sync.set({ uiTheme: "matcha", fromLang: "ja", toLang: "id" }));
  await page.goto(`chrome-extension://${id}/src/popup/popup.html`);
  await page.waitForFunction(() => document.documentElement.dataset.mtTheme === "matcha");
  assert.equal(await page.locator('[data-setting="toLang"]').inputValue(), "id");
  assert.ok(!resources.has("/dist/popup-settings.js"), "Settings must load on demand");

  await page.click(".engine");
  await page.waitForSelector("#engine");
  assert.ok(resources.has("/dist/popup-settings.js"));
  await page.click('[data-mt-theme-option="taro"]');
  await page.selectOption(".sys-row select", "id");
  await page.waitForFunction(() => document.documentElement.lang === "id");
  await page.click('[data-tab="translate"]');
  await page.selectOption('[data-setting="toLang"]', "ms");
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("koma.popup.display.v1"))?.toLang === "ms");
  const cache = await page.evaluate(() => JSON.parse(localStorage.getItem("koma.popup.display.v1")));
  assert.deepEqual(Object.keys(cache).sort(), [
    "engineMode", "fromLang", "showSitesSidebar", "systemLanguage", "toLang", "uiTheme",
  ]);
  assert.equal(cache.uiTheme, "taro");
  await page.reload();
  await page.waitForFunction(() => document.documentElement.lang === "id" &&
    document.documentElement.dataset.mtTheme === "taro" &&
    document.querySelector('[data-setting="toLang"]').value === "ms");
  await driver.evaluate(() => chrome.storage.sync.set({ toLang: "de" }));
  await page.waitForFunction(() => document.querySelector('[data-setting="toLang"]').value === "de");
  console.log("PASS native popup, lazy Settings, display cache and preference sync");

  // Missing credentials must not add a row or push the sidebar out of view.
  const layout = () => page.evaluate(() => {
    const panel = document.querySelector(".translate-panel");
    return {
      overflow: panel.scrollHeight - panel.clientHeight,
      cards: [...panel.querySelectorAll(".languages, .library-row, .site-row")].map(node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [x, y, width, height];
      }),
    };
  });
  const engine = page.locator('[data-setting="engineMode"]');
  const addKey = page.locator(".engine-key");
  await driver.evaluate(() => chrome.storage.sync.set({ byokProvider: "groq", byokApiKey: "" }));
  for (const height of [592, 561, 510]) {
    await page.setViewportSize({ width: 364, height });
    await engine.selectOption("local");
    await addKey.waitFor({ state: "hidden" });
    const google = await layout();
    assert.equal(google.overflow, 0);
    await engine.selectOption("byok");
    await addKey.waitFor();
    assert.deepEqual(await layout(), google, `LLM layout at ${height}px`);
  }
  await driver.evaluate(() => chrome.storage.sync.set({ byokApiKey: "test-only" }));
  await addKey.waitFor({ state: "hidden" });
  await driver.evaluate(() => chrome.storage.sync.set({ byokApiKey: "" }));
  await addKey.click();
  await page.waitForSelector('#engine input[type="password"]:focus');
  await page.click('[data-tab="translate"]');
  await driver.evaluate(() => chrome.storage.sync.set({ byokProvider: "ollama" }));
  await addKey.waitFor({ state: "hidden" });
  console.log("PASS stable engine layout and missing API key shortcut");

  await page.click('[data-tab="settings"]');
  await page.click('[aria-controls="engine"]');
  const panel = page.locator(".settings-panel");
  const cardWidth = () => page.locator(".appearance").evaluate(node => node.offsetWidth);
  for (const height of [592, 510]) {
    await page.setViewportSize({ width: 364, height });
    const width = await cardWidth();
    assert.equal(await panel.evaluate(node => node.scrollHeight - node.clientHeight), 0);
    await page.click('[aria-controls="tools"]');
    assert.equal(await cardWidth(), width);
    assert.ok(await panel.evaluate(node => {
      const tools = node.querySelector("#tools");
      return !tools.hidden && node.scrollTop === 0 &&
        tools.getBoundingClientRect().bottom <= node.getBoundingClientRect().bottom;
    }), "Reader Tools fits without moving Appearance");
    await page.click('[data-tab="translate"]');
    await page.click('[data-tab="settings"]');
    await page.waitForSelector("#tools");
    assert.equal(await panel.evaluate(node => node.scrollTop), 0, "Returning to Settings keeps Appearance visible");
    await page.click('[aria-controls="tools"]');
  }
  const closedWidth = await cardWidth();
  await page.click('[aria-controls="engine"]');
  assert.equal(await cardWidth(), closedWidth);
  await page.locator("#engine textarea").focus();
  await page.waitForFunction(() => document.querySelector("#engine textarea").getBoundingClientRect().bottom <=
    document.querySelector(".settings-panel").getBoundingClientRect().bottom);
  console.log("PASS stable Settings width and keyboard access to the glossary");

  // Playwright sets screen dimensions along with the viewport. Open on the
  // simulated display, then constrain the tab to the popup's measured size.
  for (const [width, height, scale] of [[1366, 768, 0.85], [1536, 864, 0.85], [1920, 1080, 1]]) {
    await page.setViewportSize({ width, height });
    await page.reload();
    await page.waitForSelector(".library-row:enabled");
    const box = await page.locator("body").boundingBox();
    assert.ok(Math.abs(box.width - 364 * scale) < 1 && Math.abs(box.height - 592 * scale) < 1);
    await page.setViewportSize({ width: Math.round(box.width), height: Math.round(box.height) });
    assert.deepEqual(await page.locator("#root").boundingBox(), await page.locator("body").boundingBox(),
      "The popup border reaches every edge without an outer gutter");
    const { overflow, cards } = await layout();
    assert.equal(overflow, 0);
    assert.ok(cards.every(([x, y, w], i) => x === cards[0][0] && w === cards[0][2] &&
      (!i || y > cards[i - 1][1] + cards[i - 1][3])));
    assert.ok(await page.locator(".tabs").evaluate(node => node.getBoundingClientRect().bottom <= innerHeight));
  }
  console.log("PASS laptop and desktop popup sizing and card order");
} finally {
  await context.close();
}
