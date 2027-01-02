import { normalizeHostKey } from "./sites.js";

// Comparison only. Never replace the displayed title or derive a persistent
// identity from this value. Even an exact match requires user confirmation.
export function normalizeReadingTitle(title) {
  if (typeof title !== "string") return "";
  return title.normalize("NFKC").toLowerCase()
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[‐‑‒–—]/g, "-")
    .replace(/\s+/g, " ").trim();
}

// Mirror Y1's reverse IndexedDB ordering on the recent index, including its
// primary-key tie break. A reread wins even when the chapter number is lower.
export function compareReadingVisits(a, b) {
  return b.lastReadAt - a.lastReadAt ||
    (a.chapterKey < b.chapterKey ? 1 : a.chapterKey > b.chapterKey ? -1 : 0);
}

export function summarizeReadingSources(rows) {
  const sources = new Map();
  for (const row of [...rows].sort(compareReadingVisits)) {
    const key = row.sourceSeriesKey;
    if (typeof key !== "string" || !key) continue;
    if (!sources.has(key)) {
      const host = normalizeHostKey(key.split("|", 1)[0]);
      sources.set(key, { key, host, title: row.title, latest: row, chapters: [] });
    }
    sources.get(key).chapters.push(row);
  }
  return [...sources.values()];
}

// Only explicit works can join sources. If decisions overlap, leave the
// affected sources separate instead of choosing by input order or chaining.
function groupSources(sources, works) {
  const byKey = new Map(sources.map(source => [source.key, source]));
  const owners = new Map();
  for (const work of works) {
    if (!work.workId || !Array.isArray(work.members) || work.members.length < 2) continue;
    for (const key of work.members) owners.set(key, owners.has(key) ? null : work);
  }

  const groups = [];
  const bySource = new Map();
  for (const source of sources) {
    if (bySource.has(source.key)) continue;
    const work = owners.get(source.key);
    const linked = work && work.members.every(key => byKey.has(key) && owners.get(key) === work);
    // Member order records the user's primary title, independent of recency.
    const members = linked ? work.members.map(key => byKey.get(key)) : [source];
    const chapters = linked
      ? members.flatMap(member => member.chapters).sort(compareReadingVisits)
      : source.chapters;
    const group = {
      workId: linked ? work.workId : null,
      reason: linked ? "linked" : "single_source",
      sources: members, title: members[0].title, latest: chapters[0], chapters,
    };
    groups.push(group);
    for (const member of members) bySource.set(member.key, group);
  }
  return { groups, bySource };
}

// Accept either the full Y1 history or the latest row per source for the popup.
// Dismissals are pairs of source keys, independent of their storage order.
export function buildReadingIdentity(rows, { works = [], dismissals = [] } = {}) {
  const sources = summarizeReadingSources(rows);
  const { groups, bySource } = groupSources(sources, works);
  // Continue reading needs group membership but never title suggestions.
  // Build the title buckets only when a view actually asks for matches.
  let byTitle;
  function titleBuckets() {
    if (byTitle) return byTitle;
    byTitle = new Map();
    for (const source of sources) {
      const title = normalizeReadingTitle(source.title);
      if (!title) continue;
      if (!byTitle.has(title)) byTitle.set(title, []);
      byTitle.get(title).push(source);
    }
    return byTitle;
  }

  // One rejected pair vetoes a suggestion between the entire two groups,
  // even if a different pair of their members has matching titles.
  const blocked = new Map();
  function block(a, b) {
    if (!blocked.has(a)) blocked.set(a, new Set());
    blocked.get(a).add(b);
  }
  for (const [left, right] of dismissals) {
    const a = bySource.get(left);
    const b = bySource.get(right);
    if (!a || !b || a === b) continue;
    block(a, b);
    block(b, a);
  }

  // A history row only needs to know whether to show Review. Defer collecting
  // and sorting all suggestions until the reader actually requests them.
  function *matchesFor(sourceKey) {
    const origin = bySource.get(sourceKey);
    if (!origin) return;
    const seen = new Set();
    for (const from of origin.sources) {
      const bucket = titleBuckets().get(normalizeReadingTitle(from.title));
      if (!bucket) continue;
      for (const to of bucket) {
        if (from.host === to.host) continue;
        const group = bySource.get(to.key);
        if (group === origin || seen.has(group) || blocked.get(origin)?.has(group)) continue;
        // Preserve the specific evidence for the confirmation preview, even
        // when the primary titles of the two groups use different languages.
        seen.add(group);
        yield { reason: "same_title", group, from, to };
      }
    }
  }

  return {
    groups, groupFor: key => bySource.get(key),
    hasCandidatesFor: key => !matchesFor(key).next().done,
    candidatesFor: key => [...matchesFor(key)].sort((a, b) => compareReadingVisits(a.group.latest, b.group.latest)),
  };
}
