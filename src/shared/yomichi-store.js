import { YOMICHI_HISTORY_CHANGED } from "./consts.js";
import { compareReadingVisits, normalizeReadingTitle } from "./yomichi-identity.js";

// IndexedDB plumbing shared by reading visits and user decisions.
export const IDENTITY_STORES = ["chapters", "works", "dismissals", "matches", "summaries", "continuations", "watches"];
export const ALL_STORES = [...IDENTITY_STORES, "deletions", "positions", "covers"];

// Broadcast only after commit, without sending reading data to other views.
export function notifyHistoryChanged(kind = null) {
  try {
    const channel = new BroadcastChannel(YOMICHI_HISTORY_CHANGED);
    channel.postMessage(kind);
    channel.close();
  } catch { /* A closing view can refresh from IndexedDB on next open. */ }
}

export function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function sourceSummary(latest, count) {
  return { key: latest.sourceSeriesKey, title: normalizeReadingTitle(latest.title), latest, count };
}

// Backfill in primary-key batches within the upgrade transaction. Retain only
// one visit per source between batches, even for very long reading histories.
function rebuildSummaries(chapters, summaries) {
  const heads = new Map();
  function read(range) {
    const batch = chapters.getAll(range, 512);
    batch.onsuccess = () => {
      for (const row of batch.result) {
        const head = heads.get(row.sourceSeriesKey);
        if (!head) heads.set(row.sourceSeriesKey, { latest: row, count: 1 });
        else {
          head.count++;
          if (compareReadingVisits(row, head.latest) < 0) head.latest = row;
        }
      }
      if (batch.result.length === 512) return read(IDBKeyRange.lowerBound(batch.result.at(-1).chapterKey, true));
      for (const { latest, count } of heads.values()) summaries.add(sourceSummary(latest, count));
    };
  }
  read();
}

// Upgrade legacy watch metadata lazily on writes, including records already
// in v8. A label alone is for display and never authorizes navigation.
export function compactWatch({ nextLabel, mode, lastAttempt, ...record }) {
  if (record.nextToRead === undefined && nextLabel) record.nextToRead = { label: nextLabel };
  return record;
}

function upgrade(request, oldVersion) {
  const db = request.result;
  if (oldVersion < 9) {
    const covers = db.createObjectStore("covers", { keyPath: "sourceKey" });
    covers.createIndex("automatic", "automatic");
  }
  if (oldVersion < 8) {
    const groups = db.createObjectStore("watchGroups", { keyPath: "id" });
    if (oldVersion === 7) {
      const cursor = request.transaction.objectStore("watches").openCursor();
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) return;
        const w = c.value;
        const id = crypto.randomUUID();
        groups.put({ id, primary: w.sourceKey, unseen: w.unseen || 0, changeId: w.changeId });
        // A Y9 destination may point to the first unread chapter, not the release.
        c.update({ ...w, groupId: id, primarySource: true, destination: null });
        c.continue();
      };
    }
  }
  if (oldVersion < 7) {
    const watches = db.createObjectStore("watches", { keyPath: "sourceKey" });
    watches.createIndex("due", "nextCheckAt");
    watches.createIndex("unseen", "unseen");
  }
  if (oldVersion < 6) {
    const store = db.createObjectStore("continuations", { keyPath: "sourceSeriesKey" });
    store.createIndex("destination", "hint.sourceKey");
  }
  if (oldVersion < 5) {
    const positions = db.createObjectStore("positions", { keyPath: ["sourceSeriesKey", "chapterKey"] });
    positions.createIndex("series", "sourceSeriesKey");
  }
  if (oldVersion < 1) {
    const chapters = db.createObjectStore("chapters", { keyPath: "chapterKey" });
    chapters.createIndex("series", "sourceSeriesKey");
    chapters.createIndex("recent", "lastReadAt");
    db.createObjectStore("deletions");
  }
  if (oldVersion < 2) {
    const chapters = request.transaction.objectStore("chapters");
    chapters.createIndex("bySourceTime", ["sourceSeriesKey", "lastReadAt"]);
    const works = db.createObjectStore("works", { keyPath: "workId" });
    works.createIndex("members", "members", { multiEntry: true, unique: true });
    const dismissals = db.createObjectStore("dismissals", { keyPath: ["left", "right"] });
    dismissals.createIndex("left", "left");
    dismissals.createIndex("right", "right");
  }
  if (oldVersion < 3) {
    const matches = db.createObjectStore("matches", { keyPath: "id" });
    matches.createIndex("sources", "sources", { multiEntry: true });
    matches.createIndex("urls", "urls", { multiEntry: true });
  }
  if (oldVersion < 4) {
    const summaries = db.createObjectStore("summaries", { keyPath: "key" });
    summaries.createIndex("title", "title");
    if (oldVersion) rebuildSummaries(request.transaction.objectStore("chapters"), summaries);
  }
}

