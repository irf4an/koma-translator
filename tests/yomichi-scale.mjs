// Isolated Chrome profiles, packaged views and real IndexedDB. Only the active
// tab and the confirmed Y1 reply are synthetic. No website needs to be open.
import assert from "node:assert/strict";
import { withReaderFixture } from "./fixture/yomichi.mjs";

async function seed({ count, version }) {
  const db = await import("/src/shared/yomichi-db.js");
  const { readingRecord } = await import("/src/shared/yomichi-history.js");
  const { sourceSummary } = await import("/src/shared/yomichi-store.js");
  // Exercise batched backfill from v3 and direct upgrades from v4 and v5.
  const open = indexedDB.open("koma-yomichi", version);
  await new Promise((resolve, reject) => {
    open.onerror = () => reject(open.error);
    open.onsuccess = () => { open.result.close(); resolve(); };
    open.onupgradeneeded = () => {
      const database = open.result;
      if (version >= 5) {
        const positions = database.createObjectStore("positions", { keyPath: ["sourceSeriesKey", "chapterKey"] });
        positions.createIndex("series", "sourceSeriesKey");
      }
      const summaries = version >= 4 && database.createObjectStore("summaries", { keyPath: "key" });
      if (summaries) summaries.createIndex("title", "title");
      const store = database.createObjectStore("chapters", { keyPath: "chapterKey" });
      store.createIndex("series", "sourceSeriesKey");
      store.createIndex("recent", "lastReadAt");
      store.createIndex("bySourceTime", ["sourceSeriesKey", "lastReadAt"]);
      database.createObjectStore("deletions");
      const works = database.createObjectStore("works", { keyPath: "workId" });
      works.createIndex("members", "members", { multiEntry: true, unique: true });
      const pairs = database.createObjectStore("dismissals", { keyPath: ["left", "right"] });
      for (const name of ["left", "right"]) pairs.createIndex(name, name);
      const matches = database.createObjectStore("matches", { keyPath: "id" });
      for (const name of ["sources", "urls"]) matches.createIndex(name, name, { multiEntry: true });
      const now = Date.now();
      for (let i = 0; i < count; i++) {
        const host = i === 0 ? "mangafire.to" : "other.example";
        for (let n = 1; n <= 10; n++) {
          const row = readingRecord({
            readerUrl: "https://" + host + "/read/book-" + i + "/en/chapter-" + n,
            title: "Series " + (i === 1 ? 0 : i), chapterLabel: "Chapter " + n,
          }, now - i * 10000 - (10 - n) * 1000);
          store.add(row);
          if (summaries && n === 10) summaries.add(sourceSummary(row, n));
        }
      }
    };
  });
  const started = performance.now();
  const { rows, counts } = await db.readReadingSnapshot({ overview: true });
  const migrationAndReadMs = performance.now() - started;
  if (rows.length !== count || !rows.every(row => counts.get(row.sourceSeriesKey) === 10 &&
    row.chapterLabel === "Chapter 10")) throw Error("Incorrect migrated summary");
  await chrome.storage.local.set({ siteFeatures: { "mangafire.to": { translation: false, yomichi: true } } });
  return migrationAndReadMs;
}

// Same extension document and dataset for both queries. Exclude navigation,
// module startup and fixture creation. Alternate order across fresh profiles.
async function compareLookup(reverse) {
  const { lookupHint, popupHint } = await import("/src/popup/yomichi.js");
  const { result, withHistory } = await import("/src/shared/yomichi-store.js");
  const reading = { title: "Series 0", chapterLabel: "Chapter 10" };
  const url = "https://mangafire.to/read/book-0/en/chapter-10";
  // Y3.5 used one cursor per source after enumerating all distinct keys.
  const previous = async () => popupHint(await withHistory(["chapters", "works", "dismissals"], "readonly",
    async ({ chapters, works, dismissals }) => {
      const current = await result(chapters.get(url));
      const sourceKey = current.sourceSeriesKey;
      await result(works.index("members").get(sourceKey));
      const keys = [];
      await new Promise((resolve, reject) => {
        const request = chapters.index("series").openKeyCursor(null, "nextunique");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          if (!request.result) return resolve();
          keys.push(request.result.key);
          request.result.continue();
        };
      });
      const index = chapters.index("bySourceTime");
      const rows = await Promise.all(keys.map(async key => {
        const range = IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]);
        return (await result(index.openCursor(range, "prev"))).value;
      }));
      return { sourceKey, rows, works: await result(works.getAll()), dismissals: await result(dismissals.getAllKeys()) };
    }));
  const queries = { previousMs: previous, indexedMs: () => lookupHint(url, reading) };
  const order = Object.keys(queries);
  const times = {};
  let expected;
  for (const name of reverse ? order.reverse() : order) {
    const start = performance.now();
    const hint = await queries[name]();
    times[name] = performance.now() - start;
    if (!hint || (expected && expected !== JSON.stringify(hint))) throw Error("Popup hint changed");
    expected = JSON.stringify(hint);
  }
  return times;
}

