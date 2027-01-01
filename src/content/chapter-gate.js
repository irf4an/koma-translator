// 3-layer Chapter Gate heuristics:
//   Layer 1: URL classification ("reader" | "non_reader" | "unknown")
//   Layer 2: Element-level card/backdrop/chrome/grid filtering
//   Layer 3: Structural verification for unknown URLs

const LANG_PREFIX_RE = /^\/(?:en|id|ja|jp|ko|kr|es|fr|pt|pt-br|de|it|vi|th|zh|zh-cn|zh-tw|ru|ar|tr|pl)(?=\/|$)/i;

// Layer 1A: Positive reader URL patterns (checked BEFORE non-reader patterns so
// nested URLs like /title/<slug>/chapter/<id> or /manga/<slug>/chapter-1 match as reader).
const READER_PATH_PATTERNS = [
  /(?:^|\/)(?:read|reader|viewer)(?:\/|$)/i,
  /(?:^|\/)(?:chapter|chapters|ch|episode|episodes|ep)(?:\/[^/]+|[-_.]\d[\w.-]*)(?:\/|$)/i,
  /(?:^|[/_-])(?:chapter|episode|ch|ep)[-_.]?\d+(?:[._-][\w-]+)?(?:\/|$)/i,
  /\/(?:g|gallery)\/\d+\/\d+\/?$/i,
  /\/(?:manga|comic|series|title|webtoon|manhwa|manhua)\/[^/]+\/(?:v\d+\/)?(?:c|ch|ep|chapter|episode)?[-_.]?\d+(?:[._-]\d+)?(?:\/|$)/i,
];

const READER_QUERY_RE = /(?:^|[?&])(?:chapter|chapter_id|episode|episode_no|ep|cid|ch)=[^&]+/i;

// Layer 1B: Explicit non-reader URL patterns (homepages, browse/search/filter, title info pages).
const NON_READER_SECTION_RE =
  /^\/(?:home|index|index\.html|latest|newest|recent|popular|trending|top|ranking|rankings|hot|new|updates|updated|browse|filter|search|discover|explore|directory|catalog|catalogue|list|az-list|a-z|genre|genres|tag|tags|category|categories|type|types|status|author|authors|artist|artists|group|groups|scanlator|scanlators|bookmarks|bookmark|favorites|favourites|library|reading-list|history|profile|user|users|account|settings|login|signin|sign-in|register|signup|sign-up|auth|notifications|schedule|calendar|news|blog|about|contact|faq|help|dmca|privacy|terms|support|donate|titles|mangas|comics|series|manhwa|manhua)(?:\/|$)/i;

// Single-segment detail pages like /title/70oj-ran-and-the-gray-world, /manga/hirayasumi/,
// /titles/100234, or 2-segment UUID+slug detail pages like /title/<uuid>/<slug> (MangaDex).
const DETAIL_PAGE_RE =
  /^\/(?:title|titles|manga|mangas|manhwa|manhua|comic|comics|series|book|books|work|works|novel|novels|webtoon|webtoons|detail|details|info|m|b)\/[^/]+\/?$/i;

const UUID_DETAIL_PAGE_RE =
  /^\/(?:title|manga|comic|series)\/[0-9a-f]{8}-[0-9a-f-]{12,}(?:\/[^/]+)?\/?$/i;

// Webtoon series list pages: /en/action/some-title/list?title_no=...
const SERIES_LIST_TAIL_RE = /\/(?:list|info|details|comments|reviews|chapters|episodes)\/?$/i;

const NON_READER_HREF_RE =
  /(?:^|\/)(?:title|titles|manga|mangas|series|comic|comics|genre|genres|tag|tags|filter|browse|search|author|artist|user|profile|login|register|bookmark|home)(?:\/|$)/i;

const DECORATIVE_META_RE =
  /(?:^|[^a-z0-9])(?:cover|poster|thumb|thumbnail|backdrop|banner|hero|avatar|logo|icon|badge|promo|advert|adsense|recommend|recommended|related|popular|trending|sidebar|widget|navbar|header|footer|card-img|manga-card|comic-card|item-cover)(?:[^a-z0-9]|$)/i;

const READER_CONTAINER_META_RE =
  /(?:^|[^a-z0-9])(?:reader|chapter-content|chapter-images|chapter-pages|reading-content|reading-area|viewer|comic-page|manga-page|page-break|pages-container|webtoon-viewer|canvas-viewer|img-reader)(?:[^a-z0-9]|$)/i;

export function classifyPageUrl(urlString) {
  if (!urlString) return "unknown";
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return "unknown";
  }

  if (parsed.protocol === "file:") return "reader";
  if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "::1") {
    return "unknown";
  }

  const rawPath = parsed.pathname || "/";
  if (parsed.hostname === "comic.naver.com" && rawPath === "/webtoon/detail" &&
      ["titleId", "no"].every(key => parsed.searchParams.getAll(key).length === 1 &&
        /^\d+$/.test(parsed.searchParams.get(key)))) return "reader";
  const search = parsed.search || "";
  const strippedPath = rawPath.replace(LANG_PREFIX_RE, "") || "/";

  // Naver puts the episode number in "no" on a /webtoon/detail path
  // that otherwise looks like a series information page.
  if (/(^|\.)comic\.naver\.com$/i.test(parsed.hostname) && /^\/webtoon\/detail\/?$/.test(rawPath) &&
      /^\d+$/.test(parsed.searchParams.get("titleId")) && /^\d+$/.test(parsed.searchParams.get("no"))) {
    return "reader";
  }

  for (const path of [rawPath, strippedPath]) {
    for (const pattern of READER_PATH_PATTERNS) {
      if (pattern.test(path)) return "reader";
    }
  }
  if (READER_QUERY_RE.test(search)) return "reader";

  // Homepage (root or language-prefixed root like /en/ or /id/).
  if (strippedPath === "/" || strippedPath === "") return "non_reader";

  // Detail / title info / series list pages.
  if (DETAIL_PAGE_RE.test(strippedPath) || UUID_DETAIL_PAGE_RE.test(strippedPath)) {
    return "non_reader";
  }
  if (SERIES_LIST_TAIL_RE.test(strippedPath)) return "non_reader";

  // Browse / search / filter / catalog / profile pages.
  if (NON_READER_SECTION_RE.test(strippedPath)) return "non_reader";

  return "unknown";
}

