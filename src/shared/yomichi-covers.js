import { result, withHistory } from "./yomichi-store.js";
import { series } from "./yomichi-list.js";
import { normalizeReadingTitle } from "./yomichi-identity.js";
import { verifiedList } from "./yomichi-scheduled.js";

export const COVER_LIMIT = 120;
export const MAX_COVER_BYTES = 64 * 1024;

export function readCovers(keys) {
  return withHistory(["covers"], "readonly", async ({ covers }) => {
    const rows = await Promise.all([...new Set(keys)].map(key => result(covers.get(key))));
    return new Map(rows.filter(Boolean).map(row => [row.sourceKey, row.blob]));
  });
}

export async function readCover(sourceKey) {
  return (await readCovers([sourceKey])).get(sourceKey);
}

// List links are required for opaque readers. A matching title alone is never evidence.
export function coverMatches(listUrl, head, evidence) {
  const name = s => normalizeReadingTitle(s).replace(/\s+[·•]$/, "");
  if (!head?.readerUrl || !evidence || !name(evidence.title) || name(head.title) !== name(evidence.title)) return false;
  const page = new URL(listUrl), reader = new URL(head.readerUrl);
  if (page.protocol !== "https:" || page.origin !== reader.origin || page.username || page.password) return false;
  if (verifiedList(listUrl, { sourceKey: head.sourceSeriesKey, anchor: { url: head.readerUrl } })) return true;
  const match = series(page)?.match(reader);
  switch (page.hostname.replace(/^www\./, "")) {
    case "mangafire.to":
    case "webtoons.com": return !!match;
    case "comix.li":
      return /^\/title\/[\w-]+$/.test(page.pathname.replace(/\/$/, "")) &&
        reader.pathname.startsWith(page.pathname.replace(/\/$/, "") + "/") &&
        /\/(?:\d+-chapter-[\w.-]+|chapter\/[\w.-]+)$/.test(reader.pathname);
    case "v8.kiryuu.to": return false;
    default:
      if (match?.scope) return true;
      return Array.isArray(evidence.links) && evidence.links.includes(head.readerUrl);
  }
}

// A series page can only fill an empty slot for its own exact, observed source.
// Never evict a user's selection to make room for an automatic thumbnail.
export function saveCover(sourceKey, stamp, blob, listUrl = null, { onlyMissing = false, evidence } = {}) {
  return withHistory(["covers", "summaries"], "readwrite", async ({ covers, summaries }) => {
    const head = (await result(summaries.get(sourceKey)))?.latest;
    if (!head || head.lastReadAt !== stamp) return false;
    const exists = await result(covers.getKey(sourceKey));
    if (onlyMissing && exists) return false;
    if (listUrl && (exists || !(evidence ? coverMatches(listUrl, head, evidence) :
      verifiedList(listUrl, { sourceKey, anchor: { url: head.readerUrl } })))) return false;
    if (blob === null && !listUrl) {
      covers.delete(sourceKey);
      return true;
    }
    if (!(blob instanceof Blob) || blob.type !== "image/webp" || !blob.size || blob.size > MAX_COVER_BYTES)
      return false;
    if (!exists && await result(covers.count()) >= COVER_LIMIT) {
      const oldest = await result(covers.index("automatic").getKey(IDBKeyRange.lowerBound(0)));
      if (!oldest) return false;
      covers.delete(oldest);
    }
    covers.put({ sourceKey, blob, automatic: listUrl ? Date.now() : undefined });
    return true;
  });
}
