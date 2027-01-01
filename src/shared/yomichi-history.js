import { classifyPageUrl } from "../content/chapter-gate.js";
import { normalizeHostKey } from "./sites.js";

export const READING_DELAY_MS = 5000;
export const MAX_VISIT_AGE_MS = 60000;

const TRACKING = /^(?:utm_.+|fbclid|gclid|dclid|msclkid|igshid|mc_cid|mc_eid|ref|referrer|ref_src|_ga|_gl)$/i;
const SELECTOR = /^(?:id|cid|ch|ep|title|series|manga|comic|book|work|chapter|episode|vol|volume|lang|language|locale|group|scanlator|release|edition|version|variant|translation|team|server|type|mode|part)(?:_?(?:id|no|number|slug))?$/i;
const UNSAFE = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;

// Keep only replayable reader addresses. Dropping an unknown parameter could
// merge editions or turn a signed address into a broken link.
export function readingUrl(raw) {
  if (typeof raw !== "string" || raw.length > 4096 || UNSAFE.test(raw)) return null;
  let url, path;
  try {
    url = new URL(raw);
    path = decodeURIComponent(url.pathname);
  } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || UNSAFE.test(path) ||
      /[\\?;#@]|(?:^|\/)(?:auth|token|session|password|access_token|api_key)(?:[=/]|$)/i.test(path) ||
      /^\/(?:[a-z]{2}\/)?(?:search|browse|catalog|directory|filter)(?:\/|$)/i.test(path)) return null;
  if (url.hash && !/^#(?:page[-=_/]?)?\d+$/i.test(url.hash)) return null;
  url.hash = "";
  const keep = new URLSearchParams();
  for (const [key, value] of url.searchParams) {
    if (TRACKING.test(key) || (key === "page" && /^\d+$/.test(value))) continue;
    const naverEpisode = url.hostname === "comic.naver.com" && url.pathname === "/webtoon/detail" &&
      key === "no" && /^\d+$/.test(value) && /^\d+$/.test(url.searchParams.get("titleId")) &&
      url.searchParams.getAll("no").length === 1 && url.searchParams.getAll("titleId").length === 1;
    const walker = url.hostname === "comic-walker.com" && /^\/detail\/[\w-]+\/episodes\/[\w-]+$/.test(url.pathname) &&
      key === "co" && value === "true" && url.searchParams.getAll(key).length === 1;
    if ((!SELECTOR.test(key) && !naverEpisode && !walker) || !/^[\p{L}\p{N} ._~-]{1,180}$/u.test(value)) return null;
    keep.append(key, value);
  }
  keep.sort();
  url.search = keep.toString();
  url.pathname = url.pathname.replace(/\/+$/, "");
  // A bare viewer with no chapter selector cannot restore this visit.
  if (/^\/(?:[a-z]{2}\/)?(?:read|reader|viewer|chapter|episode)$/i.test(url.pathname) &&
      ![...keep.keys()].some(key => /^(?:id|cid|ch|ep|chapter|episode)(?:_?(?:id|no|number|slug))?$/i.test(key))) return null;
  // MangaOni redirects chapter links to their first page.
  if (normalizeHostKey(url.hostname) === "manga-oni.com")
    url.pathname = url.pathname.replace(/^(\/lector\/[^/]+\/\d{4,})\/p[1-9]\d*$/, "$1");
  if (normalizeHostKey(url.hostname) === "mangadex.org") {
    url.pathname = url.pathname.replace(/^(\/chapter\/[^/]+)\/\d+$/, "$1");
  }
  return classifyPageUrl(url.href) === "non_reader" ? null : url.href;
}

function sourceSeriesKey(url, title) {
  const host = normalizeHostKey(url.host);
  for (const [key, value] of url.searchParams) {
    if (/^(?:title|series|manga|comic|book|work)(?:_?(?:id|no|slug))?$/i.test(key)) {
      return host + "|" + key.toLowerCase() + "|" + value;
    }
  }
  if (host === "w1.fireforcemanga.org" && /^\/manga\/fire-?force-chapter-\d+(?:\.\d+)?$/i.test(url.pathname))
    return host + "|slug|fire-force";
  const match = /\/(title|manga|manhwa|manhua|comic|series|webtoon|read)\/([^/]+)(?:\/|$)/i.exec(url.pathname);
  if (match) {
    const [, section, slug] = match;
    // MangaFire uses both /read/slug.id/en/chapter-N and /title/id-slug/chapter/id.
    if (host === "mangafire.to" && (section === "read" || section === "title")) {
      const id = section === "read" ? /\.([a-z0-9]+)$/i.exec(slug) : /^([a-z0-9]*\d[a-z0-9]*)-/i.exec(slug);
      if (id) return host + "|id|" + id[1];
    }
    if (section !== "read" || (/\/read\/[^/]+\/.+/i.test(url.pathname) &&
        !/^(?:chapter|ep|episode|ch|[a-z]{2}|\d+)$/i.test(slug))) return host + "|slug|" + slug;
  }
  const normalized = title.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  if (!/\p{L}/u.test(normalized) || /^(?:loading|untitled|reader|chapter|episode|unknown|manga|home|search)$/i.test(normalized)) return null;
  return host + "|title|" + normalized;
}

function displayText(value, max) {
  if (typeof value !== "string" || value.length > max || UNSAFE.test(value) || /https?:\/\//i.test(value)) return "";
  return value.trim().replace(/\s+/g, " ");
}

// For list rows already validated by parseListEntry. Storage still uses
// readingRecord and independently validates every visit.
export function scannedSeriesKey(url, title, label) {
  const name = displayText(title, 300);
  return name && displayText(label, 100) ? sourceSeriesKey(url, name) : null;
}

export function readingRecord(chapter, lastReadAt) {
  const readerUrl = readingUrl(chapter?.readerUrl);
  const title = displayText(chapter?.title, 300);
  const chapterLabel = displayText(chapter?.chapterLabel, 100);
  if (!readerUrl || !title || !chapterLabel || !Number.isSafeInteger(lastReadAt) || lastReadAt <= 0) return null;
  const sourceKey = sourceSeriesKey(new URL(readerUrl), title);
  if (!sourceKey) return null;
  return { sourceSeriesKey: sourceKey, chapterKey: readerUrl, readerUrl, title, chapterLabel, lastReadAt };
}

export function isCurrentVisit(visit, now = Date.now()) {
  const { startedAt, lastReadAt } = visit || {};
  return Number.isSafeInteger(startedAt) && Number.isSafeInteger(lastReadAt) && startedAt > 0 &&
    lastReadAt - startedAt >= READING_DELAY_MS && lastReadAt <= now && now - startedAt <= MAX_VISIT_AGE_MS;
}
