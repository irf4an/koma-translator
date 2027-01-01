import { readerNotice } from "./yomichi-reader-notice.js";
import { recordContinuation, shelfRows } from "./yomichi-continue-db.js";
import { isCurrentVisit, MAX_VISIT_AGE_MS, readingRecord, readingUrl } from "./yomichi-history.js";
import { buildReadingIdentity, compareReadingVisits } from "./yomichi-identity.js";
import { checkWork, forgetReadingSource, relatedPairs, requireCurrent } from "./yomichi-links.js";
import { wakeWatchQueue, ALL_STORES, IDENTITY_STORES, invalidateLinks, notifyHistoryChanged, pruneMatches, result, sourceSummary, withHistory } from "./yomichi-store.js";

export { previewReadingLink, linkReadingSources, dismissReadingLink, splitReadingSource } from "./yomichi-links.js";

// A deletion must also cover dwell timers and worker messages still in flight.
// Keep no plaintext series name or URL in these short-lived markers.
function seriesMarker(key) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
}

function pruneDeletions(store, now) {
  const cursor = store.openCursor();
  cursor.onsuccess = () => {
    const row = cursor.result;
    if (!row) return;
    if (row.value < now - MAX_VISIT_AGE_MS) row.delete();
    row.continue();
  };
}

export function canUpdateReading(visit, existing, clearedAt, deletedAt, now = Date.now()) {
  return isCurrentVisit(visit, now) && visit.startedAt > Math.max(clearedAt || 0, deletedAt || 0) &&
    visit.lastReadAt > (existing?.lastReadAt || 0);
}

export function saveReadingVisit(chapter, visit, click) {
  return persistVisit(chapter, visit, click, false);
}

export function saveReaderVisit(chapter, visit, click) {
  return persistVisit(chapter, visit, click, true);
}

async function persistVisit(chapter, visit, click, withNotice) {
  if (!isCurrentVisit(visit)) return false;
  const record = readingRecord(chapter, visit.lastReadAt);
  if (!record) return false;
  const marker = await seriesMarker(record.sourceSeriesKey);
  async function save(stores) {
    const { chapters, deletions, summaries } = stores;
    const [old, clearedAt, deletedAt, head] = await Promise.all([
      result(chapters.get(record.chapterKey)), result(deletions.get("all")), result(deletions.get(marker)),
      result(summaries.get(record.sourceSeriesKey)),
    ]);
    if (!canUpdateReading(visit, old, clearedAt, deletedAt)) return false;
    const moved = old && old.sourceSeriesKey !== record.sourceSeriesKey;
    if (moved && !stores.matches) return "retryWithDecisions";
    // Snapshot only the linked summaries, before this transaction replaces
    // the active head. Reloads and rereads don't need a membership lookup.
    let announce = false;
    if (withNotice && !old) {
      const work = head && await result(stores.works.index("members").get(record.sourceSeriesKey));
      const previous = work ? await Promise.all(work.members.map(async key =>
        key === record.sourceSeriesKey ? head.latest : (await result(summaries.get(key)))?.latest)) :
        head ? [head.latest] : [];
      announce = readerNotice(record, previous);
    }
    await recordContinuation(stores, head?.latest, record, click);
    chapters.put(record);
    const latest = head && compareReadingVisits(head.latest, record) < 0 ? head.latest : record;
    summaries.put(sourceSummary(latest, (head?.count ?? 0) + Number(!old || moved)));
    if (moved) {
      stores.positions.delete([old.sourceSeriesKey, record.chapterKey]);
      await pruneMatches(stores.matches, "urls", record.chapterKey);
      const key = old.sourceSeriesKey;
      const range = IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]);
      const index = chapters.index("bySourceTime");
      const [remaining, last] = await Promise.all([result(index.count(range)), result(index.openCursor(range, "prev"))]);
      const affected = await result(stores.continuations.index("destination").getAllKeys(key));
      await invalidateLinks(stores.continuations, [...new Set([key, ...affected])], false);
      const state = await result(stores.continuations.get(key));
      if (state?.primary === record.chapterKey) stores.continuations.delete(key);
      else if (state?.alternate === record.chapterKey) {
        state.alternate = null;
        state.revision++;
        stores.continuations.put(state);
      }
      if (remaining) summaries.put(sourceSummary(last.value, remaining));
      else {
        summaries.delete(key);
        stores.covers.delete(key);
        await forgetReadingSource(stores, key);
      }
    }
    pruneDeletions(deletions, Date.now());
    return withNotice ? { announce } : true;
  }
  // Keep ordinary saves on the visit stores. Only a source correction needs
  // the wider transaction. Retry all visit and cutoff checks before writing.
  const saved = await withHistory(["chapters", "deletions", "summaries", "continuations", "works", "watches"], "readwrite", save);
  const committed = saved === "retryWithDecisions" ? await withHistory(ALL_STORES, "readwrite", save) : saved;
  if (committed) notifyHistoryChanged("progress");
  return committed;
}

