import { countNetwork, imageFailure, measureImageStep, observeImageDecode, recordImage } from "../shared/google-network-profile.js";
import { addMetric, elapsedMetric, mergeDeep, recordRender } from "../shared/deep-profile.js";
import { createLlmOcrPipeline } from "./llm-ocr-pipeline.js";
import { createGoogleOcrPipeline } from "./google-ocr-pipeline.js";
import { startLlmPage } from "../shared/llm-page-profile.js";
import { startGooglePage } from "../shared/google-page-profile.js";
import { timed, splitOcr, recordLookahead } from "../shared/batch-profile.js";
// Chapter metadata/lazy-URL helpers + offline chapter downloader orchestration.
import {
  BATCH_ERROR_CODE,
  MESSAGE,
  PREFERENCE_KEY,
  MIN_LENGTH_OF_IMAGE,
  MIN_LENGTH_OF_IMAGE_MOBILE,
} from "../shared/consts.js";
import {
  buildChapterStorageId,
  normalizeChapterId,
  normalizeChapterMode,
  blobToBase64,
  base64ToBlob,
} from "../shared/chapter-db.js";
import { buildCbzBlob, sanitizeCbzFilename } from "../shared/cbz.js";
import { extractPageCoverUrl } from "../shared/cover-fetcher.js";
import { normalizeSeriesKey } from "../reader/series.js";
import { t } from "../shared/i18n.js";
import { readerSourceLang } from "../shared/sites.js";
import {
  isDecorativeHref,
  isCardOrChromeMeta,
  isReaderContainerMeta,
  filterCardGridItems,
} from "./chapter-gate.js";
import { collectAllTargets, targetSignature } from "./detect.js";
import { downscale, toDataUrl, isCanvasPopulated } from "./image.js";
import { ensureFontsLoaded, renderTranslatedImageBlob, resolveFontFamily } from "./overlay.js";
import { translateTexts, translateTextsWithByok } from "./translate.js";

const MAX_WEBP_DIM = 16383;
const DOWNLOAD_PACE_LOCAL_MS = 120;
const DOWNLOAD_PACE_LLM_MS = 350;
const MAX_TRANSLATE_RETRIES = 3;
const MAX_CONSECUTIVE_IMAGE_403 = 3;

