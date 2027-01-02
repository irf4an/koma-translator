// Run after bun run build. Chrome loads the unpacked extension on local fixtures.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { launchYomichiBrowser, waitUntil } from "./fixture/yomichi.mjs";
import { MESSAGE } from "../src/shared/consts.js";

const temp = await realpath(tmpdir());
const profile = await mkdtemp(path.join(temp, "koma-yomichi-test-"));
let context;
async function openExtension() {
  context = await launchYomichiBrowser(profile);
  context.setDefaultTimeout(20000);
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const driver = await context.newPage();
  await driver.goto(`chrome-extension://${id}/manifest.json`);
  return driver;
}
try {
  let driver = await openExtension();
  const history = () => driver.evaluate(async () =>
    (await import("/src/shared/yomichi-db.js")).listReadingHistory());
  await driver.evaluate(() => {
    const original = { translation: false, yomichi: true };
    return chrome.storage.local.set({ siteFeatures: { "mangafire.to": original, "mangadex.org": original } });
  });
  let reader = context.pages()[0];
  const errors = [];
  reader.on("pageerror", error => errors.push(error.message));
  const requests = [];
  const serveReader = route => {
    const url = new URL(route.request().url());
    if (url.protocol === "chrome-extension:") return route.continue();
    requests.push(url.pathname);
    return url.pathname === "/picture.svg" ? route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="1000"><rect width="500" height="700"/></svg>',
    }) : route.fulfill({
      contentType: "text/html",
      body: `<title>Read Solo Leveling Chapter ${url.pathname.endsWith("chapter-70") ? 70 : 67} | MangaFire</title>
        <main class="chapter-reader"><div class="reader-page" data-index="0">
          <img class="reader-page__image" alt="Page 1" src="/picture.svg">
        </div></main>`,
    });
  };
  await reader.route("**/*", serveReader);
  const url = "https://mangafire.to/read/solo-leveling.a3c/en/chapter-67";
  await reader.goto(url);
  await reader.bringToFront();
  const activeId = () => driver.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id);
  let tabId = await activeId();
  const state = () => driver.evaluate(([id, type]) =>
    chrome.tabs.sendMessage(id, { target: "content", type }), [tabId, MESSAGE.GET_STATE]);
  // Allow a cold worker to finish the confirmation handshake. Verify the
  // original dwell deadline using the visit stamp, before message delivery.
  const expectReading = async chapter => {
    const deadline = Date.now() + 15000;
    let result = await state();
    while (!result.reading && Date.now() < deadline) {
      await reader.waitForTimeout(100);
      result = await state();
    }
    assert.equal(result.yomichi, true);
    assert.equal(result.active, false);
    assert.equal(result.overlays, 0);
    assert.deepEqual(result.reading, { title: "Solo Leveling", chapterLabel: chapter });
  };
  await reader.waitForTimeout(2800);
  assert.equal((await state()).reading, undefined);
  // Recycle the only mounted slot and change page number without restarting the clock.
  const recycledAt = await reader.evaluate(() => {
    history.replaceState({}, "", "?page=8");
    const slot = document.querySelector(".reader-page");
    const next = slot.cloneNode(true);
    next.dataset.index = "7";
    next.querySelector("img").alt = "Page 8";
    slot.replaceWith(next);
    return Date.now();
  });
  await expectReading("Chapter 67");
  const [first] = await history();
  assert.ok(first.lastReadAt > recycledAt && first.lastReadAt - recycledAt <= 4100,
    "replacing the slot must not restart the original five-second timer");
  assert.equal(first.readerUrl, url);
  assert.equal(first.chapterLabel, "Chapter 67");
  assert.equal(first.title, "Solo Leveling");
  assert.deepEqual(requests, ["/read/solo-leveling.a3c/en/chapter-67", "/picture.svg"]);
  assert.equal(await reader.locator(".mt-layer, .mt-badge").count(), 0);
  const readPopup = (expectHint = false) => driver.evaluate(async expectHint => {
    await chrome.action.openPopup();
    const [view] = chrome.extension.getViews({ type: "popup" });
    try {
      for (let i = 0; i < 100; i++) {
        const current = view.document.querySelector(".current-reading:not([hidden])");
        const detail = view.document.querySelector(".reading-detail:not([hidden])");
        if (current && (!expectHint || detail)) {
          const panel = view.document.querySelector(".translate-panel");
          return { label: current.innerText, overflow: panel.scrollHeight - panel.clientHeight, detail: detail?.title };
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw Error(view.document.body.innerText);
    } finally {
      view.close();
    }
  }, expectHint);
  const popup = await readPopup();
  assert.equal(popup.label, "Chapter 67 · Solo Leveling");
  assert.ok(popup.overflow <= 1, `Detected chapter overflowed the popup by ${popup.overflow}px`);
  await reader.bringToFront();
  await reader.evaluate(() => history.pushState({}, "", "chapter-68"));
  await reader.waitForTimeout(5500);
  assert.equal((await state()).reading, undefined, "stale title from 67");
  assert.deepEqual(await history(), [first], "no duplicates or rewrites on a page turn or stale route");
  await reader.evaluate(() => { document.title = "Solo Leveling Chapter 68"; });
  await expectReading("Chapter 68");
  await reader.evaluate(() => history.pushState({}, "", "/title/a3c-solo-leveling/chapter/m3ps81"));
  await reader.waitForTimeout(5500);
  assert.equal((await state()).reading, undefined, "old title on a new opaque chapter ID");
  await reader.evaluate(() => {
    document.title = "Solo Leveling Chapter 69";
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 900;
    const ctx = canvas.getContext("2d");
    ctx.fillRect(0, 0, 640, 900);
    ctx.fillStyle = "white";
    ctx.fillRect(50, 100, 450, 500);
    document.querySelector("img").replaceWith(canvas);
  });
  await expectReading("Chapter 69");
  const beforeWorker = await history();
  assert.deepEqual(beforeWorker.map(row => row.chapterLabel), ["Chapter 69", "Chapter 68", "Chapter 67"]);
  assert.ok(beforeWorker.every(row => row.sourceSeriesKey === first.sourceSeriesKey));
  console.log("Yomichi MangaFire slot replacement, original mode, popup and SPA passed");

  // Register a worker before the chapter handshake. Even if the tab is
  // foregrounded manually, the background must reject it as a reading visit.
  const workerKey = "koma.download.worker." + tabId;
  await driver.evaluate(key => chrome.storage.session.set({ [key]: { jobId: "test" } }), workerKey);
  await reader.goto(url);
  await reader.waitForTimeout(5600);
  assert.equal((await state()).reading, undefined, "download worker");
  assert.deepEqual(await history(), beforeWorker);
  await driver.evaluate(key => chrome.storage.session.remove(key), workerKey);

  await reader.goto("https://mangadex.org/chapter/test");
  // Playwright normally forces all tabs to report visibility and focus.
  const cdp = await context.newCDPSession(reader);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  await reader.evaluate(() => {
    document.querySelector("main").style.marginTop = "150vh";
    document.title = "Solo Leveling Ch. 69 | MangaDex";
    document.querySelector("img").removeAttribute("class");
  });
  await reader.waitForTimeout(5300);
  assert.equal((await state()).reading, undefined, "offscreen comic");
  await reader.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await reader.waitForTimeout(2500);
  await driver.bringToFront();
  await reader.waitForTimeout(3000);
  assert.equal(await reader.evaluate(() => document.hasFocus()), false);
  assert.equal((await state()).reading, undefined, "unfocused tab");
  await reader.bringToFront();
  await reader.waitForTimeout(3000);
  assert.equal((await state()).reading, undefined, "focus should restart the timer");
  await expectReading("Chapter 69");
  assert.deepEqual(errors, []);
  console.log("Yomichi download worker exclusion, generic reader visibility and focus reset passed");

  const crossSite = await history();
  assert.equal(crossSite.length, 4);
  assert.notEqual(crossSite[0].sourceSeriesKey, first.sourceSeriesKey, "same title on another site");
  await reader.goto("https://mangadex.org/chapter/pending");
  await reader.waitForTimeout(1500);
  await driver.evaluate(async key =>
    (await import("/src/shared/yomichi-db.js")).deleteReadingSeries(key), crossSite[0].sourceSeriesKey);
  await reader.waitForTimeout(4200);
  assert.deepEqual(await history(), beforeWorker, "pending timer cannot restore deleted series");
  await reader.reload();
  await expectReading("Chapter 67");
  const saved = await history();
  assert.equal(saved.length, 4, "a new visit can save the series again");
  assert.equal(saved[0].readerUrl, "https://mangadex.org/chapter/pending");
  const linked = await driver.evaluate(async ([a, b]) => {
    const db = await import("/src/shared/yomichi-db.js");
    const plan = db.previewReadingLink(await db.readReadingSnapshot(), a, b);
    return (await db.linkReadingSources(plan)).work;
  }, [first.sourceSeriesKey, saved[0].sourceSeriesKey]);
  await driver.evaluate(() => chrome.storage.local.set({ "mt-cache-fixture": true,
    siteFeatures: { "mangafire.to": { translation: false, yomichi: false },
      "mangadex.org": { translation: false, yomichi: false } } }));
  await driver.goto(new URL("/src/popup/popup.html", driver.url()).href);
  await driver.bringToFront();
  await driver.click('[data-tab="settings"]');
  await driver.click(".settings-panel > button.secondary");
  await waitUntil(() => driver.evaluate(async () =>
    !(await chrome.storage.local.get("mt-cache-fixture"))["mt-cache-fixture"]), "translation cache still present");
  assert.deepEqual(await history(), saved, "disabling tracking and clearing translation cache");
  await context.close();
  driver = await openExtension();
  assert.deepEqual(await history(), saved, "persisted across browser and service worker restart");
  await driver.evaluate(() => chrome.storage.local.set({
    siteFeatures: { "mangafire.to": { translation: false, yomichi: true } },
  }));
  reader = context.pages()[0];
  await reader.route("**/*", serveReader);
  await reader.goto(url.replace("chapter-67", "chapter-70"));
  await reader.bringToFront();
  tabId = await activeId();
  await expectReading("Chapter 70");
  const resumed = await history();
  assert.deepEqual(resumed.slice(1), saved);
  assert.equal(resumed[0].sourceSeriesKey, first.sourceSeriesKey);
  const reopened = await readPopup(true);
  assert.equal(reopened.label, "Chapter 70 · Solo Leveling");
  assert.match(reopened.detail, /^mangadex\.org · Chapter 67 · .+/);
  const after = await driver.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const { works } = await db.readReadingSnapshot();
    await db.splitReadingSource(works[0], works[0].members[0]);
    return { works, split: await (await import("/tests/fixture/yomichi-history.js")).fullSnapshot() };
  });
  assert.deepEqual(after.works, [linked]);
  assert.deepEqual(after.split, { rows: resumed, works: [], dismissals: [[...linked.members].sort()] });
  console.log("PASS Yomichi links survive site switches, cache clearing and restart, split keeps all visits");
} finally {
  await context?.close();
  const actual = await realpath(profile);
  assert.equal(path.dirname(actual), temp);
  assert.match(path.basename(actual), /^koma-yomichi-test-/);
  await rm(actual, { recursive: true, force: true, maxRetries: 5 });
}
