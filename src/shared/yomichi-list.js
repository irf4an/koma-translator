import { readingUrl } from "./yomichi-history.js";
import { parseResumeLabel } from "./yomichi-resume.js";
import { genericSeries } from "./yomichi-routes.js";

export const MAX_ROWS = 1000;
export const MAX_BYTES = 256 * 1024;
const compact = text => (text || "").replace(/\s+/g, " ").trim();

export function series(page) {
  const host = page.hostname.replace(/^www\./, "");
  if (host === "mangafire.to") {
    const match = /^\/(title|manga)\/([\w.-]+)\/?$/.exec(page.pathname);
    if (!match) return null;
    const slug = match[2];
    const id = /\.([a-z0-9]+)$/i.exec(slug)?.[1] || /^([a-z0-9]*\d[a-z0-9]*)-/i.exec(slug)?.[1];
    return {
      selector: ".chapter-list, .list-body, #chapters, .chapters",
      match(url) {
        const read = /^\/read\/([\w.-]+)\/([a-z]{2}(?:-[a-z]{2})?)\/(?:chapter|ch)-([\w.-]+)$/i.exec(url.pathname);
        const opaque = /^\/title\/([\w.-]+)\/chapter\/[\w.-]+$/.exec(url.pathname);
        const key = read?.[1] ?? opaque?.[1];
        const readerId = key?.match(/\.([a-z0-9]+)$/i)?.[1] || key?.match(/^([a-z0-9]*\d[a-z0-9]*)-/i)?.[1];
        if (key && (key === slug || (id && readerId === id))) {
          return { language: read?.[2], number: read?.[3] };
        }
      },
    };
  }
  if (host === "webtoons.com" && /^\/[a-z-]+\/[^/]+\/[^/]+\/list\/?$/i.test(page.pathname)) {
    const id = page.searchParams.get("title_no");
    if (!/^\d+$/.test(id) || page.searchParams.getAll("title_no").length !== 1) return null;
    const prefix = page.pathname.replace(/list\/?$/, "");
    return {
      selector: "#_listUl, .episode_lst, .episode-list",
      match(url) {
        if (url.pathname.startsWith(prefix) && /\/viewer$/.test(url.pathname) &&
            url.searchParams.get("title_no") === id && /^\d+$/.test(url.searchParams.get("episode_no"))) {
          return { language: page.pathname.split("/")[1] };
        }
      },
    };
  }
  if (host !== "webtoons.com") return genericSeries(page);
}

