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
  /\b(?:\d+\s*(?:sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|wk|wks|week|weeks|mo|mos|month|months|yr|yrs|year|years)\s+ago|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{2,4})?|\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|yesterday|today|last\s+read|unread)\b|\b\d+\s*(?:s|m|h|d|w|mo|y)\b(?=\s*$)/gi;
const CUSTOM_PREFIX_NUM_RE =
  /^(?!vol(?:ume)?\b|season\b|book\b|part\b)([A-Za-z][A-Za-z'-]{1,15})\s+#?0*(\d+(?:\.\d+)?)(?:\s|$|[:—–\-|])/i;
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

  // Series-specific chapter labels such as "Hunt 1", "Tale 12", "Lesson 5", "Log 3".
  const cleanedForCustom = cleanText.replace(DATE_NOISE_RE, " ").replace(/\s+/g, " ").trim();
  const customMatch = cleanedForCustom.match(CUSTOM_PREFIX_NUM_RE);
  if (customMatch) {
    const val = Number(customMatch[2]);
    if (Number.isFinite(val)) return val;
  }

  return null;
}

export function formatScannedChapterLabel(rawText = "", chapterNumber = null, index = 0) {
  let text = String(rawText || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(DATE_NOISE_RE, " ")
    .replace(DATE_NOISE_RE, " ")
    .replace(/\b(?:en|id|jp|ja|kr|ko|fr|es|pt-br|pt|de|ru|vi|th)\b(?=\s*$)/i, " ")
    .replace(/\s*[•·|]+\s*/g, " — ")
    .replace(/\s+/g, " ")
    .replace(/^[\s—–:|\-]+|[\s—–:|\-]+$/g, "")
    .trim();

  if (chapterNumber !== null && Number.isFinite(chapterNumber)) {
    const prefix = `Chapter ${chapterNumber}`;
    if (!text) return prefix;

    // Preserve concise custom chapter names like "Hunt 1" or "Hunt 106" without redundant "Chapter 1 —".
    const exactCustom = text.match(/^(?!chapter\b|chap\b|ch\b|episode\b|ep\b|bab\b|vol(?:ume)?\b)([A-Za-z][A-Za-z'-]{1,15})\s+#?0*(\d+(?:\.\d+)?)$/i);
    if (exactCustom && Number(exactCustom[2]) === chapterNumber) {
      return `${exactCustom[1]} ${chapterNumber}`;
    }

    // Strip redundant leading "Ch. X" / "Chapter X" / "Vol. Y Ch. X" / "Vol Y -" / bare "X".
    let rest = text
      .replace(/^(?:vol\.?\s*\d+(?:\.\d+)?\s*)?(?:chapter|chap\.?|ch\.?|episode|ep\.?|bab)\s*#?\s*\d+(?:\.\d+)?\s*(?:[:—–-]\s*)?/i, "")
      .replace(/^#?\d+(?:\.\d+)?\s*(?:[:—–-]\s*)?/, "")
      .replace(/^(?:vol(?:ume)?\.?\s*\d+(?:\.\d+)?)\s*(?:[:—–-]\s*)?/i, "")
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

export function isElementHidden(el, doc, checked) {
  let cur = el;
  const view = doc?.defaultView || (typeof window !== "undefined" ? window : null);
  let depth = 0;
  while (cur && depth < 16) {
    // A caller may share the per-element checks within one synchronous scan.
    // Cache only this node, not its ancestry (the traversal depth is bounded).
    if (checked?.has(cur)) {
      cur = cur.parentElement;
      depth++;
      continue;
    }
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
    checked?.add(cur);
    cur = cur.parentElement || cur.parentNode || null;
    if (cur && cur.nodeType && cur.nodeType !== 1) break;
    depth += 1;
  }
  return false;
}

export function isInDecorativeOrNavContainer(el, stopBefore, checkedAncestors) {
  let cur = el;
  let depth = 0;
  while (cur && cur !== stopBefore && depth < 14) {
    // Only reuse checks made in the ancestor role. The element itself
    // has different class/id rules.
    if (cur !== el && checkedAncestors?.has(cur)) {
      cur = cur.parentElement;
      depth++;
      continue;
    }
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
    if (cur !== el) checkedAncestors?.add(cur);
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

const MANGAPLUS_HOST_RE = /(?:^|\.)mangaplus\.shueisha\.co\.jp$/i;
const MANGAPLUS_APP_LINK_RE = /(?:app\.adjust\.com|play\.google\.com|apps\.apple\.com)/i;

function isMangaPlusHost(siteHost = "") {
  return MANGAPLUS_HOST_RE.test(String(siteHost || "").trim());
}

function isMangaPlusLockedItem(item) {
  let cur = item;
  let depth = 0;
  while (cur && depth < 6) {
    const tag = String(cur.tagName || "").toUpperCase();
    const cls = typeof cur.className === "string" ? cur.className : getAttr(cur, "class");
    if (cur !== item && /ChapterList-module_separator/i.test(cls)) return true;
    if (tag === "A") {
      const href = getAttr(cur, "href");
      if (MANGAPLUS_APP_LINK_RE.test(href)) return true;
    }
    cur = cur.parentElement || cur.parentNode || null;
    if (cur && cur.nodeType && cur.nodeType !== 1) break;
    depth += 1;
  }
  return false;
}

function extractMangaPlusChapterId(item) {
  if (!item) return "";
  if (typeof item.querySelector === "function") {
    const commentLink = item.querySelector('a[href*="/comments/"]');
    const commentHref = getAttr(commentLink, "href");
    const commentMatch = commentHref.match(/\/comments\/(\d+)/i);
    if (commentMatch) return commentMatch[1];

    const viewerLink = item.querySelector('a[href*="/viewer/"]');
    const viewerHref = getAttr(viewerLink, "href");
    const viewerMatch = viewerHref.match(/\/viewer\/(\d+)/i);
    if (viewerMatch) return viewerMatch[1];
  }

  const imgs = typeof item.querySelectorAll === "function" ? [...item.querySelectorAll("img")] : [];
  for (const img of imgs) {
    for (const raw of [getAttr(img, "data-src"), getAttr(img, "src")]) {
      const m = raw.match(/\/chapter\/(\d+)\//i);
      if (m) return m[1];
    }
  }
  return "";
}

function extractMangaPlusChapterNumber(nameText = "", titleText = "") {
  const cleanName = String(nameText || "").replace(/\s+/g, " ").trim();
  const hashNum = cleanName.match(/^#?\s*0*(\d+(?:\.\d+)?)$/);
  if (hashNum) {
    const val = Number(hashNum[1]);
    if (Number.isFinite(val)) return val;
  }
  const fromName = extractChapterNumber(cleanName, "");
  if (fromName !== null) return fromName;
  return extractChapterNumber(titleText, "");
}

function extractMangaPlusCoverUrl(doc, pageUrl = "") {
  if (!doc || typeof doc.querySelector !== "function") return "";
  const coverImg = doc.querySelector('img[class*="TitleDetailHeader-module_coverImage"]');
  if (!coverImg) return "";
  for (const raw of [getAttr(coverImg, "data-src"), getAttr(coverImg, "src")]) {
    const trimmed = String(raw || "").trim();
    if (!trimmed || /^(?:data|blob|javascript):/i.test(trimmed)) continue;
    try {
      const parsed = new URL(trimmed, pageUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.href;
    } catch {}
  }
  return "";
}

function scanMangaPlusChapters(doc, pageUrl, { pageOrigin, siteHost, seriesUrl, seriesTitle, pageCoverUrl }) {
  if (!doc || typeof doc.querySelectorAll !== "function") return null;
  let rows = [...doc.querySelectorAll('[class*="ChapterListItem-module_chapterListItem"]')];
  if (!rows.length) {
    rows = [...doc.querySelectorAll('[class*="chapterListItem"]')];
  }
  if (!rows.length) return null;

  const byId = new Map();
  let domOrder = 0;
  let lockedCount = 0;

  for (const row of rows) {
    if (isElementHidden(row, doc)) continue;
    if (isMangaPlusLockedItem(row)) {
      lockedCount += 1;
      continue;
    }
    const chapterId = extractMangaPlusChapterId(row);
    if (!chapterId) continue;

    const absUrl = `${pageOrigin}/viewer/${chapterId}`;
    const id = normalizeChapterId(absUrl);
    if (!id || id === seriesUrl) continue;

    const nameEl = typeof row.querySelector === "function"
      ? row.querySelector('[class*="ChapterListItem-module_name"]')
      : null;
    const titleEl = typeof row.querySelector === "function"
      ? row.querySelector('[class*="ChapterListItem-module_title"]')
      : null;
    const nameText = String(nameEl?.textContent || "").replace(/\s+/g, " ").trim();
    const titleText = String(titleEl?.textContent || "").replace(/\s+/g, " ").trim();
    const chNum = extractMangaPlusChapterNumber(nameText, titleText);
    const rawText = titleText || nameText;

    if (!byId.has(id)) {
      byId.set(id, {
        id,
        url: absUrl,
        number: chNum,
        rawText,
        domOrder: domOrder++,
      });
    }
  }

  const items = [...byId.values()];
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
  }

  const chapters = items.map((it, idx) => ({
    id: it.id,
    url: it.url,
    number: it.number,
    label: formatScannedChapterLabel(it.rawText, it.number, idx),
  }));

  const cover = extractMangaPlusCoverUrl(doc, pageUrl) || pageCoverUrl;

  return {
    seriesTitle,
    siteHost,
    seriesUrl,
    pageCoverUrl: cover,
    chapters,
    lockedCount,
  };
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
    return { seriesTitle: "", siteHost: "", seriesUrl, pageCoverUrl: "", chapters: [], lockedCount: 0 };
  }

  const seriesTitle = extractSeriesTitleFromDocument(doc, pageUrl);
  const pageCoverUrl = extractPageCoverUrl(doc, pageUrl);

  if (isMangaPlusHost(siteHost)) {
    const mpResult = scanMangaPlusChapters(doc, pageUrl, {
      pageOrigin,
      siteHost,
      seriesUrl,
      seriesTitle,
      pageCoverUrl,
    });
    if (mpResult && (mpResult.chapters.length > 0 || mpResult.lockedCount > 0)) {
      return mpResult;
    }
  }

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

    let rawText = getAnchorRawText(anchor);
    let version;
    if (/(^|\.)mangafire\.to$/.test(siteHost)) {
      // MangaFire concatenates adjacent chapter, badge and volume spans.
      const text = String(anchor.textContent || "").trim();
      const chapter = text.match(/^ch(?:apter)?\.?\s*#?(\d+(?:\.\d+)?)/i);
      if (chapter) {
        const suffix = text.slice(chapter[0].length).trim();
        const badge = suffix.match(/^(unofficial|official)\b/i);
        if (badge || /^ch\./i.test(text)) {
          version = badge?.[1].toLowerCase() === "official" ? "Official" : "Unofficial";
          const detail = suffix.slice(badge?.[0].length || 0).replace(/^[\s—–-]+/, "");
          if (badge) rawText = ["Chapter " + chapter[1], version, detail].filter(Boolean).join(" — ");
        }
      }
    }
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
        ...(version && { version }),
        domOrder: domIndex++,
      });
    } else {
      if (version) existing.version = version;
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
    ...(it.version && { version: it.version }),
    label: formatScannedChapterLabel(it.rawText, it.number, idx),
  }));

  return {
    seriesTitle,
    siteHost,
    seriesUrl,
    pageCoverUrl,
    chapters,
    lockedCount: 0,
  };
}

export function hasScrapableSeriesChapters(doc, pageUrl = "") {
  if (isLikelySeriesPageUrl(pageUrl)) return true;
  if (!doc || !pageUrl) return false;
  return scanSeriesChaptersFromDocument(doc, pageUrl).chapters.length >= 2;
}

const MAX_DEFAULT_SCAN_PAGES = 30;
const PAGE_CHANGE_TIMEOUT_MS = 4000;
const LOAD_MORE_RE = /^(?:load\s+more|show\s+more|show\s+all|view\s+all|more\s+chapters)\b/i;

export function mergeScannedChapterLists(lists = []) {
  const byId = new Map();
  let order = 0;

  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const ch of list) {
      if (!ch?.id || !ch?.url) continue;
      const existing = byId.get(ch.id);
      if (!existing) {
        byId.set(ch.id, {
          id: ch.id,
          url: ch.url,
          number: typeof ch.number === "number" && Number.isFinite(ch.number) ? ch.number : null,
          label: String(ch.label || ""),
          ...(ch.version && { version: ch.version }),
          order: order++,
        });
      } else {
        if (existing.number === null && typeof ch.number === "number" && Number.isFinite(ch.number)) {
          existing.number = ch.number;
        }
        if (isBetterLabelCandidate(ch.label, existing.label)) {
          existing.label = String(ch.label || existing.label);
        }
      }
    }
  }

  const items = [...byId.values()];
  const hasAnyNumbers = items.some((it) => typeof it.number === "number" && Number.isFinite(it.number));
  if (hasAnyNumbers) {
    items.sort((a, b) => {
      const aNum = typeof a.number === "number" && Number.isFinite(a.number);
      const bNum = typeof b.number === "number" && Number.isFinite(b.number);
      if (aNum && bNum) {
        if (a.number !== b.number) return a.number - b.number;
        return a.order - b.order;
      }
      if (aNum) return -1;
      if (bNum) return 1;
      return a.order - b.order;
    });
  }

  return items.map(({ order, ...chapter }) => chapter);
}

function isControlDisabled(el) {
  if (!el) return true;
  if (el.disabled === true) return true;
  if (getAttr(el, "disabled") !== "" || el.hasAttribute?.("disabled")) return true;
  if (getAttr(el, "aria-disabled").toLowerCase() === "true") return true;
  const cls = typeof el.className === "string" ? el.className : getAttr(el, "class");
  return /(?:^|\s)(?:disabled|is-disabled)(?:\s|$)/i.test(cls);
}

function isPaginationActiveControl(el) {
  if (!el) return false;
  if (getAttr(el, "aria-current").toLowerCase() === "page") return true;
  if (getAttr(el, "aria-pressed").toLowerCase() === "true") return true;
  const cls = typeof el.className === "string" ? el.className : getAttr(el, "class");
  return /(?:^|\s)(?:active|is-active|current|control--primary)(?:\s|$)/i.test(cls);
}

export function findPaginationContainer(doc) {
  if (!doc || typeof doc.querySelectorAll !== "function") return null;
  const selectors = [
    'nav.pagination',
    'nav[aria-label*="pagin" i]',
    '.pagination',
    '[class*="paginat"]',
    '[role="navigation"][aria-label*="pagin" i]',
  ];
  const seen = new Set();
  for (const sel of selectors) {
    let nodes = [];
    try {
      nodes = [...doc.querySelectorAll(sel)];
    } catch {
      continue;
    }
    for (const node of nodes) {
      if (!node || seen.has(node)) continue;
      seen.add(node);
      if (isElementHidden(node, doc)) continue;
      const controls = typeof node.querySelectorAll === "function"
        ? [...node.querySelectorAll("button, a")]
        : [];
      const hasNumeric = controls.some((c) => /^\d+$/.test(String(c.textContent || "").trim()));
      const hasNext = controls.some((c) => /next/i.test(getAttr(c, "aria-label") || c.textContent || ""));
      if (hasNumeric || hasNext) return node;
    }
  }
  return null;
}

export function getActivePaginationPageNumber(container) {
  if (!container || typeof container.querySelectorAll !== "function") return 1;
  const controls = [...container.querySelectorAll("button, a, span")];
  for (const el of controls) {
    const txt = String(el.textContent || "").trim();
    if (!/^\d+$/.test(txt)) continue;
    if (isPaginationActiveControl(el)) {
      const n = Number(txt);
      if (Number.isFinite(n) && n >= 1) return n;
    }
  }
  return 1;
}

export function findPageNumberButton(container, targetPageNum) {
  if (!container || typeof container.querySelectorAll !== "function") return null;
  const targetStr = String(targetPageNum);
  const controls = [...container.querySelectorAll("button, a")];
  for (const el of controls) {
    if (isControlDisabled(el)) continue;
    const txt = String(el.textContent || "").trim();
    if (txt === targetStr) return el;
  }
  if (targetPageNum === 1) {
    for (const el of controls) {
      if (isControlDisabled(el)) continue;
      const aria = getAttr(el, "aria-label");
      if (/first\s*page/i.test(aria)) return el;
    }
  }
  return null;
}

export function findNextPageButton(container, currentPageNum) {
  if (!container || typeof container.querySelectorAll !== "function") return null;
  const controls = [...container.querySelectorAll("button, a")];
  const nextNumStr = String(currentPageNum + 1);

  for (const el of controls) {
    if (isControlDisabled(el)) continue;
    const txt = String(el.textContent || "").trim();
    if (txt === nextNumStr) return el;
  }

  for (const el of controls) {
    if (isControlDisabled(el)) continue;
    const aria = getAttr(el, "aria-label").trim();
    const rel = getAttr(el, "rel").trim().toLowerCase();
    const txt = String(el.textContent || "").trim();
    if (rel === "next" || /\bnext\b/i.test(aria) || /^(?:next|›|»|>)$/i.test(txt)) {
      return el;
    }
  }
  return null;
}

export function collectPaginationUrls(doc, pageUrl = "", maxPages = MAX_DEFAULT_SCAN_PAGES) {
  const container = findPaginationContainer(doc);
  if (!container || typeof container.querySelectorAll !== "function") return [];

  let baseParsed;
  try {
    baseParsed = new URL(pageUrl);
  } catch {
    return [];
  }
  const currentNorm = normalizeChapterId(baseParsed.href);
  const basePathNoPage = baseParsed.pathname.replace(/\/page\/\d+\/?$/i, "").replace(/\/+$/, "");

  const anchors = [...container.querySelectorAll("a[href]")];
  const byPage = new Map();

  for (const a of anchors) {
    if (isControlDisabled(a)) continue;
    const rawHref = getAttr(a, "href").trim();
    if (!rawHref || rawHref.startsWith("#") || /^javascript:/i.test(rawHref)) continue;

    let parsed;
    try {
      parsed = new URL(rawHref, baseParsed.href);
    } catch {
      continue;
    }
    if (parsed.origin !== baseParsed.origin) continue;
    const norm = normalizeChapterId(parsed.href);
    if (!norm || norm === currentNorm) continue;

    const candidatePathNoPage = parsed.pathname.replace(/\/page\/\d+\/?$/i, "").replace(/\/+$/, "");
    if (candidatePathNoPage !== basePathNoPage) continue;

    let pageNum = null;
    const qPage = parsed.searchParams.get("page") || parsed.searchParams.get("p");
    if (qPage && /^\d+$/.test(qPage)) {
      pageNum = Number(qPage);
    } else {
      const m = parsed.pathname.match(/\/page\/(\d+)\/?$/i);
      if (m) pageNum = Number(m[1]);
    }
    if (pageNum === null) {
      const txt = String(a.textContent || "").trim();
      if (/^\d+$/.test(txt)) pageNum = Number(txt);
    }
    if (pageNum !== null && Number.isFinite(pageNum) && pageNum >= 1 && !byPage.has(pageNum)) {
      byPage.set(pageNum, parsed.href);
    }
  }

  return [...byPage.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(0, Math.max(0, maxPages - 1))
    .map(([, url]) => url);
}

export function findLoadMoreChaptersButton(doc) {
  if (!doc || typeof doc.querySelectorAll !== "function") return null;
  const buttons = [...doc.querySelectorAll("button, a")];
  for (const btn of buttons) {
    if (isControlDisabled(btn)) continue;
    if (isElementHidden(btn, doc)) continue;
    if (isInDecorativeOrNavContainer(btn)) continue;
    const txt = String(btn.textContent || "").replace(/\s+/g, " ").trim();
    if (txt && txt.length <= 36 && LOAD_MORE_RE.test(txt)) {
      return btn;
    }
  }
  return null;
}

function chapterFingerprint(chapters = []) {
  return chapters.map((c) => c.id).join("|");
}

function defaultWaitForDomChange(doc, pageUrl, prevFingerprint, { timeoutMs = PAGE_CHANGE_TIMEOUT_MS, signal } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    let settled = false;
    let settleTimer = null;
    let pollTimer = null;
    let observer = null;

    const finish = (changed) => {
      if (settled) return;
      settled = true;
      clearTimeout(maxTimer);
      clearTimeout(settleTimer);
      clearInterval(pollTimer);
      signal?.removeEventListener("abort", onAbort);
      try {
        observer?.disconnect();
      } catch {}
      resolve(changed);
    };

    const checkNow = () => {
      const next = scanSeriesChaptersFromDocument(doc, pageUrl).chapters;
      const fp = chapterFingerprint(next);
      if (next.length > 0 && fp !== prevFingerprint) {
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => finish(true), 140);
      }
    };

    const onAbort = () => finish(false);
    const maxTimer = setTimeout(() => finish(false), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });

    if (typeof MutationObserver === "function" && doc?.body) {
      try {
        observer = new MutationObserver(checkNow);
        observer.observe(doc.body, { childList: true, subtree: true });
      } catch {}
    }
    pollTimer = setInterval(checkNow, 150);
    checkNow();
  });
}

async function defaultFetchHtml(url, signal) {
  const res = await fetch(url, { credentials: "include", signal });
  if (!res.ok) return "";
  return res.text();
}

export async function scanAllSeriesChapters(
  doc,
  pageUrl = "",
  {
    onProgress = null,
    fetchHtml = defaultFetchHtml,
    waitForDomChange = defaultWaitForDomChange,
    maxPages = MAX_DEFAULT_SCAN_PAGES,
    signal = null,
  } = {},
) {
  const firstPass = scanSeriesChaptersFromDocument(doc, pageUrl);
  const collectedLists = [firstPass.chapters];
  const seenIds = new Set(firstPass.chapters.map((c) => c.id));
  onProgress?.({ page: 1, totalFound: seenIds.size });

  if (!doc || !pageUrl || signal?.aborted) {
    return { ...firstPass, chapters: mergeScannedChapterLists(collectedLists) };
  }

  // Strategy 1: Href-based pagination links (fetch extra pages in background without mutating DOM).
  const pageUrls = collectPaginationUrls(doc, pageUrl, maxPages);
  if (pageUrls.length > 0 && typeof DOMParser === "function") {
    let pageIdx = 1;
    for (const nextUrl of pageUrls) {
      if (signal?.aborted) break;
      pageIdx += 1;
      try {
        const html = await fetchHtml(nextUrl, signal);
        if (!html || signal?.aborted) continue;
        const parsedDoc = new DOMParser().parseFromString(html, "text/html");
        const pageResult = scanSeriesChaptersFromDocument(parsedDoc, nextUrl);
        if (pageResult.chapters.length) {
          collectedLists.push(pageResult.chapters);
          for (const ch of pageResult.chapters) seenIds.add(ch.id);
          onProgress?.({ page: pageIdx, totalFound: seenIds.size });
        }
      } catch {
        // Continue scanning remaining pages if one page fetch fails.
      }
    }
    return { ...firstPass, chapters: mergeScannedChapterLists(collectedLists) };
  }

  // Strategy 2: SPA / AJAX button pagination (e.g. MangaFire <nav class="pagination">).
  const initialContainer = findPaginationContainer(doc);
  if (initialContainer) {
    const origPage = getActivePaginationPageNumber(initialContainer);
    const origScrollX = typeof window !== "undefined" ? window.scrollX : 0;
    const origScrollY = typeof window !== "undefined" ? window.scrollY : 0;
    let currentPage = origPage;
    let currentChapters = firstPass.chapters;
    let navigated = false;

    try {
      for (let step = 1; step < maxPages; step += 1) {
        if (signal?.aborted) break;
        const container = findPaginationContainer(doc);
        if (!container) break;
        const nextBtn = findNextPageButton(container, currentPage);
        if (!nextBtn || typeof nextBtn.click !== "function") break;

        const prevFp = chapterFingerprint(currentChapters);
        nextBtn.click();
        navigated = true;

        const changed = await waitForDomChange(doc, pageUrl, prevFp, {
          timeoutMs: PAGE_CHANGE_TIMEOUT_MS,
          signal,
        });
        if (!changed || signal?.aborted) break;

        const nextPass = scanSeriesChaptersFromDocument(doc, pageUrl);
        let added = 0;
        for (const ch of nextPass.chapters) {
          if (!seenIds.has(ch.id)) {
            seenIds.add(ch.id);
            added += 1;
          }
        }
        if (added === 0) break;

        collectedLists.push(nextPass.chapters);
        currentChapters = nextPass.chapters;
        const freshContainer = findPaginationContainer(doc);
        const detectedPage = freshContainer ? getActivePaginationPageNumber(freshContainer) : currentPage + 1;
        currentPage = detectedPage > currentPage ? detectedPage : currentPage + 1;
        onProgress?.({ page: step + 1, totalFound: seenIds.size });
      }
    } finally {
      if (navigated && !signal?.aborted) {
        const container = findPaginationContainer(doc);
        const restoreBtn = container ? findPageNumberButton(container, origPage) : null;
        if (restoreBtn && typeof restoreBtn.click === "function") {
          const fpBeforeRestore = chapterFingerprint(currentChapters);
          restoreBtn.click();
          await waitForDomChange(doc, pageUrl, fpBeforeRestore, {
            timeoutMs: 2000,
            signal,
          }).catch(() => {});
        }
      }
      if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
        window.scrollTo(origScrollX, origScrollY);
      }
    }

    return { ...firstPass, chapters: mergeScannedChapterLists(collectedLists) };
  }

  // Strategy 3: "Load More" / "Show All" button expansion.
  let currentChapters = firstPass.chapters;
  for (let clickIdx = 0; clickIdx < 10; clickIdx += 1) {
    if (signal?.aborted) break;
    const loadMoreBtn = findLoadMoreChaptersButton(doc);
    if (!loadMoreBtn || typeof loadMoreBtn.click !== "function") break;
    const prevFp = chapterFingerprint(currentChapters);
    loadMoreBtn.click();
    const changed = await waitForDomChange(doc, pageUrl, prevFp, {
      timeoutMs: PAGE_CHANGE_TIMEOUT_MS,
      signal,
    });
    if (!changed || signal?.aborted) break;
    const nextPass = scanSeriesChaptersFromDocument(doc, pageUrl);
    let added = 0;
    for (const ch of nextPass.chapters) {
      if (!seenIds.has(ch.id)) {
        seenIds.add(ch.id);
        added += 1;
      }
    }
    if (added === 0) break;
    collectedLists.push(nextPass.chapters);
    currentChapters = nextPass.chapters;
    onProgress?.({ page: clickIdx + 2, totalFound: seenIds.size });
  }

  return { ...firstPass, chapters: mergeScannedChapterLists(collectedLists) };
}
