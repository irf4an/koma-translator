// Detect manga/comic images on a page and keep track of what is already handled.
import { MIN_LENGTH_OF_IMAGE, MIN_LENGTH_OF_IMAGE_MOBILE } from "../shared/consts.js";
import { isCanvasPopulated } from "./image.js";
import {
  classifyPageUrl,
  isDecorativeHref,
  isCardOrChromeMeta,
  isReaderContainerMeta,
  filterCardGridItems,
  isStrongReaderRect,
  hasVerticalComicStrip,
} from "./chapter-gate.js";

const MARK = "data-mt-owner";
const SKIP_TAGS = new Set(["svg", "input", "textarea", "select"]);

function minSide() {
  if (navigator.userAgentData?.platform === "Android") return MIN_LENGTH_OF_IMAGE_MOBILE;
  if (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) return MIN_LENGTH_OF_IMAGE_MOBILE;
  return MIN_LENGTH_OF_IMAGE;
}

function isPlaceholderSrc(src) {
  if (!src) return true;
  if (src.startsWith("data:image/svg+xml")) return true;
  if (src.startsWith("data:image/gif") && src.length < 256) return true;
  return false;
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

function isUiOverlayOrHidden(el, rect) {
  const limit = minSide();
  // Desktop manga pages are never tiny <=200x200 UI icons/toasts (e.g. Manga Plus 140x140 mode toast).
  if (limit >= MIN_LENGTH_OF_IMAGE && rect.width < 200 && rect.height < 200) return true;

  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  let cur = el;
  while (cur && cur !== document.documentElement) {
    const cs = getComputedStyle(cur);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) <= 0.15) {
      return true;
    }
    if (cs.filter && /blur\(/i.test(cs.filter)) {
      return true;
    }
    if (cs.position === "fixed" || cs.position === "sticky") {
      const cr = cur.getBoundingClientRect();
      if (cr.width < vw * 0.5 || cr.height < vh * 0.5) return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function isDecorativeOrNonMangaElement(el, rect, kind) {
  if (el.closest?.("header, nav, footer, aside")) return true;

  const vw = window.innerWidth || 1280;
  const inReader = hasReaderAncestor(el);

  if (kind === "bg") {
    if (el.tagName === "A") return true;
    // Hero/banner containers holding synopsis or title text are decorative backdrops, not manga pages.
    if (!inReader && el.children.length > 0 && (el.textContent || "").trim().length > 35) {
      return true;
    }
  }

  const anchor = el.closest?.("a[href]");
  if (anchor) {
    const looksLikeClickToNextPage =
      kind === "img" &&
      rect.width >= 420 &&
      rect.height >= 450 &&
      !isDecorativeHref(anchor.href, location.origin);
    if (!looksLikeClickToNextPage) return true;
  }

  // Inspect element and immediate wrappers for cover/poster/thumb/backdrop/card/recommend markers.
  let cur = el;
  for (let depth = 0; cur && cur !== document.body && depth <= 2; depth += 1) {
    const meta = elementMetaString(cur);
    if (isCardOrChromeMeta(meta)) {
      if (!inReader) return true;
      // Even inside a page with reader markup, small cover/recommend widgets are not chapter pages.
      if (rect.width < 420 || rect.height < 420) return true;
    }
    cur = cur.parentElement;
  }

  // Desktop standalone cover cards / thumbnails outside an explicit reader container.
  if (vw >= 900 && !inReader && kind !== "canvas" && rect.width < 280 && rect.height < 380) {
    return true;
  }

  return false;
}

function isVisible(img) {
  if (!img.isConnected) return false;
  const rect = img.getBoundingClientRect();
  const pageWidth = img.naturalWidth || img.width || rect.width;
  const pageHeight = img.naturalHeight || img.height || rect.height;
  const limit = minSide();
  if (pageWidth < limit || pageHeight < limit) return false;
  if (rect.width < limit / 2 || rect.height < limit / 2) return false;
  if (isUiOverlayOrHidden(img, rect)) return false;
  return !isDecorativeOrNonMangaElement(img, rect, "img");
}

function backgroundImageUrl(el) {
  const bg = getComputedStyle(el).backgroundImage;
  if (!bg || bg === "none") return null;
  const match = /url\((['"]?)(.*?)\1\)/.exec(bg);
  if (!match || !match[2]) return null;
  return { el, url: match[2] };
}

function isVisibleCanvas(canvas) {
  if (!canvas.isConnected) return false;
  const rect = canvas.getBoundingClientRect();
  const limit = minSide();
  if (canvas.width < limit || canvas.height < limit) return false;
  if (rect.width < limit / 2 || rect.height < limit / 2) return false;
  if (isUiOverlayOrHidden(canvas, rect)) return false;
  return !isDecorativeOrNonMangaElement(canvas, rect, "canvas");
}

// Passive image-only sampling for the live Google profiler. No layout,
// decode, source writes or changes to the reader's eligibility decision.
export function sampleImageReadiness(img) {
  const src = img.currentSrc || img.src || "";
  const placeholder = isPlaceholderSrc(src);
  const dimensions = img.naturalWidth > 0 && img.naturalHeight > 0;
  const limit = minSide();
  const complete = img.complete;
  const lazy = img.loading === "lazy" || (placeholder && (img.hasAttribute("data-src") || img.hasAttribute("data-srcset")));
  const reason = !img.isConnected ? "detached" : placeholder ? "placeholder" :
    !complete ? "loading" : !dimensions ? "missing" :
    img.naturalWidth < limit || img.naturalHeight < limit ? "small" : "ready";
  return { reason, lazy, dimensions, complete };
}

export function isTargetReady(target) {
  if (!target?.el?.isConnected) return false;
  if (target.kind === "img") {
    const img = target.el;
    const src = img.currentSrc || img.src || "";
    if (isPlaceholderSrc(src)) return false;
    const limit = minSide();
    return img.complete && img.naturalWidth >= limit && img.naturalHeight >= limit;
  }
  if (target.kind === "canvas") {
    return isVisibleCanvas(target.el) && isCanvasPopulated(target.el);
  }
  return Boolean(target.url) && !isPlaceholderSrc(target.url);
}

// The passive reader only inspects intersecting elements. Never mark them,
// walk the page list, request lazy images, or include Koma's own layers.
export function isReadingPage(el) {
  if (!el.isConnected || el.closest(".mt-root, .mt-layer, .mt-inpaint")) return false;
  const rect = el.getBoundingClientRect();
  if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) return false;
  const kind = el.tagName === "CANVAS" ? "canvas" : "img";
  if (kind === "img" && !isVisible(el)) return false;
  const route = classifyPageUrl(location.href);
  if (route === "non_reader" || !isTargetReady({ kind, el })) return false;
  return route === "reader" || hasReaderAncestor(el) ||
    isStrongReaderRect(rect, innerWidth, { isCanvas: kind === "canvas" });
}

export function targetSignature(target) {
  if (target.kind === "img") return target.el.currentSrc || target.el.src || "";
  if (target.kind === "bg") return target.url || "";
  return `canvas:${target.el.width}x${target.el.height}`;
}

function candidateTargets(root, { includeMarked = false } = {}) {
  const out = [];
  for (const img of root.querySelectorAll("img")) {
    if (img.classList.contains("mt-inpaint") || img.closest(".mt-layer")) continue;
    if (!includeMarked && img.hasAttribute(MARK)) continue;
    if (img.src && isVisible(img)) out.push({ kind: "img", el: img, url: img.currentSrc || img.src });
  }
  for (const canvas of root.querySelectorAll("canvas")) {
    if (!includeMarked && canvas.hasAttribute(MARK)) continue;
    if (isVisibleCanvas(canvas)) out.push({ kind: "canvas", el: canvas, url: "" });
  }
  for (const el of root.querySelectorAll("div[style*='background'], section[style*='background']")) {
    if (SKIP_TAGS.has(el.tagName.toLowerCase())) continue;
    if (!includeMarked && el.hasAttribute(MARK)) continue;
    const bg = backgroundImageUrl(el);
    if (!bg) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < minSide() / 2 || rect.height < minSide() / 2) continue;
    if (isUiOverlayOrHidden(el, rect)) continue;
    if (isDecorativeOrNonMangaElement(el, rect, "bg")) continue;
    out.push({ kind: "bg", el, url: bg.url });
  }
  const vw = window.innerWidth || 1280;
  const measured = out.map((target) => {
    const rect = target.el.getBoundingClientRect();
    return {
      target,
      top: rect.top + window.scrollY,
      left: rect.left + window.scrollX,
      width: rect.width,
      height: rect.height,
    };
  });
  return filterCardGridItems(measured, vw).map((item) => item.target);
}

export function hasReaderContainer(doc = document) {
  const root = doc?.body || doc?.documentElement;
  if (!root) return false;
  const nodes = root.querySelectorAll(
    "[id*='reader' i], [class*='reader' i], [id*='chapter' i], [class*='chapter' i], [class*='viewer' i], [class*='reading-content' i], [class*='manga-page' i], [class*='comic-page' i]",
  );
  for (const node of nodes) {
    if (!isReaderContainerMeta(elementMetaString(node))) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width >= 260 && rect.height >= 260) return true;
  }
  return false;
}

export function shouldTranslatePage(urlString = location.href, targets = null) {
  const urlKind = classifyPageUrl(urlString);
  if (urlKind === "non_reader") return false;
  if (urlKind === "reader") return true;

  // Layer 3 structural verification for unknown/custom URLs.
  if (hasReaderContainer(document)) return true;
  const list = targets || collectAllTargets();
  if (!list.length) return false;

  const vw = window.innerWidth || 1280;
  const rects = [];
  for (const target of list) {
    const r = target.el.getBoundingClientRect();
    const box = {
      top: r.top + window.scrollY,
      left: r.left + window.scrollX,
      width: r.width,
      height: r.height,
    };
    if (isStrongReaderRect(box, vw, { isCanvas: target.kind === "canvas" })) return true;
    rects.push(box);
  }
  return hasVerticalComicStrip(rects, vw);
}

export function collectTargets() {
  return candidateTargets(document.body || document.documentElement, { includeMarked: false });
}

// Return every manga page target on the page (marked or unmarked), ordered top-to-bottom in reading order.
export function collectAllTargets() {
  const list = candidateTargets(document.body || document.documentElement, { includeMarked: true });
  return list
    .map((target) => {
      const rect = target.el.getBoundingClientRect();
      return {
        target,
        top: rect.top + window.scrollY,
        left: rect.left + window.scrollX,
      };
    })
    .sort((a, b) => a.top - b.top || a.left - b.left)
    .map((item) => item.target);
}

export function markTarget(el, ownerId) {
  el.setAttribute(MARK, ownerId);
}

export function unmarkTarget(el) {
  el.removeAttribute(MARK);
}

export function isMarked(el) {
  return el.hasAttribute(MARK);
}

export function observeViewportChanges(onChange) {
  let timer = null;
  const schedule = (delay = 180) => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      onChange();
    }, delay);
  };

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.target instanceof Element && record.target.closest?.(".mt-layer, .mt-root")) continue;
      if (record.type === "attributes") {
        schedule(180);
        return;
      }
      for (const node of record.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.classList?.contains("mt-layer") || node.classList?.contains("mt-root")) continue;
        schedule(180);
        return;
      }
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src", "srcset", "style", "width", "height"],
  });

  const onScrollOrResize = () => schedule(160);
  const onImgLoad = (event) => {
    const node = event.target;
    if (node instanceof HTMLImageElement && !node.classList.contains("mt-inpaint") && !node.closest(".mt-layer")) {
      schedule(80);
    }
  };

  window.addEventListener("scroll", onScrollOrResize, { passive: true, capture: true });
  window.addEventListener("resize", onScrollOrResize, { passive: true });
  document.addEventListener("load", onImgLoad, true);

  return () => {
    observer.disconnect();
    window.removeEventListener("scroll", onScrollOrResize, { capture: true });
    window.removeEventListener("resize", onScrollOrResize);
    document.removeEventListener("load", onImgLoad, true);
    clearTimeout(timer);
  };
}

export function targetsFromNodes(nodes) {
  const found = [];
  for (const node of nodes) {
    if (!(node instanceof Element)) continue;
    if (node.tagName === "IMG" && !node.hasAttribute(MARK) && node.src && isVisible(node)) {
      found.push({ kind: "img", el: node, url: node.currentSrc || node.src });
      continue;
    }
    if (node.tagName === "CANVAS" && !node.hasAttribute(MARK) && isVisibleCanvas(node)) {
      found.push({ kind: "canvas", el: node, url: "" });
      continue;
    }
    found.push(...candidateTargets(node));
  }
  const seen = new Set();
  return found.filter((target) => {
    if (seen.has(target.el)) return false;
    seen.add(target.el);
    return true;
  });
}
