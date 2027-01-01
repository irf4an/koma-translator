// Exercise real extension-origin IndexedDB transactions in an isolated Chrome profile.
import assert from "node:assert/strict";
import { launchYomichiBrowser } from "./fixture/yomichi.mjs";

const context = await launchYomichiBrowser();
try {
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const page = context.pages()[0];
  await page.goto(`chrome-extension://${id}/manifest.json`);
  const results = await page.evaluate(async () => {
    const history = await import("/src/shared/yomichi-db.js");
    const offline = await import("/src/shared/chapter-db.js");
    const url = "https://mangafire.to/read/solo-leveling.abc/en/chapter-";
    const title = "Solo Leveling";
    const first = { readerUrl: url + "12", title, chapterLabel: "Chapter 12" };
    const later = { readerUrl: url + "68", title, chapterLabel: "Chapter 68" };
    const edition = { ...later, readerUrl: url + "68?edition=fan" };
    const other = { ...later, readerUrl: "https://mangadex.org/chapter/different" };
    await offline.saveChapterStart({ sourceUrl: first.readerUrl, title, mode: "original", pageCount: 3 });
    const before = await offline.listChapters();
    const time = Date.now() - 20000;
    const write = (chapter, offset) => history.saveReadingVisit(chapter, {
      startedAt: time + offset - 5100, lastReadAt: time + offset,
    });
    const duplicate = await Promise.all([write(first, 1), write(first, 1)]);
    await write(edition, 2);
    await write(other, 3);
    await write(later, 4);
    const [latest] = (await history.readReadingSnapshot()).rows;
    await Promise.all([write(first, 7), write(first, 6), write(first, 5)]);
    const old = await write({ ...first, title: "Stale" }, 1);
    const { rows: series, counts } = await history.readReadingSnapshot({ overview: true });
    const [source] = await history.readSourceChapters([{ key: latest.sourceSeriesKey,
      latest: series.find(r => r.sourceSeriesKey === latest.sourceSeriesKey), count: counts.get(latest.sourceSeriesKey) }]);
    const chapters = source.chapters;

    // A pending dwell can finish after deletion. Its original start time wins
    // over the completion time, even in a fresh database connection.
    await history.deleteReadingSeries(latest.sourceSeriesKey);
    const late = await history.saveReadingVisit(first, { startedAt: time, lastReadAt: Date.now() });
    const unrelated = await write(other, 8);
    const remaining = await history.listReadingHistory();
    await Promise.all([write(other, 9), history.clearReadingHistory()]);
    const cleared = await history.saveReadingVisit(other, { startedAt: time, lastReadAt: Date.now() });
    const empty = await history.listReadingHistory();
    const after = await offline.listChapters();
    return { duplicate, old, latest, series, chapters, newestTime: time + 7, late, unrelated,
      remaining, cleared, empty, before, after };
  });
  assert.deepEqual(results.duplicate.sort(), [false, true]);
  assert.equal(results.old, false);
  assert.equal(results.latest.chapterLabel, "Chapter 68");
  assert.equal(results.series.length, 2);
  assert.equal(results.series[0].title, "Solo Leveling");
  assert.equal(results.series[0].chapterLabel, "Chapter 12");
  assert.equal(results.series[0].lastReadAt, results.newestTime);
  assert.deepEqual(results.chapters.map(row => row.chapterLabel), ["Chapter 12", "Chapter 68", "Chapter 68"]);
  assert.notEqual(results.chapters[1].readerUrl, results.chapters[2].readerUrl);
  assert.equal(results.late, false);
  assert.equal(results.unrelated, true);
  assert.deepEqual(results.remaining.map(row => row.readerUrl), ["https://mangadex.org/chapter/different"]);
  assert.equal(results.cleared, false);
  assert.deepEqual(results.empty, []);
  assert.equal(results.before.length, 1);
  assert.deepEqual(results.after, results.before);
  console.log("PASS Yomichi IndexedDB concurrency, editions, rereading, deletion and offline isolation");
} finally {
  await context.close();
}