const CHAPTER_TEXT_RE = /\b(chapter|chap|ch\.?|episode|ep\.?|bab)\s*#?\s*(\d+(?:[.-]\d+)?)\b/i;
const HASH_CHAPTER_PREFIX_RE = /^\s*\[?\s*#0*(\d+(?:[.-]\d+)?)\s*\]?(?:\s|$|[-–—:|•])/i;
const CHAPTER_SUFFIX_RE =
  /\s*[-–—|•:]?\s*\b(?:chapter|chap|ch\.?|episode|ep\.?|bab)\s*#?\s*\d+(?:[.-]\d+)?(?:\s*[:\-–—|•(\[].*|\s+.*)?$/i;
const CHAPTER_ONLY_RE =
  /^(?:read\s+)?(?:chapter|chap|ch\.?|episode|ep\.?|bab)\s*#?\s*\d+(?:[.-]\d+)?(?:\s*[:\-–—|•(\[].*|\s+.*)?$/i;
const GENERIC_BREADCRUMB_RE =
  /^(?:home|index|manga|manhwa|manhua|comic|comics|webtoon|webtoons|series|titles|genres?|browse|all|reader)$/i;
const SITE_BRAND_RE =
  /\b(?:mangadex|mangaplus|webtoon|webtoons|asura|flame\s*scans|reaper\s*scans|luminous\s*scans|comick|bato|mangakakalot|manganato|mangabat|read\s+manga\s+online|manga\s+reader|free\s+manga)\b/i;
const PLACEHOLDER_URL_RE =
  /(?:^|\/)(?:blank|spacer|loading|placeholder|transparent|pixel|1x1|dummy|spinner|loader)\.(?:gif|png|jpg|jpeg|webp|svg)(?:$|[?#])/i;

function formatChapterLabel(keyword, num) {
  const kw = String(keyword || "").toLowerCase();
  if (kw.startsWith("ep")) return `Episode ${num}`;
  return `Chapter ${num}`;
}

function cleanSiteSuffixFromTitle(raw) {
  let text = String(raw || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  text = text.replace(/^read\s+/i, "").trim();
  const parts = text.split(/\s+[|—–]\s+|\s+-\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const filtered = parts.filter((part, idx) => {
      if (idx === parts.length - 1 && SITE_BRAND_RE.test(part)) return false;
      if (idx === parts.length - 1 && /\b(?:online|raw|english|scan|scans)\b/i.test(part) && parts.length > 1) {
        return false;
      }
      return true;
    });
    if (filtered.length) text = filtered.join(" - ");
  }
  return text.trim();
}

function stripChapterFromTitle(raw) {
  return String(raw || "")
    .replace(/^\s*\[?\s*#0*\d+(?:[.-]\d+)?\s*\]?\s*[-–—:|•]?\s*/i, "")
    .replace(CHAPTER_SUFFIX_RE, "")
    .replace(/\s*[-–—|•:]+\s*$/, "")
    .replace(/^read\s+/i, "")
    .replace(/\s+(?:online|raw)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function titleFromUrlSlug(urlString) {
  if (!urlString) return { slugTitle: "", hostFallback: "" };
  try {
    const parsed = new URL(urlString);
    const segments = parsed.pathname
      .split("/")
      .map((s) => decodeURIComponent(s).trim())
      .filter(Boolean);
    const seriesContainers = new Set([
      "manga", "mangas", "manhwa", "manhua", "comic", "comics",
      "series", "title", "titles", "webtoon", "webtoons",
    ]);
    const skip = new Set([
      "en", "id", "ja", "jp", "ko", "kr", "zh", "read", "reader", "viewer",
      "chapter", "chapters", "ch", "episode", "episodes", "ep",
      ...seriesContainers,
    ]);
    const chapterSegRe = /^(?:chapter|chap|ch|episode|ep|bab)[-_.]?\d+/i;
    const explicitChapterIdx = segments.findIndex((seg) => chapterSegRe.test(seg));
    let candidate = "";
    let numericCandidate = "";
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      if (skip.has(seg.toLowerCase())) continue;
      if (chapterSegRe.test(seg)) break;
      if (/^[0-9a-f]{8}-[0-9a-f-]{12,}$/i.test(seg)) continue;
      if (/^\d+(?:[.-]\d+)?$/.test(seg)) {
        const prevSeg = i > 0 ? segments[i - 1].toLowerCase() : "";
        const followsContainer = seriesContainers.has(prevSeg);
        const beforeExplicitChapter = explicitChapterIdx !== -1 && i < explicitChapterIdx;
        if (beforeExplicitChapter || followsContainer) {
          numericCandidate = seg;
        }
        continue;
      }
      candidate = seg;
    }
    const chosen = candidate || numericCandidate;
    const slugTitle = chosen
      ? chosen
          .replace(/[-_]+/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .replace(/\b\w/g, (c) => c.toUpperCase())
      : "";
    return { slugTitle, hostFallback: parsed.hostname || "" };
  } catch {
    return { slugTitle: "", hostFallback: "" };
  }
}

export function extractChapterMetadata({
  titleTag = "",
  h1Text = "",
  breadcrumbTexts = [],
  url = "",
} = {}) {
  const crumbs = Array.isArray(breadcrumbTexts)
    ? breadcrumbTexts.map((c) => String(c || "").replace(/\s+/g, " ").trim()).filter(Boolean)
    : [];
  const h1 = String(h1Text || "").replace(/\s+/g, " ").trim();
  const docTitle = String(titleTag || "").replace(/\s+/g, " ").trim();

  let chapterLabel = "";
  const labelSources = [h1, ...crumbs.slice().reverse(), docTitle];
  for (const src of labelSources) {
    if (!src) continue;
    const match = CHAPTER_TEXT_RE.exec(src);
    if (match) {
      chapterLabel = formatChapterLabel(match[1], match[2]);
      break;
    }
    const hashMatch = HASH_CHAPTER_PREFIX_RE.exec(src);
    if (hashMatch) {
      chapterLabel = `Chapter ${hashMatch[1]}`;
      break;
    }
  }

  if (!chapterLabel && url) {
    try {
      const parsed = new URL(url, "https://example.invalid");
      for (const key of ["episode", "episode_no", "ep", "chapter", "chapter_id", "ch"]) {
        const val = parsed.searchParams.get(key);
        if (val && /^\d+(?:[.-]\d+)?$/.test(val.trim())) {
          chapterLabel = formatChapterLabel(key, val.trim());
          break;
        }
      }
      if (!chapterLabel) {
        const pathMatch =
          /(?:^|[/_-])(chapter|chap|ch|episode|ep)[-_.]?(\d+(?:[.-]\d+)?)(?:\/|$)/i.exec(
            parsed.pathname,
          ) ||
          /\/(?:manga|comic|series|title|webtoon|manhwa|manhua)\/[^/]+\/(?:v\d+\/)?(?:c|ch|ep)?[-_.]?(\d+(?:[.-]\d+)?)\/?$/i.exec(
            parsed.pathname,
          );
        if (pathMatch) {
          if (pathMatch.length >= 3) {
            chapterLabel = formatChapterLabel(pathMatch[1], pathMatch[2]);
          } else if (pathMatch[1]) {
            chapterLabel = `Chapter ${pathMatch[1]}`;
          }
        }
      }
    } catch {
      // Ignore malformed URLs.
    }
  }

  let title = "";
  if (h1 && !CHAPTER_ONLY_RE.test(h1)) {
    const cleanedH1 = stripChapterFromTitle(h1);
    if (cleanedH1 && !GENERIC_BREADCRUMB_RE.test(cleanedH1)) {
      title = cleanedH1;
    }
  }

  if (!title && docTitle) {
    const cleanedDoc = cleanSiteSuffixFromTitle(docTitle);
    const segments = cleanedDoc.split(/\s+[|—–]\s+|\s+-\s+/).map((s) => s.trim()).filter(Boolean);
    for (const seg of segments) {
      if (CHAPTER_ONLY_RE.test(seg)) continue;
      const stripped = stripChapterFromTitle(seg);
      if (stripped && !GENERIC_BREADCRUMB_RE.test(stripped) && !SITE_BRAND_RE.test(stripped)) {
        title = stripped;
        break;
      }
    }
    if (!title) {
      const strippedWhole = stripChapterFromTitle(cleanedDoc);
      if (strippedWhole && !GENERIC_BREADCRUMB_RE.test(strippedWhole)) {
        title = strippedWhole;
      }
    }
  }

  if (!title && crumbs.length) {
    const chapterIdx = crumbs.findIndex((c) => CHAPTER_TEXT_RE.test(c));
    const searchOrder =
      chapterIdx > 0
        ? crumbs.slice(0, chapterIdx).reverse()
        : crumbs.slice().reverse();
    for (const crumb of searchOrder) {
      if (GENERIC_BREADCRUMB_RE.test(crumb) || CHAPTER_ONLY_RE.test(crumb)) continue;
      const stripped = stripChapterFromTitle(crumb);
      if (stripped && !GENERIC_BREADCRUMB_RE.test(stripped)) {
        title = stripped;
        break;
      }
    }
  }

  if (!title && url) {
    const { slugTitle, hostFallback } = titleFromUrlSlug(url);
    title = slugTitle || hostFallback;
  }

  return {
    title: title || "Untitled",
    chapterLabel,
  };
}

function readAttr(node, name) {
  if (!node) return "";
  if (typeof node.getAttribute === "function") {
    const val = node.getAttribute(name);
    if (val != null && String(val).trim()) return String(val).trim();
  }
  if (node.attributes && typeof node.attributes === "object" && !Array.isArray(node.attributes)) {
    const attrVal = node.attributes[name];
    if (typeof attrVal === "string" && attrVal.trim()) return attrVal.trim();
    if (attrVal && typeof attrVal.value === "string" && attrVal.value.trim()) return attrVal.value.trim();
  }
  if (name.startsWith("data-") && node.dataset) {
    const camel = name
      .slice(5)
      .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    if (typeof node.dataset[camel] === "string" && node.dataset[camel].trim()) {
      return node.dataset[camel].trim();
    }
  }
  if (typeof node[name] === "string" && node[name].trim()) {
    return node[name].trim();
  }
  return "";
}

export function isPlaceholderImageUrl(raw) {
  const value = String(raw || "").trim();
  if (!value || value === "#" || value === "about:blank") return true;
  if (/^javascript:/i.test(value)) return true;
  if (/^data:image\/svg\+xml/i.test(value)) return true;
  if (/^data:image\/gif/i.test(value) && value.length < 256) return true;
  if (PLACEHOLDER_URL_RE.test(value)) return true;
  return false;
}

function resolveImageCandidate(raw, baseUrl = "") {
  const trimmed = String(raw || "").trim();
  if (isPlaceholderImageUrl(trimmed)) return null;
  if (/^(?:data|blob):/i.test(trimmed)) return trimmed;
  try {
    if (baseUrl) return new URL(trimmed, baseUrl).href;
    return new URL(trimmed).href;
  } catch {
    return baseUrl ? null : trimmed;
  }
}

function parseSrcsetCandidates(srcset) {
  const input = String(srcset || "");
  const candidates = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    while (i < len && (/\s/.test(input[i]) || input[i] === ",")) i += 1;
    if (i >= len) break;

    const urlStart = i;
    while (i < len && !/\s/.test(input[i])) i += 1;
    let url = input.slice(urlStart, i);

    if (url.endsWith(",")) {
      url = url.replace(/,+$/, "");
      if (url) candidates.push({ url, desc: "" });
      continue;
    }

    while (i < len && /\s/.test(input[i])) i += 1;

    let desc = "";
    if (i < len) {
      const descStart = i;
      let inParen = false;
      while (i < len) {
        const ch = input[i];
        if (ch === "(") inParen = true;
        else if (ch === ")" && inParen) inParen = false;
        else if (ch === "," && !inParen) break;
        i += 1;
      }
      desc = input.slice(descStart, i).trim();
      if (i < len && input[i] === ",") i += 1;
    }

    if (url) candidates.push({ url, desc });
  }

  return candidates;
}

function pickSrcsetCandidate(srcset, baseUrl = "") {
  const raw = String(srcset || "").trim();
  if (!raw) return null;
  const parts = parseSrcsetCandidates(raw);
  let bestUrl = null;
  let bestScore = -1;
  for (let i = 0; i < parts.length; i += 1) {
    const resolved = resolveImageCandidate(parts[i].url, baseUrl);
    if (!resolved) continue;
    let score = 0;
    const desc = parts[i].desc.split(/\s+/)[0] || "";
    if (/^\d+w$/i.test(desc)) score = Number.parseInt(desc, 10);
    else if (/^[\d.]+x$/i.test(desc)) score = Number.parseFloat(desc) * 1000;
    else score = i + 1;
    if (score > bestScore) {
      bestScore = score;
      bestUrl = resolved;
    }
  }
  return bestUrl;
}

export function extractLazyImageUrl(imgLike, baseUrl = "") {
  if (!imgLike) return null;
  const attrPriority = [
    "data-src",
    "data-original",
    "data-lazy-src",
    "data-url",
    "data-lazy",
    "data-cfsrc",
    "data-image",
    "data-img",
    "data-page-src",
    "data-full-src",
    "data-hi-res-src",
    "data-bg",
    "data-background-image",
  ];
  for (const attr of attrPriority) {
    const raw = readAttr(imgLike, attr);
    const resolved = resolveImageCandidate(raw, baseUrl);
    if (resolved) return resolved;
  }
  const srcsetRaw = readAttr(imgLike, "srcset") || readAttr(imgLike, "data-srcset");
  const fromSrcset = pickSrcsetCandidate(srcsetRaw, baseUrl);
  if (fromSrcset) return fromSrcset;

  const parent = imgLike.parentElement;
  if (parent && String(parent.tagName || "").toUpperCase() === "PICTURE") {
    const sources = typeof parent.querySelectorAll === "function"
      ? parent.querySelectorAll("source")
      : Array.isArray(parent.children)
        ? parent.children.filter((child) => String(child?.tagName || "").toUpperCase() === "SOURCE")
        : [];
    for (const source of sources) {
      const picSrcset = readAttr(source, "data-srcset") || readAttr(source, "srcset");
      const resolvedPic = pickSrcsetCandidate(picSrcset, baseUrl);
      if (resolvedPic) return resolvedPic;
    }
  }

  const currentSrc = typeof imgLike.currentSrc === "string" ? imgLike.currentSrc.trim() : "";
  const resolvedCurrent = resolveImageCandidate(currentSrc, baseUrl);
  if (resolvedCurrent) return resolvedCurrent;

  const src = readAttr(imgLike, "src");
  return resolveImageCandidate(src, baseUrl);
}

export function partitionTargetsForGridFilter(entries) {
  const decodedLaidOut = [];
  const unloadedOrUnlaidOut = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const target = entry?.target ?? entry;
    const width = Number(entry?.width) || 0;
    const height = Number(entry?.height) || 0;
    const isDecoded = Boolean(
      entry?.isDecoded !== undefined
        ? entry.isDecoded
        : target?.kind !== "img" ||
          (target?.el?.complete && target.el.naturalWidth > 0 && target.el.naturalHeight > 0),
    );
    if (isDecoded && width >= 80 && height >= 80) {
      decodedLaidOut.push(entry);
    } else {
      unloadedOrUnlaidOut.push(entry);
    }
  }
  return { decodedLaidOut, unloadedOrUnlaidOut };
}

export function mergeDiscoveredTargets(existing, incoming) {
  const list = [];
  const byKey = new Map();
  const byEl = new Map();

  const register = (raw) => {
    if (!raw) return;
    const target = raw.target ?? raw;
    const el = target?.el ?? null;
    const rawUrl = String(target?.url || raw?.url || "").trim();
    const url = rawUrl && !isPlaceholderImageUrl(rawUrl) ? rawUrl : "";
    const orderTop = Number.isFinite(raw.orderTop) ? raw.orderTop : Number.isFinite(raw.top) ? raw.top : 0;
    const orderLeft = Number.isFinite(raw.orderLeft) ? raw.orderLeft : Number.isFinite(raw.left) ? raw.left : 0;
    const seq = Number.isFinite(raw.seq) ? raw.seq : list.length;

    const urlKey = url ? `url:${url}` : null;
    let found = urlKey ? byKey.get(urlKey) : null;
    if (!found && el) found = byEl.get(el) || null;

    if (found) {
      if (url && !found.url) {
        found.url = url;
        found.target = { ...found.target, url };
        byKey.set(`url:${url}`, found);
      }
      if (el) {
        const oldEl = found.target?.el;
        const oldConnected = Boolean(oldEl?.isConnected);
        const newConnected = Boolean(el.isConnected);
        const newDecoded = Boolean(el.complete && el.naturalWidth > 0 && el.naturalHeight > 0);
        const oldDecoded = Boolean(oldEl?.complete && oldEl.naturalWidth > 0 && oldEl.naturalHeight > 0);
        if ((!oldConnected && newConnected) || (!oldDecoded && newDecoded)) {
          found.target = { ...found.target, el, url: found.url || url };
          byEl.set(el, found);
        }
      }
      if (orderTop < found.orderTop && orderTop > 0) found.orderTop = orderTop;
      return;
    }

    const record = {
      target: { ...target, url: url || target.url || "" },
      url,
      orderTop,
      orderLeft,
      seq,
    };
    list.push(record);
    if (urlKey) byKey.set(urlKey, record);
    if (el) byEl.set(el, record);
  };

  for (const item of Array.isArray(existing) ? existing : []) register(item);
  for (const item of Array.isArray(incoming) ? incoming : []) register(item);

  return list.sort((a, b) => {
    if (Math.abs(a.orderTop - b.orderTop) >= 1) return a.orderTop - b.orderTop;
    if (Math.abs(a.orderLeft - b.orderLeft) >= 1) return a.orderLeft - b.orderLeft;
    return a.seq - b.seq;
  });
}

export function computeMissingPageIndices(totalPages, savedIndices) {
  const total = Math.max(0, Math.floor(Number(totalPages) || 0));
  const saved = new Set(
    (Array.isArray(savedIndices) ? savedIndices : []).filter(
      (idx) => Number.isInteger(idx) && idx >= 0,
    ),
  );
  const missing = [];
  for (let i = 0; i < total; i += 1) {
    if (!saved.has(i)) missing.push(i);
  }
  return missing;
}

export function computeBackoffDelayMs(
  attempt,
  { baseMs = 1500, maxMs = 20000, isRateLimit = false } = {},
) {
  const exp = Math.max(0, Number(attempt) || 0);
  const raw = baseMs * Math.pow(2, exp) * (isRateLimit ? 2 : 1);
  return Math.min(maxMs, Math.max(0, Math.round(raw)));
}

export function formatBytesMb(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return "0 MB";
  const mb = value / (1024 * 1024);
  if (mb < 0.1) return "0.1 MB";
  return `${mb.toFixed(1)} MB`;
}

// --- Runtime helpers (only called inside browser content-script context) ---

function minSidePx() {
  if (typeof navigator !== "undefined") {
    if (navigator.userAgentData?.platform === "Android") return MIN_LENGTH_OF_IMAGE_MOBILE;
    if (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || "")) return MIN_LENGTH_OF_IMAGE_MOBILE;
  }
  return MIN_LENGTH_OF_IMAGE;
}

function elementMetaString(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return "";
  const cls = typeof el.className === "string" ? el.className : el.getAttribute?.("class") || "";
  const id = el.id || "";
  const alt = el.getAttribute?.("alt") || "";
  const role = el.getAttribute?.("data-role") || "";
  return `${cls} ${id} ${alt} ${role}`;
}

function hasReaderAncestor(el) {
  let cur = el;
  while (cur && cur !== document.documentElement) {
    if (isReaderContainerMeta(elementMetaString(cur))) return true;
    cur = cur.parentElement;
  }
  return false;
}

function isReaderPageWrapper(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
  if (el.hasAttribute?.("data-page") || el.hasAttribute?.("data-number")) return true;
  return isReaderContainerMeta(elementMetaString(el));
}

function isHiddenForLazy(el) {
  let cur = el;
  while (cur && cur !== document.documentElement) {
    const cs = getComputedStyle(cur);
    if (cs.display === "none" || cs.visibility === "hidden") {
      return true;
    }
    if (cur !== el && Number(cs.opacity) <= 0.05 && !isReaderPageWrapper(cur)) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function isEligibleLazyImg(img, rect, url = "") {
  if (!img || !img.isConnected) return false;
  if (img.classList.contains("mt-inpaint") || img.closest(".mt-layer, .mt-root")) return false;
  if (img.closest("header, nav, footer, aside")) return false;
  if (isHiddenForLazy(img)) return false;

  const activeSrc = img.currentSrc || img.src || "";
  const isDecoded = Boolean(img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
  const canCheckDimensions =
    isDecoded && !isPlaceholderImageUrl(activeSrc) && (!url || activeSrc === url);

  const limit = minSidePx();
  // If already decoded from the real target URL, reject small UI icons/avatars.
  if (canCheckDimensions) {
    if (img.naturalWidth < limit || img.naturalHeight < limit) return false;
  }

  const inReader = hasReaderAncestor(img);
  const anchor = img.closest("a[href]");
  if (anchor) {
    if (isDecorativeHref(anchor.href, location.origin)) return false;
    if (canCheckDimensions && rect.width > 0 && rect.height > 0 && (rect.width < 420 || rect.height < 450)) {
      return false;
    }
  }

  let cur = img;
  for (let depth = 0; cur && cur !== document.body && depth <= 2; depth += 1) {
    const meta = elementMetaString(cur);
    if (isCardOrChromeMeta(meta)) {
      if (!inReader) return false;
      if (canCheckDimensions && rect.width > 0 && rect.height > 0 && (rect.width < 420 || rect.height < 420)) {
        return false;
      }
    }
    cur = cur.parentElement;
  }

  const vw = window.innerWidth || 1280;
  if (
    canCheckDimensions &&
    vw >= 900 &&
    !inReader &&
    rect.width > 0 &&
    rect.height > 0 &&
    rect.width < 280 &&
    rect.height < 380
  ) {
    return false;
  }

  return true;
}

function collectChapterTargets() {
  const baseTargets = collectAllTargets();
  const seen = new Set(baseTargets.map((t) => t.el));
  const lazyTargets = [];
  const vw = window.innerWidth || 1280;

  for (const img of document.querySelectorAll("img")) {
    if (seen.has(img)) continue;
    const url = extractLazyImageUrl(img, location.href);
    if (!url) continue;
    const rect = img.getBoundingClientRect();
    if (!isEligibleLazyImg(img, rect, url)) continue;
    seen.add(img);
    lazyTargets.push({ kind: "img", el: img, url });
  }

  // Only filter decoded, laid-out multi-column card grids; never drop unloaded or small-placeholder lazy strip slots.
  const measured = [...baseTargets, ...lazyTargets].map((target) => {
    const rect = target.el.getBoundingClientRect();
    const isDecoded =
      target.kind !== "img" ||
      Boolean(target.el.complete && target.el.naturalWidth > 0 && target.el.naturalHeight > 0);
    return {
      target,
      top: rect.top + window.scrollY,
      left: rect.left + window.scrollX,
      width: rect.width,
      height: rect.height,
      isDecoded,
    };
  });

  const { decodedLaidOut, unloadedOrUnlaidOut } = partitionTargetsForGridFilter(measured);
  const keptLaidOut = filterCardGridItems(decodedLaidOut, vw).map((item) => item.target);
  const merged = [...keptLaidOut, ...unloadedOrUnlaidOut.map((item) => item.target)];

  return merged
    .map((target) => {
      const rect = target.el.getBoundingClientRect();
      return {
        target,
        top: rect.top + window.scrollY,
        left: rect.left + window.scrollX,
      };
    })
    .sort((a, b) => {
      if (Math.abs(a.top - b.top) >= 1) return a.top - b.top;
      if (Math.abs(a.left - b.left) >= 1) return a.left - b.left;
      const pos = a.target.el.compareDocumentPosition(b.target.el);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    })
    .map((item) => item.target);
}

function findScrollSweepSlots() {
  const unpopulatedCanvases = [];
  for (const canvas of document.querySelectorAll("canvas")) {
    if (canvas.closest(".mt-layer, .mt-root")) continue;
    if (canvas.closest("header, nav, footer, aside")) continue;
    const rect = canvas.getBoundingClientRect();
    if (rect.width >= 200 && rect.height >= 200 && !isCanvasPopulated(canvas)) {
      unpopulatedCanvases.push(canvas);
    }
  }

  const emptyLazyImgs = [];
  for (const img of document.querySelectorAll("img")) {
    if (img.classList.contains("mt-inpaint") || img.closest(".mt-layer, .mt-root")) continue;
    if (img.closest("header, nav, footer, aside")) continue;
    if (isHiddenForLazy(img)) continue;
    if (extractLazyImageUrl(img, location.href)) continue;
    const rect = img.getBoundingClientRect();
    const inReader = hasReaderAncestor(img);
    if (!inReader && (rect.width < 200 || rect.height < 200)) continue;
    if (isCardOrChromeMeta(elementMetaString(img))) continue;
    emptyLazyImgs.push(img);
  }

  return [...unpopulatedCanvases, ...emptyLazyImgs];
}

function abortError() {
  return new DOMException("aborted", "AbortError");
}

function sleepWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function raceWithAbort(promise, signal) {
  if (!promise) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal?.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      (val) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal?.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function findReaderScrollContainer(seedTargets = []) {
  for (const target of seedTargets) {
    let cur = target?.el?.parentElement || null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const cs = getComputedStyle(cur);
      if (/(auto|scroll|overlay)/i.test(cs.overflowY) && cur.scrollHeight > cur.clientHeight + 120) {
        return cur;
      }
      cur = cur.parentElement;
    }
  }
  return null;
}

function snapshotTargetsWithOrder(targets, scrollContainer) {
  const scrollTop = scrollContainer ? scrollContainer.scrollTop : window.scrollY;
  const scrollLeft = scrollContainer ? scrollContainer.scrollLeft : window.scrollX;
  const containerRect = scrollContainer ? scrollContainer.getBoundingClientRect() : null;
  return targets.map((target, idx) => {
    const rect = target.el.getBoundingClientRect();
    const relTop = containerRect ? rect.top - containerRect.top : rect.top;
    const relLeft = containerRect ? rect.left - containerRect.left : rect.left;
    return {
      target,
      url: target.url || "",
      orderTop: relTop + scrollTop,
      orderLeft: relLeft + scrollLeft,
      seq: idx,
    };
  });
}

// Resume readers that lay out one element per page without sweeping saved pages.
// A virtualized or incomplete DOM still needs the normal discovery path.
function indexedReaderTargets(targets, count) {
  for (const attr of ["data-page", "data-number", "data-index"]) {
    const indexed = [];
    for (const target of targets) {
      const node = target.el.closest?.(`[${attr}]`);
      const raw = node?.getAttribute(attr);
      if (/^\d+$/.test(raw)) indexed.push([Number(raw), target]);
    }
    if (!indexed.length) continue;
    const zero = indexed.some(([n]) => n === 0);
    if (!zero && !indexed.some(([n]) => n === count) && attr !== "data-page") continue;
    const pages = Array(count).fill(null);
    let valid = true;
    for (const [n, target] of indexed) {
      const i = zero ? n : n - 1;
      if (i < 0 || i >= count || pages[i]) { valid = false; break; }
      pages[i] = target;
    }
    if (valid) return pages;
  }
  return null;
}

// MangaFire virtualizes its reader. The progress bar and page slots retain every
// page number even when only the current page and its immediate neighbors have images.
async function mangaFirePageCount(signal, expectedPages = 0) {
  if (!/(^|\.)mangafire\.to$/i.test(location.hostname)) return 0;
  let best = 0;
  for (const delay of [0, 150, 350, 750, 1500, 2500]) {
    if (delay) await sleepWithAbort(delay, signal);
    const buttons = [...document.querySelectorAll("button.reader-progress__segment")];
    if (buttons.length && buttons.every((button, i) =>
      button.getAttribute("aria-label") === `Page ${i + 1} of ${buttons.length}`)) {
      best = Math.max(best, buttons.length);
      if (!expectedPages || best >= expectedPages) return best;
    }
    const slots = [...document.querySelectorAll(".reader-page[data-index]")];
    if (slots.length && slots.every((slot, i) => slot.getAttribute("data-index") === String(i))) {
      best = Math.max(best, slots.length);
      if (!expectedPages || best >= expectedPages) return best;
    }
  }
  return best;
}

export async function loadMangaFirePage(number, count, signal) {
  const find = ({ allowPendingUrl = document.hidden } = {}) => {
    const img = document.querySelector(`img.reader-page__image[alt="Page ${number}"]`);
    if (img?.isConnected) {
      const loaded = loadedPageUrl(img);
      if (loaded) return { kind: "img", el: img, url: loaded };
      if (img.loading === "lazy") img.loading = "eager";
      // The browser can defer lazy decoding in hidden tabs or stall on a visible img.
      // Fetch the exact numbered page through the existing credentialed proxy.
      if (allowPendingUrl) {
        const url = extractLazyImageUrl(img, location.href);
        if (/^https?:\/\//i.test(url) && !isPlaceholderImageUrl(url)) {
          return { kind: "img", el: img, url };
        }
      }
    }
    const slotEl = document.querySelector(`.reader-page[data-index="${number - 1}"]`);
    const canvas = slotEl?.querySelector?.("canvas");
    if (canvas?.isConnected && isCanvasPopulated(canvas)) {
      return { kind: "canvas", el: canvas, url: "" };
    }
    return null;
  };
  const existing = find();
  if (existing) return existing;
  if (signal.aborted) throw abortError();
  const segment = (n) => document.querySelector(
    `button.reader-progress__segment[aria-label="Page ${n} of ${count}"]`
  );
  const scrollSlot = (slotEl) => {
    if (!slotEl || slotEl.isConnected === false) return;
    slotEl.scrollIntoView?.({ block: "center", behavior: "instant" });
    for (let el = slotEl.parentElement; el; el = el.parentElement) {
      el.dispatchEvent?.(new Event("scroll"));
    }
    window.dispatchEvent?.(new Event("scroll"));
    window.dispatchEvent?.(new Event("resize"));
  };
  const button = segment(number);
  const slot = document.querySelector(`.reader-page[data-index="${number - 1}"]`);
  if (!button && !slot) return null;
  button?.click();
  // Long strip keeps zero-based slots but mounts images only near the viewport.
  // Jump directly to the slot so both visible and hidden tabs mount the image.
  if (slot) scrollSlot(slot);
  const immediate = find();
  if (immediate) return immediate;
  return new Promise((resolve, reject) => {
    let retryBack = null;
    const finish = (target) => {
      clearTimeout(timeout);
      clearTimeout(retry);
      clearTimeout(retryBack);
      observer.disconnect();
      document.removeEventListener("load", check, true);
      document.removeEventListener("error", checkError, true);
      signal.removeEventListener("abort", abort);
      if (signal.aborted) reject(abortError());
      else resolve(target);
    };
    const check = () => {
      const target = find();
      if (target) finish(target);
    };
    const checkError = (event) => {
      const node = event?.target;
      if (node?.matches?.(`img.reader-page__image[alt="Page ${number}"]`)) {
        const fallback = find({ allowPendingUrl: true });
        if (fallback) finish(fallback);
      }
    };
    const abort = () => finish(null);
    // A nearby jump can remount the same image when the reader ignores
    // a click on its already-selected page. Only accept the requested alt.
    const retry = setTimeout(() => {
      if (signal.aborted) return;
      const liveSlot = document.querySelector(`.reader-page[data-index="${number - 1}"]`);
      if (liveSlot && liveSlot.isConnected !== false) {
        scrollSlot(liveSlot);
        const pending = find({ allowPendingUrl: true });
        if (pending) {
          finish(pending);
          return;
        }
      }
      if (count > 1) {
        segment(number < count ? number + 1 : number - 1)?.click();
        retryBack = setTimeout(() => {
          if (signal.aborted) return;
          segment(number)?.click();
          if (liveSlot && liveSlot.isConnected !== false) scrollSlot(liveSlot);
        }, 400);
      }
    }, 2500);
    const timeout = setTimeout(() => finish(find({ allowPendingUrl: true })), 6500);
    const observer = new MutationObserver(check);
    observer.observe(document.documentElement, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ["alt", "src", "srcset", "data-src"],
    });
    document.addEventListener("load", check, true);
    document.addEventListener("error", checkError, true);
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function resumeReaderTargets(count, savedIndices, signal, manifest) {
  if (!count || !savedIndices.length) return null;
  const missing = computeMissingPageIndices(count, savedIndices);
  const urls = manifest?.pageUrls;
  const cached = Array.isArray(urls) && urls.length === count ? urls : [];
  const pages = Array(count).fill(null);
  for (const delay of [0, 350, 750, 1200]) {
    if (delay) await sleepWithAbort(delay, signal);
    const targets = collectChapterTargets();
    const seen = new Set(targets.map((target) => target.el));
    for (const el of findScrollSweepSlots()) {
      if (!seen.has(el)) targets.push({ el, kind: el.tagName === "IMG" ? "img" : "canvas", url: "" });
    }
    const indexed = indexedReaderTargets(targets, count);
    for (const i of missing) {
      const url = cached[i];
      if (indexed?.[i]) pages[i] = indexed[i];
      else if (/^https?:\/\//i.test(url) && cached.indexOf(url) === cached.lastIndexOf(url)) {
        pages[i] = targets.find((t) => t.url === url) || { kind: "img", url, el: null };
      }
    }
    if (missing.every((i) => pages[i])) return pages;
    if (targets.length !== count) {
      // Lazy readers often mount the final slots only after a jump to the tail.
      // Use the position to trigger loading, never to assign a page number.
      const i = missing.find((index) => !pages[index]);
      const container = findReaderScrollContainer(targets);
      const root = container || document.scrollingElement || document.documentElement;
      const height = root.scrollHeight - (container ? container.clientHeight : window.innerHeight);
      if (height > 0) {
        const y = height * (delay === 350 ? missing.at(-1) : i) / Math.max(1, count - 1);
        if (container) container.scrollTop = y;
        else window.scrollTo(window.scrollX, y);
      }
      continue;
    }
    const ordered = snapshotTargetsWithOrder(targets, findReaderScrollContainer(targets))
      .sort((a, b) => a.orderTop - b.orderTop || a.orderLeft - b.orderLeft || a.seq - b.seq);
    if (ordered.some((entry, i) => i && entry.orderTop === ordered[i - 1].orderTop &&
        entry.orderLeft === ordered[i - 1].orderLeft)) continue;
    const complete = ordered.map((entry) => entry.target);
    const liveUrls = missing.map((i) => complete[i].url).filter(Boolean);
    if (new Set(liveUrls).size === liveUrls.length) return complete;
  }
  if (missing.some((i) => pages[i])) return pages;
  return null;
}

async function discoverAllChapterTargets(signal, {
  onScanProgress, backgroundMode = false, firstMissing = 0, expectedPages = 0,
} = {}) {
  const initialTargets = collectChapterTargets();
  let scrollContainer = findReaderScrollContainer(initialTargets);
  const origWinX = window.scrollX;
  const origWinY = window.scrollY;
  const origContainerTop = scrollContainer ? scrollContainer.scrollTop : 0;
  const origContainerLeft = scrollContainer ? scrollContainer.scrollLeft : 0;

  const getScrollHeight = () => {
    if (scrollContainer) return scrollContainer.scrollHeight;
    return Math.max(
      document.scrollingElement?.scrollHeight || 0,
      document.documentElement?.scrollHeight || 0,
      document.body?.scrollHeight || 0,
    );
  };
  const getClientHeight = () => {
    if (scrollContainer) return Math.max(300, scrollContainer.clientHeight || 800);
    return Math.max(300, window.innerHeight || 800);
  };
  const setScrollTop = (y) => {
    if (scrollContainer) {
      scrollContainer.scrollTop = y;
    } else {
      window.scrollTo(origWinX, y);
    }
  };

  let discovered = mergeDiscoveredTargets([], snapshotTargetsWithOrder(initialTargets, scrollContainer));
  onScanProgress?.(discovered.length);

  try {
    const maxSteps = 420;
    const bottomRetryDelays = [250, 350, 450, 550];
    // For a nearly complete strip, sweep only the remaining tail and a small
    // overlap first. If earlier virtualized/lazy pages were skipped, fall back
    // to a clean full top-to-bottom sweep so page order and count stay exact.
    const tail = firstMissing > 2 && expectedPages > firstMissing;
    const tailStartY = tail ? Math.max(0, getScrollHeight() - getClientHeight()) *
      (firstMissing - 2) / expectedPages : 0;

    const runSweep = async (startY, { stopAtExpected = false } = {}) => {
      let y = startY;
      for (let stepIdx = 0; stepIdx < maxSteps; stepIdx += 1) {
        if (signal?.aborted) throw abortError();
        const ch = getClientHeight();
        const sh = getScrollHeight();
        if (sh <= ch + 120 && stepIdx > 0) break;

        setScrollTop(y);
        await sleepWithAbort(130, signal);

        const snapshot = snapshotTargetsWithOrder(collectChapterTargets(), scrollContainer);
        const prevLen = discovered.length;
        discovered = mergeDiscoveredTargets(discovered, snapshot);
        if (stopAtExpected && discovered.length >= expectedPages) break;
        if (!scrollContainer && discovered.length) {
          scrollContainer = findReaderScrollContainer(discovered.map((entry) => entry.target));
        }
        if (discovered.length !== prevLen || (backgroundMode && stepIdx % 5 === 0)) {
          onScanProgress?.(discovered.length);
        }

        const nextSh = getScrollHeight();
        const step = backgroundMode
          ? Math.max(1000, Math.round(ch * 1.5))
          : Math.max(360, Math.round(ch * 0.85));
        if (y + ch >= nextSh - 24) {
          let expanded = false;
          for (const delayMs of bottomRetryDelays) {
            setScrollTop(Math.max(0, getScrollHeight() - ch));
            await sleepWithAbort(delayMs, signal);
            const lateSnapshot = snapshotTargetsWithOrder(collectChapterTargets(), scrollContainer);
            const latePrevLen = discovered.length;
            discovered = mergeDiscoveredTargets(discovered, lateSnapshot);
            if (!scrollContainer && discovered.length) {
              scrollContainer = findReaderScrollContainer(discovered.map((entry) => entry.target));
            }
            if (discovered.length !== latePrevLen || backgroundMode) {
              onScanProgress?.(discovered.length);
            }
            const grewSh = getScrollHeight();
            if (grewSh > nextSh + 40 || discovered.length > latePrevLen) {
              y = Math.min(Math.max(0, nextSh - ch) + step, Math.max(0, grewSh - ch));
              expanded = true;
              break;
            }
          }
          if (expanded) continue;
          break;
        }
        y += step;
      }
    };

    await runSweep(tailStartY, { stopAtExpected: tail });

    let fullSweepRan = !tail;
    if (tail && discovered.length < expectedPages) {
      setScrollTop(0);
      await sleepWithAbort(130, signal);
      discovered = mergeDiscoveredTargets([], snapshotTargetsWithOrder(collectChapterTargets(), scrollContainer));
      onScanProgress?.(discovered.length);
      await runSweep(0, { stopAtExpected: false });
      fullSweepRan = true;
    }

    const slots = findScrollSweepSlots().filter((el) => fullSweepRan ||
      el.getBoundingClientRect().bottom >= 0).slice(0, 60);
    if (slots.length) {
      for (const el of slots) {
        if (signal?.aborted) throw abortError();
        if (!el.isConnected) continue;
        if (el.tagName === "IMG" && extractLazyImageUrl(el, location.href)) continue;
        if (el.tagName === "CANVAS" && isCanvasPopulated(el)) continue;
        el.scrollIntoView?.({ behavior: "instant", block: "center" });
        await sleepWithAbort(180, signal);
      }
      const finalSnapshot = snapshotTargetsWithOrder(collectChapterTargets(), scrollContainer);
      discovered = mergeDiscoveredTargets(discovered, finalSnapshot);
      onScanProgress?.(discovered.length);
    }
  } finally {
    if (scrollContainer) {
      scrollContainer.scrollTop = origContainerTop;
      scrollContainer.scrollLeft = origContainerLeft;
    }
    window.scrollTo(origWinX, origWinY);
  }

  const limit = minSidePx();
  return discovered
    .map((entry) => entry.target)
    .filter((target) => {
      if (target.kind !== "img") return true;
      const el = target.el;
      if (!el?.isConnected) return Boolean(target.url && !isPlaceholderImageUrl(target.url));
      const activeSrc = el.currentSrc || el.src || "";
      const isDecoded = Boolean(el.complete && el.naturalWidth > 0 && el.naturalHeight > 0);
      if (
        isDecoded &&
        !isPlaceholderImageUrl(activeSrc) &&
        (!target.url || activeSrc === target.url) &&
        (el.naturalWidth < limit || el.naturalHeight < limit)
      ) {
        return false;
      }
      return true;
    });
}

function sendBackgroundMessage(type, payload, imageInfo) {
  const start = imageInfo && performance.now();
  if (imageInfo) payload = { ...payload, googleImageDiagnostics: true };
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ target: "background", type, payload }, (res) => {
      if (imageInfo) {
        const failure = chrome.runtime.lastError || !res ? "gnBridge"
          : res.ok === false ? res.imageFailure || "gnNetwork" : !res.dataUrl ? "gnInvalid" : null;
        recordImage(imageInfo, res?.imageTrace, performance.now() - start, failure);
      }
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else if (res && res.ok === false) {
        reject(new Error(res.error || `Background message ${type} failed`));
      } else {
        resolve(res || { ok: true });
      }
    });
  });
}

function normalizeToCanvas(source) {
  if (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement) {
    return source;
  }
  const w = source?.naturalWidth || source?.videoWidth || source?.width || 0;
  const h = source?.naturalHeight || source?.videoHeight || source?.height || 0;
  if (w <= 0 || h <= 0) {
    throw new Error("Decoded image has zero dimensions");
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d").drawImage(source, 0, 0, w, h);
  return canvas;
}

function loadedPageUrl(img) {
  if (!img?.isConnected || !img.complete ||
      img.naturalWidth < minSidePx() || img.naturalHeight < minSidePx()) return "";
  const active = img.currentSrc || img.src;
  return isPlaceholderImageUrl(active) ? "" : active;
}

function cleanPageCanvas(img) {
  try {
    const canvas = normalizeToCanvas(img);
    canvas.getContext("2d").getImageData(0, 0, 1, 1);
    return canvas;
  } catch {
    // A cross-origin image can display even when the browser forbids pixel access.
    return null;
  }
}

function liveImageUrl(target) {
  const img = target.el;
  if (target.kind !== "img" || !img?.isConnected) return target.url;
  return loadedPageUrl(img) || extractLazyImageUrl(img, location.href) || target.url;
}

async function readerImageDataUrl(url, signal, imageInfo) {
  const trace = imageInfo && {};
  const start = trace && performance.now();
  let failure;
  try {
    const response = await measureImageStep(trace, "headers", fetch(url, { credentials: "include", signal }));
    if (!response.ok) throw new Error(`Image fetch HTTP ${response.status}`);
    const blob = await measureImageStep(trace, "body", response.blob());
    if (trace) trace.bytes = blob.size;
    if (!blob.size || !blob.type.startsWith("image/")) throw new Error("Invalid reader image");
    const { mimeType, base64 } = await measureImageStep(trace, "encode", blobToBase64(blob));
    return `data:${mimeType};base64,${base64}`;
  } catch (error) {
    if (trace) failure = imageFailure(error, trace);
    throw error;
  } finally {
    if (trace) recordImage({ ...imageInfo, source: "reader" }, trace, performance.now() - start, failure);
  }
}

// Space starts, not completions. A hidden tab can turn even a short timer into
// a one-second wait, so never schedule one when processing covered the interval.
export function createPagePacer(profile, signal, now = () => performance.now(), sleep = sleepWithAbort) {
  let nextStart = 0;
  return {
    tryStart(interval) {
      const start = now();
      if (signal.aborted || start < nextStart) return false;
      nextStart = start + interval;
      return true;
    },
    async start(interval) {
      if (signal.aborted) throw abortError();
      const remaining = nextStart - now();
      if (remaining > 0) await timed(profile, "pace", () => sleep(Math.ceil(remaining), signal));
      if (signal.aborted) throw abortError();
      nextStart = now() + interval;
    },
  };
}

function numberedImage(index, currentUrl, isOriginal) {
  const img = document.querySelector(`img.reader-page__image[alt="Page ${index + 1}"]`);
  if (!img?.isConnected) return "missUnmounted";
  const loaded = loadedPageUrl(img);
  const url = loaded || extractLazyImageUrl(img, location.href);
  if (!/^https?:\/\//i.test(url) || isPlaceholderImageUrl(url) || url === currentUrl) return "missUrl";
  if (!isOriginal && loaded && (img.crossOrigin != null || url.startsWith(location.origin + "/"))) return "missCanvas";
  return { url };
}

// Discovery already established chapter order. Never infer an index from
// the current DOM order or navigate, scroll or wake a lazy page to speculate.
export function createDiscoveredImageProbe(targets, getOverlays, getInFlightPromises) {
  const urls = new Map();
  const elements = new Map();
  for (const target of targets) {
    if (target?.url) urls.set(target.url, (urls.get(target.url) || 0) + 1);
    if (target?.el) elements.set(target.el, (elements.get(target.el) || 0) + 1);
  }
  const chapter = location.href;
  const slotSelector = "[data-page],[data-number],[data-index]";
  const slotKey = slot => slot && ["data-page", "data-number", "data-index"]
    .map(name => slot.getAttribute(name)).join("|");
  return (index, currentUrl) => {
    const target = targets[index];
    if (!target) return "missSkipped";
    if (target.kind !== "img") return "missCanvas";
    const { el, url } = target;
    if (isPlaceholderImageUrl(url) || url === currentUrl || urls.get(url) !== 1 ||
        (el && elements.get(el) !== 1)) return "missStale";
    // An element-free target can only come from a unique resume manifest URL.
    const slot = el?.closest?.(slotSelector);
    const key = slotKey(slot);
    const loaded = loadedPageUrl(el);
    const width = el?.naturalWidth;
    const height = el?.naturalHeight;
    const valid = () => {
      if (location.href !== chapter || targets[index] !== target || target.url !== url || target.el !== el) return false;
      if (!el) return true;
      if (!el.isConnected || getOverlays()?.has(el) || getInFlightPromises()?.has(el) ||
          el.closest?.(slotSelector) !== slot || slotKey(slot) !== key) return false;
      const active = loadedPageUrl(el);
      if (loaded && (!active || el.naturalWidth !== width || el.naturalHeight !== height)) return false;
      return (active || extractLazyImageUrl(el, location.href)) === url;
    };
    if (!valid()) return "missStale";
    // Use exactly the same pixels as foreground processing. In particular,
    // don't refetch an origin-clean decoded image or transcode its canvas.
    const direct = loaded && (el.crossOrigin != null || url.startsWith(location.origin + "/") ||
      /^(blob:|data:image\/)/i.test(url));
    if (!direct && !/^https?:\/\//i.test(url)) return "missUrl";
    return { url, valid, direct: direct ? el : null };
  };
}

// One speculative image per chapter, shared by the two OCR schedulers.
function createReaderPrefetch(profile, signal, pacer, isOriginal, google, probe = numberedImage) {
  let pending = null;
  let inFlight = false;
  return {
    peek: () => pending,
    start(index, currentUrl) {
      if (pending || inFlight || index == null || signal.aborted) return "missBusy";
      const candidate = probe(index, currentUrl, isOriginal);
      if (typeof candidate === "string") return candidate;
      const { url, valid, direct } = candidate;
      if (direct) {
        const canvas = cleanPageCanvas(direct);
        if (!canvas) return "missCanvas";
        profile.prefetchRequests = (profile.prefetchRequests || 0) + 1;
        pending = { index, url, valid, direct: true, result: Promise.resolve({ canvas }) };
        return;
      }
      if (!pacer.tryStart(DOWNLOAD_PACE_LOCAL_MS)) return "missPace";
      profile.prefetchRequests = (profile.prefetchRequests || 0) + 1;
      inFlight = true;
      const info = google ? { profile, page: index + 1, source: "prefetch" } : undefined;
      const result = sendBackgroundMessage(MESSAGE.FETCH_IMAGE, { imageUrl: url }, info)
        .then(res => ({ dataUrl: res.dataUrl }), error => ({ error }))
        .finally(() => { inFlight = false; });
      pending = { index, url, result, valid };
    },
    async take(index, target) {
      const entry = pending;
      pending = null;
      if (!entry) return false;
      if (index !== entry.index || !target || entry.valid?.() === false || liveImageUrl(target) !== entry.url) {
        if (google) countNetwork(profile, "gnStale");
        return false;
      }
      const late = inFlight;
      const start = google && performance.now();
      const result = await timed(profile, "image", () => raceWithAbort(entry.result, signal));
      if (google && !entry.direct) countNetwork(profile, "gnWait", performance.now() - start);
      if (entry.valid?.() === false || liveImageUrl(target) !== entry.url) {
        if (google) countNetwork(profile, "gnStale");
        return false;
      }
      if (google && !entry.direct) countNetwork(profile, result.error ? "gnPrefetchFailed" : late ? "gnLate" : "gnReady");
      target.prefetched = { ...result, url: entry.url, profile, valid: entry.valid };
      return true;
    },
  };
}

export async function fetchChapterImage(target, { signal, sleepFn = sleepWithAbort, diagnostic }) {
  const img = target.kind === "img" ? target.el : null;
  const info = diagnostic?.imageInfo;
  let lastError;
  let blocked = false;
  for (let attempt = 0; attempt <= 2; attempt += 1) {
    if (signal?.aborted) throw abortError();
    const scroll = attempt > 0 && img?.isConnected;
    const x = window.scrollX;
    const y = window.scrollY;
    let url;
    try {
      if (attempt) {
        diagnostic?.retry(lastError);
        if (scroll) img.scrollIntoView?.({ behavior: "instant", block: "center" });
        const start = info && performance.now();
        await sleepFn(computeBackoffDelayMs(attempt - 1, {
          baseMs: 1500, isRateLimit: /\b429\b/.test(lastError?.message),
        }), signal);
        if (info) countNetwork(info.profile, "gnBackoff", performance.now() - start);
      }
      url = liveImageUrl(target);
      if (isPlaceholderImageUrl(url)) throw new Error("Missing image URL for target");
      if (/^data:/i.test(url)) return url;
      if (/^blob:/i.test(url)) return await readerImageDataUrl(url, signal, info);
      if (attempt) {
        try {
          return await readerImageDataUrl(url, signal, info);
        } catch (err) {
          if (err?.name === "AbortError" || signal?.aborted || /\b429\b/.test(err.message)) throw err;
          blocked ||= /\b403\b/.test(err.message);
        }
      }
      // A failed prefetch counts as attempt zero, including the usual 429 backoff.
      const cached = target.prefetched;
      if (cached) delete target.prefetched;
      const hit = cached && !attempt && cached.url === url;
      if (hit && cached.error) throw cached.error;
      const res = hit ? cached : await sendBackgroundMessage(MESSAGE.FETCH_IMAGE, { imageUrl: url }, info);
      if (!parseDataUrl(res.dataUrl)) throw new Error("Invalid background image");
      if (hit) cached.profile.prefetchHits = (cached.profile.prefetchHits || 0) + 1;
      return res.dataUrl;
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) throw err;
      lastError = err;
      blocked ||= /\b403\b/.test(err.message);
      // Keep original bytes whenever possible. Re-encode only as a last resort.
      if (attempt && url && loadedPageUrl(img) === url) {
        const canvas = cleanPageCanvas(img);
        const png = canvas?.toDataURL("image/png");
        if (png?.startsWith("data:image/png;base64,")) return png;
      }
    } finally {
      if (scroll) window.scrollTo(x, y);
    }
  }
  const error = new Error(blocked
    ? "Image fetch HTTP 403. The site denied access after retries and reader refresh. Check site access and retry later."
    : lastError.message);
  error.imageRetriesExhausted = true;
  // An earlier 403 followed by a different failure (e.g. 429) isn't a persistent denial.
  error.imageForbidden = /^Image fetch HTTP 403\b/.test(lastError.message);
  throw error;
}

async function fetchTargetBaseSource(target, options) {
  if (target.kind !== "img") return options.fetchCleanBaseImage(target);
  if (target.prefetched?.valid?.() === false) delete target.prefetched;
  if (target.prefetched?.canvas) {
    const { canvas, profile } = target.prefetched;
    delete target.prefetched;
    profile.prefetchHits = (profile.prefetchHits || 0) + 1;
    countNetwork(options.diagnostic?.imageInfo?.profile, "gnCanvas");
    return canvas;
  }
  const img = target.el;
  if (loadedPageUrl(img)) {
    const canvas = cleanPageCanvas(img);
    if (canvas) {
      countNetwork(options.diagnostic?.imageInfo?.profile, "gnCanvas");
      return canvas;
    }
  }
  const dataUrl = await fetchChapterImage(target, options);
  return observeImageDecode(options.diagnostic?.imageInfo?.profile, options.loadImageElement(dataUrl));
}

export function parseDataUrl(dataUrl) {
  const raw = String(dataUrl || "");
  const match = /^data:([^;,]+)?;base64,(.+)$/i.exec(raw);
  if (!match) return null;
  const mimeType = String(match[1] || "image/png").trim().toLowerCase() || "image/png";
  return { mimeType, base64: match[2] };
}

function canvasToBlob(canvas, mimeType = "image/png") {
  if (typeof canvas?.toBlob === "function") {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Canvas export produced empty Blob"));
      }, mimeType);
    });
  }
  const parsed = parseDataUrl(canvas?.toDataURL?.(mimeType));
  if (!parsed) throw new Error("Canvas export failed");
  return Promise.resolve(base64ToBlob(parsed.base64, parsed.mimeType));
}

async function fetchOriginalPageData(target, { fetchCleanBaseImage, loadImageElement, signal }) {
  if (target.kind !== "canvas" && liveImageUrl(target)) {
    const dataUrl = await fetchChapterImage(target, { signal });
    const parsed = parseDataUrl(dataUrl);
    if (parsed) return { ...parsed, dataUrl, decodedImg: null };
    throw new Error("Invalid original page image");
  }

  const rawSource = await fetchTargetBaseSource(target, { fetchCleanBaseImage, loadImageElement, signal });
  if (signal?.aborted) throw abortError();
  const baseCanvas = normalizeToCanvas(rawSource);
  const blob = await canvasToBlob(baseCanvas, "image/png");
  const encoded = await blobToBase64(blob);
  return {
    base64: encoded.base64,
    mimeType: encoded.mimeType,
    dataUrl: `data:${encoded.mimeType};base64,${encoded.base64}`,
    decodedImg: baseCanvas,
  };
}

async function createCoverThumbnailFromSource(baseSource) {
  try {
    const srcW = Math.max(1, baseSource?.naturalWidth || baseSource?.videoWidth || baseSource?.width || 0);
    const srcH = Math.max(1, baseSource?.naturalHeight || baseSource?.videoHeight || baseSource?.height || 0);
    if (srcW <= 1 || srcH <= 1) return null;
    const outW = Math.min(360, srcW);
    const cropH = srcH > srcW * 2.2 ? Math.round(srcW * 1.5) : srcH;
    const outH = Math.max(1, Math.round(cropH * (outW / srcW)));
    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(baseSource, 0, 0, srcW, cropH, 0, 0, outW, outH);
    return await new Promise((resolve) => {
      canvas.toBlob((thumb) => resolve(thumb || null), "image/webp", 0.85);
    });
  } catch {
    return null;
  }
}

// Read only the chapter header. The online tracker also needs the individual
// sources so it can reject a previous chapter's title during SPA navigation.
export function readChapterMetadataInputs() {
  const h1 = document.querySelector("h1")?.textContent || "";
  const breadcrumbs = [];
  const crumbNodes = document.querySelectorAll(
    "nav[aria-label*='breadcrumb' i] a, nav[aria-label*='breadcrumb' i] span, .breadcrumb a, .breadcrumb li, .breadcrumbs a, .breadcrumbs li",
  );
  for (const node of crumbNodes) {
    const text = (node.textContent || "").trim();
    if (text && breadcrumbs.length < 12) breadcrumbs.push(text);
  }
  return {
    titleTag: document.title || "",
    h1Text: h1,
    breadcrumbTexts: breadcrumbs,
    url: location.href,
  };
}

function readPageMetadataFromDom() {
  return extractChapterMetadata(readChapterMetadataInputs());
}

function deriveDrawerOfflineState(res, { isDownloading = false, error = "", mode = "translated" } = {}) {
  const chapter = res?.chapter ?? null;
  const stats = {
    chapterCount: Number(res?.stats?.chapterCount) || 0,
    totalBytes: Number(res?.stats?.totalBytes) || 0,
  };
  const pageCount = Math.max(0, Number(chapter?.pageCount) || 0);
  const completedPages = Math.max(0, Number(chapter?.completedPages) || 0);
  const totalBytes = Math.max(0, Number(chapter?.totalBytes) || 0);

  let status = "idle";
  if (isDownloading) {
    status = "downloading";
  } else if (chapter) {
    if (chapter.status === "complete") {
      status = "complete";
    } else if (chapter.status === "partial") {
      status = completedPages > 0 ? "partial" : "idle";
    } else if (chapter.status === "downloading") {
      if (pageCount > 0 && completedPages >= pageCount) status = "complete";
      else if (completedPages >= 1) status = "partial";
      else status = "idle";
    }
  }

  return {
    status,
    phase: "",
    mode: normalizeChapterMode(chapter?.mode ?? mode),
    completedPages,
    pageCount,
    totalBytes,
    error: error ? String(error) : "",
    libraryCount: stats.chapterCount,
    libraryBytes: stats.totalBytes,
  };
}

export function createChapterDownloader({
  getSettings,
  getOverlays,
  getInFlightPromises,
  getChapterContext,
  setChapterContext,
  getViewMode = () => "translated",
  buildPunchedInpaintCanvas,
  fetchCleanBaseImage,
  loadImageElement,
  isRateLimitError,
  onStateChange = () => {},
}) {
  let activeAbort = null;
  let activeRunPromise = null;
  let exporting = false;
  let lastError = "";

  const resolveMode = (explicitMode) =>
    normalizeChapterMode(explicitMode !== undefined && explicitMode !== null ? explicitMode : getViewMode());
  const currentChapterId = async (explicitMode) => {
    const mode = resolveMode(explicitMode);
    const target = mode === "original" ? "" : (await getSettings())?.[PREFERENCE_KEY.TO_LANG] || "en";
    return buildChapterStorageId(location.href, mode, target);
  };

  const emitStateFromStatus = (statusRes, { error = "", mode = "translated" } = {}) => {
    const state = deriveDrawerOfflineState(statusRes, {
      isDownloading: Boolean(activeAbort && !activeAbort.signal.aborted),
      error,
      mode,
    });
    onStateChange(state);
    return state;
  };

  async function refreshStatus({ error = "", mode } = {}) {
    if (activeAbort && !activeAbort.signal.aborted) {
      return null;
    }
    lastError = error || "";
    const resolvedMode = resolveMode(mode);
    const chapterId = await currentChapterId(resolvedMode);
    try {
      const res = await sendBackgroundMessage(MESSAGE.CHAPTER_DB_GET_STATUS, { chapterId });
      return emitStateFromStatus(res, { error: lastError, mode: resolvedMode });
    } catch {
      return emitStateFromStatus(null, { error: lastError, mode: resolvedMode });
    }
  }

  async function translateWithRetries(entries, { useLlm, from, to, signal, diagnostic, pipeline, batchDownload, batchTrace }) {
    let attempt = 0;
    while (true) {
      if (signal?.aborted) throw abortError();
      try {
        if (useLlm) {
          return await translateTextsWithByok(entries, {
            batchDownload,
            batchTrace,
            from,
            to,
            previousContext: getChapterContext() || [],
            signal,
          });
        }
        return await translateTexts(entries, { from, to, signal, diagnostic });
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        const rateLimited = isRateLimitError(err);
        if (!rateLimited || attempt >= MAX_TRANSLATE_RETRIES) throw err;
        pipeline?.stopReaderWatch();
        diagnostic?.retry(err, true);
        const delayMs = computeBackoffDelayMs(attempt, { isRateLimit: true });
        attempt += 1;
        diagnostic?.mark(useLlm ? "retry" : "backoff");
        await sleepWithAbort(delayMs, signal);
        diagnostic?.mark(useLlm ? "llm" : "local");
      }
    }
  }

  async function recognizePage(rawSource, url, settings, signal, profile, lookaheadStats, googleConcurrent = false, previousGoogleLamaId) {
    const deep = lookaheadStats ?? profile.deep;
    const inputStart = deep && performance.now();
    const baseCanvas = normalizeToCanvas(rawSource);
    const scaled = downscale(baseCanvas);
    elapsedMetric(deep, "input", inputStart);
    const encodeStart = deep && performance.now();

    let dataUrl = null;
    try {
      dataUrl = toDataUrl(scaled);
    } catch {
      dataUrl = null;
    }
    elapsedMetric(deep, "inputEncode", encodeStart);

    const from = settings[PREFERENCE_KEY.FROM_LANG];
    const bubblesOnly = Boolean(settings[PREFERENCE_KEY.BUBBLES_ONLY]);
    const aiInpainting = settings[PREFERENCE_KEY.AI_INPAINTING] !== false;

    const roundStart = deep && performance.now();
    const ocrRes = await timed(profile, "ocr", () => raceWithAbort(
      sendBackgroundMessage(MESSAGE.OFFSCREEN_OCR, {
        dataUrl,
        imageUrl: dataUrl ? undefined : url,
        width: scaled.width,
        height: scaled.height,
        sourceLang: from,
        bubblesOnly,
        aiInpainting,
        progressiveAiInpaint: true,
        deepProfile: Boolean(deep),
        ...(googleConcurrent ? { googleConcurrent, previousGoogleLamaId } : {}),
      }),
      signal,
    ));
    const ocr = ocrRes.result;
    if (deep && ocr?.deep) {
      const gateWait = ocr.googleConcurrency?.wait || 0;
      // Waiting for the prior crop to start is neither OCR nor messaging.
      if (gateWait) profile.ocr = Math.max(0, profile.ocr - gateWait);
      const overhead = performance.now() - roundStart - ocr.deep.ocrWork - ocr.deep.queue - gateWait;
      addMetric(deep, "bridge", Math.max(0, overhead));
      mergeDeep(deep, ocr.deep);
      if (lookaheadStats) addMetric(deep, "aheadPages");
    }
    return {
      baseCanvas, ocr,
      width: ocr?.sourceWidth || scaled.width,
      height: ocr?.sourceHeight || scaled.height,
    };
  }

  function requestRefinement(ocr, profile) {
    // Keep only the outcome in the next slot, never the previous page image.
    const job = ocr.googleLamaId ? (ocr.googleJobStats = {}) : null;
    return ocr.inpaintJobId
      ? sendBackgroundMessage(MESSAGE.OFFSCREEN_INPAINT_REFINE, {
          inpaintJobId: ocr.inpaintJobId,
        })
          .then((res) => {
            mergeDeep(profile.deep, res?.lamaDeep);
            if (job) {
              if (res?.googleLamaFailed) job.miss = "gtLamaError";
              else if (res?.googleEmptyMask) job.miss = "gtEmptyMask";
              else if (res?.lamaDeep?.lamaCrops) job.miss = "gtLamaEnded";
              else if (res?.lamaDeep) job.miss = "gtNoCrop";
            }
            if (res?.googleLamaFailed) profile.googleSerial = 1;
            if (res?.lamaMs) profile.lama = (profile.lama || 0) + res.lamaMs;
            return res?.inpaintDataUrl || null;
          })
          .catch(() => {
            if (job) {
              job.miss = "gtLamaError";
              profile.googleSerial = 1;
            }
            return null;
          })
      : null;
  }

  async function processSinglePage({
    batchDownload,
    batchJobId,
    concurrentGoogleLama,
    pipeline,
    googlePipeline,
    diagnostic,
    incoming,
    outgoing,
    prepared,
    profile,
    prefetchNext,
    translationPacer,
    target,
    pageIndex,
    settings,
    signal,
    officialCoverPromise = null,
  }) {
    if (signal?.aborted) throw abortError();

    const inFlightPromises = getInFlightPromises();
    const activeLive = inFlightPromises?.get(target.el);
    if (activeLive) {
      await raceWithAbort(activeLive.catch(() => {}), signal);
    }
    if (signal?.aborted) throw abortError();

    // The image can change while waiting for OCR or a live overlay. Never
    // reuse the old base canvas, OCR or LaMa output with a new source.
    if (target.prefetched?.valid?.() === false) {
      delete target.prefetched;
      if (prepared) await raceWithAbort(prepared.refinePromise, signal);
      prepared = null;
    }
    const overlays = getOverlays();
    const existing = target.el?.isConnected ? overlays?.get(target.el) : null;
    const sig = target.el?.isConnected ? targetSignature(target) : target.url || "";
    const usableOverlay = existing && existing.signature === sig && !existing.failed &&
      existing.toLang === settings[PREFERENCE_KEY.TO_LANG];

    let baseSource = null;
    let inpaintSource = null;
    let activeEntries = [];
    let sourceWidth = 0;
    let sourceHeight = 0;
    let usedNetworkOcr = false;

    if (usableOverlay) {
      if (existing.refinePromise) {
        await raceWithAbort(Promise.resolve(existing.refinePromise).catch(() => {}), signal);
      }
      if (signal?.aborted) throw abortError();

      if (existing.renderMeta) {
        // Case A: Reuse live translated overlay without duplicate OCR or translation.
        const { entries, sourceWidth: metaW, sourceHeight: metaH, inpaintDataUrl, restoredIndices } =
          existing.renderMeta;
        activeEntries = restoredIndices?.size
          ? entries.filter((_, idx) => !restoredIndices.has(idx))
          : entries;
        baseSource = await timed(profile, "image", () => fetchTargetBaseSource(target, { fetchCleanBaseImage, loadImageElement, signal, diagnostic }));
        inpaintSource = inpaintDataUrl ? await loadImageElement(inpaintDataUrl) : null;
        if (inpaintSource && restoredIndices?.size) {
          inpaintSource = buildPunchedInpaintCanvas(
            inpaintSource,
            metaW,
            metaH,
            entries,
            restoredIndices,
          );
        }
        sourceWidth = metaW;
        sourceHeight = metaH;
      } else if (existing.hasBubbles === false) {
        // Case B: Overlay finished with zero detected bubbles; bake clean image directly.
        const rawSource = await timed(profile, "image", () => fetchTargetBaseSource(target, { fetchCleanBaseImage, loadImageElement, signal, diagnostic }));
        const baseCanvas = normalizeToCanvas(rawSource);
        const scaled = downscale(baseCanvas);
        baseSource = baseCanvas;
        inpaintSource = null;
        activeEntries = [];
        sourceWidth = scaled.width;
        sourceHeight = scaled.height;
      }
    }

    if (baseSource && outgoing) outgoing.reason = "missOverlay";
    if (baseSource && existing?.renderMeta) diagnostic?.add?.("gtOverlay");
    if (!baseSource) {
      let page;
      if (signal.aborted) throw abortError();
      if (prepared && target.prefetched?.url === liveImageUrl(target)) {
        page = prepared;
        if (target.prefetched.canvas) countNetwork(diagnostic?.imageInfo?.profile, "gnCanvas");
        delete target.prefetched;
        profile.prefetchHits = (profile.prefetchHits || 0) + 1;
        if (googlePipeline) profile.googleUsed = (profile.googleUsed || 0) + 1;
        else incoming.used = true;
      } else {
        if (prepared) await prepared.refinePromise;
        const rawSource = await timed(profile, "image", () => fetchTargetBaseSource(target, { fetchCleanBaseImage, loadImageElement, signal, diagnostic }));
        if (signal.aborted) throw abortError();
        prefetchNext?.();
        diagnostic?.mark("ocr");
        page = await recognizePage(rawSource, target.url, settings, signal, profile, undefined,
          Boolean(googlePipeline && concurrentGoogleLama));
        splitOcr(profile, page.ocr?.timings);
      }
      if (signal.aborted) throw abortError();
      prefetchNext?.();
      const { ocr } = page;
      diagnostic?.observeOcr?.(ocr);
      baseSource = page.baseCanvas;
      sourceWidth = page.width;
      sourceHeight = page.height;

      if (ocr?.bubbles?.length) {
        usedNetworkOcr = true;
        const from = settings[PREFERENCE_KEY.FROM_LANG];
        const to = settings[PREFERENCE_KEY.TO_LANG];
        const useLlm = settings[PREFERENCE_KEY.ENGINE_MODE] === "byok";
        const refinePromise = page.refinePromise ?? requestRefinement(ocr, profile);
        googlePipeline?.start(refinePromise, ocr.googleLamaId, ocr.googleJobStats);
        await translationPacer?.start(useLlm ? DOWNLOAD_PACE_LLM_MS : DOWNLOAD_PACE_LOCAL_MS);
        diagnostic?.mark(useLlm ? "llm" : "local");
        const translate = () => timed(profile, useLlm ? "llm" : "local", () =>
          translateWithRetries(ocr.bubbles, {
            useLlm, from, to, signal, diagnostic, pipeline, batchDownload,
            batchTrace: useLlm && batchDownload && batchJobId ? { jobId: batchJobId, pageIndex } : undefined,
          }));
        const translated = await (pipeline ? pipeline.translate(refinePromise, translate, outgoing, prefetchNext) : translate());
        if (signal?.aborted) throw abortError();

        if (useLlm && translated.length) {
          const pagePairs = translated
            .filter((b) => b.style !== "sfx" && b.text && b.translated)
            .map((b) => ({ s: b.text, t: b.translated }));
          if (pagePairs.length) setChapterContext(pagePairs.slice(-6));
        }

        diagnostic?.mark("lama");
        const refinedUrl = refinePromise ? await timed(profile, "refine", () => raceWithAbort(refinePromise, signal)) : null;
        const finalInpaintUrl = refinedUrl || ocr.inpaintDataUrl || null;
        const inpaintDecodeStart = profile.deep && performance.now();
        inpaintSource = finalInpaintUrl ? await loadImageElement(finalInpaintUrl) : null;
        elapsedMetric(profile.deep, "inpaintDecode", inpaintDecodeStart);
        activeEntries = translated;
      } else {
        if (outgoing) outgoing.reason = "missTextless";
        googlePipeline?.start(null);
        activeEntries = [];
        inpaintSource = null;
      }
    }

    if (signal?.aborted) throw abortError();
    diagnostic?.mark("render");
    // FontFaceSet.ready also waits for the host's layout and unrelated fonts.
    const fontKey = settings?.[PREFERENCE_KEY.FONT_FAMILY];
    if (activeEntries.length) {
      const fontStart = profile.deep && performance.now();
      await raceWithAbort(ensureFontsLoaded(fontKey), signal);
      elapsedMetric(profile.deep, "fonts", fontStart);
    }
    const fontFamily = resolveFontFamily(fontKey);
    const fontSizeOverride = settings?.[PREFERENCE_KEY.FONT_SIZE];
    const maxDim = Math.max(sourceWidth, sourceHeight);
    const clampScale = maxDim > MAX_WEBP_DIM ? MAX_WEBP_DIM / maxDim : 1;
    const outWidth = Math.max(1, Math.round(sourceWidth * clampScale));
    const outHeight = Math.max(1, Math.round(sourceHeight * clampScale));

    const renderStart = performance.now();
    const blob = await renderTranslatedImageBlob(baseSource, inpaintSource, activeEntries, {
      deep: profile.deep,
      sourceWidth,
      sourceHeight,
      fontFamily,
      fontSizeOverride,
      mimeType: "image/webp",
      quality: 0.9,
    });
    if (signal?.aborted) throw abortError();

    const encodeStart = profile.deep && performance.now();
    const { base64: blobBase64, mimeType } = await blobToBase64(blob);
    recordRender(profile.deep, renderStart, encodeStart, blob);
    profile.render = (profile.render || 0) + (performance.now() - renderStart);
    let coverBase64 = null;
    let coverMimeType = null;
    if (pageIndex === 0) {
      let official = null;
      if (officialCoverPromise) {
        try {
          official = await raceWithAbort(officialCoverPromise, signal);
        } catch (err) {
          if (err?.name === "AbortError") throw err;
          official = null;
        }
      }
      if (official?.found && official.coverBase64) {
        coverBase64 = official.coverBase64;
        coverMimeType = official.coverMimeType || "image/webp";
      } else {
        // Fallback to clean untranslated original page 1 (never OCR-overlaid text).
        const coverBlob = await createCoverThumbnailFromSource(baseSource);
        if (coverBlob) {
          const encodedCover = await blobToBase64(coverBlob);
          coverBase64 = encodedCover.base64;
          coverMimeType = encodedCover.mimeType;
        }
      }
    }

    return {
      usedNetworkOcr,
      pagePayload: {
        pageIndex,
        sourceUrl: target.url || "",
        width: outWidth,
        height: outHeight,
        blobBase64,
        mimeType,
        coverBase64,
        coverMimeType,
      },
    };
  }

  async function processOriginalPage({
    profile,
    prefetchNext,
    target,
    pageIndex,
    signal,
    officialCoverPromise = null,
  }) {
    if (signal?.aborted) throw abortError();
    const raw = await timed(profile, "image", () => fetchOriginalPageData(target, {
      fetchCleanBaseImage,
      loadImageElement,
      signal,
    }));
    if (signal?.aborted) throw abortError();
    prefetchNext?.();

    let decodedImg = raw.decodedImg;
    let outWidth =
      decodedImg?.naturalWidth ||
      decodedImg?.width ||
      (target.kind === "img" && target.el?.complete ? target.el.naturalWidth : 0) ||
      0;
    let outHeight =
      decodedImg?.naturalHeight ||
      decodedImg?.height ||
      (target.kind === "img" && target.el?.complete ? target.el.naturalHeight : 0) ||
      0;

    let coverBase64 = null;
    let coverMimeType = null;
    if (pageIndex === 0) {
      let official = null;
      if (officialCoverPromise) {
        try {
          official = await raceWithAbort(officialCoverPromise, signal);
        } catch (err) {
          if (err?.name === "AbortError") throw err;
          official = null;
        }
      }
      if (official?.found && official.coverBase64) {
        coverBase64 = official.coverBase64;
        coverMimeType = official.coverMimeType || "image/webp";
      } else {
        if (!decodedImg && raw.dataUrl) {
          decodedImg = await loadImageElement(raw.dataUrl).catch(() => null);
        }
        if (decodedImg) {
          if (!outWidth) outWidth = decodedImg.naturalWidth || decodedImg.width || 0;
          if (!outHeight) outHeight = decodedImg.naturalHeight || decodedImg.height || 0;
          const coverBlob = await createCoverThumbnailFromSource(decodedImg);
          if (coverBlob) {
            const encodedCover = await blobToBase64(coverBlob);
            coverBase64 = encodedCover.base64;
            coverMimeType = encodedCover.mimeType;
          }
        }
      }
    } else if ((!outWidth || !outHeight) && raw.dataUrl) {
      const probe = await loadImageElement(raw.dataUrl).catch(() => null);
      if (probe) {
        outWidth = probe.naturalWidth || probe.width || outWidth;
        outHeight = probe.naturalHeight || probe.height || outHeight;
      }
    }

    return {
      usedNetworkOcr: false,
      pagePayload: {
        pageIndex,
        sourceUrl: target.url || "",
        width: outWidth,
        height: outHeight,
        blobBase64: raw.base64,
        mimeType: raw.mimeType,
        coverBase64,
        coverMimeType,
      },
    };
  }

  async function startDownload({
    resume = false,
    silentUnload = false,
    batchJobId,
    overrideMeta = null,
    overrideChapterId = "",
    targetLanguage = "",
    mode = null,
    onProgress = null,
    retryEmptyDiscovery = false,
  } = {}) {
    if (activeRunPromise) return activeRunPromise;

    const controller = new AbortController();
    activeAbort = controller;
    const { signal } = controller;
    lastError = "";

    const profile = {};
    const emitProgress = (payload) => {
      onStateChange(payload);
      onProgress?.({ ...payload, profile: { ...profile, ...(profile.deep && { deep: { ...profile.deep } }) } });
    };

    const onBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = t("offlineLeaveWarning");
    };
    if (!silentUnload) {
      window.addEventListener("beforeunload", onBeforeUnload);
    }

    const run = async () => {
      const resolvedMode = resolveMode(mode);
      const isOriginal = resolvedMode === "original";
      if (silentUnload && !isOriginal) profile.deep = {};
      const settings = isOriginal ? null : { ...await getSettings() };
      if (settings) settings[PREFERENCE_KEY.FROM_LANG] = readerSourceLang(settings[PREFERENCE_KEY.FROM_LANG], location.hostname);
      if (settings && targetLanguage) settings[PREFERENCE_KEY.TO_LANG] = targetLanguage;
      const fromLang = isOriginal ? "" : settings?.[PREFERENCE_KEY.FROM_LANG] || "auto";
      const toLang = isOriginal ? "" : settings?.[PREFERENCE_KEY.TO_LANG] || "en";
      const chapterId = buildChapterStorageId(overrideChapterId || location.href, resolvedMode, toLang);
      const useLlm = !isOriginal && (settings?.[PREFERENCE_KEY.ENGINE_MODE] || "local") === "byok";
      const domMeta = readPageMetadataFromDom();
      const meta = {
        title: String(overrideMeta?.title || domMeta.title || "Untitled").trim(),
        chapterLabel: String(overrideMeta?.chapterLabel || domMeta.chapterLabel || "").trim(),
      };

      let savedCount = 0;
      let totalPages = 0;
      let totalBytes = 0;
      let finalStatus = "idle";
      let errorCode = "";
      let recoveryPage = 0;
      let pipeline = null;
      let googlePipeline = null;
      let diagnostic;
      const unresolved = [];
      let aborted = false;
      let libraryStats = { chapterCount: 0, totalBytes: 0 };

      try {
        let savedIndices = [];
        let manifest = null;
        let expectedPages = Number(overrideMeta?.expectedPageCount) || 0;
        if (resume) {
          const statusRes = await sendBackgroundMessage(MESSAGE.CHAPTER_DB_GET_STATUS, { chapterId, resume: true });
          manifest = statusRes?.resumeManifest;
          savedIndices = Array.isArray(statusRes?.savedIndices) ? statusRes.savedIndices : [];
          savedCount = savedIndices.length;
          expectedPages = Math.max(expectedPages, Number(statusRes?.chapter?.pageCount) || 0);
          libraryStats = {
            chapterCount: Number(statusRes?.stats?.chapterCount) || 0,
            totalBytes: Number(statusRes?.stats?.totalBytes) || 0,
          };
        }

        totalPages = expectedPages;
        const firstMissing = computeMissingPageIndices(expectedPages, savedIndices)[0] || 0;
        const discoveryStart = performance.now();
        const numberedPages = await mangaFirePageCount(signal, expectedPages);
        const targetsByNumber = numberedPages ? Array(numberedPages).fill(null) : null;
        let targets = targetsByNumber || await resumeReaderTargets(expectedPages, savedIndices, signal, manifest);
        const fastResume = !numberedPages && Boolean(targets);
        const scan = () => discoverAllChapterTargets(signal, {
          backgroundMode: silentUnload,
          firstMissing,
          expectedPages,
          onScanProgress: (foundCount) => {
            emitProgress({
              status: "downloading",
              phase: "scanning",
              mode: resolvedMode,
              completedPages: savedCount,
              pageCount: expectedPages || foundCount,
              totalBytes: 0,
              error: "",
              libraryCount: libraryStats.chapterCount,
              libraryBytes: libraryStats.totalBytes,
            });
          },
        });
        if (!targets) {
          emitProgress({ status: "downloading", phase: "scanning", mode: resolvedMode,
            completedPages: savedCount, pageCount: expectedPages, totalBytes: 0, error: "" });
          targets = await scan();
        }
        if (signal.aborted) throw abortError();
        if (!targets.length && retryEmptyDiscovery && !savedCount) {
          const emptyRetryDelays = [1500, 2000, 2500, 3000];
          for (const delayMs of emptyRetryDelays) {
            emitProgress({
              status: "downloading",
              phase: "scanning",
              mode: resolvedMode,
              completedPages: 0,
              pageCount: 0,
              totalBytes: 0,
              error: "",
              libraryCount: libraryStats.chapterCount,
              libraryBytes: libraryStats.totalBytes,
            });
            await sleepWithAbort(delayMs, signal);
            targets = await discoverAllChapterTargets(signal, {
              backgroundMode: silentUnload,
              onScanProgress: (foundCount) => {
                emitProgress({
                  status: "downloading",
                  phase: "scanning",
                  mode: resolvedMode,
                  completedPages: 0,
                  pageCount: foundCount,
                  totalBytes: 0,
                  error: "",
                  libraryCount: libraryStats.chapterCount,
                  libraryBytes: libraryStats.totalBytes,
                });
              },
            });
            if (signal.aborted) throw abortError();
            if (targets.length) break;
          }
        }
        profile.discovery = performance.now() - discoveryStart;
        if (targets.length < expectedPages) {
          totalPages = expectedPages;
          throw new Error(`Reader found only ${targets.length}/${expectedPages} pages. Retry when the chapter has loaded.`);
        }
        totalPages = targets.length;
        if (!totalPages) {
          throw new Error(t("offlineNoPages"));
        }

        if (!resume) {
          await sendBackgroundMessage(MESSAGE.CHAPTER_DB_DELETE, { chapterId }).catch(() => {});
          savedCount = 0;
        }

        const startRes = await sendBackgroundMessage(MESSAGE.CHAPTER_DB_SAVE_START, {
          resumeManifest: {
            pageUrls: targets.map((target, i) => !target ? manifest?.pageUrls?.[i] || "" :
              target.kind === "img" && /^https?:\/\//i.test(target.url) ? target.url : ""),
            referer: location.href,
          },
          id: chapterId,
          mode: resolvedMode,
          title: meta.title,
          chapterLabel: meta.chapterLabel,
          siteHost: location.hostname || "",
          sourceUrl: location.href,
          fromLang,
          toLang,
          pageCount: totalPages,
        });
        if (startRes?.chapter) {
          savedCount = Number(startRes.chapter.completedPages) || savedCount;
          totalBytes = Number(startRes.chapter.totalBytes) || 0;
        }

        emitProgress({
          status: "downloading",
          phase: "downloading",
          mode: resolvedMode,
          completedPages: savedCount,
          pageCount: totalPages,
          totalBytes,
          error: "",
          libraryCount: libraryStats.chapterCount,
          libraryBytes: libraryStats.totalBytes,
        });

        const missingIndices = resume
          ? computeMissingPageIndices(totalPages, savedIndices)
          : Array.from({ length: totalPages }, (_, idx) => idx);
        // Don't let two broken slots starve the rest of a virtual reader.
        if (numberedPages && overrideMeta?.deferredPages?.length) {
          const deferred = new Set(overrideMeta.deferredPages);
          missingIndices.sort((a, b) => Number(deferred.has(a + 1)) - Number(deferred.has(b + 1)));
        }

        const pageCoverUrl = overrideMeta?.pageCoverUrl || extractPageCoverUrl(document, location.href);
        const seriesSourceUrl = overrideMeta?.seriesSourceUrl || location.href;
        const seriesKey = normalizeSeriesKey({
          title: meta.title,
          siteHost: location.hostname || "",
        });
        const officialCoverPromise = missingIndices.includes(0)
          ? sendBackgroundMessage(MESSAGE.FETCH_MANGA_COVER, {
              title: meta.title,
              pageCoverUrl,
              seriesKey,
              sourceUrl: seriesSourceUrl,
            }).catch(() => null)
          : null;

        let firstImageError = "";
        let consecutiveMisses = 0;
        let consecutiveForbidden = 0;
        const imagePacer = silentUnload ? createPagePacer(profile, signal) : null;
        const translationPacer = silentUnload ? createPagePacer(profile, signal) : null;
        const google = !isOriginal && (settings?.[PREFERENCE_KEY.ENGINE_MODE] || "local") === "local";
        // The numbered Google reader has its own LaMa gate and detection
        // canvas settings. Other readers keep the existing foreground path.
        const concurrentGoogleLama = Boolean(numberedPages && google);
        const discoveredProbe = silentUnload && !numberedPages && !isOriginal &&
          missingIndices.some((index, pos) => pos > 0 && targets[index]?.kind === "img")
          ? createDiscoveredImageProbe(targets, getOverlays, getInFlightPromises) : undefined;
        const prefetch = silentUnload && (numberedPages || discoveredProbe)
          ? createReaderPrefetch(profile, signal, imagePacer, isOriginal, google, discoveredProbe)
          : null;
        if (useLlm && prefetch) {
          pipeline = createLlmOcrPipeline({
            profile, signal, peek: prefetch.peek,
            prepare: async (input, url, timings, canStartOcr) => {
              let source = input;
              if (typeof input === "string") {
                if (!parseDataUrl(input)) throw new Error("Invalid prefetched image");
                source = await raceWithAbort(loadImageElement(input), signal);
              }
              if (signal.aborted) throw abortError();
              if (!canStartOcr()) return null;
              const page = await recognizePage(source, url, settings, signal, timings, profile.deep);
              if (!page.ocr || signal.aborted) throw new Error("Lookahead OCR unavailable");
              page.refinePromise = requestRefinement(page.ocr, profile);
              return page;
            },
          });
        }
        if (prefetch && google) {
          googlePipeline = createGoogleOcrPipeline({
            profile, signal, peek: prefetch.peek,
            decode: dataUrl => {
              if (!parseDataUrl(dataUrl)) throw new Error("Invalid prefetched image");
              return raceWithAbort(observeImageDecode(profile, loadImageElement(dataUrl)), signal);
            },
            recognize: (source, url, timings, previousId) =>
              recognizePage(source, url, settings, signal, timings, profile.deep, concurrentGoogleLama, previousId),
            refine: ocr => requestRefinement(ocr, profile),
          });
        }
        const PAGE_MAX_RETRIES = 2;
        let outgoing;
        for (let pos = 0; pos < missingIndices.length; pos += 1) {
          if (signal.aborted) throw abortError();
          const incoming = outgoing;
          outgoing = pipeline && pos + 1 < missingIndices.length ? {} : undefined;
          const pageIndex = missingIndices[pos];
          if (pipeline) {
            diagnostic?.finish();
            diagnostic = startLlmPage(profile, pageIndex + 1, totalPages);
          } else if (googlePipeline) {
            diagnostic?.finish();
            diagnostic = startGooglePage(profile, pageIndex + 1, totalPages, undefined, phase => {
              if (signal.aborted) return;
              onProgress?.({
                phase, completedPages: savedCount, pageCount: totalPages,
                profile: { ...profile, deep: { ...profile.deep } },
              });
            });
          }
          let target = numberedPages
            ? await timed(profile, "reader", () => loadMangaFirePage(pageIndex + 1, numberedPages, signal))
            : targets[pageIndex];
          // Keep prefetched bytes/canvases off the chapter-long discovery list.
          if (discoveredProbe && target) target = { ...target };
          diagnostic?.mark("image");
          let prefetched = await prefetch?.take(pageIndex, target);
          diagnostic?.mark("wait");
          let prepared = pipeline && await pipeline.take(pageIndex, target?.prefetched?.url);
          if (googlePipeline) {
            prepared = await raceWithAbort(googlePipeline.take(pageIndex, target?.prefetched?.url), signal);
          }
          diagnostic?.mark("reader");
          if (prepared && incoming) incoming.reason = "missStale";
          if (signal.aborted) throw abortError();
          // A reader can recycle the slot during image fetch or lookahead OCR.
          if (numberedPages && target && (!target.el.isConnected ||
              (target.el.alt && target.el.alt !== `Page ${pageIndex + 1}`))) {
            if (prepared) await prepared.refinePromise;
            prepared = null;
            target = await timed(profile, "reader", () => loadMangaFirePage(pageIndex + 1, numberedPages, signal));
            prefetched = false;
          }
          if (!target) {
            consecutiveForbidden = 0;
            if (outgoing) outgoing.reason = "missSkipped";
            unresolved.push(pageIndex + 1);
            recoveryPage ||= pageIndex + 1;
            if (numberedPages && ++consecutiveMisses >= 2) {
              errorCode = "READER_STALLED";
              throw new Error(`Reader stalled on pages ${unresolved.slice(-2).join(", ")}. Retry to resume.`);
            }
            continue;
          }
          consecutiveMisses = 0;
          if (fastResume && target.el && (!target.el.isConnected || !target.url)) {
            target.el.scrollIntoView?.({ block: "center", behavior: "instant" });
            for (const ms of [150, 350, 700]) {
              await sleepWithAbort(ms, signal);
              if (!target.el.isConnected) break;
              if (target.kind === "img") target.url = liveImageUrl(target);
              if (target.url || (target.kind === "canvas" && isCanvasPopulated(target.el))) break;
            }
            if (!target.el.isConnected || (!target.url &&
                (target.kind !== "canvas" || !isCanvasPopulated(target.el)))) {
              consecutiveForbidden = 0;
              unresolved.push(pageIndex + 1);
              recoveryPage ||= pageIndex + 1;
              continue;
            }
          }

          if (!prefetched) await imagePacer?.start(DOWNLOAD_PACE_LOCAL_MS);
          const prefetchNext = prefetch
            ? () => {
                const reason = prefetch.start(missingIndices[pos + 1], target.url);
                if (outgoing) outgoing.prefetch = reason;
              }
            : null;
          let usedNetworkOcr = false;
          let saveRes = null;
          let pageErr = null;
          const contextBeforePage = pipeline ? getChapterContext() : null;
          for (let attempt = 0; attempt <= PAGE_MAX_RETRIES; attempt += 1) {
            if (signal.aborted) throw abortError();
            try {
              diagnostic?.mark("image");
              const processed = isOriginal
                ? await processOriginalPage({
                    profile,
                    prefetchNext,
                    target,
                    pageIndex,
                    signal,
                    officialCoverPromise: pageIndex === 0 ? officialCoverPromise : null,
                  })
                : await processSinglePage({
                    // All batch worker tabs, including readers without numbered slots.
                    batchDownload: silentUnload,
                    batchJobId,
                    concurrentGoogleLama,
                    pipeline,
                    googlePipeline: attempt === 0 ? googlePipeline : null,
                    diagnostic,
                    incoming,
                    outgoing,
                    prepared,
                    profile,
                    prefetchNext,
                    translationPacer,
                    target,
                    pageIndex,
                    settings,
                    signal,
                    officialCoverPromise: pageIndex === 0 ? officialCoverPromise : null,
                  });
              if (signal.aborted) throw abortError();
              usedNetworkOcr = processed.usedNetworkOcr;

              diagnostic?.mark("save");
              saveRes = await timed(profile, "save", () => sendBackgroundMessage(MESSAGE.CHAPTER_DB_SAVE_PAGE, {
                chapterId,
                ...processed.pagePayload,
              }));
              pageErr = null;
              break;
            } catch (err) {
              if (err?.name === "AbortError" || signal.aborted) throw err;
              if (googlePipeline) {
                if (!err.imageRetriesExhausted && attempt < PAGE_MAX_RETRIES) diagnostic.pageRetry();
                diagnostic.mark("drain");
                await raceWithAbort(googlePipeline.drain(), signal);
                prepared = null;
              }
              if (pipeline) {
                // Retry with the preceding page's context even after a render/save failure.
                setChapterContext(contextBeforePage);
                if (!err.imageRetriesExhausted && attempt < PAGE_MAX_RETRIES) {
                  diagnostic.retry(err, isRateLimitError(err));
                }
                diagnostic.mark("drain");
                await raceWithAbort(pipeline.suspend(), signal);
                if (outgoing) outgoing.reason = "missRetry";
                prepared = null;
              }
              pageErr = err;
              if (fastResume && err.imageRetriesExhausted && !target.el && attempt < PAGE_MAX_RETRIES) {
                const refreshed = await resumeReaderTargets(totalPages, savedIndices, signal, null);
                if (refreshed?.[pageIndex]?.url && refreshed[pageIndex].url !== target.url) {
                  target = refreshed[pageIndex];
                  continue;
                }
              }
              if (err.imageRetriesExhausted || attempt >= PAGE_MAX_RETRIES) break;
              const waitMs = isRateLimitError(err)
                ? 3000 * (attempt + 1)
                : 1000 * (attempt + 1);
              diagnostic?.mark("retry");
              await timed(profile, "retry", () => sleepWithAbort(waitMs, signal));
            }
          }
          if (pageErr) {
            if (silentUnload && pageErr.imageRetriesExhausted) {
              firstImageError ||= String(pageErr.message || pageErr);
              recoveryPage ||= pageIndex + 1;
              unresolved.push(pageIndex + 1);
              // Count exhausted pages, never individual requests or failed prefetches.
              consecutiveForbidden = pageErr.imageForbidden ? consecutiveForbidden + 1 : 0;
              if (consecutiveForbidden >= MAX_CONSECUTIVE_IMAGE_403) {
                errorCode = BATCH_ERROR_CODE.IMAGE_FORBIDDEN;
                const pages = unresolved.slice(-MAX_CONSECUTIVE_IMAGE_403);
                recoveryPage = pages[0];
                throw new Error(`${t("batchImageForbidden")} (${pages.join(", ")})`);
              }
              continue;
            }
            throw new Error(
              `Page ${pageIndex + 1}/${totalPages}: ${String(pageErr?.message || pageErr || "Failed")}`,
            );
          }

          consecutiveForbidden = 0;
          pipeline?.resume();
          diagnostic?.finish();
          profile.tabPages = (profile.tabPages || 0) + 1;
          if (googlePipeline) profile.googlePages = (profile.googlePages || 0) + 1;
          recordLookahead(profile, incoming);
          savedCount = Number(saveRes?.chapter?.completedPages) || savedCount + 1;
          totalBytes = Number(saveRes?.chapter?.totalBytes) || totalBytes;
          if (saveRes?.stats) {
            libraryStats = {
              chapterCount: Number(saveRes.stats.chapterCount) || libraryStats.chapterCount,
              totalBytes: Number(saveRes.stats.totalBytes) || libraryStats.totalBytes,
            };
          }

          emitProgress({
            status: "downloading",
            phase: "downloading",
            mode: resolvedMode,
            completedPages: savedCount,
            pageCount: totalPages,
            totalBytes,
            error: "",
            libraryCount: libraryStats.chapterCount,
            libraryBytes: libraryStats.totalBytes,
          });

          if (!silentUnload && pos + 1 < missingIndices.length) {
            const paceMs = usedNetworkOcr && useLlm ? DOWNLOAD_PACE_LLM_MS : DOWNLOAD_PACE_LOCAL_MS;
            await timed(profile, "pace", () => sleepWithAbort(paceMs, signal));
          }
        }

        if (signal.aborted) throw abortError();
        if (unresolved.length) {
          errorCode = "READER_STALLED";
          if (firstImageError) throw new Error(`Pages ${unresolved.join(", ")} of ${totalPages}: ${firstImageError}`);
          throw new Error(`Reader has not loaded pages ${unresolved.join(", ")} of ${totalPages}. Retry to resume.`);
        }
        emitProgress({ status: "downloading", phase: "verifying", mode: resolvedMode,
          completedPages: savedCount, pageCount: totalPages, totalBytes });
        await sendBackgroundMessage(MESSAGE.CHAPTER_DB_FINALIZE, {
          chapterId,
          status: "complete",
          pageCount: totalPages,
        });
        finalStatus = "complete";
      } catch (err) {
        diagnostic?.finish();
        const isAbort = signal.aborted || err?.name === "AbortError";
        aborted = isAbort;
        const errorText = isAbort ? "" : String(err?.message || t("offlineDownloadFailed"));
        if (errorText.includes("Verification failed: missing page")) errorCode = "READER_STALLED";
        try {
          if (signal.reason === "discard-download") {
            await sendBackgroundMessage(MESSAGE.CHAPTER_DB_DELETE, { chapterId, incompleteOnly: true });
            savedCount = totalBytes = 0;
          } else if (savedCount >= 1) {
            await sendBackgroundMessage(MESSAGE.CHAPTER_DB_FINALIZE, {
              chapterId,
              status: "partial",
              pageCount: totalPages || savedCount,
            });
            finalStatus = "partial";
          } else {
            await sendBackgroundMessage(MESSAGE.CHAPTER_DB_DELETE, { chapterId });
            finalStatus = "idle";
          }
        } catch {
          if (signal.reason === "discard-download") lastError = "Could not remove the cancelled download.";
        }
        if (!isAbort) {
          lastError = errorText;
        }
      } finally {
        if (pipeline) await pipeline.disable();
        if (googlePipeline) await googlePipeline.drain();
        if (!silentUnload) {
          window.removeEventListener("beforeunload", onBeforeUnload);
        }
        if (activeAbort === controller) activeAbort = null;
        activeRunPromise = null;
        await refreshStatus({ error: lastError, mode: resolvedMode });
      }

      return {
        profile,
        ok: finalStatus === "complete" && !lastError,
        status: finalStatus,
        mode: resolvedMode,
        completedPages: savedCount,
        pageCount: totalPages,
        totalBytes,
        error: lastError,
        errorCode,
        recoveryPage,
        deferredPages: unresolved,
        aborted,
      };
    };

    activeRunPromise = run();
    return activeRunPromise;
  }

  function cancelDownload({ discard = true } = {}) {
    if (activeAbort && !activeAbort.signal.aborted) {
      activeAbort.abort(discard ? "discard-download" : undefined);
    }
  }

  async function clearChapter() {
    cancelDownload({ discard: false });
    if (activeRunPromise) {
      await activeRunPromise.catch(() => {});
    }
    const chapterId = await currentChapterId();
    await sendBackgroundMessage(MESSAGE.CHAPTER_DB_DELETE, { chapterId }).catch(() => {});
    await refreshStatus();
  }

  async function openReader() {
    const chapterId = await currentChapterId();
    await sendBackgroundMessage(MESSAGE.OPEN_READER, { chapterId }).catch(() => {});
  }

  async function openLibrary(mode) {
    await sendBackgroundMessage(MESSAGE.OPEN_READER, { mode: resolveMode(mode) }).catch(() => {});
  }

  async function exportCbz() {
    if (exporting) return;
    exporting = true;
    try {
      const chapterId = await currentChapterId();
      const statusRes = await sendBackgroundMessage(MESSAGE.CHAPTER_DB_GET_STATUS, { chapterId });
      const chapter = statusRes?.chapter ?? null;
      const savedIndices = Array.isArray(statusRes?.savedIndices)
        ? [...statusRes.savedIndices].sort((a, b) => a - b)
        : [];
      if (!chapter || !savedIndices.length) return;

      const pages = [];
      for (const pageIndex of savedIndices) {
        const pageRes = await sendBackgroundMessage(MESSAGE.CHAPTER_DB_GET_PAGE, {
          chapterId,
          pageIndex,
        });
        const page = pageRes?.page;
        if (!page?.blobBase64) continue;
        pages.push({
          pageIndex: page.pageIndex,
          mimeType: page.mimeType || "image/webp",
          blob: base64ToBlob(page.blobBase64, page.mimeType || "image/webp"),
        });
      }
      if (!pages.length) return;

      const cbzBlob = await buildCbzBlob(pages);
      const url = URL.createObjectURL(cbzBlob);
      const link = document.createElement("a");
      const meta = readPageMetadataFromDom();
      link.href = url;
      link.download = sanitizeCbzFilename(
        chapter.title || meta.title,
        chapter.chapterLabel || meta.chapterLabel,
        { mode: normalizeChapterMode(chapter.mode) },
      );
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      console.warn("[manga-translator] CBZ export failed:", err);
    } finally {
      exporting = false;
    }
  }

  return {
    startDownload,
    cancelDownload,
    clearChapter,
    openReader,
    openLibrary,
    exportCbz,
    refreshStatus,
    isDownloading: () => Boolean(activeAbort && !activeAbort.signal.aborted),
  };
}
