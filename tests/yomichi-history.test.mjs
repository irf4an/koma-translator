import assert from "node:assert/strict";
import { readingRecord, readingUrl, isCurrentVisit } from "../src/shared/yomichi-history.js";
import { canUpdateReading } from "../src/shared/yomichi-db.js";
import { recordReading } from "../src/background/yomichi.js";
import { MESSAGE, YOMICHI_SAVE_FAILURE } from "../src/shared/consts.js";

const url = "https://mangafire.to/read/solo-leveling.a3c/en/chapter-67";
const now = Date.now();
const visit = { startedAt: now - 5100, lastReadAt: now };
const chapter = { title: "Solo Leveling", chapterLabel: "Chapter 67", readerUrl: url };
const make = (readerUrl, title = chapter.title) => readingRecord({ ...chapter, readerUrl, title }, now);
const row = make(url);
assert.deepEqual(readingRecord({ ...chapter, apiKey: "unused", dialogue: "unused", image: "unused" }, now), {
  sourceSeriesKey: row.sourceSeriesKey, chapterKey: url, readerUrl: url,
  title: "Solo Leveling", chapterLabel: "Chapter 67", lastReadAt: now,
});
assert.deepEqual(make(url + "?utm_medium=social&fbclid=tracking&page=5#page-5"), row);
assert.deepEqual(make(url + "?edition=a&lang=en"), make(url + "?lang=en&edition=a"));
for (const readerUrl of [url + "?edition=2", url + "?lang=id", url.replace("/en/", "/es/"),
  url + "?group_id=198", url + "?version=2", "https://mangafire.to/title/a3c-solo-leveling/chapter/variant"]) {
  const edition = make(readerUrl, "Renamed Series");
  assert.equal(edition.sourceSeriesKey, row.sourceSeriesKey);
  assert.notEqual(edition.chapterKey, row.chapterKey);
}
assert.notEqual(make(url.replace(".a3c/", ".xyz/")).sourceSeriesKey, row.sourceSeriesKey);
assert.notEqual(make("https://mangafire.to/title/solo-leveling/chapter/v1").sourceSeriesKey,
  make("https://mangafire.to/title/solo-farming/chapter/v2").sourceSeriesKey);
assert.notEqual(make("https://reader.test/read?series=1&chapter=3").sourceSeriesKey,
  make("https://reader.test/read?series=2&chapter=3").sourceSeriesKey);
assert.notEqual(make(url.replace("mangafire.to", "other.test")).sourceSeriesKey, row.sourceSeriesKey);
assert.equal(make("https://mangadex.org/chapter/a/1").chapterKey, make("https://mangadex.org/chapter/a/12").chapterKey);
assert.equal(make("https://mangadex.org/chapter/a", "  SOLO   LEVELING ").sourceSeriesKey,
  make("https://mangadex.org/chapter/b").sourceSeriesKey);
assert.notEqual(make("https://www.webtoons.com/en/action/first/viewer?title_no=11&episode_no=2").sourceSeriesKey,
  make("https://www.webtoons.com/en/action/first/viewer?title_no=22&episode_no=2").sourceSeriesKey);
assert.equal(make("https://example.test/chapter/abc", "Untitled"), null);
for (const bad of [
  "file:///chapter/1", "javascript:alert(1)", "https://user:pass@example.test/chapter/1",
  "https://example.test/catalog", "https://example.test/token/secret/read/123", "https://example.test/%zz",
  "https://example.test/viewer?page=2",
  url + "?token=secret", url + "?session_id=secret", url + "?signature=secret", url + "?private=unknown",
  url + "?id=https%3A%2F%2Fexample.test", url + "#/reader/other", url + "#access_token=secret",
]) assert.equal(readingUrl(bad), null, bad);
assert.equal(make(url, "x".repeat(301)), null);
assert.equal(make(url, "https://example.test"), null);