// A separate disposable profile exercises the actual version-1 schema. Keep
// the legacy connection open until the history page shows its recovery path.
const upgradeContext = await launchYomichiBrowser();
try {
  const session = await upgradeContext.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const root = "chrome-extension://" + id;
  const page = upgradeContext.pages()[0];
  const other = await upgradeContext.newPage();
  for (const tab of [page, other]) {
    await tab.goto(root + "/manifest.json");
    await tab.evaluate(async () => { globalThis.ydb = await import("/src/shared/yomichi-db.js"); });
  }
  const seed = await page.evaluate(async () => {
    const { readingRecord } = await import("/src/shared/yomichi-history.js");
    const offline = await import("/src/shared/chapter-db.js");
    const base = "https://mangafire.to/read/solo-leveling.a3c/en/chapter-";
    const now = Date.now() - 15000;
    const record = (readerUrl, number, offset) => readingRecord({
      readerUrl, title: "Solo Leveling", chapterLabel: "Chapter " + number,
    }, now + offset);
    const rows = [
      record(base + "67?edition=fan", 67, 1), record(base + "67", 67, 2),
      record(base + "12", 12, 8), record("https://mangadex.org/chapter/67", 67, 3),
      record("https://c.test/chapter/67", 67, 4), record("https://d.test/chapter/67", 67, 5),
      record("https://e.test/chapter/67", 67, 6), record("https://e.test/chapter/68", 68, 6),
    ];
    const marker = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rows[0].sourceSeriesKey));
    const open = indexedDB.open("koma-yomichi", 1);
    open.onupgradeneeded = () => {
      const chapters = open.result.createObjectStore("chapters", { keyPath: "chapterKey" });
      chapters.createIndex("series", "sourceSeriesKey");
      chapters.createIndex("recent", "lastReadAt");
      for (const row of rows) chapters.put(row);
      const deletions = open.result.createObjectStore("deletions");
      deletions.put(now - 9000, "all");
      deletions.put(now - 7000, marker);
    };
    globalThis.legacy = await new Promise((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await chrome.storage.sync.set({ systemLanguage: "id" });
    await offline.saveChapterStart({ sourceUrl: base + "67", title: "Solo Leveling", mode: "original", pageCount: 2 });
    return { rows, now, offline: await offline.listChapters() };
  });
  const [A, B, C, D, E] = [...new Set(seed.rows.map(row => row.sourceSeriesKey))];
  const historyTab = await upgradeContext.newPage();
  await historyTab.goto(root + "/src/reader/reader.html#history");
  const retry = historyTab.locator(".history-message button");
  await retry.waitFor();
  assert.match(await historyTab.locator(".history-message [role=alert]").innerText(), /tab Koma versi lama/);
  await page.evaluate(() => legacy.close());
  const schema = await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("koma-yomichi");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(["works", "deletions", "chapters", "dismissals"]);
      const index = tx.objectStore("works").index("members");
      const cutoffs = tx.objectStore("deletions").getAll();
      tx.oncomplete = () => resolve([db.version, index.unique, index.multiEntry, cutoffs.result.sort()]);
      db.close();
    };
  }));
  assert.deepEqual(schema, [9, true, true, [seed.now - 9000, seed.now - 7000]]);
  await retry.click();
  await historyTab.click(".show-history");
  await historyTab.waitForSelector(".history-item");
  assert.equal(await historyTab.locator(".history-item").count(), 5);
  await historyTab.close();

  const snapshot = () => page.evaluate(async () => (await import("/tests/fixture/yomichi-history.js")).fullSnapshot());
  const verifySummaries = async () => {
    const { rows } = await snapshot();
    const expected = new Map();
    for (const row of rows) {
      const key = row.sourceSeriesKey;
      if (!expected.has(key)) expected.set(key, { latest: row, count: 0 });
      expected.get(key).count++;
    }
    const actual = await page.evaluate(async () => {
      const { rows, counts } = await ydb.readReadingSnapshot({ overview: true });
      return rows.map(latest => ({ latest, count: counts.get(latest.sourceSeriesKey) }));
    });
    assert.deepEqual(actual, [...expected.values()]);
  };
  await verifySummaries();
  const preview = (from, to) => page.evaluate(async ([a, b]) =>
    ydb.previewReadingLink(await ydb.readReadingSnapshot(), a, b), [from, to]);
  const link = (plan, overrideDismissals = false, tab = page) => tab.evaluate(async args => {
    const { work, undo } = await ydb.linkReadingSources(args.plan, { overrideDismissals: args.overrideDismissals });
    if (undo) globalThis.undoLink = undo;
    return { work, changed: !!undo };
  }, { plan, overrideDismissals });
  const dismiss = plan => page.evaluate(plan => ydb.dismissReadingLink(plan), plan);
  const split = (work, key) => page.evaluate(({ work, key }) => ydb.splitReadingSource(work, key), { work, key });
  const migrated = await snapshot();
  assert.deepEqual(migrated.rows, [...seed.rows].sort((a, b) =>
    b.lastReadAt - a.lastReadAt || (a.chapterKey > b.chapterKey ? -1 : 1)));
  assert.deepEqual(migrated.works, []);
  assert.deepEqual(migrated.dismissals, []);
  const heads = await page.evaluate(async () => {
    const getAll = IDBIndex.prototype.getAll;
    IDBIndex.prototype.getAll = () => { throw Error("must not load all chapter values"); };
    try { return (await ydb.readReadingSnapshot()).rows; }
    finally { IDBIndex.prototype.getAll = getAll; }
  });
  assert.deepEqual(heads, [2, 7, 5, 4, 3].map(i => seed.rows[i]));
  const popup = (url, reading) => page.evaluate(([url, reading]) => ydb.readPopupReading(url, reading), [url, reading]);
  const fan = seed.rows[0];
  assert.deepEqual(await popup(fan.readerUrl + "&page=3", fan), {
    sourceKey: A, rows: heads, works: [], dismissals: [],
  }, "the active edition may be older than the latest on this source");
  assert.equal(await popup(fan.readerUrl.replace("fan", "other"), fan), null);
  assert.equal(await popup(fan.readerUrl, { ...fan, chapterLabel: "Chapter 12" }), null);
  assert.equal(await popup(fan.readerUrl, { ...fan, title: "Other series" }), null);
  assert.equal(await popup(fan.readerUrl, { ...fan, saveFailed: true }), null);
  assert.equal(await page.evaluate(({ rows, now }) => ydb.saveReadingVisit(rows[0],
    { startedAt: now - 8000, lastReadAt: now + 50 }), seed), false, "old deletion marker still enforced");
  console.log("PASS blocked Y1 upgrade, retry, original records, cutoffs and indexed source summaries");

  // Both tabs reviewed A as a singleton. Only one may expand the scope.
  const plans = [await preview(A, B), await preview(A, C)];
  const attempts = await Promise.allSettled([link(plans[0]), link(plans[1], false, other)]);
  const winner = attempts.findIndex(item => item.status === "fulfilled");
  assert.ok(winner >= 0);
  assert.match(String(attempts[1 - winner].reason), /Reading history changed/);
  const original = attempts[winner].value.work;
  assert.deepEqual((await snapshot()).works, [original]);
  assert.deepEqual(await link(plans[winner]), { work: original, changed: false });
  await (winner ? other : page).evaluate(() => undoLink());
  assert.deepEqual(await snapshot(), migrated);
  console.log("PASS competing links in two tabs, idempotent replay and undo");

  const ab = (await link(await preview(A, B))).work;
  const cd = (await link(await preview(C, D))).work;
  assert.deepEqual(await popup(fan.readerUrl, fan), {
    sourceKey: A, rows: [seed.rows[2], seed.rows[3]], works: [ab], dismissals: [],
  }, "linked popup queries only this work");
  const stale = await preview(A, C);
  assert.deepEqual(stale.right, cd);
  await dismiss(await preview(D, B));
  await dismiss(await preview(B, D));
  await dismiss(await preview(A, E));
  const merge = await preview(B, D);
  assert.deepEqual(merge.conflicts, [[B, D].sort()]);
  await assert.rejects(link(stale, true), /Reading history changed/);
  await assert.rejects(link(merge), /Confirm dismissed sources/);
  const before = await snapshot();
  assert.equal(before.dismissals.length, 2);
  // Fail after earlier deletes are enqueued. The transaction must roll back
  // both work rows and the conflict, even when IndexedDB itself aborts.
  await assert.rejects(page.evaluate(async plan => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value) {
      const request = add.call(this, value);
      request.addEventListener("success", () => this.transaction.abort());
      return request;
    };
    try { await ydb.linkReadingSources(plan, { overrideDismissals: true }); }
    finally { IDBObjectStore.prototype.add = add; }
  }, merge), /transaction aborted/);
  assert.deepEqual(await snapshot(), before);
  const combined = (await link(merge, true)).work;
  assert.deepEqual(combined.members, [A, B, C, D]);
  assert.deepEqual((await snapshot()).dismissals, [[A, E].sort()]);
  await assert.rejects(page.evaluate(work => ydb.deleteReadingWork(work), ab), /Reading history changed/);
  const newChapter = { ...seed.rows[0], readerUrl: seed.rows[1].readerUrl.replace("67", "68"), chapterLabel: "Chapter 68" };
  const save = row => page.evaluate(row => {
    const now = Date.now();
    return ydb.saveReadingVisit(row, { startedAt: now - 5500, lastReadAt: now });
  }, row);
  assert.ok(await save(newChapter));
  const reviewedRows = before.rows.filter(row => combined.members.includes(row.sourceSeriesKey));
  await assert.rejects(page.evaluate(([work, rows]) => ydb.deleteReadingWork(work, rows),
    [combined, reviewedRows]), /Reading history changed/);
  await assert.rejects(page.evaluate(rows => ydb.clearReadingHistory(rows), before.rows), /Reading history changed/);
  await assert.rejects(page.evaluate(([key, rows, membership]) => ydb.deleteReadingSeries(key, rows, membership),
    [A, before.rows.filter(row => row.sourceSeriesKey === A), combined]), /Reading history changed/);
  await page.evaluate(() => undoLink());
  const restored = await snapshot();
  assert.deepEqual(restored.works, before.works);
  assert.deepEqual(restored.dismissals, before.dismissals);
  assert.deepEqual(restored.rows.slice(1), before.rows);
  assert.equal(restored.rows[0].readerUrl, newChapter.readerUrl);
  console.log("PASS conflicts, rollback and undo across two groups without losing subsequent reads");

  const again = (await link(merge, true)).work;
  await split(again, A);
  const separated = await snapshot();
  assert.deepEqual(separated.rows, restored.rows);
  assert.deepEqual(separated.works[0].members, [B, C, D]);
  for (const key of [B, C, D, E]) {
    assert.ok(separated.dismissals.some(pair => pair.includes(A) && pair.includes(key)));
  }
  await assert.rejects(page.evaluate(() => undoLink()), /Reading history changed/);
  await assert.rejects(page.evaluate(work => ydb.deleteReadingWork(work), again), /Reading history changed/);
  await page.evaluate(key => ydb.deleteReadingSeries(key), B);
  const afterDelete = await snapshot();
  assert.deepEqual(afterDelete.works[0].members, [C, D]);
  assert.ok(!afterDelete.dismissals.some(pair => pair.includes(B)));
  assert.deepEqual(afterDelete.rows, restored.rows.filter(row => row.sourceSeriesKey !== B));
  await page.evaluate(work => ydb.deleteReadingWork(work), afterDelete.works[0]);
  const remaining = await snapshot();
  await verifySummaries();
  assert.deepEqual(remaining.works, []);
  assert.deepEqual(remaining.dismissals, [[A, E].sort()]);
  assert.deepEqual(remaining.rows, restored.rows.filter(row => [A, E].includes(row.sourceSeriesKey)));
  for (const row of seed.rows.slice(3, 6)) {
    assert.equal(await page.evaluate(row => {
      const now = Date.now();
      return ydb.saveReadingVisit(row, { startedAt: now - 5500, lastReadAt: now });
    }, row), false, "pending timers cannot restore any deleted member");
  }
  console.log("PASS split, source deletion, group deletion, cleanup and pending timers");

  // The last source key for a title-based site can move on a title correction.
  const ae = (await link(await preview(A, E), true)).work;
  const changed = seed.rows.slice(6).map(row => ({ ...row, title: "Corrected title" }));
  assert.ok(await save(changed[0]));
  await verifySummaries();
  assert.deepEqual((await snapshot()).works, [ae], "old source still has one chapter");
  const corrected = (await snapshot()).rows.find(row => row.title === "Corrected title").sourceSeriesKey;
  await dismiss(await preview(E, corrected));
  assert.ok(await save(changed[1]));
  const moved = await snapshot();
  await verifySummaries();
  assert.deepEqual(moved.works, []);
  assert.deepEqual(moved.dismissals, []);
  assert.equal(moved.rows.filter(row => row.sourceSeriesKey === corrected).length, 2);
  await link(await preview(A, corrected));
  const fresh = { title: "Another series", readerUrl: "https://fresh.test/chapter/1", chapterLabel: "Chapter 1" };
  assert.ok(await save(fresh));
  const freshKey = (await snapshot()).rows.find(row => row.readerUrl === fresh.readerUrl).sourceSeriesKey;
  await dismiss(await preview(A, freshKey));
  assert.equal((await snapshot()).dismissals.length, 1);
  await page.evaluate(() => ydb.clearReadingHistory());
  await verifySummaries();
  assert.deepEqual(await snapshot(), { rows: [], works: [], dismissals: [] });
  assert.deepEqual(await page.evaluate(async () => (await import("/src/shared/chapter-db.js")).listChapters()), seed.offline);
  console.log("PASS metadata corrections, orphan cleanup, full clear and offline isolation");
} finally {
  await upgradeContext.close();
}
