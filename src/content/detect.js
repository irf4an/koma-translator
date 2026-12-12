// Detect manga/comic images on a page and keep track of what is already handled.
import { MIN_LENGTH_OF_IMAGE, MIN_LENGTH_OF_IMAGE_MOBILE } from "../shared/consts.js";
import { isCanvasPopulated } from "./image.js";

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

function isUiOverlayOrHidden(el, rect) {
  const limit = minSide();
  // Desktop manga pages are never tiny <=200x200 UI icons/toasts (e.g. Manga Plus 140x140 mode toast).
  if (limit >= MIN_LENGTH_OF_IMAGE && rect.width < 200 && rect.height < 200) return true;

  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  let cur = el;
  while (cur && cur !== document.documentElement) {
    const cs = getComputedStyle(cur);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) <= 0.05) {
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

function isVisible(img) {
  if (!img.isConnected) return false;
  const rect = img.getBoundingClientRect();
  const pageWidth = img.naturalWidth || img.width || rect.width;
  const pageHeight = img.naturalHeight || img.height || rect.height;
  const limit = minSide();
  if (pageWidth < limit || pageHeight < limit) return false;
  if (rect.width < limit / 2 || rect.height < limit / 2) return false;
  return !isUiOverlayOrHidden(img, rect);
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
  return !isUiOverlayOrHidden(canvas, rect);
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
  for (const el of root.querySelectorAll("div[style*='background'], section[style*='background'], a[style*='background']")) {
    if (SKIP_TAGS.has(el.tagName.toLowerCase())) continue;
    if (!includeMarked && el.hasAttribute(MARK)) continue;
    const bg = backgroundImageUrl(el);
    if (!bg) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < minSide() / 2 || rect.height < minSide() / 2) continue;
    out.push({ kind: "bg", el, url: bg.url });
  }
  return out;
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