// Wake a sleeping worker only after a queue mutation commits. No reading data.
const pendingWake = new WeakSet();
export function wakeWatchQueue(store) {
  const tx = store.transaction;
  if (pendingWake.has(tx)) return;
  pendingWake.add(tx);
  tx.addEventListener("complete", () => {
    globalThis.chrome?.storage?.local?.set({ "yomichi.queue": crypto.randomUUID() }).catch(() => {});
  });
}

export function nextWatchTime(now) {
  return now + (720 + Math.floor(Math.random() * 31) - 15) * 60000;
}

// Invalidate pending checks in the same transaction as their reading decisions.
export async function resetWatches(store, keys, anchorKey) {
  const watches = store.transaction.objectStore("watches");
  const records = (await Promise.all(keys.map(key => result(watches.get(key))))).filter(Boolean);
  for (const record of records) {
    if (anchorKey && record.anchorKey !== anchorKey) continue;
    const conflict = records.length > 1 && (!record.groupId || records.some(r => r.groupId !== record.groupId));
    const lostMatch = record.anchorKey !== record.sourceKey;
    const paused = record.paused || conflict || lostMatch || !keys.includes(record.anchorKey);
    if (record.automatic || record.unseen) wakeWatchQueue(watches);
    watches.put({ ...compactWatch(record), scope: null, baseline: null, nextToRead: null,
      failure: lostMatch ? "missing_match" : null,
      nextCheckAt: record.automatic && !paused ? nextWatchTime(Date.now()) : null, sourceKey: record.sourceKey, revision: crypto.randomUUID(),
      anchorKey: record.anchorKey, paused, conflict });
  }
}

// Keep each local primary and position when group decisions change.
export async function invalidateLinks(store, keys, split = true) {
  await resetWatches(store, keys);
  await Promise.all(keys.map(async key => {
    const state = await result(store.get(key));
    if (!state || (!state.hint && !(split && state.selectedWork))) return;
    delete state.hint;
    if (split) delete state.selectedWork;
    state.revision++;
    store.put(state);
  }));
}

export async function pruneMatches(store, index, key, remove = () => true) {
  const pairs = await result(store.index(index).getAll(key));
  for (const pair of pairs) if (remove(pair)) store.delete(pair.id);
}

let blocked = false;

function openHistory() {
  return new Promise((resolve, reject) => {
    const failBlocked = () => reject(new DOMException("Close older Yomichi tabs", "YomichiUpgradeBlocked"));
    if (blocked) return failBlocked();
    const request = indexedDB.open("koma-yomichi", 9);
    let abandoned = false;
    // Other tabs' requests can queue behind the first blocked upgrade without
    // receiving their own blocked event. Do not time out a running migration.
    const timer = setTimeout(() => {
      abandoned = true;
      failBlocked();
    }, 5000);
    request.onblocked = () => {
      clearTimeout(timer);
      blocked = abandoned = true;
      failBlocked();
    };
    request.onupgradeneeded = event => {
      clearTimeout(timer);
      upgrade(request, event.oldVersion);
    };
    request.onerror = () => {
      clearTimeout(timer);
      blocked = false;
      reject(request.error);
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      blocked = false;
      const db = request.result;
      // An IDBOpenDBRequest cannot be cancelled once blocked. Never run the
      // abandoned write or leave its eventual connection holding the DB open.
      if (abandoned) return db.close();
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

export async function withHistory(names, mode, run) {
  if (mode === "readwrite" && names.includes("watches") && !names.includes("watchGroups")) names = [...names, "watchGroups"];
  const db = await openHistory();
  try {
    const tx = db.transaction(names, mode);
    const complete = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error("Yomichi transaction aborted"));
    });
    try {
      const stores = Object.fromEntries(names.map(name => [name, tx.objectStore(name)]));
      const value = await run(stores);
      await complete;
      return value;
    } catch (error) {
      try { tx.abort(); } catch { /* Already finished. */ }
      await complete.catch(() => {});
      throw error;
    }
  } finally {
    db.close();
  }
}
