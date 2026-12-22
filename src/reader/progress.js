// Local reading progress persistence for Offline Reader (per-series and per-chapter).

export const PROGRESS_STORAGE_KEY = "koma_reader_progress_v1";

function getDefaultStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function formatShortChapterLabel(label = "") {
  const clean = String(label || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const chMatch = clean.match(/^(?:chapter|chap\.?|bab)\s*#?\s*(.+)$/i);
  if (chMatch) return `Ch. ${chMatch[1].trim()}`;
  const epMatch = clean.match(/^(?:episode|ep\.?)\s*#?\s*(.+)$/i);
  if (epMatch) return `Ep. ${epMatch[1].trim()}`;
  return clean;
}

export function readProgressMap(storage = getDefaultStorage()) {
  const empty = { series: {}, chapters: {} };
  if (!storage) return empty;
  try {
    const raw = storage.getItem(PROGRESS_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    return {
      series: parsed && typeof parsed.series === "object" && parsed.series ? parsed.series : {},
      chapters: parsed && typeof parsed.chapters === "object" && parsed.chapters ? parsed.chapters : {},
    };
  } catch {
    return empty;
  }
}

function writeProgressMap(map, storage = getDefaultStorage()) {
  if (!storage) return;
  try {
    storage.setItem(PROGRESS_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

export function migrateLanguageProgress(chapters, storage = getDefaultStorage()) {
  const map = readProgressMap(storage);
  let changed = false;
  for (const { id, legacyId } of chapters) {
    if (!legacyId || !map.chapters[legacyId]) continue;
    map.chapters[id] ??= map.chapters[legacyId];
    delete map.chapters[legacyId];
    for (const entry of Object.values(map.series)) {
      if (entry?.chapterId === legacyId) entry.chapterId = id;
    }
    changed = true;
  }
  if (changed) writeProgressMap(map, storage);
}

export function saveReadingProgress(
  { seriesKey = "", chapterId = "", pageIndex = 0, totalPages = 0 } = {},
  storage = getDefaultStorage(),
) {
  const cleanChapterId = String(chapterId || "").trim();
  if (!cleanChapterId) return null;

  const safeTotal = Math.max(0, Math.floor(Number(totalPages) || 0));
  const rawIdx = Math.max(0, Math.floor(Number(pageIndex) || 0));
  const safeIdx = safeTotal > 0 ? Math.min(safeTotal - 1, rawIdx) : rawIdx;
  const updatedAt = Date.now();

  const map = readProgressMap(storage);
  const chapterEntry = { pageIndex: safeIdx, totalPages: safeTotal, updatedAt };
  map.chapters[cleanChapterId] = chapterEntry;

  const cleanSeriesKey = String(seriesKey || "").trim();
  if (cleanSeriesKey) {
    map.series[cleanSeriesKey] = {
      chapterId: cleanChapterId,
      pageIndex: safeIdx,
      totalPages: safeTotal,
      updatedAt,
    };
  }

  writeProgressMap(map, storage);
  return chapterEntry;
}

export function getChapterReadingProgress(chapterId, storage = getDefaultStorage()) {
  const cleanId = String(chapterId || "").trim();
  if (!cleanId) return null;
  const map = readProgressMap(storage);
  const entry = map.chapters[cleanId];
  if (!entry || typeof entry !== "object") return null;
  const pageIndex = Math.max(0, Math.floor(Number(entry.pageIndex) || 0));
  const totalPages = Math.max(0, Math.floor(Number(entry.totalPages) || 0));
  return {
    pageIndex,
    totalPages,
    updatedAt: Number(entry.updatedAt) || 0,
  };
}

export function getSeriesReadingProgress(series, storage = getDefaultStorage()) {
  if (!series || !series.key || !Array.isArray(series.chapters) || !series.chapters.length) {
    return null;
  }
  const map = readProgressMap(storage);
  const entry = map.series[series.key];
  if (!entry || !entry.chapterId) return null;

  const chapter = series.chapters.find((ch) => ch.id === entry.chapterId) || null;
  if (!chapter) return null;

  const chEntry = map.chapters[chapter.id] || entry;
  const pageIndex = Math.max(0, Math.floor(Number(chEntry.pageIndex) || 0));
  const totalPages = Math.max(
    0,
    Math.floor(Number(chEntry.totalPages) || Number(chapter.pageCount) || 0),
  );

  return {
    chapter,
    pageIndex: totalPages > 0 ? Math.min(totalPages - 1, pageIndex) : pageIndex,
    totalPages,
    updatedAt: Number(chEntry.updatedAt) || Number(entry.updatedAt) || 0,
  };
}

export function clearChapterReadingProgress(
  chapterId,
  seriesKey = "",
  storage = getDefaultStorage(),
) {
  const cleanId = String(chapterId || "").trim();
  if (!cleanId) return;
  const map = readProgressMap(storage);
  delete map.chapters[cleanId];
  if (seriesKey && map.series[seriesKey]?.chapterId === cleanId) {
    delete map.series[seriesKey];
  } else {
    for (const [k, v] of Object.entries(map.series)) {
      if (v?.chapterId === cleanId) delete map.series[k];
    }
  }
  writeProgressMap(map, storage);
}

export function clearSeriesReadingProgress(
  seriesKey,
  chapterIds = [],
  storage = getDefaultStorage(),
) {
  const map = readProgressMap(storage);
  if (seriesKey) delete map.series[seriesKey];
  for (const id of chapterIds) {
    if (id) delete map.chapters[id];
  }
  writeProgressMap(map, storage);
}

export function migrateSeriesReadingProgress(oldKey, newKey, storage = getDefaultStorage()) {
  if (!oldKey || !newKey || oldKey === newKey) return;
  const map = readProgressMap(storage);
  if (map.series[oldKey]) {
    map.series[newKey] = map.series[oldKey];
    delete map.series[oldKey];
    writeProgressMap(map, storage);
  }
}

export function clearAllReadingProgress(storage = getDefaultStorage()) {
  if (!storage) return;
  try {
    storage.removeItem(PROGRESS_STORAGE_KEY);
  } catch {}
}