function probe({ sources, popup, shelf }) {
  if (!popup && location.protocol === "chrome-extension:") localStorage.setItem("yomichi.historyView", shelf ? "continue" : "history");
  if (popup) {
    chrome.tabs.query = async () => [{ id: 123, url: "https://mangafire.to/read/book-0/en/chapter-10" }];
    chrome.tabs.sendMessage = async () => ({
      ok: true, yomichi: true, reading: { title: "Series 0", chapterLabel: "Chapter 10" },
    });
  }
  const stats = window.viewProbe = { rows: 0, keys: 0, summaries: 0, probes: 0, positionReads: 0, shelfReads: 0, watchReads: 0, transactions: 0 };
  const openTx = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (...args) {
    const tx = openTx.apply(this, args);
    if (this.name === "koma-yomichi") {
      stats.transactions++;
      stats.firstTxMs ??= performance.now();
      tx.addEventListener("complete", () => { stats.lastTxMs = performance.now(); });
    }
    return tx;
  };
  for (const proto of [IDBObjectStore.prototype, IDBIndex.prototype]) {
    for (const method of ["get", "getAll", "openCursor", "openKeyCursor", "getAllKeys", "getKey"]) {
      const original = proto[method];
      proto[method] = function (...args) {
        const request = original.apply(this, args);
        const store = this.objectStore || this;
        if (store.name === "watches") stats.watchReads++;
        else if (method === "getKey" && ["positions", "continuations"].includes(store.name)) stats.probes++;
        else if (store.name === "continuations") stats.shelfReads++;
        else if (store.name === "positions") stats.positionReads++;
        if (["chapters", "summaries"].includes(store.name) && store.transaction.db.name === "koma-yomichi") {
          const field = store.name === "summaries" ? "summaries" : method.includes("Key") ? "keys" : "rows";
          request.addEventListener("success", () => {
            const value = request.result;
            if (value != null) stats[field] += Array.isArray(value) ? value.length : 1;
          });
        }
        return request;
      };
    }
  }
  // First frame with the requested content, relative to navigation start.
  function check() {
    const target = popup ? document.querySelector(".reading-detail:not([hidden])")
      : document.querySelector(shelf ? ".continue-list" : ".history-list");
    if (!target || (!popup && target.childElementCount !== Math.min(sources, 50)) || !target.offsetHeight) {
      requestAnimationFrame(check);
      return;
    }
    stats.readyMs = performance.now();
    stats.domMs = performance.getEntriesByType("navigation")[0].domInteractive;
    stats.afterTxMs = stats.readyMs - (stats.lastTxMs ?? stats.firstTxMs);
    if (popup) stats.controlsMs = performance.getEntriesByName("koma-popup-controls-ready")[0].startTime;
  }
  requestAnimationFrame(check);
}

