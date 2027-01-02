// Run after bun run build. Use a real native action popup with local readers.
import assert from "node:assert/strict";
import { chapterPath, waitUntil, withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ context, driver, root, waitForReader, history, requests }) => {
  const reader = context.pages()[0];
  const url = "https://mangafire.to" + chapterPath + "68";
  await driver.evaluate(async () => {
    await chrome.storage.sync.set({ systemLanguage: "id" });
    await chrome.storage.local.set({ siteFeatures: { "mangafire.to": { yomichi: true, translation: false } } });
    const { saveReadingVisit } = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now() - 10000;
    if (!await saveReadingVisit({
      readerUrl: "https://mangadex.org/chapter/67", chapterLabel: "Chapter 67", title: "Solo Leveling",
    }, { startedAt: lastReadAt - 5500, lastReadAt })) throw Error("Could not seed visit");
  });
  await reader.goto(url + "?page=8");
  await reader.bringToFront();
  await waitForReader(reader, true);
  const popup = async (expected, click = false) => {
    const state = await driver.evaluate(async ({ expected, click }) => {
      await chrome.action.openPopup();
      const [view] = chrome.extension.getViews({ type: "popup" });
      try {
        const doc = view.document;
        for (let i = 0; i < 200; i++) {
          const input = doc.querySelector('[data-feature="yomichi"]:enabled');
          const hint = doc.querySelector(".reading-hint:not([hidden])");
          if (input && (expected ? hint?.innerText === expected : !input.checked)) {
            const panel = doc.querySelector(".translate-panel");
            const link = doc.querySelector(".history-link");
            const data = {
              current: doc.querySelector(".current-reading:not([hidden])")?.innerText || "",
              hint: hint?.innerText || "",
              detail: doc.querySelector(".reading-detail")?.title,
              link: link.getAttribute("aria-label"),
              overflow: panel.scrollHeight - panel.clientHeight,
            };
            if (click) link.click();
            return data;
          }
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw Error(doc.body.innerText);
      } finally {
        if (!click) view.close();
      }
    }, { expected, click });
    await driver.waitForFunction(() => !chrome.extension.getViews({ type: "popup" }).length);
    assert.ok(state.overflow <= 1, "popup overflow by " + state.overflow + " px");
    return state;
  };
  await waitUntil(async () => (await history()).length === 2, "current visit was not saved");
  const before = await history();
  const counts = { ...requests };
  const nextTab = context.waitForEvent("page");
  const possible = await popup("Mungkin seri yang sama", true);
  assert.equal(possible.current, "Chapter 68 · Solo Leveling");
  assert.equal(possible.link, "Tinjau di Riwayat baca");
  assert.match(possible.detail, /^mangadex\.org · Chapter 67 · .+/);
  const review = await nextTab;
  await review.waitForURL(root + "/src/reader/reader.html#history");
  await review.waitForSelector(".history-review:focus");
  assert.match(await review.locator(".history-item:has(:focus)").innerText(), /mangafire.to/);
  await review.keyboard.press("Enter");
  await review.click(".history-accept");
  await review.waitForSelector(".history-undo");
  await review.close();
  await reader.bringToFront();
  const linked = await popup("Terakhir di situs lain");
  assert.equal(linked.link, "Riwayat baca");
  assert.match(linked.detail, /^mangadex\.org · Chapter 67 · .+/);
  assert.deepEqual(await history(), before, "opening the popup must not record another visit");
  assert.deepEqual(requests, counts, "no site requests for matching");
  await driver.evaluate(() => chrome.storage.local.set({
    siteFeatures: { "mangafire.to": { yomichi: false, translation: false } },
  }));
  await waitForReader(reader, false);
  const disabled = await popup("");
  assert.equal(disabled.current, "");
  assert.equal(disabled.hint, "");
  assert.equal(disabled.link, "Riwayat baca");
  console.log("PASS native popup, source focus, review, linked visit, unchanged history and disabled site");
});