export function listReadingHistory() {
  return withHistory(["chapters"], "readonly", async ({ chapters }) =>
    (await result(chapters.index("recent").getAll())).reverse());
}

function latestRows(heads) {
  return heads.filter(Boolean).map(head => head.latest).sort(compareReadingVisits);
}

// Only fetch the selected sources when a disclosure or management dialog opens.
export function readSourceChapters(sources) {
  return withHistory(["chapters"], "readonly", async ({ chapters }) => {
    const index = chapters.index("series");
    return Promise.all(sources.map(async source => {
      const rows = await result(index.getAll(source.key));
      rows.sort(compareReadingVisits);
      requireCurrent(rows.length === source.count && !compareReadingVisits(rows[0], source.latest));
      return { ...source, chapters: rows };
    }));
  });
}

// One head per source plus the requested chapter if older. Reads share one
// transaction so a concurrent edit cannot mix decisions and visits.
export function readReadingSnapshot({ includeMatches = false, chapterKey, shelfOverview = false, overview = false, shelfLimit = 0 } = {}) {
  const preload = overview && !chapterKey && shelfLimit > 0 && shelfLimit <= 50;
  const names = [...IDENTITY_STORES];
  if (preload) names.push("positions");
  if (shelfOverview) names.push("covers");
  return withHistory(names, "readonly", async stores => {
    const [visits, works, dismissals, matches, chapter, watchKeys, coverKeys] = await Promise.all([
      result(stores.summaries.getAll()),
      result(stores.works.getAll()), result(stores.dismissals.getAllKeys()),
      includeMatches && result(stores.matches.getAll()),
      chapterKey && result(stores.chapters.get(chapterKey)),
      shelfOverview && result(stores.watches.getAllKeys()),
      shelfOverview && result(stores.covers.getAllKeys()),
    ]);
    const rows = latestRows(visits);
    const data = { rows, works, dismissals };
    if (includeMatches) data.matches = matches;
    if (overview) {
      if (shelfOverview) {
        data.watched = new Set(watchKeys);
        data.updates = new Set(watchKeys.length ? await result(stores.watches.index("unseen").getAllKeys(1)) : []);
        data.covers = new Set(coverKeys);
      }
      data.counts = new Map(visits.map(head => [head.key, head.count]));
      data.openingSource = chapter?.sourceSeriesKey;
      if (preload) {
        // Share the overview transaction with just the first unfiltered page.
        data.identity = buildReadingIdentity(rows, data);
        data.shelf = await shelfRows(stores, data.identity.groups.slice(0, shelfLimit), false, data.watched);
      }
    } else if (chapter && !rows.some(row => row.chapterKey === chapterKey)) rows.push(chapter);
    return data;
  });
}