assert.ok(canUpdateReading(visit, undefined, undefined, undefined, now));
assert.ok(canUpdateReading(visit, { lastReadAt: now - 1 }, now - 6000, undefined, now));
assert.ok(!canUpdateReading(visit, row, undefined, undefined, now));
assert.ok(!canUpdateReading(visit, { lastReadAt: now + 1 }, undefined, undefined, now));
assert.ok(!canUpdateReading(visit, undefined, visit.startedAt, undefined, now));
assert.ok(!canUpdateReading(visit, undefined, undefined, now - 1000, now));
// Both a per-series deletion and a full clear can race the same pending visit.
// Only a new dwell that starts strictly after the later cutoff may restore it.
for (const [cleared, deleted] of [[0, 1], [1, 0]]) {
  const after = { startedAt: visit.startedAt + 2, lastReadAt: now };
  const at = { ...after, startedAt: after.startedAt - 1 };
  const allowed = event => canUpdateReading(event, undefined,
    visit.startedAt + cleared, visit.startedAt + deleted, now);
  assert.equal(allowed(at), false);
  assert.equal(allowed(after), true);
}
for (const invalid of [null, {}, { ...visit, startedAt: now - 1000 },
  { ...visit, lastReadAt: now + 1 }, { ...visit, startedAt: now - 61000 }]) {
  assert.ok(!isCurrentVisit(invalid, now));
}

const tab = { id: 1, windowId: 10, active: true, url };
const sender = { tab, frameId: 0, documentId: "doc-1", documentLifecycle: "active", origin: new URL(url).origin };
let response = chapter;
let active = tab;
let enabled = true;
let focused = true;
let granted = true;
let requests = 0;
const session = {};
globalThis.chrome = {
  permissions: { contains: async () => granted },
  tabs: {
    get: async () => active,
    sendMessage: async (id, message, target) => {
      requests++;
      assert.equal(id, tab.id);
      assert.deepEqual(target, { documentId: sender.documentId });
      assert.deepEqual(message, { target: "content", type: MESSAGE.YOMICHI_CONFIRM_READING, payload: visit });
      return response;
    },
  },
  storage: {
    session: { set: async values => Object.assign(session, values) },
    sync: { get: async () => ({}) },
    local: { get: async () => ({ siteFeatures: { "mangafire.to": { yomichi: enabled } } }) },
  },
  windows: { get: async () => ({ focused }) },
};
const manager = { isWorkerTab: async () => false };
for (const patch of [{ frameId: 1 }, { origin: "https://other.test" }, { documentId: "" },
  { documentLifecycle: "prerender" }, { tab: { ...tab, active: false } }, { tab: { ...tab, incognito: true } }]) {
  assert.equal(await recordReading(visit, { ...sender, ...patch }, manager), false);
}
assert.equal(await recordReading(visit, sender, { isWorkerTab: async () => true }), false);
granted = false;
assert.equal(await recordReading(visit, sender, manager), false);
granted = true;
enabled = false;
assert.equal(await recordReading(visit, sender, manager), false);
enabled = true;
assert.equal(requests, 0);
for (const patch of [{ active: false }, { windowId: 20 }, { url: url + "?edition=2" }, { pendingUrl: url }]) {
  active = { ...tab, ...patch };
  assert.equal(await recordReading(visit, sender, manager), false);
}
active = tab;
focused = false;
assert.equal(await recordReading(visit, sender, manager), false);
focused = true;
response = null;
assert.equal(await recordReading(visit, sender, manager), false);
response = { ...chapter, readerUrl: url + "?lang=es" };
assert.equal(await recordReading(visit, sender, manager), false);
response = chapter;
// Failure returns a fixed status without raw errors.
globalThis.indexedDB = { open() { throw Error("sensitive details"); } };
assert.equal(await recordReading(visit, sender, manager), "failed");
assert.deepEqual(session, { [YOMICHI_SAVE_FAILURE]: true }, "no reader metadata in save failure notification");
console.log("PASS Yomichi reader URLs, series identity, deletion boundaries and sender checks");
