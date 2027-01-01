import { readingRecord } from "./yomichi-history.js";
import { checkWork, requireCurrent } from "./yomichi-links.js";
import { invalidateLinks, IDENTITY_STORES, result, withHistory } from "./yomichi-store.js";

export function visitEnd(row) {
  const record = readingRecord(row, 1);
  if (!record || record.sourceSeriesKey !== row.sourceSeriesKey || record.chapterKey !== row.chapterKey ||
      row.sourceSeriesKey.includes("|title|")) return null;
  return { key: record.sourceSeriesKey, url: record.chapterKey, label: record.chapterLabel,
    ...readerVariant(record.chapterKey) };
}

export function readerVariant(url) {
  const { pathname, searchParams: params, hostname } = new URL(url);
  const language = params.get("lang") || params.get("language") ||
    (/^(www\.)?webtoons\.com$/.test(hostname) ? pathname.split("/")[1] :
      /\/([a-z]{2}(?:-[a-z]{2})?)\/(?:ch(?:apter)?|episode)[-_/]/i.exec(pathname)?.[1]);
  const first = keys => keys.map(key => params.get(key)).find(Boolean);
  const edition = [first(["edition", "version", "variant"]), first(["group", "scanlator", "team"])]
    .filter(Boolean).join(" · ");
  return { language: language?.toLowerCase() || null, edition: edition || null };
}

export function scanEnd(list, item) {
  if (!list.sourceKey || !item) return null;
  const end = visitEnd({ readerUrl: item.url, chapterKey: item.url, title: list.title || "Series",
    sourceSeriesKey: list.sourceKey, chapterLabel: item.label });
  if (!end || new URL(end.url).origin !== list.origin) return null;
  return { ...end, language: item.language?.toLowerCase() || null, edition: item.edition || null };
}

export function matchWork(snapshot, a, b) {
  if (!a || !b || a.key.split("|")[0] === b.key.split("|")[0]) return null;
  return snapshot.works.find(work => work.members.includes(a.key) && work.members.includes(b.key));
}

export function readWorkMatches(work) {
  return withHistory(IDENTITY_STORES, "readonly", async stores => {
    await checkWork(stores, work);
    const index = stores.matches.index("sources");
    const lists = await Promise.all(work.members.map(key => result(index.getAll(key))));
    return [...new Map(lists.flat().map(pair => [pair.id, pair])).values()];
  });
}

export function sameEndpoint(a, b) {
  return a && b && a.key === b.key && a.url === b.url && a.language === b.language && a.edition === b.edition;
}

// Only follow a single explicit edge. Never extrapolate chapter offsets.
export function* matchedEnds(snapshot, reference, sourceKey) {
  const from = visitEnd(reference);
  if (!from || !sourceKey || !snapshot.rows.some(row => row.sourceSeriesKey === sourceKey)) return;
  for (const pair of snapshot.matches ?? []) {
    const index = pair.ends.findIndex(end => sameEndpoint(end, from));
    if (index < 0) continue;
    const to = pair.ends[1 - index];
    if (to.key === sourceKey && matchWork(snapshot, from, to)) yield to;
  }
}

export function savedPosition(snapshot, reference, list) {
  for (const to of matchedEnds(snapshot, reference, list.sourceKey)) {
    const item = list.entries.find(entry => entry.url === to.url);
    if (sameEndpoint(to, scanEnd(list, item))) return item;
  }
}

export function saveMatch(work, row, target, list) {
  const a = visitEnd(row);
  const b = list ? scanEnd(list, target) : visitEnd(target);
  return withHistory(IDENTITY_STORES, "readwrite", async stores => {
    await checkWork(stores, work);
    requireCurrent(matchWork({ works: [work] }, a, b));
    const ends = [a, b];
    for (const end of ends) {
      const visit = await result(stores.chapters.get(end.url));
      if (end === b && list) {
        requireCurrent(list.entries.some(item => item.url === b.url && sameEndpoint(scanEnd(list, item), b)) &&
          (!visit || visit.sourceSeriesKey === end.key));
      } else {
        requireCurrent(visit && sameEndpoint(visitEnd(visit), end));
      }
      const previous = await result(stores.matches.index("urls").getAll(end.url));
      requireCurrent(!previous.some(pair => pair.sources.includes(a.key) && pair.sources.includes(b.key)));
    }
    await invalidateLinks(stores.continuations, work.members, false);
    stores.matches.add({ id: crypto.randomUUID(), sources: [a.key, b.key], urls: [a.url, b.url], ends });
  });
}

export function forgetMatch(work, id) {
  return withHistory(IDENTITY_STORES, "readwrite", async stores => {
    await checkWork(stores, work);
    const pair = await result(stores.matches.get(id));
    requireCurrent(pair && pair.sources.every(key => work.members.includes(key)));
    await invalidateLinks(stores.continuations, work.members, false);
    stores.matches.delete(id);
  });
}
