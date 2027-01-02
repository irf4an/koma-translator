import { wakeWatchQueue, invalidateLinks, IDENTITY_STORES, pruneMatches, result, withHistory } from "./yomichi-store.js";

export function requireCurrent(condition) {
  if (!condition) throw new DOMException("Reading history changed", "YomichiStalePreview");
}

function pair(a, b) {
  return a < b ? [a, b] : [b, a];
}

function rememberDismissal(store, a, b) {
  const [left, right] = pair(a, b);
  store.put({ left, right });
}

function sameMembers(a, b) {
  return a.length === b.length && a.every((key, i) => key === b[i]);
}

export function sameWork(a, b) {
  return a?.workId === b.workId && sameMembers(a.members, b.members);
}

function singleton(key) {
  return { workId: null, members: [key] };
}

function crossingPairs(pairs, left, right) {
  const a = new Set(left.members);
  const b = new Set(right.members);
  return pairs.filter(([x, y]) => (a.has(x) && b.has(y)) || (a.has(y) && b.has(x)));
}

// Use exactly the snapshot shown in the confirmation dialog. The transaction
// below checks membership AND the specific overrides the user saw.
export function previewReadingLink({ rows, works, dismissals }, from, to) {
  if (!from || !to || from === to) throw new TypeError("Two distinct sources required");
  const scope = key => works.find(work => work.members.includes(key)) || singleton(key);
  const left = scope(from);
  const right = scope(to);
  const present = new Set(rows.map(row => row.sourceSeriesKey));
  requireCurrent(left !== right && [...left.members, ...right.members].every(key => present.has(key)));
  return structuredClone({ from, to, left, right, conflicts: crossingPairs(dismissals, left, right) });
}

async function currentWork(works, key) {
  return (await result(works.index("members").get(key))) || singleton(key);
}

async function checkSources(chapters, members) {
  const index = chapters.index("series");
  const keys = await Promise.all(members.map(key => result(index.getKey(key))));
  requireCurrent(keys.every(key => key !== undefined));
}

export async function checkWork(stores, expected) {
  requireCurrent(expected?.workId && expected.members.length >= 2);
  const current = await result(stores.works.get(expected.workId));
  requireCurrent(sameWork(current, expected));
  await checkSources(stores.chapters, current.members);
}

export async function relatedPairs(store, key) {
  const [left, right] = await Promise.all([
    result(store.index("left").getAllKeys(key)), result(store.index("right").getAllKeys(key)),
  ]);
  return left.concat(right);
}

async function checkLink(stores, preview) {
  const { from, to, left, right } = preview;
  const [a, b] = await Promise.all([currentWork(stores.works, from), currentWork(stores.works, to)]);
  await checkSources(stores.chapters, [...left.members, ...right.members]);
  if (a.workId && a.workId === b.workId && sameMembers(a.members, [...left.members, ...right.members])) {
    return a; // The identical link was already committed in another tab.
  }
  requireCurrent(from !== to && !a.members.includes(to) && sameWork(a, left) && sameWork(b, right));
  return null;
}

export function dismissReadingLink(preview) {
  return withHistory(IDENTITY_STORES, "readwrite", async stores => {
    requireCurrent(!(await checkLink(stores, preview)));
    rememberDismissal(stores.dismissals, preview.from, preview.to);
  });
}

export function linkReadingSources(plan, { overrideDismissals = false } = {}) {
  // The UI can refresh or discard its preview while IndexedDB is opening.
  // The undo closure must retain its own copy of precisely these decisions.
  const preview = structuredClone(plan);
  return withHistory(IDENTITY_STORES, "readwrite", async stores => {
    const existing = await checkLink(stores, preview);
    if (existing) return { work: existing, undo: null };
    const { left, right, conflicts } = preview;
    const pairs = await Promise.all(left.members.map(key => relatedPairs(stores.dismissals, key)));
    const current = crossingPairs(pairs.flat(), left, right);
    requireCurrent(current.length === conflicts.length &&
      current.every(([a, b]) => conflicts.some(([x, y]) => x === a && y === b)));
    if (current.length && overrideDismissals !== true) {
      throw new DOMException("Confirm dismissed sources", "YomichiDismissalConflict");
    }

    // A new ID also stops stale undo actions matching a later re-link.
    const work = { workId: crypto.randomUUID(), members: [...left.members, ...right.members] };
    const previous = [left, right].filter(group => group.workId);
    for (const group of previous) stores.works.delete(group.workId);
    for (const key of current) stores.dismissals.delete(key);
    await invalidateLinks(stores.continuations, work.members);
    stores.works.add(work);

    // Keep only the affected decisions in the UI's lifetime. An undo must
    // never roll back visits, later decisions about other works, or deletions.
    const undo = () => withHistory(IDENTITY_STORES, "readwrite", async db => {
      await checkWork(db, work);
      const rightKeys = new Set(right.members);
      for (const key of left.members) {
        await pruneMatches(db.matches, "sources", key, pair => pair.sources.some(member => rightKeys.has(member)));
      }
      await invalidateLinks(db.continuations, work.members);
      db.works.delete(work.workId);
      for (const group of previous) db.works.add(group);
      await separateWatches(db, work.members);
      for (const [a, b] of current) rememberDismissal(db.dismissals, a, b);
    });
    return { work: structuredClone(work), undo };
  });
}

