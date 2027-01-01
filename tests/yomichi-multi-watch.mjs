import assert from "node:assert/strict";
import { withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ driver }) => {
  const migrated = await driver.evaluate(async () => {
    const { result, withHistory, compactWatch } = await import("/src/shared/yomichi-store.js");
    await result(indexedDB.deleteDatabase("koma-yomichi"));
    const open = indexedDB.open("koma-yomichi", 7);
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore("watches", { keyPath: "sourceKey" });
      store.createIndex("due", "nextCheckAt");
      store.createIndex("unseen", "unseen");
      store.add({ sourceKey: "old", paused: true, unseen: 1, automatic: false, destination: "old-next", nextLabel: "Chapter 8", mode: "list" });
    };
    (await result(open)).close();
    const check = await withHistory(["watches", "watchGroups"], "readonly", async db => {
      const w = await result(db.watches.get("old"));
      const group = await result(db.watchGroups.get(w.groupId));
      const { nextToRead } = compactWatch(w);
      return [db.watches.transaction.db.version, w.paused, w.unseen, w.automatic, w.destination, group.primary, nextToRead];
    });
    await result(indexedDB.deleteDatabase("koma-yomichi"));
    return check;
  });
  assert.deepEqual(migrated, [9, true, 1, false, null, "old", { label: "Chapter 8" }]);
  const result = await driver.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const { saveMatch } = await import("/src/shared/yomichi-matches.js");
    const { readShelf, selectPrimary } = await import("/src/shared/yomichi-continue-db.js");
    const { buildReadingIdentity } = await import("/src/shared/yomichi-identity.js");
    const { controlWatch, finishWatch } = await import("/src/shared/yomichi-watch-db.js");
    const { withHistory, result } = await import("/src/shared/yomichi-store.js");
    const snapshot = () => db.readReadingSnapshot({ overview: true });
    const item = async () => {
      const s = await snapshot();
      return (await readShelf(buildReadingIdentity(s.rows, s).groups))[0];
    };
    const urls = [
      n => "https://mangafire.to/read/dandadan.a3c/id/chapter-" + n + "?edition=official",
      n => "https://v8.kiryuu.to/manga/dandadan/chapter-" + n + ".845692?edition=official&lang=id",
    ];
    for (const url of urls) {
      const now = Date.now();
      await db.saveReadingVisit({ readerUrl: url(254), title: "Dandadan", chapterLabel: "Chapter 254" },
        { startedAt: now - 6500, lastReadAt: now });
    }
    const s = await snapshot();
    const rows = urls.map(url => s.rows.find(r => r.readerUrl.startsWith(new URL(url(254)).origin)));
    const keys = rows.map(r => r.sourceSeriesKey);
    const { work } = await db.linkReadingSources(db.previewReadingLink(s, ...keys));
    await saveMatch(work, ...rows);
    await selectPrimary(await item(), rows[0]);
    const access = { enabled: new Set(keys), enabledOrigins: new Set(rows.map(r => new URL(r.readerUrl).origin)) };
    await controlWatch(await item(), keys[0], "start", access);
    await controlWatch(await item(), keys[1], "add", access);
    const read = () => withHistory(["watches"], "readonly", d => result(d.watches.getAll()));
    async function check(i, last) {
      const group = (await item()).group;
      const ticket = (await read()).find(w => w.sourceKey === keys[i]);
      const scan = { sourceKey: keys[i], title: "Dandadan", origin: new URL(rows[i].readerUrl).origin,
        complete: true, order: "descending", generic: !!i, entries: [] };
      for (let n = last; n >= 254; n--) scan.entries.push({ label: "Chapter " + n,
        url: urls[i](n), language: "id", edition: "official" });
      await finishWatch(group, ticket, { status: "scanned", scan }, access);
    }
    await check(0, 256);
    await check(1, 256);
    const base = await read();
    const { chooseContinuation } = await import("/src/shared/yomichi-continue.js");
    await controlWatch(await item(), keys[0], "pause", access);
    const paused = await item();
    const choice = chooseContinuation(paused.members, work.workId, paused.matches, access.enabled, Date.now());
    if (!choice.fallback || choice.hint?.sourceKey !== keys[1] || choice.row.chapterKey !== rows[0].chapterKey)
      throw Error("Paused primary did not retain progress and offer the verified secondary");
    await controlWatch(await item(), keys[0], "resume", access);
    await Promise.all([check(1, 257), check(0, 257)]);
    const updated = await read();
    async function visit(n) {
      const now = Date.now();
      await db.saveReadingVisit({ readerUrl: urls[0](n), title: "Dandadan", chapterLabel: "Chapter " + n },
        { startedAt: now - 6500, lastReadAt: now });
      return (await read()).filter(w => w.unseen).length;
    }
    if (await visit(255) !== 1 || await visit(257) !== 0) throw Error("Incorrect release seen state");
    await db.splitReadingSource(work, keys[1]);
    const split = await read();
    if (new Set(split.map(w => w.groupId)).size !== 2 || !split.every(w => w.primarySource))
      throw Error("Split retained shared watch state");
    return [base.map(w => w.failure || w.latestVerified?.label), updated.map(w => w.nextToRead?.label),
      updated.filter(w => w.changeId).map(w => w.releaseLabel), updated.filter(w => w.unseen).length];
  });
  assert.deepEqual(result, [["Chapter 256","Chapter 256"], ["Chapter 255","Chapter 255"], ["Chapter 257"], 1]);
  console.log("PASS Y10 parallel sources, distinct next and release, unique unseen and notice");
});
