import { wakeWatchQueue, notifyHistoryChanged, resetWatches, result, withHistory } from "./yomichi-store.js";
import { afterVisit, currentResult, validVisit } from "./yomichi-continue.js";
import { requireCurrent } from "./yomichi-links.js";

const stores = ["chapters", "continuations", "summaries", "positions", "matches", "works", "watches"];
const initial = row => ({ sourceSeriesKey: row.sourceSeriesKey, primary: row.chapterKey, revision: 0 });

export async function recordContinuation(db, latest, row, click) {
  const [watch, state] = await Promise.all([
    result(db.watches.get(row.sourceSeriesKey)), result(db.continuations.get(row.sourceSeriesKey)),
  ]);
  // Only a verified release URL can clear the badge. A visit to an
  // intermediate chapter must keep the group's outstanding release.
  let reached = watch?.unseen && watch.destination === row.chapterKey ? watch : null;
  if (!reached && watch?.groupId && watch.latestVerified?.url === row.chapterKey) {
    const ledger = await result(db.watchGroups.get(watch.groupId));
    if (ledger?.unseen && ledger.release === JSON.stringify([watch.language, watch.edition, watch.latestVerified.position])) {
      const work = await result(db.works.index("members").get(row.sourceSeriesKey));
      const peers = await Promise.all((work?.members || []).map(k => result(db.watches.get(k))));
      reached = peers.find(w => w?.groupId === watch.groupId && w.unseen && w.changeId === ledger.changeId);
    }
  }
  if (reached) {
    wakeWatchQueue(db.watches);
    const ledger = reached.groupId && await result(db.watchGroups.get(reached.groupId));
    if (ledger) db.watchGroups.put({ ...ledger, unseen: 0 });
    db.watches.put({ ...reached, unseen: 0, pendingNotice: false });
  }
  const primary = state && state.primary !== latest?.chapterKey && (click || state.primary === row.chapterKey) ?
    await result(db.chapters.get(state.primary)) : latest;
  const next = afterVisit(state, latest, primary, row, click);
  if (!next || next === state) return;
  // Follow a verified alternative source only after the destination visit.
  // Match changes remove dependent hints in the same IDB transaction.
  const incoming = await result(db.continuations.index("destination").getAll(row.sourceSeriesKey));
  const linked = incoming.filter(other => other.sourceSeriesKey !== row.sourceSeriesKey &&
    other.hint.workId && currentResult(other.hint, other.primary, row.lastReadAt) &&
    other.hint.next?.url === row.chapterKey);
  if (linked.length === 1) {
    const from = linked[0];
    const work = await result(db.works.index("members").get(row.sourceSeriesKey));
    if (work && from.hint.workId === work.workId && work.members.includes(from.sourceSeriesKey)) {
      const others = await Promise.all(work.members.filter(k => k !== row.sourceSeriesKey)
        .map(k => result(db.continuations.get(k))));
      for (const other of others) {
        if (!other || (!other.selectedWork && other.sourceSeriesKey !== from.sourceSeriesKey)) continue;
        delete other.selectedWork;
        delete other.hint;
        other.revision++;
        db.continuations.put(other);
      }
      next.selectedWork = work.workId;
      if (next.primary !== row.chapterKey) {
        next.alternate = next.primary;
        next.primary = row.chapterKey;
        delete next.hint;
      }
    }
  }
  if (next.primary !== (state?.primary ?? latest?.chapterKey) || next.selectedWork !== state?.selectedWork) {
    const work = await result(db.works.index("members").get(row.sourceSeriesKey));
    await resetWatches(db.continuations, work?.members ?? [row.sourceSeriesKey],
      next.selectedWork !== state?.selectedWork ? null : row.sourceSeriesKey);
  }
  db.continuations.put(next);
}

// Fetch only visible groups. Most primaries are already in the Y2 overview.
export function readShelf(groups, verify = false) {
  return withHistory(stores, "readonly", db => shelfRows(db, groups, verify));
}

export async function shelfRows(db, groups, verify = false, watchKeys) {
  // One key probe per optional store avoids dozens of misses on migrated
  // histories. Single-card actions still recheck every value directly.
  if (groups.length < 2) return Promise.all(groups.map(group => shelfItem(db, group, verify, { watchKeys })));
  const probe = store => result(store.getKey(IDBKeyRange.lowerBound("")));
  const [watches, continuations, positions] = await Promise.all([
    watchKeys || probe(db.watches), probe(db.continuations), probe(db.positions),
  ]);
  // An empty index skips all watches. A known set skips misses per source.
  if (!watches) watchKeys = new Set();
  return Promise.all(groups.map(group => shelfItem(db, group, verify, {
    watchKeys, saved: !!continuations, positioned: !!positions,
  })));
}