export function isLikelySeriesPageUrl(urlString) {
  if (!urlString) return false;
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (classifyPageUrl(parsed.href) === "reader") return false;

  const strippedPath = (parsed.pathname || "/").replace(LANG_PREFIX_RE, "") || "/";
  if (strippedPath === "/" || strippedPath === "") return false;

  if (DETAIL_PAGE_RE.test(strippedPath) || UUID_DETAIL_PAGE_RE.test(strippedPath)) {
    return true;
  }
  if (SERIES_LIST_TAIL_RE.test(strippedPath)) {
    return true;
  }
  if (NON_READER_SECTION_RE.test(strippedPath)) return false;

  return false;
}

export function isDecorativeHref(href, pageOrigin = "") {
  if (!href) return false;
  let parsed;
  try {
    parsed = new URL(href, pageOrigin || "https://example.invalid");
  } catch {
    return false;
  }
  if (pageOrigin && parsed.origin !== pageOrigin) return true;
  if (classifyPageUrl(parsed.href) === "reader") return false;
  if (classifyPageUrl(parsed.href) === "non_reader") return true;
  return NON_READER_HREF_RE.test(parsed.pathname || "");
}

export function isCardOrChromeMeta(text) {
  if (!text) return false;
  return DECORATIVE_META_RE.test(String(text));
}

export function isReaderContainerMeta(text) {
  if (!text) return false;
  return READER_CONTAINER_META_RE.test(String(text));
}

// Layer 2: Drop horizontal multi-column card/thumbnail grids (e.g. homepage "Most Recent Popular"
// rows with 3-6 small covers side by side). Real manga readers use 1 column or at most a 2-page spread.
export function filterCardGridItems(items, viewportWidth = 1280) {
  if (!items || items.length < 3) return items || [];

  const rowTolerance = 44;
  const maxCardWidth = Math.max(360, viewportWidth * 0.30);
  const rows = [];

  for (const item of items) {
    const top = Number(item.top ?? item.rect?.top ?? 0);
    let placed = false;
    for (const row of rows) {
      if (Math.abs(row.anchorTop - top) <= rowTolerance) {
        row.entries.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) rows.push({ anchorTop: top, entries: [item] });
  }

  const dropped = new Set();
  for (const row of rows) {
    if (row.entries.length < 3) continue;
    const widths = row.entries
      .map((entry) => Number(entry.width ?? entry.rect?.width ?? 0))
      .sort((a, b) => a - b);
    const medianWidth = widths[Math.floor(widths.length / 2)] || 0;
    if (medianWidth <= maxCardWidth) {
      for (const entry of row.entries) dropped.add(entry);
    }
  }

  return dropped.size ? items.filter((item) => !dropped.has(item)) : items;
}

// Layer 3: Structural check for a single candidate rect on unknown URLs.
export function isStrongReaderRect(rect, viewportWidth = 1280, { isCanvas = false } = {}) {
  if (!rect) return false;
  const w = Number(rect.width) || 0;
  const h = Number(rect.height) || 0;
  const isDesktop = viewportWidth >= 900;
  if (isCanvas) {
    return isDesktop ? w >= 320 && h >= 320 : w >= 220 && h >= 220;
  }
  if (isDesktop) {
    // Standard portrait manga page or wide double-page spread.
    if (w >= 360 && h >= 360) return true;
    if (w >= 480 && h >= 280) return true;
    return false;
  }
  return w >= 240 && h >= 280;
}

// Layer 3: Detect stacked vertical webtoon/manga strips (>=2 aligned images of similar width).
export function hasVerticalComicStrip(rects, viewportWidth = 1280) {
  if (!rects || rects.length < 2) return false;
  const minW = viewportWidth >= 900 ? 280 : 200;
  const eligible = rects.filter((r) => (r.width || 0) >= minW && (r.height || 0) >= 160);
  if (eligible.length < 2) return false;

  const sorted = [...eligible].sort((a, b) => (a.top || 0) - (b.top || 0));
  let chain = 1;
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    const prevCenter = (prev.left || 0) + (prev.width || 0) / 2;
    const curCenter = (cur.left || 0) + (cur.width || 0) / 2;
    const widthRatio = Math.min(prev.width, cur.width) / Math.max(1, Math.max(prev.width, cur.width));
    const verticallyOrdered = (cur.top || 0) >= (prev.top || 0) + Math.min(prev.height, cur.height) * 0.5;
    if (Math.abs(prevCenter - curCenter) <= 80 && widthRatio >= 0.8 && verticallyOrdered) {
      chain += 1;
      if (chain >= 2) return true;
    }
  }
  return false;
}
