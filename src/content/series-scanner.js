// Series page chapter scanner: extracts ordered chapter links, numbers, labels, and cover metadata
// directly from the active DOM of a manga/manhwa/manhua series main page.
import { normalizeChapterId } from "../shared/chapter-db.js";
import { cleanTitleForCoverSearch, extractPageCoverUrl } from "../shared/cover-fetcher.js";
import { classifyPageUrl, isLikelySeriesPageUrl } from "./chapter-gate.js";

const CHAPTER_TEXT_MATCH_RE =
  /(?:^|\b)(?:chapter|chap\.?|ch\.?|episode|ep\.?|bab|vol\.?\s*\d+(?:\.\d+)?\s*(?:ch\.?|chapter))\s*#?\s*(\d+(?:\.\d+)?)\b/i;
const CHAPTER_ANCHOR_RE =
  /(?:chapter|chap\.?|ch\.?|episode|ep\.?|bab|vol\.?\s*\d+\s*ch\.?)\s*#?\s*\d+/i;
const CHAPTER_URL_NUM_RE =
  /(?:\/(?:chapter|chap|ch|episode|ep|bab)[-_./]?|[-_](?:chapter|chap|ch|episode|ep)[-_.]?)(\d+(?:[._]\d+)?)(?:[/?#-]|$)/i;
const CHAPTER_PATH_HINT_RE =
  /(?:^|\/)(?:read|reader|viewer|chapter|chapters|ch|episode|episodes|ep|bab)(?:\/|[-_.]\d|$)/i;
const DATE_NOISE_RE =
  /\b(?:\d+\s*(?:sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|wk|wks|week|weeks|mo|mos|month|months|yr|yrs|year|years)\s+ago|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{2,4})?|\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|yesterday|today|new)\b/gi;
const SITE_SUFFIX_RE =
  /\s+[|—–-]\s+(?:mangafire|mangadex|mangaplus|webtoon|webtoons|komiku|kiryuu|bato|mangapark|asura|flame\s*scans|reaper\s*scans|comick|mangakakalot|manganato|mangabat|read\s+manga\s+online|manga\s+reader|free\s+manga).*$/i;
const DECORATIVE_CONTAINER_RE =
  /(?:^|[^a-z0-9])(?:related|recommend|recommended|popular|trending|sidebar|widget|navbar|header|footer|comment|comments|breadcrumb|breadcrumbs|pagination|ads|advert|banner|promo|carousel|swiper|similar|history|bookmark)(?:[^a-z0-9]|$)/i;
const SKIP_TAG_NAMES = new Set(["HEADER", "NAV", "FOOTER", "ASIDE"]);

function cleanTitleText(raw = "") {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/^read\s+/i, "")
    .replace(SITE_SUFFIX_RE, "")
    .trim();
}

