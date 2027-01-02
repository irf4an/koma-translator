// Construct an actual v5 origin, close it, and exercise the v9 API in Chrome.
import assert from "node:assert/strict";
import { launchYomichiBrowser } from "./fixture/yomichi.mjs";

const context = await launchYomichiBrowser();
try {
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: process.cwd() });
  const page = context.pages()[0];
  const root = "chrome-extension://" + id;
  await page.goto(root + "/manifest.json");
  const state = await page.evaluate(async () => {
    const { readingRecord } = await import("/src/shared/yomichi-history.js");
    const { sourceSummary } = await import("/src/shared/yomichi-store.js");
    const { visitEnd } = await import("/src/shared/yomichi-matches.js");
    const row = (host, n) => readingRecord({ title: "Solo", chapterLabel: "Chapter " + n,
      readerUrl: "https://" + host + "/manga/solo/chapter-" + n }, Date.now() - 15000 + n);
    const a = row("manhuaplus.com", 67), b = row("rawkuma.com", 65);
    const keys = [a.sourceSeriesKey, b.sourceSeriesKey];
    const work = { workId: "joined", members: keys };
    const pair = { id: "pair", sources: keys, urls: [a.chapterKey, b.chapterKey], ends: [visitEnd(a), visitEnd(b)] };
    const request = indexedDB.open("koma-yomichi", 5);
    await new Promise((resolve, reject) => {
      request.onerror = () => reject(request.error);
      request.onupgradeneeded = () => {
        const db = request.result;
        const chapters = db.createObjectStore("chapters", { keyPath: "chapterKey" });
        chapters.createIndex("series", "sourceSeriesKey");
        chapters.createIndex("bySourceTime", ["sourceSeriesKey", "lastReadAt"]);
        chapters.createIndex("recent", "lastReadAt");
        db.createObjectStore("deletions");
        const positions = db.createObjectStore("positions", { keyPath: ["sourceSeriesKey", "chapterKey"] });
        positions.createIndex("series", "sourceSeriesKey");
        const works = db.createObjectStore("works", { keyPath: "workId" });
        works.createIndex("members", "members", { multiEntry: true, unique: true });
        const matches = db.createObjectStore("matches", { keyPath: "id" });
        for (const key of ["sources", "urls"]) matches.createIndex(key, key, { multiEntry: true });
        const dismissed = db.createObjectStore("dismissals", { keyPath: ["left", "right"] });
        for (const key of ["left", "right"]) dismissed.createIndex(key, key);
        const summaries = db.createObjectStore("summaries", { keyPath: "key" });
        summaries.createIndex("title", "title");
        works.put(work);
        matches.put(pair);
        for (const r of [a, b]) {
          chapters.put(r);
          summaries.put(sourceSummary(r, 1));
        }
        positions.put({ sourceSeriesKey: keys[0], chapterKey: a.chapterKey, revision: 1,
          kind: "page", page: 18, total: 32, adapter: "fire", version: 1, observedAt: Date.now() - 5000 });
      };
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
    return { a, b, work, pair };
  });
  await page.reload();
  const results = await page.evaluate(async ({ a, b, work }) => {
    const { readShelf, selectPrimary, rememberResult } = await import("/src/shared/yomichi-continue-db.js");
    const { readReadingSnapshot, saveReadingVisit, splitReadingSource } = await import("/src/shared/yomichi-db.js");
    const { buildReadingIdentity } = await import("/src/shared/yomichi-identity.js");
    const { withHistory, result } = await import("/src/shared/yomichi-store.js");
    const read = async () => {
      const snapshot = await readReadingSnapshot({ overview: true });
      return readShelf(buildReadingIdentity(snapshot.rows, snapshot).groups);
    };
    const [start] = await read();
    const empty = await withHistory(["continuations"], "readonly", async db =>
      [db.continuations.transaction.db.version, await result(db.continuations.count())]);
    const edits = await Promise.allSettled([selectPrimary(start, a), selectPrimary(start, b)]);
    const [updated] = await read();
    const token = { revision: updated.members[0].state.revision, position: 1 };
    const next = b.chapterKey.replace("65", "66");
    const hint = { from: a.chapterKey, sourceKey: b.sourceSeriesKey, workId: work.workId,
      anchor: b.chapterKey, checkedAt: Date.now() - 100, next: { url: next, label: "Chapter 66" } };
    const signal = new AbortController().signal;
    await rememberResult(a, token, hint, signal);
    await rememberResult(a, token, null, signal);
    const [cached] = await read();
    const lastReadAt = Date.now();
    await saveReadingVisit({ readerUrl: next, title: "Solo", chapterLabel: "Chapter 66" },
      { startedAt: lastReadAt - 6500, lastReadAt });
    const [followed] = await read();
    await splitReadingSource(work, a.sourceSeriesKey);
    const split = await read();
    return { start, empty, success: edits.filter(x => x.status === "fulfilled").length,
      cached: cached.members[0].state.hint?.next.url, next, followed: followed.members[1].state,
      split: split.map(g => g.members[0].state) };
  }, state);
  assert.deepEqual(results.empty, [9, 0]);
  assert.equal(results.success, 1);
  assert.equal(results.start.members[0].point.page, 18);
  assert.deepEqual(results.start.members.map(m => m.row), [state.a, state.b]);
  assert.deepEqual(results.start.members[0].matches, [state.pair]);
  assert.equal(results.cached, results.next);
  assert.equal(results.followed.primary, results.next);
  assert.equal(results.followed.selectedWork, state.work.workId);
  assert.equal(results.split.length, 2);
  assert.ok(results.split.every(s => !s.hint && !s.selectedWork));
  const counts = await page.evaluate(async ({ a }) => {
    const { shelfRows } = await import("/src/shared/yomichi-continue-db.js");
    const { withHistory } = await import("/src/shared/yomichi-store.js");
    const groups = Array.from({ length: 50 }, (_, i) => ({
      sources: [{ key: "series-" + i, latest: { ...a, sourceSeriesKey: "series-" + i } }],
    }));
    return withHistory(["watches", "positions", "continuations"], "readwrite", async db => {
      db.watches.put({ sourceKey: "series-3" });
      let reads = 0;
      const get = db.watches.get.bind(db.watches);
      db.watches.get = key => { reads++; return get(key); };
      const run = async keys => {
        reads = 0;
        const rows = await shelfRows(db, groups, false, keys);
        return [reads, rows.filter(row => row.members[0].watch).map(row => row.members[0].watch.sourceKey)];
      };
      return [await run(), await run(new Set(["series-3"]))];
    });
  }, state);
  assert.deepEqual(counts, [[50, ["series-3"]], [1, ["series-3"]]]);
  console.log("PASS shelf overview skips 49 unrelated watch reads");
  console.log("PASS Y7 v5 migration, simultaneous edits, exact linked continuation, stale result and split");
} finally { await context.close(); }