function removeMember(works, work, key) {
  const members = work.members.filter(member => member !== key);
  if (members.length < 2) works.delete(work.workId);
  else works.put({ workId: work.workId, members });
  return members;
}

// Separate the release ledgers when undo or split disconnects watched sources.
async function separateWatches(db, keys) {
  const watches = (await Promise.all(keys.map(k => result(db.watches.get(k))))).filter(Boolean);
  const assigned = new Map();
  for (const w of watches) {
    if (!w.groupId) continue;
    const work = await result(db.works.index("members").getKey(w.sourceKey)) || w.sourceKey;
    if (!assigned.has(w.groupId)) assigned.set(w.groupId, new Map());
    const parts = assigned.get(w.groupId);
    if (!parts.has(work)) parts.set(work, []);
    parts.get(work).push(w);
  }
  for (const [original, parts] of assigned) {
    if (parts.size < 2) continue;
    db.watchGroups.delete(original);
    for (const part of parts.values()) {
      const id = crypto.randomUUID();
      const primary = (part.find(w => w.primarySource) || part[0]).sourceKey;
      db.watchGroups.put({ id, primary, unseen: part.some(w => w.unseen) ? 1 : 0 });
      for (const w of part) db.watches.put({ ...w, groupId: id, primarySource: w.sourceKey === primary });
    }
  }
}

export function splitReadingSource(work, key, undo) {
  return withHistory(IDENTITY_STORES, "readwrite", async stores => {
    requireCurrent(work.members.includes(key));
    await checkWork(stores, work);
    // Undo a new source without erasing a later selection in another tab.
    const restore = undo?.previousSelection && (await result(stores.continuations.get(key)))?.selectedWork === work.workId;
    const remaining = removeMember(stores.works, work, key);
    await invalidateLinks(stores.continuations, [key]);
    await invalidateLinks(stores.continuations, remaining, !undo || remaining.length < 2);
    await separateWatches(stores, work.members);
    if (restore && remaining.length > 1 && remaining.includes(undo.previousSelection)) {
      const state = await result(stores.continuations.get(undo.previousSelection));
      if (state) stores.continuations.put({ ...state, selectedWork: work.workId, revision: state.revision + 1 });
    }
    await pruneMatches(stores.matches, "sources", key);
    for (const member of remaining) rememberDismissal(stores.dismissals, key, member);
  });
}

// Deleting the last chapter of a source forgets its decisions too, unlike
// splitting a group. This also covers metadata corrections on an existing URL.
export async function forgetReadingSource({ works, dismissals, matches, continuations, watches }, key) {
  await pruneMatches(matches, "sources", key);
  const [work, pairs] = await Promise.all([
    result(works.index("members").get(key)), relatedPairs(dismissals, key),
  ]);
  if (work) {
    await invalidateLinks(continuations, work.members);
    removeMember(works, work, key);
  }
  const deleted = await result(watches.get(key));
  if (deleted?.groupId) {
    const groups = watches.transaction.objectStore("watchGroups");
    const remaining = (await Promise.all((work?.members || []).filter(k => k !== key)
      .map(k => result(watches.get(k))))).filter(w => w?.groupId === deleted.groupId);
    if (!remaining.length) groups.delete(deleted.groupId);
    else {
      const primary = remaining.find(w => w.primarySource) || remaining[0];
      watches.put({ ...primary, primarySource: true });
      groups.put({ ...await result(groups.get(deleted.groupId)), id: deleted.groupId,
        primary: primary.sourceKey, unseen: remaining.some(r => r.unseen) ? 1 : 0 });
    }
  }
  wakeWatchQueue(watches); watches.delete(key);
  continuations.delete(key);
  for (const pair of pairs) dismissals.delete(pair);
}