export async function shelfItem(db, group, verify = true, { watchKeys, saved: hasState = true, positioned = true } = {}) {
  if (verify) {
    const work = await result(db.works.index("members").get(group.sources[0].key));
    requireCurrent((work?.workId ?? null) === group.workId &&
      (!work || (work.members.length === group.sources.length && group.sources.every(s => work.members.includes(s.key)))));
  }
  const members = await Promise.all(group.sources.map(async ({ key, latest }) => {
    if (verify) {
      const now = (await result(db.summaries.get(key)))?.latest;
      requireCurrent(now?.chapterKey === latest.chapterKey && now.lastReadAt === latest.lastReadAt);
    }
    const saved = hasState ? await result(db.continuations.get(key)) : null;
    const state = saved ?? initial(latest);
    const load = async url => {
      if (!url) return null;
      const row = url === latest.chapterKey ? latest : await result(db.chapters.get(url));
      return row?.sourceSeriesKey === key && validVisit(row) ? row : null;
    };
    const [row, alternate, point, matches, watch] = await Promise.all([
      load(state.primary), load(state.alternate), positioned ? result(db.positions.get([key, state.primary])) : undefined,
      group.workId ? result(db.matches.index("urls").getAll(state.primary)) : [],
      watchKeys && !watchKeys.has(key) ? undefined : result(db.watches.get(key)),
    ]);
    return { row: row ?? latest, alternate, point, state, matches, watch };
  }));
  return { group, members, matches: [...new Map(members.flatMap(m => m.matches).map(pair => [pair.id, pair])).values()] };
}

export function selectPrimary({ group, members }, row) {
  return withHistory(stores, "readwrite", async db => {
    const visit = await result(db.chapters.get(row.chapterKey));
    requireCurrent(validVisit(visit) && visit.sourceSeriesKey === row.sourceSeriesKey &&
      visit.lastReadAt === row.lastReadAt);
    const work = await result(db.works.index("members").get(row.sourceSeriesKey));
    requireCurrent((work?.workId ?? null) === group.workId &&
      (work?.members.length ?? 1) === members.length);
    await resetWatches(db.continuations, members.map(m => m.row.sourceSeriesKey));
    await Promise.all(members.map(async ({ state, row: expected }) => {
      const key = expected.sourceSeriesKey;
      requireCurrent(work ? work.members.includes(key) : key === row.sourceSeriesKey);
      const old = await result(db.continuations.get(key));
      requireCurrent((old?.revision ?? 0) === state.revision);
      const next = { ...state, revision: state.revision + 1 };
      delete next.selectedWork;
      // A manual change of source overrides an earlier cross-site suggestion.
      if (next.hint && next.hint.sourceKey !== key) delete next.hint;
      if (key === row.sourceSeriesKey) {
        if (work) next.selectedWork = work.workId;
        if (next.primary !== row.chapterKey) {
          next.alternate = next.primary;
          next.primary = row.chapterKey;
          delete next.hint;
        }
      }
      db.continuations.put(next);
    }));
  });
}

// Discovery gets a compare-and-set token before looking at a tab or network.
// The token never leaves the worker or becomes part of the dialog signature.
export async function continuationToken(db, row) {
  const key = row.sourceSeriesKey;
  const state = await result(db.continuations.get(key));
  const primary = state?.primary ?? (await result(db.summaries.get(key)))?.latest.chapterKey;
  if (primary !== row.chapterKey) return null;
  return { revision: state?.revision ?? 0,
    position: (await result(db.positions.get([key, row.chapterKey])))?.revision ?? 0 };
}

export async function rememberResult(row, expected, hint, signal) {
  if (!expected) return;
  const saved = await withHistory(stores, "readwrite", async db => {
    const key = row.sourceSeriesKey;
    const [head, token, state] = await Promise.all([
      result(db.summaries.get(key)), continuationToken(db, row), result(db.continuations.get(key)),
    ]);
    const current = head?.latest.chapterKey === row.chapterKey ? head.latest : await result(db.chapters.get(row.chapterKey));
    if (current?.lastReadAt !== row.lastReadAt || current.sourceSeriesKey !== key ||
        token?.revision !== expected.revision || token.position !== expected.position) return;
    if (hint && hint.sourceKey !== key) {
      const work = await result(db.works.index("members").get(key));
      const matches = await result(db.matches.index("urls").getAll(row.chapterKey));
      if (!work || work.workId !== hint.workId || !work.members.includes(hint.sourceKey) ||
          !matches.some(pair => pair.sources.includes(hint.sourceKey) && pair.urls.includes(hint.anchor))) return;
    }
    if (!hint && !state?.hint) return;
    signal.throwIfAborted();
    const next = state ?? initial(row);
    next.revision++;
    if (hint) next.hint = hint;
    else delete next.hint;
    db.continuations.put(next);
    return true;
  });
  if (saved) notifyHistoryChanged("progress");
}