export function parseListEntry({ raw, base, labelText, badgeText }, page, adapter, verified) {
  if (!raw || raw.length > 2048 || raw.startsWith("#")) return null;
  let href;
  try { href = new URL(raw, base || page); } catch { return null; }
  // The template pass has already normalized this exact absolute address.
  if (href.origin !== page.origin) return null;
  const prior = verified?.href === href.href ? verified.url : null;
  const url = prior?.href ?? readingUrl(href.href);
  if (!url) return null;
  const parsed = prior || new URL(url);
  const match = adapter.match(parsed);
  if (!match) return null;
  const params = parsed.searchParams;
  for (const key of params.keys()) {
    if (match.family === "naver" && (key === "no" || key === "titleId")) continue;
    if (adapter.generic && key === "co" && parsed.hostname === "comic-walker.com") continue;
    if (adapter.generic && (key === "episode_no" || key === "title_no")) return null;
    if (!/^(title_no|episode_no|lang|language|edition|version|variant|group|team|scanlator)$/.test(key) ||
        params.getAll(key).length !== 1) return null;
    if (key === "title_no" && params.get(key) !== page.searchParams.get(key)) return null;
  }
  let text = compact(labelText).slice(0, 512)
    .replace(/^\[(season\s*\d+)\]\s*/i, "$1 ")
    .replace(/^\((season\s*\d+)\)\s*/i, "$1 ");
  if (adapter.generic) {
    text = text.normalize("NFKC").replace(/^bab\s+(\d+)/i, "Chapter $1")
      .replace(/^第\s*(\d+(?:\.\d+)?)\s*[話话章]\s*その\s*(\d+)/, "Chapter $1 Part $2 ")
      .replace(/^第\s*(\d+(?:\.\d+)?)\s*[話话章]/, "Chapter $1 ")
      .replace(/^(\d+(?:\.\d+)?)\s*화/, "Episode $1 ");
  }
  const label = text.match(/^(?:(?:vol(?:ume)?|season)\.?\s*\d+\s*[·:–—]?\s*)*(?:ch(?:apter)?\.?\s*#?\d+(?:\.\d+)?|ep(?:isode)?\.?\s*#?\d+(?:\.\d+)?|(?:special|extra|bonus|prologue|epilogue|one[- ]shot|side story)(?:\s*#?\d+)?)(?:\s*[·:–—]?\s*(?:part|vol(?:ume)?|special|extra|bonus)\.?\s*\d*)*/i)?.[0].trim();
  if (!label || label.length > (adapter.generic ? 100 : 150)) return null;
  const suffix = text.slice(label.length);
  if (/^\s*[./–—-]\s*\d/.test(suffix) ||
      /^\s*[(\[]\s*(?:part|special|extra|bonus|side story|prologue|epilogue)\b/i.test(suffix) ||
      (/^[\p{L}\d]/u.test(suffix) && (!badgeText || !suffix.startsWith(compact(badgeText))))) return null;
  const parsedLabel = parseResumeLabel(label);
  if (match.number && /^\d+(?:\.\d+)?$/.test(match.number) &&
      parsedLabel.number && parsedLabel.number !== match.number.replace(/^0+(?=\d)/, "")) return null;
  const badge = compact(badgeText) ||
    text.slice(label.length).trim().match(/^(unofficial|official)\b/i)?.[1];
  const language = match.language || params.get("lang") || params.get("language") || null;
  if (["lang", "language"].some(key => params.has(key) && params.get(key) !== language)) return null;
  if (["edition", "version", "variant"].filter(key => params.has(key)).length > 1) return null;
  if (params.has("language") && params.has("lang")) return null;
  if (["group", "team", "scanlator"].filter(key => params.has(key)).length > 1) return null;
  const version = params.get("edition") || params.get("version") || params.get("variant") || badge || null;
  if (badge && version.toLowerCase() !== badge.toLowerCase()) return null;
  const team = params.get("group") || params.get("team") || params.get("scanlator");
  const edition = [version, team].filter(Boolean).join(" · ") || null;
  if (edition?.length > 80 || language?.length > 16) return null;
  return { url, label, language, edition };
}

export function listOrder(entries) {
  let direction = 0, previous;
  for (const entry of entries) {
    const { number, special, kind } = parseResumeLabel(entry.label);
    if (!kind || special) continue;
    // Decimal installments retain their suffix. Never round or sort DOM rows.
    const [whole, suffix = ""] = number.split(".");
    if (previous && previous.number !== number) {
      const sameBase = previous.whole === whole;
      // An old pair such as 26.50 and 26.5 cannot establish direction.
      // Keep both links. The resolver blocks navigation across that pair.
      if (sameBase && suffix && previous.suffix && suffix.length !== previous.suffix.length) {
        if (suffix.replace(/0+$/, "") !== previous.suffix.replace(/0+$/, "")) return "unknown";
        previous = { number, whole, suffix };
        continue;
      }
      const increasing = sameBase ? suffix > previous.suffix : BigInt(whole) > BigInt(previous.whole);
      const sign = increasing ? 1 : -1;
      if (direction && sign !== direction) return "unknown";
      direction = sign;
    }
    previous = { number, whole, suffix };
  }
  return direction === 1 ? "ascending" : direction === -1 ? "descending" : "unknown";
}
