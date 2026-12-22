// Headless chapter page URL extractor: extracts ordered comic page URLs from
// official JSON APIs, HTMX fragments, static reader HTML, and embedded reader scripts
// without opening a visible browser tab.

const PLACEHOLDER_URL_RE =
  /(?:^|\/)(?:blank|spacer|loading|placeholder|transparent|pixel|1x1|dummy|spinner|loader|grey|gray-bg)\.(?:gif|png|jpg|jpeg|webp|svg)(?:$|[?#])/i;

const NON_PAGE_URL_RE =
  /(?:^|[/._-])(?:logo|favicon|apple-touch-icon|site-icon|brand|avatar|icon|badge|promo|advert|adsense|banner|sponsor|patreon|ko-?fi|paypal|discord|facebook|twitter|instagram|reddit|telegram|whatsapp|emoji|reaction|gravatar|wp-emoji|btn|button|rating|star)(?:[/._?-]|$)/i;

const NON_PAGE_CLASS_RE =
  /(?:^|[^a-z0-9])(?:logo|avatar|icon|badge|banner|promo|advert|ads|related|recommend|recommended|popular|trending|sidebar|widget|navbar|header|footer|comment|comments|author|profile|share|social|thumbnail|thumb|cover|poster|card-img)(?:[^a-z0-9]|$)/i;

const READER_CONTAINER_SELECTORS = [
  "#readerarea",
  "#reader",
  "#chapter-reader",
  "#chapter-content",
  "#chapter_imgs",
  "#vungdoc",
  "#image-list",
  "#_imageList",
  "#viewer",
  ".reading-content",
  ".chapter-content",
  ".chapter-images",
  ".chapter-pages",
  ".container-chapter-reader",
  ".page-break",
  ".reader-area",
  ".reader-content",
  ".viewer-cnt",
  ".wt_viewer",
  ".viewer__body",
  ".js-episode-article",
  ".comic-page",
  ".manga-page",
  '[class*="reader" i]',
  '[class*="chapter-image" i]',
  '[class*="chapter-page" i]',
  '[class*="page-list" i]',
];

const SKIP_ANCESTOR_TAGS = new Set(["HEADER", "NAV", "FOOTER", "ASIDE"]);

const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|avif|gif|bmp)(?:$|[?#])/i;

const CHALLENGE_PATTERNS = [
  /cf-browser-verification/i,
  /cdn-cgi\/challenge-platform/i,
  /<title[^>]*>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i,
  /id=["']cf-challenge-running["']/i,
  /challenges\.cloudflare\.com\/turnstile/i,
];

const DECORATIVE_HREF_RE =
  /(?:^|\/)(?:title|titles|manga|mangas|series|comic|comics|genre|genres|tag|tags|filter|browse|search|author|artist|user|profile|login|register|bookmark|home|discord|patreon)(?:\/|$)/i;

export function isChallengeHtml(html = "") {
  const text = String(html || "");
  if (!text.trim()) return true;
  const sample = text.slice(0, 12000);
  return CHALLENGE_PATTERNS.some((re) => re.test(sample));
}

export function getDirectApiPlan(chapterUrl = "") {
  let parsed;
  try {
    parsed = new URL(chapterUrl);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname || "";

  // MangaDex official At-Home server API.
  if (/(?:^|\.)mangadex\.org$/i.test(host)) {
    const m = path.match(/^\/chapter\/([0-9a-f]{8}-[0-9a-f-]{12,})(?:\/|$)/i);
    if (m) {
      return {
        kind: "mangadex",
        apiUrl: `https://api.mangadex.org/at-home/server/${m[1]}`,
        referer: parsed.href,
      };
    }
  }

  // WeebCentral HTMX long-strip images fragment endpoint.
  if (/(?:^|\.)weebcentral\.com$/i.test(host)) {
    const m = path.match(/^\/chapters\/([A-Za-z0-9_-]+)(?:\/|$)/i);
    if (m) {
      return {
        kind: "weebcentral_htmx",
        htmxUrl: `${parsed.origin}/chapters/${m[1]}/images?is_prev=False&current_page=1&reading_style=long_strip`,
        referer: parsed.href,
      };
    }
  }

  return null;
}

export function extractMangaDexImageUrls(json) {
  if (!json || typeof json !== "object") return [];
  const baseUrl = String(json.baseUrl || "").replace(/\/+$/, "");
  const hash = String(json.chapter?.hash || "").trim();
  const data = Array.isArray(json.chapter?.data) && json.chapter.data.length
    ? json.chapter.data
    : Array.isArray(json.chapter?.dataSaver)
      ? json.chapter.dataSaver
      : [];
  const mode = Array.isArray(json.chapter?.data) && json.chapter.data.length ? "data" : "data-saver";
  if (!baseUrl || !hash || !data.length) return [];
  return data
    .map((file) => String(file || "").trim())
    .filter(Boolean)
    .map((file) => `${baseUrl}/${mode}/${hash}/${file}`);
}

function getAttr(el, name) {
  if (!el) return "";
  if (typeof el.getAttribute === "function") return String(el.getAttribute(name) || "");
  if (el.attributes && name in el.attributes) return String(el.attributes[name] || "");
  return "";
}

function isBadImageUrl(raw) {
  const val = String(raw || "").trim();
  if (!val || val === "#" || val === "about:blank") return true;
  if (/^(?:javascript|mailto|tel|blob):/i.test(val)) return true;
  if (/^data:image\/svg\+xml/i.test(val)) return true;
  if (/^data:image\/gif/i.test(val) && val.length < 256) return true;
  if (PLACEHOLDER_URL_RE.test(val)) return true;
  return false;
}

function resolveImageUrl(raw, baseUrl = "") {
  const trimmed = String(raw || "").trim();
  if (isBadImageUrl(trimmed)) return "";
  if (/^data:image\//i.test(trimmed)) return trimmed;
  try {
    const parsed = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    if (/\.svg(?:$|[?#])/i.test(parsed.pathname) || /\.ico(?:$|[?#])/i.test(parsed.pathname)) return "";
    if (NON_PAGE_URL_RE.test(parsed.pathname)) return "";
    return parsed.href;
  } catch {
    return "";
  }
}

function pickFromSrcset(srcset, baseUrl) {
  const raw = String(srcset || "").trim();
  if (!raw) return "";
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  let bestUrl = "";
  let bestScore = -1;
  for (let i = 0; i < parts.length; i += 1) {
    const tokens = parts[i].split(/\s+/);
    const candidate = resolveImageUrl(tokens[0], baseUrl);
    if (!candidate) continue;
    const desc = tokens[1] || "";
    let score = i + 1;
    if (/^\d+w$/i.test(desc)) score = Number.parseInt(desc, 10);
    else if (/^[\d.]+x$/i.test(desc)) score = Number.parseFloat(desc) * 1000;
    if (score > bestScore) {
      bestScore = score;
      bestUrl = candidate;
    }
  }
  return bestUrl;
}

function extractImgElementUrl(img, baseUrl) {
  if (!img) return "";
  const attrs = [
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
  ];
  for (const attr of attrs) {
    const resolved = resolveImageUrl(getAttr(img, attr), baseUrl);
    if (resolved) return resolved;
  }
  const fromSrcset = pickFromSrcset(getAttr(img, "data-srcset") || getAttr(img, "srcset"), baseUrl);
  if (fromSrcset) return fromSrcset;

  const parent = img.parentElement;
  if (parent && String(parent.tagName || "").toUpperCase() === "PICTURE") {
    const sources = typeof parent.querySelectorAll === "function" ? [...parent.querySelectorAll("source")] : [];
    for (const source of sources) {
      const picUrl = pickFromSrcset(getAttr(source, "data-srcset") || getAttr(source, "srcset"), baseUrl);
      if (picUrl) return picUrl;
    }
  }

  return resolveImageUrl(getAttr(img, "src"), baseUrl);
}

function isTinyDeclaredDimensions(img) {
  const wAttr = Number.parseInt(getAttr(img, "width"), 10);
  const hAttr = Number.parseInt(getAttr(img, "height"), 10);
  if (Number.isFinite(wAttr) && wAttr > 0 && wAttr < 200) return true;
  if (Number.isFinite(hAttr) && hAttr > 0 && hAttr < 200) return true;
  return false;
}

function isInsideSkippedContainer(el, pageOrigin = "") {
  let cur = el;
  let depth = 0;
  while (cur && depth < 14) {
    const tag = String(cur.tagName || "").toUpperCase();
    if (SKIP_ANCESTOR_TAGS.has(tag)) return true;
    if (cur.hidden === true || getAttr(cur, "hidden") !== "" || getAttr(cur, "aria-hidden") === "true") {
      return true;
    }
    const style = getAttr(cur, "style").toLowerCase();
    if (/\bdisplay\s*:\s*none\b/.test(style) || /\bvisibility\s*:\s*hidden\b/.test(style)) {
      return true;
    }
    if (tag === "A") {
      const href = getAttr(cur, "href").trim();
      if (href && !href.startsWith("#") && !/^javascript:/i.test(href)) {
        try {
          const parsed = new URL(href, pageOrigin || "https://example.invalid");
          if (pageOrigin && parsed.origin !== pageOrigin) return true;
          if (DECORATIVE_HREF_RE.test(parsed.pathname)) return true;
        } catch {
          return true;
        }
      }
    }
    const cls = typeof cur.className === "string" ? cur.className : getAttr(cur, "class");
    const id = String(cur.id || getAttr(cur, "id") || "");
    const alt = cur === el ? getAttr(cur, "alt") : "";
    if (NON_PAGE_CLASS_RE.test(`${cls} ${id} ${alt}`)) {
      // Allow images inside explicit reader/chapter wrappers even if an ancestor has a broad layout class.
      if (cur === el || !/(?:reader|chapter|viewer|comic|manga-page|page-break)/i.test(`${cls} ${id}`)) {
        return true;
      }
    }
    cur = cur.parentElement || cur.parentNode || null;
    if (cur && cur.nodeType && cur.nodeType !== 1) break;
    depth += 1;
  }
  return false;
}

function dedupeUrls(urls) {
  const seen = new Set();
  const out = [];
  for (const raw of urls) {
    const url = String(raw || "").trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

function unescapeJsonUrl(raw = "") {
  return String(raw || "")
    .replace(/\\\//g, "/")
    .replace(/\\u002F/gi, "/")
    .replace(/\\u0026/gi, "&")
    .trim();
}

export function extractChapterImagesFromScripts(scriptTexts = [], pageUrl = "") {
  const candidates = [];

  for (const rawScript of Array.isArray(scriptTexts) ? scriptTexts : []) {
    const text = String(rawScript || "");
    if (!text || text.length < 24) continue;

    // 1. MangaStream / Themesia: ts_reader.run({ ... "sources": [{ "images": [...] }] })
    if (/ts_reader\.run\s*\(/i.test(text)) {
      const imgArrays = text.matchAll(/"images"\s*:\s*\[([\s\S]*?)\]/gi);
      for (const m of imgArrays) {
        const urls = [];
        for (const strMatch of m[1].matchAll(/"((?:[^"\\]|\\.)+)"/g)) {
          const resolved = resolveImageUrl(unescapeJsonUrl(strMatch[1]), pageUrl);
          if (resolved) urls.push(resolved);
        }
        if (urls.length >= 2) candidates.push(urls);
      }
    }

    // 2. Common JS arrays: images = [...], pages = [...], chapter_images = [...], lstImages = [...]
    const varMatches = text.matchAll(
      /(?:["']?(?:images|pages|chapter_images|chapterImages|imgHttps|imgList|lstImages|pageUrls|image_list)["']?\s*[:=]\s*)\[([\s\S]{16,120000}?)\]/gi,
    );
    for (const m of varMatches) {
      const urls = [];
      for (const strMatch of m[1].matchAll(/["']((?:https?:\\?\/\\?\/|\/)[^"'\s<>]{8,})["']/g)) {
        const u = unescapeJsonUrl(strMatch[1]);
        const resolved = resolveImageUrl(u, pageUrl);
        if (resolved && (IMAGE_EXT_RE.test(resolved) || /\/(?:chapter|page|manga|comic|img|image|media|uploads|data)\//i.test(resolved))) {
          urls.push(resolved);
        }
      }
      if (urls.length >= 2) candidates.push(urls);
    }
  }

  if (!candidates.length) return [];
  // Pick the largest unique image sequence found in scripts.
  candidates.sort((a, b) => b.length - a.length);
  return dedupeUrls(candidates[0]);
}

function collectHtmxImageUrls(doc, pageUrl = "") {
  if (!doc || typeof doc.querySelectorAll !== "function") return [];
  let pageOrigin = "";
  try {
    pageOrigin = new URL(pageUrl).origin;
  } catch {
    return [];
  }
  const nodes = [...doc.querySelectorAll("[hx-get]")];
  const out = [];
  for (const node of nodes) {
    const raw = getAttr(node, "hx-get").trim();
    if (!raw) continue;
    if (!/(?:\/images\b|reading_style|chapter|pages)/i.test(raw)) continue;
    try {
      const parsed = new URL(raw, pageUrl);
      if (parsed.origin !== pageOrigin) continue;
      if (parsed.href === pageUrl) continue;
      out.push(parsed.href);
    } catch {}
  }
  return dedupeUrls(out);
}

function clusterDominantImageUrls(urls = []) {
  if (urls.length < 3) return [];
  const groups = new Map();
  for (const url of urls) {
    let key = "";
    try {
      const parsed = new URL(url);
      const dir = parsed.pathname.replace(/\/[^/]*$/, "");
      key = `${parsed.origin}${dir}`;
    } catch {
      continue;
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(url);
  }
  let best = [];
  for (const list of groups.values()) {
    if (list.length > best.length) best = list;
  }
  return best.length >= 3 ? best : [];
}

export function extractChapterImagesFromDocument(doc, pageUrl = "") {
  if (!doc || typeof doc.querySelectorAll !== "function") {
    return { pageUrls: [], htmxUrls: [], source: "none", fromReaderContainer: false };
  }
  let pageOrigin = "";
  try {
    pageOrigin = new URL(pageUrl).origin;
  } catch {}

  const htmxUrls = collectHtmxImageUrls(doc, pageUrl);

  // Pass A: Explicit comic reader containers.
  const containerImgs = [];
  const seenNodes = new Set();
  for (const selector of READER_CONTAINER_SELECTORS) {
    let containers = [];
    try {
      containers = [...doc.querySelectorAll(selector)];
    } catch {
      continue;
    }
    for (const container of containers) {
      if (!container || typeof container.querySelectorAll !== "function") continue;
      if (isInsideSkippedContainer(container, pageOrigin)) continue;
      for (const img of container.querySelectorAll("img")) {
        if (seenNodes.has(img)) continue;
        seenNodes.add(img);
        if (isTinyDeclaredDimensions(img)) continue;
        if (isInsideSkippedContainer(img, pageOrigin)) continue;
        const url = extractImgElementUrl(img, pageUrl);
        if (url) containerImgs.push(url);
      }
    }
  }
  const readerUrls = dedupeUrls(containerImgs);
  if (readerUrls.length >= 2) {
    return { pageUrls: readerUrls, htmxUrls, source: "reader_dom", fromReaderContainer: true };
  }

  // Pass B: Embedded <script> image arrays (MangaStream ts_reader, Madara, etc.).
  const scripts = [...doc.querySelectorAll("script")].map((s) => s.textContent || "");
  const scriptUrls = extractChapterImagesFromScripts(scripts, pageUrl);
  if (scriptUrls.length >= 2) {
    return { pageUrls: scriptUrls, htmxUrls, source: "script", fromReaderContainer: true };
  }

  // Pass C: All non-chrome <img> tags on the page (for simple fragments like WeebCentral /images or bare readers).
  const allImgs = [];
  for (const img of doc.querySelectorAll("img")) {
    if (isTinyDeclaredDimensions(img)) continue;
    if (isInsideSkippedContainer(img, pageOrigin)) continue;
    const url = extractImgElementUrl(img, pageUrl);
    if (url) allImgs.push(url);
  }
  const uniqueAll = dedupeUrls(allImgs);

  // If this looks like a pure image fragment (e.g. WeebCentral /chapters/<id>/images with no full page chrome),
  // prefer a dominant same-CDN-directory cluster when it accounts for >=70% of images (drops stray banners),
  // otherwise keep all valid fragment images.
  const hasFullPageChrome = Boolean(doc.querySelector?.("header, nav, footer"));
  const clustered = clusterDominantImageUrls(uniqueAll);
  if (!hasFullPageChrome && uniqueAll.length >= 2) {
    if (clustered.length >= Math.max(3, Math.ceil(uniqueAll.length * 0.7))) {
      return { pageUrls: clustered, htmxUrls, source: "fragment_cluster", fromReaderContainer: true };
    }
    return { pageUrls: uniqueAll, htmxUrls, source: "fragment_dom", fromReaderContainer: true };
  }

  if (clustered.length >= 3) {
    return { pageUrls: clustered, htmxUrls, source: "cluster_dom", fromReaderContainer: false };
  }

  if (readerUrls.length === 1) {
    return { pageUrls: readerUrls, htmxUrls, source: "reader_dom", fromReaderContainer: true };
  }

  return { pageUrls: [], htmxUrls, source: "none", fromReaderContainer: false };
}
