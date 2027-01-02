// Bundled only for the isolated benchmark. No test hooks in the shipped worker.
import { drain, restore } from "../../src/background/yomichi-monitor.js";
import { readingRecord } from "../../src/shared/yomichi-history.js";
import { sourceSummary, withHistory, result } from "../../src/shared/yomichi-store.js";

const day = 86400000;
let clock = Date.now(), episode = 10, alarm;
Date.now = () => clock;
chrome.alarms.create = async (name, value) => { alarm = value; };
chrome.alarms.get = async () => alarm && ({ scheduledTime: alarm.when });
chrome.alarms.clear = async () => { alarm = null; };
const stats = { gets: 0, bytes: 0, tx: 0, bulk: 0, notices: 0, rounds: 0, ms: 0 };
globalThis.stats = stats;
const tx = IDBDatabase.prototype.transaction;
IDBDatabase.prototype.transaction = function (...args) {
  stats.tx++;
  return tx.apply(this, args);
};
for (const proto of [IDBObjectStore.prototype, IDBIndex.prototype]) {
  for (const name of ["getAll", "getAllKeys", "openCursor", "openKeyCursor"]) {
    const original = proto[name];
    proto[name] = function (...args) {
      if ((this.objectStore || this).name === "chapters") stats.bulk++;
      return original.apply(this, args);
    };
  }
}
chrome.notifications.create = async () => { stats.notices++; };
chrome.notifications.clear = async () => {};
globalThis.fetch = async (raw, init) => {
  const url = new URL(raw);
  if (url.hostname !== "www.webtoons.com" || init.credentials !== "omit" || init.method !== "GET")
    throw Error("Unexpected network path");
  const id = url.searchParams.get("title_no");
  const html = url.pathname.endsWith("/list") ? '<ul id="_listUl">' +
    Array.from({ length: episode }, (_, i) => episode - i).map(n =>
      '<li><a href="ep-' + n + '/viewer?title_no=' + id + '&amp;episode_no=' + n +
      '"><span class="subj">Episode ' + n + '</span></a></li>').join("") + "</ul>" :
    '<a href="../list?title_no=' + id + '">List</a>';
  stats.gets++;
  stats.bytes += new TextEncoder().encode(html).length;
  return new Response(html, { headers: { "Content-Type": "text/html" } });
};

globalThis.seed = async count => {
  await chrome.storage.local.set({ siteFeatures: { "webtoons.com": { yomichi: true, translation: false } },
    watchDesktop: true, watchPrivate: true });
  await withHistory(["chapters", "summaries", "watches"], "readwrite", db => {
    for (let i = 1; i <= 1000; i++) {
      let row;
      for (let n = 1; n <= 10; n++) {
        row = readingRecord({ title: "Story " + i, chapterLabel: "Episode " + n,
          readerUrl: "https://www.webtoons.com/en/action/story-" + i + "/ep-" + n +
            "/viewer?title_no=" + i + "&episode_no=" + n }, clock - 10000 + n);
        db.chapters.add(row);
      }
      db.summaries.add(sourceSummary(row, 10));
      const key = row.sourceSeriesKey;
      if (i <= count) db.watches.add({ sourceKey: key, anchorKey: key, automatic: true,
        revision: crypto.randomUUID(), mode: "list", nextCheckAt: clock - day });
    }
  });
  await chrome.storage.local.set({ "yomichi.queue": "seed" });
  await restore();
};

globalThis.runDay = async ({ count, dayIndex }) => {
  episode = dayIndex ? 11 : 10;
  clock += day;
  if (!dayIndex) Object.keys(stats).forEach(k => { stats[k] = 0; });
  for (let i = 0; i < Math.max(1, count); i++) {
    const before = stats.gets;
    const start = performance.now();
    await drain();
    stats.ms += performance.now() - start;
    stats.rounds++;
    if (stats.gets - before !== (count ? 2 : 0)) throw Error("Unexpected GET count on round " + i);
    clock += 61000;
  }
  const data = await withHistory(["watches"], "readonly", db => result(db.watches.getAll()));
  if (data.some(w => w.failure || !w.lastSuccess || w.nextCheckAt <= clock ||
      !!w.unseen !== !!dayIndex)) throw Error("Invalid watch state");
  if (!!alarm !== !!count) throw Error("Incorrect alarm state");
  return { ...stats, ms: Math.round(stats.ms) };
};
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg !== "restore") return;
  clock += 7 * day;
  restore().then(() => reply(alarm?.when === clock + 60000));
  return true;
});
