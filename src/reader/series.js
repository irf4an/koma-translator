// Pure helpers for grouping downloaded offline chapters by manga series
// and resolving chapter order & adjacent-chapter navigation.
import { normalizeChapterMode, stripChapterModeSuffix } from "../shared/chapter-db.js";

// Scope the series Read/Continue action without hiding the other edition's rows.
export function chaptersForReading(chapters, mode, toLang = "") {
  if (mode !== "original" && mode !== "translated") return chapters;
  return chapters.filter((chapter) => normalizeChapterMode(chapter.mode) === mode &&
    (mode === "original" || !toLang || chapter.toLang === toLang));
}

export function parseChapterNumber(chapterLabel = "", sourceUrl = "") {
  const label = String(chapterLabel || "").trim();
  const labelMatch = /(?:chapter|chap|ch\.?|episode|ep\.?|bab)\s*#?\s*(\d+(?:\.\d+)?)/i.exec(label);
  if (labelMatch) {
    const val = Number.parseFloat(labelMatch[1]);
    if (Number.isFinite(val)) return val;
  }
  const plainNum = /^#?\s*(\d+(?:\.\d+)?)\b/.exec(label);
  if (plainNum) {
    const val = Number.parseFloat(plainNum[1]);
    if (Number.isFinite(val)) return val;
  }
  const url = String(sourceUrl || "");
  if (url) {
    const urlMatch =
      /(?:chapter|chap|ch|episode|ep|bab)[-_./=]?(\d+(?:\.\d+)?)(?:[/&#?]|$)/i.exec(url);
    if (urlMatch) {
      const val = Number.parseFloat(urlMatch[1]);
      if (Number.isFinite(val)) return val;
    }
  }
  return null;
}

export function normalizeSeriesKey(chapter = {}) {
  const title = String(chapter.title || "Untitled")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
  const host = String(chapter.siteHost || "")
    .trim()
    .toLowerCase()
    .replace(/^www\./, "");
  return `${host}::${title}`;
}

export function compareChaptersAscending(a, b) {
  const numA = parseChapterNumber(a?.chapterLabel, a?.sourceUrl);
  const numB = parseChapterNumber(b?.chapterLabel, b?.sourceUrl);
  if (numA !== null && numB !== null && numA !== numB) {
    return numA - numB;
  }
  if (numA !== null && numB === null) return -1;
  if (numA === null && numB !== null) return 1;
  const timeA = Number(a?.createdAt) || Number(a?.updatedAt) || 0;
  const timeB = Number(b?.createdAt) || Number(b?.updatedAt) || 0;
  if (timeA !== timeB) return timeA - timeB;
  const modeA = normalizeChapterMode(a?.mode);
  const modeB = normalizeChapterMode(b?.mode);
  if (modeA !== modeB) return modeA === "translated" ? -1 : 1;
  return String(a?.chapterLabel || "").localeCompare(String(b?.chapterLabel || ""), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

export function isChapterComplete(chapter) {
  if (chapter?.status === "complete") return true;
  if (chapter?.status === "downloading") {
    const total = Number(chapter.pageCount) || 0;
    const done = Number(chapter.completedPages) || 0;
    if (total > 0 && done >= total) return true;
  }
  return false;
}

export function findIncompleteSource(chapters) {
  for (const chapter of chapters) {
    if (!chapter || isChapterComplete(chapter)) continue;
    try {
      const url = new URL(chapter.sourceUrl || stripChapterModeSuffix(chapter.id));
      if (url.protocol === "https:" || url.protocol === "http:") {
        return { chapter, href: url.href };
      }
    } catch {
      // Older records may have only a local ID. Try the next incomplete chapter.
    }
  }
  return null;
}

export function groupChaptersBySeries(chapters = []) {
  const map = new Map();
  for (const ch of Array.isArray(chapters) ? chapters : []) {
    if (!ch) continue;
    const key = normalizeSeriesKey(ch);
    let bucket = map.get(key);
    if (!bucket) {
      bucket = {
        key,
        title: String(ch.title || "Untitled").trim() || "Untitled",
        siteHost: String(ch.siteHost || "").trim(),
        chapters: [],
        totalBytes: 0,
        totalPages: 0,
        hasPartial: false,
        latestUpdatedAt: 0,
        coverBlob: null,
      };
      map.set(key, bucket);
    }
    bucket.chapters.push(ch);
    bucket.totalBytes += Number(ch.totalBytes) || 0;
    bucket.totalPages += Number(ch.completedPages) || Number(ch.pageCount) || 0;
    if (!isChapterComplete(ch)) bucket.hasPartial = true;
    const ts = Number(ch.updatedAt) || Number(ch.createdAt) || 0;
    if (ts > bucket.latestUpdatedAt) bucket.latestUpdatedAt = ts;
  }

  const seriesList = [];
  for (const bucket of map.values()) {
    bucket.chapters.sort(compareChaptersAscending);
    // Prefer the earliest chapter's cover (usually Chapter 1 carries the main series artwork).
    const coverOwner =
      bucket.chapters.find((c) => c.coverBlob && c.coverBlob.size > 0) ||
      bucket.chapters[0] ||
      null;
    bucket.coverBlob = coverOwner?.coverBlob || null;
    bucket.chapterCount = bucket.chapters.length;
    seriesList.push(bucket);
  }

  seriesList.sort((a, b) => {
    if (b.latestUpdatedAt !== a.latestUpdatedAt) return b.latestUpdatedAt - a.latestUpdatedAt;
    return a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
  });
  return seriesList;
}

export function findAdjacentChapters(chapters = [], activeChapterId = "") {
  if (!activeChapterId) {
    return { series: null, prevChapter: null, nextChapter: null, index: -1, total: 0 };
  }
  const seriesList = groupChaptersBySeries(chapters);
  for (const series of seriesList) {
    const activeChapter = series.chapters.find((c) => c.id === activeChapterId);
    if (activeChapter) {
      const activeMode = normalizeChapterMode(activeChapter.mode);
      const sameModeChapters = series.chapters.filter((c) =>
        normalizeChapterMode(c.mode) === activeMode &&
        (activeMode === "original" || c.toLang === activeChapter.toLang));
      const idx = sameModeChapters.findIndex((c) => c.id === activeChapterId);
      return {
        series,
        prevChapter: idx > 0 ? sameModeChapters[idx - 1] : null,
        nextChapter: idx + 1 < sameModeChapters.length ? sameModeChapters[idx + 1] : null,
        index: idx,
        total: sameModeChapters.length,
      };
    }
  }
  return { series: null, prevChapter: null, nextChapter: null, index: -1, total: 0 };
}
