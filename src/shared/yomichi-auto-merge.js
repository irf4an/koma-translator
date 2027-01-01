import { normalizeReadingTitle } from "./yomichi-identity.js";
import { relatedPairs, sameWork } from "./yomichi-links.js";
import { readerVariant } from "./yomichi-matches.js";
import { readingRecord } from "./yomichi-history.js";
import { parseResumeLabel, resolveResume } from "./yomichi-resume.js";
import { IDENTITY_STORES, invalidateLinks, notifyHistoryChanged, result, withHistory } from "./yomichi-store.js";

const sameNumber = (a, b) => {
  const left = parseResumeLabel(a), right = parseResumeLabel(b);
  return !!left.kind && !!left.number && !left.special && !right.special &&
    ["kind", "number", "volume", "part", "season"].every(k => left[k] === right[k]);
};

// Reader URLs with opaque IDs (Weeb Central, MangaDex) can identify a visit
// without proving a persistent chapter mapping. Never create a Y3 offset.
export function mergeEvidence(source, title, origin, match, next, { group, candidates } = {}) {
  if (!source || !match || !next || normalizeReadingTitle(source.title) !== normalizeReadingTitle(title) ||
      !sameNumber(source.chapterLabel, match.label)) return null;
  const records = [match, next].map(item => readingRecord({
    title, chapterLabel: item.label, readerUrl: item.url,
  }, 1));
  const [a, b] = records;
  if (!a || !b || a.chapterKey !== match.url || b.chapterKey !== next.url ||
      a.sourceSeriesKey !== b.sourceSeriesKey ||
      source.sourceSeriesKey.split("|")[0] === a.sourceSeriesKey.split("|")[0]) return null;
  const from = readerVariant(source.readerUrl);
  // An unknown language on an intermediate site cannot bridge conflicting
  // editions or languages at opposite ends of the group.
  const languages = new Set();
  const hosts = new Set([b.sourceSeriesKey.split("|")[0]]);
  const reference = parseResumeLabel(source.chapterLabel);
  for (const { row } of candidates ?? [{ row: source }]) {
    const host = row.sourceSeriesKey.split("|")[0];
    const variant = readerVariant(row.readerUrl);
    const label = parseResumeLabel(row.chapterLabel);
    if (hosts.has(host) || normalizeReadingTitle(row.title) !== normalizeReadingTitle(title) ||
        variant.edition !== from.edition || label.special ||
        ["kind", "volume", "part", "season"].some(k => label[k] !== reference[k])) return null;
    hosts.add(host);
    if (variant.language) languages.add(variant.language);
  }
  for (const item of [match, next]) {
    const variant = readerVariant(item.url);
    const lang = item.language?.toLowerCase() || variant.language;
    if (lang) languages.add(lang);
    if (languages.size > 1) return null;
    if (lang && variant.language && lang !== variant.language) return null;
    if ((item.edition || variant.edition) !== from.edition ||
        (variant.edition && variant.edition !== from.edition)) return null;
  }
  const decision = resolveResume({ reference: source, origin, entries: [match, next],
    order: "ascending", confirmedUrl: match.url }, { from: match.url, to: next.url });
  if (decision.status !== "ready") return null;
  return { source, target: b, anchor: match.url, group,
    revisions: candidates?.map(c => [c.row.sourceSeriesKey, c.revision]),
    previousSelection: candidates?.find(c => c.selected)?.row.sourceSeriesKey };
}

// Called only after Y1 commits. An ineligible merge must never roll back a
// legitimate visit. Only one independent destination can join an unchanged
// source group. Recheck membership, all Y7 choices and dismissals atomically.
export async function mergeVisitedPair(evidence, chapter, stamp) {
  const { source, target, anchor, group, revisions } = evidence;
  const title = normalizeReadingTitle(source.title);
  const from = source.sourceSeriesKey, to = target.sourceSeriesKey;
  if (chapter.readerUrl !== target.readerUrl || normalizeReadingTitle(chapter.title) !== title ||
      !sameNumber(chapter.chapterLabel, target.chapterLabel)) return null;

  const work = await withHistory(IDENTITY_STORES, "readwrite", async db => {
    const membership = db.works.index("members");
    const members = group?.members ?? [from];
    const expected = new Set([...members, to]);
    if (!members.includes(from) || expected.size !== members.length + 1) return null;
    const [keys, a, b, states, right, groupA, groupB, rejected, last] = await Promise.all([
      result(db.summaries.index("title").getAllKeys(title, expected.size + 1)),
      result(db.chapters.get(source.chapterKey)), result(db.chapters.get(target.chapterKey)),
      Promise.all(members.map(key => result(db.continuations.get(key)))), result(db.continuations.get(to)),
      result(membership.get(from)), result(membership.getKey(to)),
      relatedPairs(db.dismissals, to), result(db.summaries.get(to)),
    ]);
    const versions = new Map(revisions);
    if (keys.length !== expected.size || keys.some(key => !expected.has(key)) ||
        (group ? !sameWork(groupA, group) : groupA) || groupB ||
        rejected.some(pair => pair.some(key => key !== to && expected.has(key))) ||
        ((group || revisions) && members.some((key, i) => versions.get(key) !== (states[i]?.revision ?? 0))) ||
        a?.sourceSeriesKey !== from || a.lastReadAt !== source.lastReadAt || a.chapterLabel !== source.chapterLabel ||
        normalizeReadingTitle(a.title) !== title || b?.sourceSeriesKey !== to || b.lastReadAt !== stamp ||
        !sameNumber(b.chapterLabel, target.chapterLabel) || last?.latest.chapterKey !== b.chapterKey || !right ||
        (right.primary !== anchor && right.primary !== b.chapterKey)) return null;
    const left = states[members.indexOf(from)];
    const primary = left?.primary ?? (await result(db.summaries.get(from)))?.latest.chapterKey;
    if (primary !== a.chapterKey) return null;

    const merged = { workId: crypto.randomUUID(), members: [...members, to] };
    await invalidateLinks(db.continuations, members);
    if (right.primary !== b.chapterKey) right.alternate = right.primary;
    right.primary = b.chapterKey;
    right.selectedWork = merged.workId;
    delete right.hint;
    right.revision++;
    db.continuations.put(right);
    if (group) db.works.delete(group.workId);
    db.works.add(merged);
    return merged;
  });
  if (work) notifyHistoryChanged("auto-merge");
  return work;
}
