import { readingRecord, readingUrl } from "./yomichi-history.js";
import { normalizeHostKey } from "./sites.js";

export const POSITION_STABLE_MS = 800;
const positive = n => Number.isSafeInteger(n) && n > 0;
const token = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
const clamp = (value, max) => Math.max(0, Math.min(max, value));

// Inspect the original navigation before readingUrl removes page selectors.
// Invalid addresses can never serve as a chapter-level restore request.
export function positionIntent(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length > 4096) return "invalid";
  let url;
  try { url = new URL(rawUrl); } catch { return "invalid"; }
  const explicit = url.searchParams.has("page") || !!url.hash ||
    (normalizeHostKey(url.hostname) === "mangadex.org" && /^\/chapter\/[^/]+\/\d+\/?$/.test(url.pathname));
  if (!readingUrl(rawUrl)) return "invalid";
  return explicit ? "page" : "chapter";
}

function validPage(page, total) {
  return positive(page) && (total === null || (positive(total) && page <= total));
}

export function validPosition(pos) {
  if (!pos || !token(pos.adapter) || !positive(pos.version)) return false;
  if (pos.kind === "page") return validPage(pos.page, pos.total);
  return pos.kind === "strip" && token(pos.imageId) &&
    Number.isFinite(pos.ratio) && pos.ratio >= 0 && pos.ratio <= 1;
}

function belongsTo(pos, visit, layout) {
  const record = readingRecord(visit, 1);
  return validPosition(pos) && record && record.chapterKey === visit.chapterKey &&
    record.sourceSeriesKey === visit.sourceSeriesKey &&
    pos.chapterKey === visit.chapterKey && pos.sourceSeriesKey === visit.sourceSeriesKey &&
    pos.kind === layout?.kind && pos.adapter === layout.adapter && pos.version === layout.version;
}

// Adapters supply only verified slot numbers. The slot can exist before its
// image loads, but is never a valid reading sample until ready.
function uniqueSlot(layout, page) {
  if (!Array.isArray(layout.slots) || !validPage(page, layout.total)) return null;
  const matches = layout.slots.filter(slot => slot?.index === page - 1);
  const slot = matches[0];
  if (matches.length !== 1 || slot.ready !== true ||
      (slot.labelPage != null && slot.labelPage !== page)) return null;
  return slot;
}

// All rectangles use the same coordinate system. The viewport is the visible
// reader area after clipping the scroll container and any fixed header.
function rectOk(rect) {
  return rect && [rect.top, rect.left, rect.width, rect.height,
    rect.top + rect.height, rect.left + rect.width].every(Number.isFinite) &&
    rect.width > 0 && rect.height > 0;
}

function readingLine(view) {
  return view.top + view.height * 0.35;
}

function stripSample({ view, images }) {
  if (!rectOk(view) || !Array.isArray(images)) return null;
  const line = readingLine(view);
  let best, ambiguous = false;
  for (const image of images) {
    if (!rectOk(image)) continue;
    const width = Math.min(view.left + view.width, image.left + image.width) - Math.max(view.left, image.left);
    const height = Math.min(view.top + view.height, image.top + image.height) - Math.max(view.top, image.top);
    if (width <= 0 || height <= 0) continue;
    const hit = image.top <= line && line < image.top + image.height;
    const area = width * height;
    if (!best || (hit && !best.hit) || (hit === best.hit && !hit && area > best.area)) {
      best = { image, hit, area };
      ambiguous = false;
    } else if (hit === best.hit && (hit || area === best.area)) ambiguous = true;
  }
  if (!best || ambiguous) return null;
  const { image } = best;
  if (image.ready !== true || !token(image.id) || images.filter(item => item?.id === image.id).length !== 1) return null;
  return { imageId: image.id, ratio: clamp((line - image.top) / image.height, 1) };
}