export function extractChapterNumber(text = "", url = "") {
  const cleanText = String(text || "").replace(/\s+/g, " ").trim();
  const textMatch = cleanText.match(CHAPTER_TEXT_MATCH_RE);
  if (textMatch) {
    const val = Number(textMatch[1]);
    if (Number.isFinite(val)) return val;
  }

  if (url) {
    let target = String(url);
    try {
      const parsed = new URL(target);
      target = parsed.pathname;
      const queryNum =
        parsed.searchParams.get("chapter") ||
        parsed.searchParams.get("ep") ||
        parsed.searchParams.get("episode_no") ||
        parsed.searchParams.get("ch");
      if (queryNum && /^\d+(?:\.\d+)?$/.test(queryNum)) {
        const val = Number(queryNum);
        if (Number.isFinite(val)) return val;
      }
    } catch {
      // Keep raw string fallback.
    }
    const urlMatch = target.match(CHAPTER_URL_NUM_RE);
    if (urlMatch) {
      const val = Number(urlMatch[1].replace("_", "."));
      if (Number.isFinite(val)) return val;
    }
  }

  const standalone = cleanText.match(/^(?:no\.?|#)?\s*(\d+(?:\.\d+)?)$/i);
  if (standalone) {
    const val = Number(standalone[1]);
    if (Number.isFinite(val)) return val;
  }

  return null;
}

export function formatScannedChapterLabel(rawText = "", chapterNumber = null, index = 0) {
  let text = String(rawText || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(DATE_NOISE_RE, " ")
    .replace(/\b(?:en|id|jp|ja|kr|ko|fr|es|pt-br|pt|de|ru|vi|th)\b(?=\s*$)/i, " ")
    .replace(/\s*[•·|]+\s*/g, " — ")
    .replace(/\s+/g, " ")
    .replace(/^[\s—–:|\-]+|[\s—–:|\-]+$/g, "")
    .trim();

  if (chapterNumber !== null && Number.isFinite(chapterNumber)) {
    const prefix = `Chapter ${chapterNumber}`;
    if (!text) return prefix;

    // Strip redundant leading "Ch. X" / "Chapter X" / "Vol. Y Ch. X" / bare "X".
    let rest = text
      .replace(/^(?:vol\.?\s*\d+(?:\.\d+)?\s*)?(?:chapter|chap\.?|ch\.?|episode|ep\.?|bab)\s*#?\s*\d+(?:\.\d+)?\s*(?:[:—–-]\s*)?/i, "")
      .replace(/^#?\d+(?:\.\d+)?\s*(?:[:—–-]\s*)?/, "")
      .replace(/^[\s—–:|\-]+|[\s—–:|\-]+$/g, "")
      .trim();

    // Drop duplicate language/country tags or overly long trailing metadata noise.
    if (!rest || /^[\W_]+$/.test(rest) || rest.length <= 1) return prefix;
    if (rest.length > 34) {
      rest = `${rest.slice(0, 33).trimEnd()}…`;
    }
    const combined = `${prefix} — ${rest}`;
    return combined.length <= 48 ? combined : `${combined.slice(0, 47).trimEnd()}…`;
  }

  if (!text) return `Chapter ${index + 1}`;
  return text.length <= 48 ? text : `${text.slice(0, 47).trimEnd()}…`;
}

export function parseChapterRangeSelection(rangeExpr, chapters = []) {
  const selected = new Set();
  const expr = String(rangeExpr || "").trim();
  if (!expr || !Array.isArray(chapters) || !chapters.length) return selected;

  const parts = expr
    .split(/[,;\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  for (const part of parts) {
    const rangeMatch = part.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
    if (rangeMatch) {
      const a = Number(rangeMatch[1]);
      const b = Number(rangeMatch[2]);
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      const min = Math.min(a, b);
      const max = Math.max(a, b);
      for (let i = 0; i < chapters.length; i += 1) {
        const ch = chapters[i];
        const key = typeof ch.number === "number" && Number.isFinite(ch.number) ? ch.number : i + 1;
        if (key >= min && key <= max) selected.add(ch.id);
      }
      continue;
    }

    const singleMatch = part.match(/^(\d+(?:\.\d+)?)$/);
    if (singleMatch) {
      const val = Number(singleMatch[1]);
      if (!Number.isFinite(val)) continue;
      for (let i = 0; i < chapters.length; i += 1) {
        const ch = chapters[i];
        const key = typeof ch.number === "number" && Number.isFinite(ch.number) ? ch.number : i + 1;
        if (key === val) selected.add(ch.id);
      }
    }
  }

  return selected;
}

function getAttr(el, name) {
  if (!el) return "";
  if (typeof el.getAttribute === "function") return String(el.getAttribute(name) || "");
  if (el.attributes && name in el.attributes) return String(el.attributes[name] || "");
  return "";
}

function parseInlineStyleHidden(styleText = "") {
  const s = String(styleText || "").toLowerCase();
  if (!s) return false;
  return /\bdisplay\s*:\s*none\b/.test(s) || /\bvisibility\s*:\s*hidden\b/.test(s);
}

function isElementHidden(el, doc) {
  let cur = el;
  const view = doc?.defaultView || (typeof window !== "undefined" ? window : null);
  let depth = 0;
  while (cur && depth < 16) {
    if (cur.hidden === true) return true;
    if (getAttr(cur, "hidden") !== "" || cur.hasAttribute?.("hidden")) return true;
    if (getAttr(cur, "aria-hidden").toLowerCase() === "true") return true;
    if (parseInlineStyleHidden(getAttr(cur, "style"))) return true;
    if (view && typeof view.getComputedStyle === "function" && cur.nodeType === 1) {
      try {
        const cs = view.getComputedStyle(cur);
        if (cs && (cs.display === "none" || cs.visibility === "hidden")) return true;
      } catch {
        // Ignore non-Element mocks.
      }
    }
    cur = cur.parentElement || cur.parentNode || null;
    if (cur && cur.nodeType && cur.nodeType !== 1) break;
    depth += 1;
  }
  return false;
}

function isInDecorativeOrNavContainer(el) {
  let cur = el;
  let depth = 0;
  while (cur && depth < 14) {
    const tag = String(cur.tagName || "").toUpperCase();
    if (SKIP_TAG_NAMES.has(tag)) return true;
    const role = getAttr(cur, "role").toLowerCase();
    if (role === "navigation" || role === "banner" || role === "contentinfo" || role === "complementary") {
      return true;
    }
    const cls = typeof cur.className === "string" ? cur.className : getAttr(cur, "class");
    const id = String(cur.id || getAttr(cur, "id") || "");
    if (cur !== el && (DECORATIVE_CONTAINER_RE.test(cls) || DECORATIVE_CONTAINER_RE.test(id))) {
      return true;
    }
    cur = cur.parentElement || cur.parentNode || null;
    if (cur && cur.nodeType && cur.nodeType !== 1) break;
    depth += 1;
  }
  return false;
}

export function extractSeriesTitleFromDocument(doc, pageUrl = "") {
  if (!doc) return "";

  const headings = typeof doc.querySelectorAll === "function" ? [...doc.querySelectorAll("h1")] : [];
  for (const h1 of headings) {
    if (isElementHidden(h1, doc)) continue;
    if (isInDecorativeOrNavContainer(h1)) continue;
    const cleaned = cleanTitleForCoverSearch(cleanTitleText(h1.textContent || ""));
    if (cleaned && cleaned.length >= 2) return cleaned;
  }

  const ogTitle =
    typeof doc.querySelector === "function"
      ? doc.querySelector('meta[property="og:title"]')?.getAttribute?.("content") || ""
      : "";
  if (ogTitle) {
    const cleaned = cleanTitleForCoverSearch(cleanTitleText(ogTitle));
    if (cleaned && cleaned.length >= 2) return cleaned;
  }

  const docTitle = cleanTitleForCoverSearch(cleanTitleText(doc.title || ""));
  if (docTitle && docTitle.length >= 2) return docTitle;

  try {
    const parsed = new URL(pageUrl);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1] || "";
    const stripped = last.replace(/^(?=[a-z0-9]*\d)[a-z0-9]{4,7}-(?=[a-z])/i, "");
    return cleanTitleForCoverSearch(stripped.replace(/[-_]+/g, " "));
  } catch {
    return "";
  }
}

function getAnchorRawText(anchor) {
  const titleAttr = getAttr(anchor, "title").trim();
  const textContent = String(anchor?.textContent || "").replace(/\s+/g, " ").trim();
  if (textContent && titleAttr && titleAttr.length > textContent.length && titleAttr.length <= 80) {
    return titleAttr;
  }
  return textContent || titleAttr;
}

function isBetterLabelCandidate(nextRaw, prevRaw) {
  const nextLen = String(nextRaw || "").length;
  const prevLen = String(prevRaw || "").length;
  if (!prevLen && nextLen) return true;
  if (!nextLen) return false;
  // Prefer richer labels over bare numbers, while avoiding massive multi-line card dumps.
  const prevHasWord = /[a-z]/i.test(prevRaw);
  const nextHasWord = /[a-z]/i.test(nextRaw);
  if (!prevHasWord && nextHasWord) return true;
  if (nextLen > prevLen && nextLen <= 56) return true;
  return false;
}

export function scanSeriesChaptersFromDocument(doc, pageUrl = "") {
  const seriesUrl = normalizeChapterId(pageUrl);
  let pageOrigin = "";
  let siteHost = "";
  try {
    const parsed = new URL(pageUrl);
    pageOrigin = parsed.origin;
    siteHost = parsed.hostname.toLowerCase();
  } catch {
    return { seriesTitle: "", siteHost: "", seriesUrl, pageCoverUrl: "", chapters: [] };
  }

  const seriesTitle = extractSeriesTitleFromDocument(doc, pageUrl);
  const pageCoverUrl = extractPageCoverUrl(doc, pageUrl);

  const anchors = typeof doc?.querySelectorAll === "function" ? [...doc.querySelectorAll("a[href]")] : [];
  const byId = new Map();
  let domIndex = 0;

  for (const anchor of anchors) {
    const rawHref = getAttr(anchor, "href").trim();
    if (!rawHref || /^(?:javascript|mailto|tel|#):/i.test(rawHref) || rawHref.startsWith("#")) {
      continue;
    }
    if (isInDecorativeOrNavContainer(anchor)) continue;
    if (isElementHidden(anchor, doc)) continue;

    let absUrl;
    let parsedHref;
    try {
      parsedHref = new URL(rawHref, pageUrl);
      if (parsedHref.protocol !== "http:" && parsedHref.protocol !== "https:") continue;
      if (pageOrigin && parsedHref.origin !== pageOrigin) continue;
      absUrl = parsedHref.href;
    } catch {
      continue;
    }

    const id = normalizeChapterId(absUrl);
    if (!id || id === seriesUrl) continue;

    const rawText = getAnchorRawText(anchor);
    const dataNumAttr =
      getAttr(anchor, "data-number") ||
      getAttr(anchor?.parentElement, "data-number") ||
      getAttr(anchor, "data-chapter");

    const isReaderUrl = classifyPageUrl(absUrl) === "reader";
    const looksLikeChapterText = CHAPTER_ANCHOR_RE.test(rawText);
    const hasDataNumHint =
      Boolean(dataNumAttr && /^\d+(?:\.\d+)?$/.test(dataNumAttr)) &&
      CHAPTER_PATH_HINT_RE.test(parsedHref.pathname || "");

    if (!isReaderUrl && !looksLikeChapterText && !hasDataNumHint) continue;

    let chNum = extractChapterNumber(rawText, absUrl);
    if (chNum === null && dataNumAttr && /^\d+(?:\.\d+)?$/.test(dataNumAttr)) {
      const parsedNum = Number(dataNumAttr);
      if (Number.isFinite(parsedNum)) chNum = parsedNum;
    }

    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, {
        id,
        url: absUrl,
        number: chNum,
        rawText,
        domOrder: domIndex++,
      });
    } else {
      if (existing.number === null && chNum !== null) existing.number = chNum;
      if (isBetterLabelCandidate(rawText, existing.rawText)) {
        existing.rawText = rawText;
      }
    }
  }

  let items = [...byId.values()];
  const hasAnyNumbers = items.some((it) => typeof it.number === "number" && Number.isFinite(it.number));

  if (hasAnyNumbers) {
    items.sort((a, b) => {
      const aNum = typeof a.number === "number" && Number.isFinite(a.number);
      const bNum = typeof b.number === "number" && Number.isFinite(b.number);
      if (aNum && bNum) {
        if (a.number !== b.number) return a.number - b.number;
        return a.domOrder - b.domOrder;
      }
      if (aNum) return -1;
      if (bNum) return 1;
      return a.domOrder - b.domOrder;
    });
  } else if (items.length >= 2) {
    // No explicit chapter numbers: if labels look descending numerically, reverse them.
    const leadingNums = items
      .map((it) => {
        const m = String(it.rawText || "").match(/\d+(?:\.\d+)?/);
        return m ? Number(m[0]) : null;
      })
      .filter((v) => v !== null);
    if (leadingNums.length >= 2 && leadingNums[0] > leadingNums[leadingNums.length - 1]) {
      items.reverse();
    }
  }

  const chapters = items.map((it, idx) => ({
    id: it.id,
    url: it.url,
    number: it.number,
    label: formatScannedChapterLabel(it.rawText, it.number, idx),
  }));

  return {
    seriesTitle,
    siteHost,
    seriesUrl,
    pageCoverUrl,
    chapters,
  };
}

export function hasScrapableSeriesChapters(doc, pageUrl = "") {
  if (isLikelySeriesPageUrl(pageUrl)) return true;
  if (!doc || !pageUrl) return false;
  return scanSeriesChaptersFromDocument(doc, pageUrl).chapters.length >= 2;
}
