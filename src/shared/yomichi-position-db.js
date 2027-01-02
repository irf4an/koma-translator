import { notifyHistoryChanged, result, withHistory } from "./yomichi-store.js";
import { readingUrl } from "./yomichi-history.js";
import { validPosition } from "./yomichi-position.js";

const keyOf = row => [row.sourceSeriesKey, row.chapterKey];
export function readPositions(rows) {
  return withHistory(["positions"], "readonly", ({ positions }) =>
    Promise.all(rows.map(row => result(positions.get(keyOf(row))))));
}

export function positionState(url, checkBreak = false) {
  url = readingUrl(url);
  if (!url) return Promise.resolve(null);
  const stores = ["chapters", "positions"];
  if (checkBreak) stores.push("works", "summaries");
  return withHistory(stores, "readonly", async ({ chapters, positions, works, summaries }) => {
    const visit = await result(chapters.get(url));
    if (!visit) return null;
    const saved = await result(positions.get(keyOf(visit)));
    const state = { visit, revision: saved?.revision ?? 0, position: validPosition(saved) ? saved : null };
    const cutoff = Date.now() - 7 * 86400000;
    if (checkBreak && state.position && Math.max(visit.lastReadAt, saved.observedAt) <= cutoff) {
      const work = await result(works.index("members").get(visit.sourceSeriesKey));
      const keys = work?.members ?? [visit.sourceSeriesKey];
      const heads = await Promise.all(keys.map(key => result(summaries.get(key))));
      state.longBreak = heads.every(h => h?.latest.lastReadAt <= cutoff);
    }
    return state;
  });
}

// Keep a revision on forget to reject pending writes, even from another tab.
export async function changePosition(row, revision, point = null, reachedEnd = false) {
  const saved = await withHistory(["chapters", "positions", "continuations"], "readwrite", async ({ chapters, positions, continuations }) => {
    const [visit, old] = await Promise.all([
      result(chapters.get(row.chapterKey)), result(positions.get(keyOf(row))),
    ]);
    if (!visit || visit.sourceSeriesKey !== row.sourceSeriesKey || visit.lastReadAt !== row.lastReadAt ||
        (old?.revision ?? 0) !== revision || !Number.isSafeInteger(revision)) return false;
    const next = { sourceSeriesKey: visit.sourceSeriesKey, chapterKey: visit.chapterKey, revision: revision + 1 };
    if (point) {
      if (!validPosition(point) || point.sourceSeriesKey !== visit.sourceSeriesKey ||
          point.chapterKey !== visit.chapterKey || !Number.isSafeInteger(point.observedAt) ||
          point.observedAt < visit.lastReadAt || point.observedAt > Date.now() ||
          point.observedAt <= (old?.observedAt ?? 0)) return false;
      const { kind, adapter, version, observedAt, page, total, imageId, ratio } = point;
      Object.assign(next, { kind, adapter, version, observedAt },
        kind === "page" ? { page, total } : { imageId, ratio });
    } else next.observedAt = Date.now();
    if (point && reachedEnd) next.reachedEnd = true;
    if (!point || (old?.reachedEnd && !next.reachedEnd)) {
      const state = await result(continuations.get(visit.sourceSeriesKey));
      if (state?.primary === visit.chapterKey && state.hint) {
        delete state.hint;
        state.revision++;
        continuations.put(state);
      }
    }
    positions.put(next);
    return true;
  });
  if (saved) notifyHistoryChanged("progress");
  return saved;
}