// Return only persistable fields. Never copy element references, image URLs,
// viewport pixels or raw navigation URLs out of the adapter.
export function samplePosition(visit, layout) {
  if (!layout || layout.stable !== true) return null;
  let point;
  if (layout.kind === "page") {
    if (!uniqueSlot(layout, layout.activePage)) return null;
    point = { page: layout.activePage, total: layout.total };
  } else if (layout.kind === "strip") {
    point = stripSample(layout);
    if (!point) return null;
  } else return null;
  const pos = { sourceSeriesKey: visit?.sourceSeriesKey, chapterKey: visit?.chapterKey,
    kind: layout.kind, adapter: layout.adapter, version: layout.version, ...point };
  return belongsTo(pos, visit, layout) ? pos : null;
}

// stableSince must reset on movement or a layout change. The worker supplies
// the current session and revision again inside the eventual write transaction.
export function positionUpdate({ visit, layout, previous, observedAt, stableSince, visitSaved,
  session, activeSession, revision, expectedRevision, cause, restoring }) {
  if (!visitSaved || !token(session) || session !== activeSession ||
      !Number.isSafeInteger(revision) || revision < 0 || revision !== expectedRevision ||
      !positive(observedAt) || !Number.isSafeInteger(stableSince) || stableSince < 0 ||
      observedAt - stableSince < POSITION_STABLE_MS || restoring) return null;
  if (cause !== "reader" && !(cause === "initial" && !previous)) return null;
  const point = samplePosition(visit, layout);
  if (!point) return null;
  if (previous) {
    if (!positive(previous.observedAt) || previous.observedAt >= observedAt ||
        previous.chapterKey !== point.chapterKey || previous.sourceSeriesKey !== point.sourceSeriesKey) return null;
    if (belongsTo(previous, visit, layout)) {
      if (point.kind === "page") {
        if (previous.total !== null && previous.total !== point.total) return null;
        if (previous.page === point.page && previous.total === point.total) return null;
      } else if (previous.imageId === point.imageId) {
        const image = layout.images.find(item => item?.id === point.imageId);
        if (Math.abs(previous.ratio - point.ratio) * image.height < layout.view.height * 0.1) return null;
      }
    }
  }
  return { ...point, observedAt };
}

// One decision per navigation attempt. The caller consumes the attempt before
// applying the movement. A manual retry starts a new attempt with new guards.
export function restorePosition({ visit, position, layout, rawUrl, mode, autoEnabled,
  interacted, siteRestored, consumed, cancelled, expired }) {
  const stop = reason => ({ action: "cancel", reason });
  const stay = reason => ({ action: "chapter", reason });
  if (cancelled || consumed || expired) return stop("inactive");
  if (mode === "start" || interacted || siteRestored) return stop("reader_choice");
  if (mode !== "manual" && (mode !== "auto" || !autoEnabled)) return stay("disabled");
  if (positionIntent(rawUrl) !== "chapter") return stop("navigation");
  if (readingUrl(rawUrl) !== visit?.chapterKey || !belongsTo(position, visit, layout)) return stay("mismatch");
  if (layout.stable !== true) return stay("not_ready");
  if (position.kind === "page") {
    const { page, total } = position;
    if (total !== null && total !== layout.total) return stay("changed_total");
    const slot = uniqueSlot(layout, page);
    if (!slot) return stay("missing_slot");
    if (layout.activePage === page) return stay("already_there");
    return { action: "restore", mode, page, index: slot.index };
  }
  const { images, view, scrollTop, maxScrollTop } = layout;
  if (!rectOk(view) || !Array.isArray(images) || !Number.isFinite(scrollTop) ||
      !Number.isFinite(maxScrollTop) || scrollTop < 0 || scrollTop > maxScrollTop) return stay("geometry");
  const matches = images.filter(image => image?.id === position.imageId);
  const image = matches[0];
  if (matches.length !== 1 || !rectOk(image) || image.ready !== true ||
      image.left >= view.left + view.width || image.left + image.width <= view.left) return stay("missing_image");
  const delta = image.top + position.ratio * image.height - readingLine(view);
  const target = clamp(scrollTop + delta, maxScrollTop);
  if (Math.abs(target - scrollTop) < 1) return stay("already_there");
  return { action: "restore", mode, scrollTop: target };
}
