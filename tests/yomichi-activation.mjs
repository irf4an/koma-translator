// Run after bun run build. Uses a disposable Chrome profile and local fixtures only.
import assert from "node:assert/strict";
import { launchYomichiBrowser, waitUntil } from "./fixture/yomichi.mjs";
import { MESSAGE } from "../src/shared/consts.js";

const context = await launchYomichiBrowser();
context.setDefaultTimeout(6000);
try {
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const driver = await context.newPage();
  await driver.goto(`chrome-extension://${id}/manifest.json`);
  await driver.evaluate(() => chrome.storage.sync.set({ systemLanguage: "id" }));
  const reader = context.pages()[0];
  await reader.route("**/*", route => route.fulfill({
    contentType: "text/html", body: "<main class='chapter-reader'><h1>Test Chapter 67</h1></main>",
  }));
  await reader.goto("https://mangafire.to/read/test/chapter-67");
  await reader.bringToFront();
  const expectFeatures = async (translation, yomichi) => {
    await waitUntil(() => driver.evaluate(async ({ translation, yomichi, type }) => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const result = await chrome.tabs.sendMessage(tab.id, { target: "content", type }).catch(() => null);
      return result?.active === translation && result?.yomichi === yomichi;
    }, { translation, yomichi, type: MESSAGE.GET_STATE }), "reader state did not match the popup switches");
  };
  const popup = async feature => driver.evaluate(async feature => {
    await chrome.action.openPopup();
    const [view] = chrome.extension.getViews({ type: "popup" });
    try {
      const doc = view.document;
      for (let i = 0; i < 150; i++) {
        const input = doc.querySelector(`[data-feature="${feature}"]:enabled`);
        if (input) {
          const panel = doc.querySelector(".translate-panel");
          const clipped = panel.scrollHeight - panel.clientHeight;
          const previous = input.checked;
          input.click();
          for (let j = 0; j < 100 && input.disabled; j++) await new Promise(resolve => setTimeout(resolve, 15));
          if (input.disabled || input.checked === previous) throw Error("Feature change did not persist");
          return clipped;
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw Error(doc.body.innerText);
    } finally {
      view.close();
    }
  }, feature);
  await expectFeatures(true, false);
  await reader.evaluate(() => { window.sameDocument = true; });
  for (const [key, live, yomichi] of [
    ["yomichi", true, true], ["translation", false, true], ["yomichi", false, false],
    ["translation", true, false], ["translation", false, false], ["yomichi", false, true],
  ]) {
    const clipped = await popup(key);
    assert.ok(clipped <= 1, `Popup needs ${clipped}px scrolling`);
    await expectFeatures(live, yomichi);
    await driver.waitForFunction(() => !chrome.extension.getViews({ type: "popup" }).length);
    assert.equal(await reader.evaluate(() => window.sameDocument), true);
  }
  await reader.reload();
  await expectFeatures(false, true);
  await reader.evaluate(() => history.pushState({}, "", "/read/test/chapter-68"));
  await driver.evaluate(() => chrome.storage.sync.set({ toLang: "es", allowList: ["mangafire.to"] }));
  await reader.locator(".mt-drawer-tab").click();
  await reader.waitForSelector('[data-offline-action="download"][data-offline-mode="original"]');
  assert.equal(await reader.locator(".mt-badge, .mt-layer").count(), 0);
  assert.equal(await reader.locator(".mt-live-profile").isVisible(), false);
  await expectFeatures(false, true);
  await driver.goto(`chrome-extension://${id}/src/popup/popup.html`);
  await driver.bringToFront();
  await driver.waitForSelector(".history-link");
  assert.equal(await driver.locator("[data-feature]:enabled").count(), 0);
  const historyTab = context.waitForEvent("page");
  await driver.click(".history-link");
  const history = await historyTab;
  await history.waitForSelector(".history-empty");
  assert.equal(await history.locator("h1").textContent(), "Riwayat baca");
  assert.equal(await history.locator(".history-empty h2").textContent(), "Belum ada chapter");
  console.log("PASS native popup, all four site choices, reload, download controls and empty history");

  // Delay a real content-script OCR request at the bridge. Neither engine should
  // start refinement or translation once its site switch has been turned off.
  for (const engineMode of ["local", "byok"]) {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const path = new URL(route.request().url()).pathname;
      if (path.startsWith("/src/")) return route.fulfill({ path: "." + path, contentType: "text/javascript" });
      if (path.endsWith(".svg")) return route.fulfill({ contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200"><rect width="800" height="1200" fill="white"/></svg>' });
      return route.fulfill({ contentType: "text/html", body: '<main class="chapter-reader"><img src="/page.svg"></main>' });
    });
    await page.goto("https://reader.example/read/chapter-67");
    await page.evaluate(async ({ engineMode, types }) => {
      let receive, changed;
      const host = location.hostname;
      const local = { customSites: [{ host }], siteFeatures: { [host]: { translation: false, yomichi: true } } };
      window.calls = [];
      window.access = true;
      window.chrome = {
        i18n: { getUILanguage: () => "en" },
        storage: {
          sync: { get: async () => ({ engineMode }) },
          local: { get: async () => structuredClone(local), set: async () => calls.push("cache") },
          onChanged: { addListener: listener => { changed = listener; } },
        },
        runtime: {
          getURL: path => location.origin + "/" + path,
          onMessage: { addListener: listener => { receive = listener; } },
          sendMessage({ type }, reply) {
            if (type === types.CHECK_SITE_ACCESS) return Promise.resolve(window.access);
            if (type === types.CHAPTER_DB_GET_STATUS) return reply({ ok: true });
            calls.push(type);
            if (type === types.OFFSCREEN_OCR) {
              window.finishOcr = () => reply({ ok: true, result: {
                bubbles: [{ x: 8, y: 9, width: 160, height: 100, text: "Hello" }], inpaintJobId: "late",
              } });
            } else reply?.({ ok: false });
          },
        },
      };
      window.features = () => {
        let state;
        receive({ target: "content", type: types.GET_STATE }, {}, value => { state = value; });
        return state;
      };
      window.recheck = () => receive({ target: "content", type: types.SITE_ACCESS_CHANGED }, {}, () => {});
      window.setLocal = (key, value) => {
        local[key] = value;
        return changed({ [key]: { newValue: value } }, "local");
      };
      window.live = translation => setLocal("siteFeatures", { [host]: { translation, yomichi: true } });
      await import("/src/content/main.js");
    }, { engineMode, types: MESSAGE });
    await page.waitForFunction(() => features().yomichi);
    assert.deepEqual(await page.evaluate(() => calls), []);
    await page.evaluate(() => live(true));
    await page.waitForFunction(() => Boolean(window.finishOcr));
    await page.evaluate(async () => {
      await live(false);
      finishOcr();
      window.scrollTo(0, 100);
    });
    await page.waitForTimeout(250);
    assert.deepEqual(await page.evaluate(() => calls), [MESSAGE.OFFSCREEN_OCR]);
    assert.equal(await page.locator(".mt-badge:visible, .mt-layer").count(), 0);
    await page.evaluate(() => { window.access = false; recheck(); });
    await page.waitForFunction(() => !features().yomichi);
    assert.equal(await page.locator(".mt-reader-drawer").isVisible(), false);
    await page.evaluate(() => { window.access = true; recheck(); });
    await page.waitForFunction(() => features().yomichi);
    if (engineMode === "local") {
      // Let the downloader scan the fixture, then fail at the mock database.
      // Neither the scan nor its completion should qualify as a reading visit.
      await page.evaluate(() => { document.title = "Fixture Chapter 67"; });
      await page.locator(".mt-drawer-tab").click();
      await page.locator('[data-offline-action="download"][data-offline-mode="original"]').click();
      await page.waitForFunction(type => calls.includes(type), MESSAGE.CHAPTER_DB_SAVE_START);
      await page.waitForTimeout(5300);
      assert.equal(await page.evaluate(type => calls.includes(type), MESSAGE.YOMICHI_RECORD_READING), false);
      assert.equal(await page.evaluate(() => features().reading), undefined);
      console.log("PASS single-chapter download excluded from reading");
    }
    await page.evaluate(() => setLocal("customSites", []));
    assert.deepEqual(await page.evaluate(() => features()), { ok: true, active: false, yomichi: false, overlays: 0 });
    assert.deepEqual(errors, []);
    await page.close();
    console.log("PASS", engineMode, "late OCR discarded, permissions rechecked and deleted site stopped");
  }
} finally {
  await context.close();
}