async function measure(context, root, sources, popup, shelf = false, legacy = false, positions = false) {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await page.addInitScript(probe, { sources, popup, shelf });
  await page.goto(root + (popup ? "/src/popup/popup.html" : "/src/reader/reader.html#history"));
  await page.waitForFunction(() => !!window.viewProbe.readyMs, null, { timeout: 30000 });
  const sample = await page.evaluate(() => window.viewProbe);
  assert.ok(sample.positionReads <= (popup ? 1 : Math.min(sources, 50)));
  await cdp.send("HeapProfiler.collectGarbage");
  sample.heapKiB = Math.round((await cdp.send("Runtime.getHeapUsage")).usedSize / 1024);
  assert.equal(sample.rows, popup ? 1 : 0, "unexpected chapter value count");
  assert.equal(sample.keys, 0, "unexpected chapter key count");
  assert.equal(sample.summaries, popup ? 3 : sources, "one active and two matching heads, or the full overview");
  if (popup) assert.ok(sample.controlsMs < sample.readyMs);
  else if (shelf) {
    const visible = Math.min(sources, 50);
    assert.equal(sample.transactions, legacy ? 2 : 1);
    assert.equal(sample.probes, legacy ? 0 : 2);
    assert.equal(sample.shelfReads, legacy ? visible : 0);
    assert.equal(sample.positionReads, legacy || positions ? visible : 0);
    assert.equal(sample.watchReads, 1, "an empty watchlist needs only one key probe");
    assert.equal(await page.locator(".continue-details > *").count(), 0, "collapsed cards stay lazy");
    await page.locator(".continue-title").first().click();
    assert.equal(await page.locator(".watch-controls").count(), 1);
    await page.locator(".continue-title").first().click();
    await page.locator(".continue-title").first().click();
    assert.equal(await page.locator(".watch-controls").count(), 1, "reopening reuses controls");
    assert.equal(await page.locator(".continue-card").count(), Math.min(sources, 50));
  } else {
    if (sources > 50) {
      await page.click(".history-sheet > .history-load-more");
      assert.equal(await page.locator(".history-item").count(), 100);
      await page.fill(".history-tools input", "Series " + (sources - 1));
      assert.equal(await page.locator(".history-item").count(), 1);
    }
    await page.locator(".history-series").first().click();
    await page.waitForSelector(".history-chapter-link");
    assert.equal(await page.locator(".history-chapter-link").count(), 10);
    assert.equal(await page.evaluate(() => window.viewProbe.rows), 10, "only selected source loaded");
  }
  await page.close();
  return sample;
}

function summarize(samples) {
  return Object.fromEntries(Object.keys(samples[0]).map(key => {
    const sorted = samples.map(item => +item[key].toFixed(2)).sort((a, b) => a - b);
    return [key, { min: sorted[0], median: sorted[1], max: sorted[2] }];
  }));
}

// Optional paired run against a saved unpacked extension, in fresh profiles.
const baseline = process.env.YOMICHI_BASELINE;
for (const sources of baseline ? [1000] : [10, 1000]) {
  const before = { popup: [], shelf: [], history: [], lookup: [] };
  const popup = [], history = [], lookup = [], shelf = [];
  for (let run = 0; run < 3; run++) {
    const variants = baseline ? [before, null] : [null];
    for (const prior of run % 2 ? variants.reverse() : variants) {
      const samples = prior || { popup, history, shelf, lookup };
      await withReaderFixture(async ({ context, root, driver }) => {
        const version = run + 3;
        const migrationAndReadMs = await driver.evaluate(seed, { count: sources, version });
        console.log(JSON.stringify({ sources, version, migrationAndReadMs, populatedPositions: run === 2 }));
        if (run === 2) await driver.evaluate(async () => {
          const { withHistory, result } = await import("/src/shared/yomichi-store.js");
          await withHistory(["chapters", "positions"], "readwrite", async ({ chapters, positions }) => {
            for (const { chapterKey, sourceSeriesKey } of await result(chapters.getAll())) {
              positions.add({ chapterKey, sourceSeriesKey, revision: 1, kind: "page", adapter: "fire",
                version: 1, page: 18, total: 32, observedAt: Date.now() });
            }
          });
        });
        samples.popup.push(await measure(context, root, sources, true));
        samples.history.push(await measure(context, root, sources, false));
        samples.shelf.push(await measure(context, root, sources, false, true, !!prior && process.env.YOMICHI_LEGACY_SHELF === "1", run === 2));
        samples.lookup.push(await driver.evaluate(compareLookup, run % 2));
      }, prior ? baseline : process.cwd());
    }
  }
  if (baseline) console.log(JSON.stringify({ before: true, sources, popup: summarize(before.popup),
    history: summarize(before.history), shelf: summarize(before.shelf), lookup: summarize(before.lookup) }));
  console.log(JSON.stringify({ sources, chapters: sources * 10, popup: summarize(popup),
    history: summarize(history), shelf: summarize(shelf), lookup: summarize(lookup) }));
}