// Keep the packaged popup in a tab to hold asynchronous replies while
// switching sites, changing preferences and checking compact layouts.
await withReaderFixture(async ({ context, driver, root }) => {
  const url = "https://mangafire.to" + chapterPath + "68";
  const title = "Solo Leveling " + "The Long Story ".repeat(9).trim();
  const reading = { title, chapterLabel: "Chapter 68" };
  const enable = value => driver.evaluate(yomichi => chrome.storage.local.set({
    siteFeatures: { "mangafire.to": { translation: false, yomichi } },
  }), value);
  await enable(true);
  await driver.evaluate(async ({ url, reading }) => {
    await chrome.storage.sync.set({ systemLanguage: "en", uiTheme: "taro" });
    const { saveReadingVisit } = await import("/src/shared/yomichi-db.js");
    for (const [readerUrl, chapterLabel, age] of [
      [url, reading.chapterLabel, 3000],
      ["https://mangadex.org/chapter/old", "Chapter 67.5", 6000],
      ["https://third.example/chapter/1", "Extra 1", 9000],
    ]) {
      const lastReadAt = Date.now() - age;
      if (!await saveReadingVisit({ readerUrl, title: reading.title, chapterLabel },
        { startedAt: lastReadAt - 5500, lastReadAt })) throw Error("Could not seed visits");
    }
  }, { url, reading });
  const historyTab = await context.newPage();
  await historyTab.goto(root + "/src/reader/reader.html#history");
  await historyTab.click(".show-history");
  const page = await context.newPage();
  const resources = new Set();
  page.on("request", request => resources.add(new URL(request.url()).pathname));
  await page.addInitScript(({ url, reading }) => {
    if (!location.pathname.endsWith("/popup.html")) return;
    const tab = { id: 123, windowId: 456, url, incognito: false };
    const probe = window.probe = { tab, reading, reads: 0, requests: 0, queried: 0 };
    chrome.tabs.query = async () => {
      probe.queried++;
      if (probe.pause && probe.reads) {
        probe.pause = false;
        await new Promise(resolve => { probe.release = resolve; });
      }
      return [{ ...tab }];
    };
    chrome.tabs.sendMessage = async () => {
      probe.requests++;
      return { ok: true, yomichi: true, reading: probe.reading };
    };
    if (location.search === "?banner") {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = message => message.type === "get_missing_permissions"
        ? new Promise(resolve => { probe.releaseBanner = () => resolve({ origins: [] }); })
        : send(message);
    }
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, ...args) => {
      if (name === "koma-yomichi") {
        probe.reads++;
        if (probe.fail) throw Error("Storage unavailable");
      }
      return open(name, ...args);
    };
    if (location.search === "?early") probe.reading = null;
    if (location.search === "?private") tab.incognito = true;
    if (location.search === "?failed") probe.reading.saveFailed = true;
    if (location.search === "?error") probe.fail = true;
    if (location.search === "?stale") probe.pause = true;
  }, { url, reading });
  const openPopup = async (suffix = "") => {
    resources.clear();
    await page.goto(root + "/src/popup/popup.html" + suffix);
    await page.waitForSelector('[data-feature="yomichi"]:enabled');
  };
  const hint = page.locator(".reading-hint");
  const link = page.locator(".history-link");
  const current = page.locator(".current-reading");
  const fit = async (width, height, name) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(width => document.documentElement.style.setProperty("--popup-scale", width < 364 ? "0.85" : "1"), width);
    const size = await page.evaluate(() => {
      const panel = document.querySelector(".translate-panel");
      return [panel.scrollHeight - panel.clientHeight, panel.scrollWidth - panel.clientWidth];
    });
    if (name && process.env.YOMICHI_SHOTS) {
      await page.screenshot({ path: process.env.YOMICHI_SHOTS + "/" + name + ".png", animations: "disabled" });
    }
    assert.ok(size.every(n => n <= 1), "popup overflow at " + [width, height] + " by " + size);
  };
  for (const mode of ["?early", "?private", "?failed", "?error"]) {
    await openPopup(mode);
    if (mode === "?failed") await page.getByText("Couldn’t save this chapter").waitFor();
    if (mode === "?error") await page.waitForFunction(() => probe.reads === 1);
    if (mode === "?early") await page.waitForFunction(() => probe.requests === 1);
    if (mode !== "?error") {
      assert.ok(!resources.has("/dist/popup-yomichi.bundle.js"));
      assert.equal(await page.evaluate(() => probe.reads), 0);
    }
    if (mode === "?private") assert.equal(await page.evaluate(() => probe.requests), 0);
    assert.equal(await current.isVisible(), mode === "?failed" || mode === "?error");
    assert.equal(await hint.isVisible(), false);
    assert.ok(await link.isVisible());
  }

  await openPopup("?banner");
  await page.getByText("2 possible matches").waitFor();
  await page.evaluate(() => probe.releaseBanner());
  await openPopup();
  await page.getByText("2 possible matches").waitFor();
  assert.ok(resources.has("/dist/popup-yomichi.bundle.js"));
  assert.equal(await page.locator(".reading-detail").isVisible(), false);
  await fit(364, 592, "multiple");
  const review = historyTab.locator(".history-item").first().locator(".history-review");
  await review.click();
  await historyTab.locator(".history-option").filter({ hasText: "third.example" }).click();
  await historyTab.getByRole("button", { name: "Keep separate" }).click();
  await page.getByText("Possible match", { exact: true }).waitFor();
  assert.equal(await page.locator(".reading-host").innerText(), "mangadex.org");
  assert.equal(await page.locator(".reading-chapter").innerText(), "Chapter 67.5");
  await fit(364, 592, "suggestion");
  await review.click();
  await historyTab.click(".history-accept");
  await page.getByText("Last read on another site").waitFor();
  await fit(364, 592, "confirmed");
  await driver.evaluate(() => chrome.storage.sync.set({ systemLanguage: "id", uiTheme: "koma-pop" }));
  await page.getByText("Terakhir di situs lain").waitFor();
  await fit(320, 504, "small");
  assert.equal(await page.evaluate(() => localStorage.getItem("koma.popup.display.v1").includes("Solo Leveling")), false);
  await fit(364, 561);
  await fit(364, 510, "short");
  for (const change of ["tab", "url", "disable"]) {
    await openPopup("?stale");
    await page.waitForFunction(() => !!probe.release);
    if (change === "disable") {
      await enable(false);
      await page.waitForSelector('[data-feature="yomichi"]:enabled:not(:checked)');
    }
    await page.evaluate(async change => {
      if (change === "tab") probe.tab.id++;
      if (change === "url") probe.tab.url += "?edition=fan";
      probe.release();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, change);
    assert.equal(await hint.isVisible(), false, "late hint after " + change);
    assert.equal(await current.isVisible(), false, "late reading after " + change);
    assert.ok(await link.isVisible());
  }
  console.log("PASS early, private and failed visits, live decisions, multiple matches, layout and stale popup results");
});
