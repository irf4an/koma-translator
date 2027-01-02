import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { launchYomichiBrowser } from "./fixture/yomichi.mjs";

const temp = await realpath(tmpdir());
const profile = await mkdtemp(path.join(temp, "koma-yomichi-matches-"));
let context, driver, root;
async function start() {
  context = await launchYomichiBrowser(profile);
  context.setDefaultTimeout(6000);
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  root = "chrome-extension://" + id;
  driver = await context.newPage();
  await driver.goto(root + "/manifest.json");
}
const snapshot = () => driver.evaluate(async () =>
  (await import("/tests/fixture/yomichi-history.js")).fullSnapshot({ includeMatches: true }));
const expand = async () => {
  await driver.goto(root + "/src/reader/reader.html#history");
  await driver.click(".show-history");
  await driver.locator(".history-series").first().click();
};
try {
  await start();
  await driver.evaluate(async () => {
    await chrome.storage.sync.set({ systemLanguage: "id" });
    await chrome.storage.local.set({ siteFeatures: { "mangafire.to": { translation: false, yomichi: true } } });
    const { readingRecord } = await import("/src/shared/yomichi-history.js");
    const rows = [];
    let time = Date.now() - 9000;
    for (const [base, n] of [["mangafire.to/read/solo.a3c", 65], ["a.example/read/solo", 67],
      ["a.example/read/solo", 68]]) {
      const lastReadAt = ++time;
      rows.push(readingRecord({ title: "Solo", chapterLabel: "Chapter " + n,
        readerUrl: "https://" + base + "/en/chapter-" + n }, lastReadAt));
    }
    // Seed a linked Y2 profile before any Y3 module opens the database.
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("koma-yomichi", 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        const visits = db.createObjectStore("chapters", { keyPath: "chapterKey" });
        visits.createIndex("series", "sourceSeriesKey");
        visits.createIndex("recent", "lastReadAt");
        visits.createIndex("bySourceTime", ["sourceSeriesKey", "lastReadAt"]);
        rows.forEach(row => visits.add(row));
        db.createObjectStore("deletions");
        const works = db.createObjectStore("works", { keyPath: "workId" });
        works.createIndex("members", "members", { multiEntry: true, unique: true });
        works.add({ workId: "fixture", members: [rows[1].sourceSeriesKey, rows[0].sourceSeriesKey] });
        const dismissals = db.createObjectStore("dismissals", { keyPath: ["left", "right"] });
        dismissals.createIndex("left", "left");
        dismissals.createIndex("right", "right");
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => { globalThis.legacy = request.result; resolve(); };
    });
  });
  // A blocked upgrade must abandon the write, even after the old connection closes.
  const blocked = await driver.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    try {
      await db.clearReadingHistory();
    } catch (error) {
      return error.name;
    } finally {
      globalThis.legacy.close();
    }
  });
  assert.equal(blocked, "YomichiUpgradeBlocked");
  await driver.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("koma-yomichi");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => { request.result.close(); resolve(); };
  }));
  const before = await snapshot();
  assert.equal(before.rows.length, 3);
  assert.equal(before.works[0].workId, "fixture");
  const storedPosition = () => driver.evaluate(async row =>
    (await import("/src/shared/yomichi-position-db.js")).positionState(row.readerUrl), before.rows[2]);
  const saves = await driver.evaluate(async row => {
    const { changePosition } = await import("/src/shared/yomichi-position-db.js");
    return Promise.all([18, 19].map(page => changePosition(row, 0, {
      chapterKey: row.chapterKey, sourceSeriesKey: row.sourceSeriesKey, kind: "page", adapter: "fire",
      version: 1, page, total: 32, observedAt: Date.now(),
    })));
  }, before.rows[2]);
  assert.equal(saves.filter(Boolean).length, 1);
  const positionBefore = await storedPosition();
  assert.equal(positionBefore.revision, 1);
  assert.deepEqual(before.matches, []);
  await expand();
  await driver.click(".history-match");
  const selects = driver.locator(".history-resume select");
  await selects.first().selectOption("1");
  await selects.last().selectOption({ index: 1 });
  await driver.click(".history-resume .history-accept");
  await driver.waitForSelector("dialog[open]", { state: "hidden" });
  const saved = await snapshot();
  assert.deepEqual(saved.rows, before.rows);
  assert.equal(saved.matches.length, 1);
  await context.close();
  await start();
  assert.deepEqual(await snapshot(), saved);
  assert.deepEqual(await storedPosition(), positionBefore, "position survives browser restart");
  const tab = context.pages()[0];
  const url = "https://mangafire.to/title/a3c-solo";
  await tab.route(url, route => route.fulfill({ contentType: "text/html", body:
    '<title>Solo</title><h1>Solo</h1><div class="chapter-list">' +
    [66, 65, 64].map(n => '<a href="/read/solo.a3c/en/chapter-' + n + '">Chapter ' + n + '</a>').join("") + '</div>' }));
  await tab.goto(url);
  await driver.bringToFront();
  await expand();
  const resume = async () => {
    await driver.locator(".history-chapters li").filter({ hasText: "Chapter 67" }).locator(".history-next").click();
    await driver.click(".resume-option");
  };
  await resume();
  await driver.getByText("Lanjut Chapter 66").waitFor();
  assert.equal(driver.url(), root + "/src/reader/reader.html#history");
  if (process.env.YOMICHI_SHOTS) await driver.locator("dialog[open]").screenshot({
    path: process.env.YOMICHI_SHOTS + "/match.png" });
  await driver.keyboard.press("Escape");
  await driver.click(".history-match");
  await driver.getByText("Lupakan padanan").click();
  await driver.waitForSelector("dialog[open]", { state: "hidden" });
  assert.deepEqual(await snapshot(), before);
  await resume();
  await driver.locator(".history-resume select").selectOption({ label: "Chapter 64 · EN" });
  await driver.click(".resume-action.primary");
  await driver.getByText("Simpan padanan").click();
  await driver.getByText("Lanjut Chapter 65").waitFor();
  await driver.keyboard.press("Escape");
  await driver.waitForSelector("dialog[open]", { state: "hidden" });
  const scanned = await snapshot();
  assert.equal(scanned.matches[0].ends[1].label, "Chapter 64");
  assert.deepEqual(scanned.rows, before.rows);
  const aborted = await driver.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const { works: [work] } = await db.readReadingSnapshot();
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "dismissals") throw Error("forced rollback");
      return original.apply(this, args);
    };
    try {
      await db.splitReadingSource(work, work.members[0]);
    } catch (error) {
      return error.message;
    } finally {
      IDBObjectStore.prototype.put = original;
    }
  });
  assert.equal(aborted, "forced rollback");
  assert.deepEqual(await snapshot(), scanned);
  const merged = await driver.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const { saveMatch, savedPosition } = await import("/src/shared/yomichi-matches.js");
    const { fullSnapshot } = await import("/tests/fixture/yomichi-history.js");
    const read = () => fullSnapshot({ includeMatches: true });
    const lastReadAt = Date.now();
    await db.saveReadingVisit({ title: "Solo", chapterLabel: "Chapter 10",
      readerUrl: "https://third.example/read/solo/en/chapter-10" }, { lastReadAt, startedAt: lastReadAt - 6000 });
    const data = await read();
    const [third, , a, b] = data.rows;
    const { work, undo } = await db.linkReadingSources(db.previewReadingLink(data, third.sourceSeriesKey, b.sourceSeriesKey));
    const item = { url: b.chapterKey.replace("65", "64"), language: "en", label: "Chapter 64" };
    const list = { sourceKey: b.sourceSeriesKey, origin: "https://mangafire.to", entries: [item] };
    await saveMatch(work, third, item, list);
    const linked = await read();
    const indirect = savedPosition(linked, a, { sourceKey: third.sourceSeriesKey, origin: "https://third.example",
      entries: [{ url: third.chapterKey, language: "en", label: third.chapterLabel }] });
    const wrongEdition = savedPosition(linked, a, { ...list, entries: [{ ...item, edition: "fan" }] });
    await undo();
    await db.deleteReadingSeries(third.sourceSeriesKey);
    return [linked.matches.length, !!indirect, !!wrongEdition];
  });
  assert.deepEqual(merged, [2, false, false]);
  assert.deepEqual(await snapshot(), scanned, "undo preserves internal matches and removes only crossing pairs");
  await driver.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const { works: [work] } = await db.readReadingSnapshot();
    await db.splitReadingSource(work, work.members[0]);
  });
  const split = await snapshot();
  assert.deepEqual(split.matches, []);
  assert.deepEqual(split.rows, before.rows);
  assert.deepEqual(await storedPosition(), positionBefore, "split leaves the original source position intact");
  await driver.evaluate(async key =>
    (await import("/src/shared/yomichi-db.js")).deleteReadingSeries(key), before.rows[2].sourceSeriesKey);
  assert.equal(await driver.evaluate(async row =>
    !!(await (await import("/src/shared/yomichi-position-db.js")).readPositions([row]))[0], before.rows[2]), false);
  console.log("PASS chapter matches survive restart, resolve older visits, forget, save unread and split");
} finally {
  await context?.close();
  const actual = await realpath(profile);
  assert.equal(path.dirname(actual), temp);
  assert.match(path.basename(actual), /^koma-yomichi-matches-/);
  await rm(actual, { recursive: true, force: true, maxRetries: 5 });
}
