import { PREFERENCE_KEY } from "../shared/consts.js";
import { hasSiteAccess, resolveSiteFeatures } from "../shared/site-features.js";
import { coverMatches, MAX_COVER_BYTES, saveCover } from "../shared/yomichi-covers.js";
import { thumbnail } from "../shared/yomichi-thumbnail.js";
import { readingRecord } from "../shared/yomichi-history.js";
import { notifyHistoryChanged, withHistory, result } from "../shared/yomichi-store.js";

// Only fetch an observed poster on the site's dedicated CDN, never a supplied arbitrary URL.
export function trustedPoster(page, src) {
  if (typeof src !== "string" || src.length > 512) return false;
  const url = new URL(page);
  switch (url.hostname.replace(/^www\./, "")) {
    case "mangafire.to":
      return /^https:\/\/s\.mfcdn\.nl\/images\/poster\/[a-f0-9]\/[a-f0-9]{2}\/[a-f0-9]{32}(?:@\d+)?\.(?:webp|jpg)$/.test(src);
    case "weebcentral.com": {
      const id = /^\/series\/([A-Z0-9]{26})(?:\/|$)/.exec(url.pathname)?.[1];
      return !!id && (src === "https://temp.compsci88.com/cover/normal/" + id + ".webp" ||
        src === "https://temp.compsci88.com/cover/fallback/" + id + ".jpg");
    }
    case "manga-oni.com": {
      const slug = /^\/manga\/([\w-]+)\/$/.exec(url.pathname)?.[1];
      return !!slug && src.replace(/\?\d+$/, "") === "https://oni.ntr-files.online/public/archivos/mangas/" + slug + "/cover.jpg";
    }
    default: return false;
  }
}

export async function fetchPoster(src) {
  const response = await fetch(src, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(6500) });
  const type = response.headers.get("content-type")?.split(";")[0];
  const limit = 4 * 1024 * 1024;
  if (!response.ok || !["image/jpeg", "image/webp", "image/png", "image/avif"].includes(type) ||
      Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return;
    }
    parts.push(value);
  }
  const bitmap = await createImageBitmap(new Blob(parts, { type }));
  try {
    const { width, height } = bitmap;
    if (width < 100 || height <= width || height > width * 2 || width * height > 16000000) return;
    return await thumbnail(bitmap, width, height);
  } finally { bitmap.close(); }
}

const waiting = new Map();
const inFlight = new Set();

async function commit(key, stamp, offer) {
  if (inFlight.has(key)) return false;
  inFlight.add(key);
  try {
    const blob = offer.blob || await fetchPoster(offer.remote);
    if (offer.remote) {
      const host = new URL(offer.page).hostname;
      const [settings, access] = await Promise.all([
        chrome.storage.local.get([PREFERENCE_KEY.SITE_FEATURES, PREFERENCE_KEY.CUSTOM_SITES]), hasSiteAccess(host),
      ]);
      if (!resolveSiteFeatures(host, settings, access).yomichi) return false;
    }
    if (!blob || !await saveCover(key, stamp, blob, offer.page, { evidence: offer.evidence })) return false;
    notifyHistoryChanged("cover");
    return true;
  } finally { inFlight.delete(key); }
}

export async function acceptCover(page, payload) {
  const { title, links, encoded, remote } = payload;
  if (typeof title !== "string" || !title || title.length > 300 || !Array.isArray(links) ||
      links.length > 1000 || links.some(s => typeof s !== "string") || links.join("").length > 120000) return false;
  const offer = { page, evidence: { title, links }, at: Date.now() };
  if (remote) {
    if (!trustedPoster(page, remote)) return false;
    offer.remote = remote;
  } else {
    if (typeof encoded !== "string" || encoded.length > 87400) return false;
    const bytes = atob(encoded);
    if (bytes.length > MAX_COVER_BYTES || !bytes.startsWith("RIFF") || bytes.slice(8, 12) !== "WEBP") return false;
    offer.blob = new Blob([Uint8Array.from(bytes, c => c.charCodeAt(0))], { type: "image/webp" });
  }
  // Keep unread artwork transient, never create a history row for a series page.
  if (payload.key) {
    const head = await withHistory(["summaries", "covers"], "readonly", async db => {
      if (await result(db.covers.getKey(payload.key))) return;
      return (await result(db.summaries.get(payload.key)))?.latest;
    });
    if (!head || head.lastReadAt !== payload.stamp) return false;
    if (coverMatches(page, head, offer.evidence)) return commit(payload.key, payload.stamp, offer);
  }
  drop(page);
  if (waiting.size >= 12) drop(waiting.keys().next().value);
  waiting.set(page, offer);
  offer.expiry = setTimeout(() => drop(page), 600000);
  return true;
}

function drop(page) {
  clearTimeout(waiting.get(page)?.expiry);
  waiting.delete(page);
}

export function applyPendingCover(chapter, stamp) {
  if (!waiting.size) return;
  const record = readingRecord(chapter, stamp);
  for (const [page, offer] of waiting) {
    if (Date.now() - offer.at > 10 * 60000) drop(page);
    else if (coverMatches(page, record, offer.evidence)) {
      drop(page);
      return commit(record.sourceSeriesKey, stamp, offer);
    }
  }
}