// The active URL may be older than the last visit on this source. Validate
// the exact edition before looking up any other sources in this transaction.
export async function readPopupReading(url, reading, includePosition = false) {
  const key = readingUrl(url);
  if (!key || !reading || reading.saveFailed) return null;
  // The popup never needs the monitoring queue, chapter matches or shelf hints.
  const names = ["chapters", "works", "summaries", "dismissals"];
  if (includePosition) names.push("positions");
  return withHistory(names, "readonly", async stores => {
    const current = await result(stores.chapters.get(key));
    if (!current || current.readerUrl !== key || current.title !== reading.title ||
        current.chapterLabel !== reading.chapterLabel ||
        readingRecord(current, current.lastReadAt)?.sourceSeriesKey !== current.sourceSeriesKey) return null;

    const sourceKey = current.sourceSeriesKey;
    const [work, position, head] = await Promise.all([
      result(stores.works.index("members").get(sourceKey)),
      includePosition && result(stores.positions.get([sourceKey, key])),
      result(stores.summaries.get(sourceKey)),
    ]);
    const context = includePosition ? { sourceKey, position } : { sourceKey };
    const { summaries } = stores;
    if (work) {
      const heads = await Promise.all(work.members.map(key => key === sourceKey ? head : result(summaries.get(key))));
      return { ...context, rows: latestRows(heads), works: [work], dismissals: [] };
    }
    // Lookup by the latest title, even when the active chapter is an older
    // edition. Include aliases so a dismissal against any member still wins.
    if (!head?.title) return null;
    const [heads, dismissals] = await Promise.all([
      result(summaries.index("title").getAll(head.title)),
      relatedPairs(stores.dismissals, sourceKey),
    ]);
    const keys = new Set(heads.map(item => item.key));
    const membership = stores.works.index("members");
    const groups = await Promise.all(heads.filter(item => item.key !== sourceKey)
      .map(item => result(membership.get(item.key))));
    const works = [...new Map(groups.filter(Boolean).map(group => [group.workId, group])).values()];
    const aliases = works.flatMap(group => group.members.filter(key => !keys.has(key)));
    const extra = await Promise.all(aliases.map(key => result(summaries.get(key))));
    return { ...context, rows: latestRows([...heads, ...extra]), works, dismissals };
  });
}

async function deleteSources(members, work, expectedRows, expectedMembership) {
  const expected = expectedRows && new Map(expectedRows.map(row => [row.chapterKey, row.sourceSeriesKey]));
  const markers = await Promise.all(members.map(seriesMarker));
  return withHistory(ALL_STORES, "readwrite", async stores => {
    if (work) await checkWork(stores, work);
    if (expectedMembership !== undefined) {
      if (expectedMembership) {
        requireCurrent(expectedMembership.members.includes(members[0]));
        await checkWork(stores, expectedMembership);
      } else {
        const owner = await result(stores.works.index("members").getKey(members[0]));
        requireCurrent(owner === undefined);
      }
    }
    const { chapters, deletions } = stores;
    const index = chapters.index("series");
    const keys = await Promise.all(members.map(key => result(index.getAllKeys(key))));
    if (expected) {
      requireCurrent(keys.reduce((total, list) => total + list.length, 0) === expected.size &&
        keys.every((list, i) => list.every(key => expected.get(key) === members[i])));
    }
    const now = Date.now();
    if (work) {
      await invalidateLinks(stores.continuations, work.members);
      stores.works.delete(work.workId);
    }
    for (const [i, member] of members.entries()) {
      for (const key of keys[i]) chapters.delete(key);
      for (const key of keys[i]) stores.positions.delete([member, key]);
      stores.summaries.delete(member);
      stores.covers.delete(member);
      await forgetReadingSource(stores, member);
      deletions.put(now, markers[i]);
    }
    pruneDeletions(deletions, now);
  });
}

export async function deleteReadingSeries(sourceSeriesKey, expectedRows, expectedMembership) {
  if (typeof sourceSeriesKey !== "string" || !sourceSeriesKey) throw new TypeError("Missing series key");
  return deleteSources([sourceSeriesKey], null, expectedRows, expectedMembership);
}

export function deleteReadingWork(work, expectedRows) {
  const expected = structuredClone(work);
  return deleteSources(expected.members, expected, expectedRows);
}

export function clearReadingHistory(expectedRows) {
  return withHistory(ALL_STORES, "readwrite", async ({ chapters, deletions, works, dismissals, matches, summaries, positions, continuations, watches, covers }) => {
    if (expectedRows) {
      const expected = new Map(expectedRows.map(row => [row.chapterKey, row.sourceSeriesKey]));
      const current = await result(chapters.getAll());
      requireCurrent(current.length === expected.size &&
        current.every(row => expected.get(row.chapterKey) === row.sourceSeriesKey));
    }
    wakeWatchQueue(watches); watches.clear(); watches.transaction.objectStore("watchGroups").clear();
    chapters.clear();
    summaries.clear();
    covers.clear();
    continuations.clear();
    positions.clear();
    works.clear();
    dismissals.clear();
    matches.clear();
    deletions.clear();
    deletions.put(Date.now(), "all");
  });
}
