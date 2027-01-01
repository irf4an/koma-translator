import assert from "node:assert/strict";
import { withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ driver }) => {
  const checks = await driver.evaluate(async () => {
    const { result, withHistory } = await import("/src/shared/yomichi-store.js");
    const { readCover, saveCover, COVER_LIMIT, MAX_COVER_BYTES } = await import("/src/shared/yomichi-covers.js");
    const { readingRecord } = await import("/src/shared/yomichi-history.js");
    const { deleteReadingSeries, clearReadingHistory } = await import("/src/shared/yomichi-db.js");
    const url = "https://v8.kiryuu.to/manga/dandadan/";
    const stamp = Date.now();
    const row = readingRecord({ readerUrl: url + "chapter-253.845692", title: "Dandadan", chapterLabel: "Chapter 253" }, stamp);
    const key = row.sourceSeriesKey;
    await result(indexedDB.deleteDatabase("koma-yomichi"));
    const open = indexedDB.open("koma-yomichi", 8);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("summaries", { keyPath: "key" }).put({ key, latest: row });
    };
    (await result(open)).close();
    const out = {};
    out.migration = await withHistory(["summaries", "covers"], "readonly", async db =>
      db.covers.transaction.db.version === 9 && !await result(db.covers.count()) &&
      (await result(db.summaries.get(key))).latest.chapterKey === row.chapterKey);
    await result(indexedDB.deleteDatabase("koma-yomichi"));
    await withHistory(["summaries", "chapters"], "readwrite", db => {
      db.summaries.put({ key, latest: row, count: 1 });
      db.chapters.put(row);
    });
    const webp = size => new Blob([new Uint8Array(size)], { type: "image/webp" });
    out.wrongSeries = !await saveCover(key, stamp, webp(1), url.replace("dandadan", "another"));
    out.stale = !await saveCover(key, stamp - 1, webp(1));
    out.max = !await saveCover(key, stamp, webp(MAX_COVER_BYTES + 1));
    await withHistory(["covers"], "readwrite", db => {
      for (let i = 0; i < COVER_LIMIT; i++) db.covers.put({ sourceKey: "old" + i, automatic: i, blob: webp(1) });
    });
    out.eviction = await saveCover(key, stamp, webp(2), url) && !await readCover("old0") && !!await readCover("old1");
    out.manual = await saveCover(key, stamp, webp(3)) && !await saveCover(key, stamp, webp(4), url);
    const put = IDBObjectStore.prototype.put;
    try {
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === "covers") throw new DOMException("Test quota", "QuotaExceededError");
        return put.apply(this, args);
      };
      await saveCover(key, stamp, webp(5));
    } catch (e) { out.quota = e.name === "QuotaExceededError"; }
    finally { IDBObjectStore.prototype.put = put; }
    out.recovery = (await readCover(key)).size === 3 && await saveCover(key, stamp, webp(6));
    await deleteReadingSeries(key);
    out.deleted = !await readCover(key) && !await saveCover(key, stamp, webp(2), url);
    await clearReadingHistory();
    out.reset = await withHistory(["covers"], "readonly", async db => !await result(db.covers.count()));
    return out;
  });
  assert.equal(Object.keys(checks).length, 10);
  for (const [check, ok] of Object.entries(checks)) assert.equal(ok, true, check);
  console.log("PASS Y12.6 v8 upgrade, exact list, stale, size, eviction, manual, quota rollback, recovery, deletion, clear");
});
