import { Parser } from "htmlparser2";
import { listOrder, MAX_BYTES, MAX_ROWS, parseListEntry, series } from "../shared/yomichi-list.js";

import { DiscoveryError } from "./yomichi-discovery-error.js";
export { DiscoveryError };

export const inert = new Set(["script", "style", "template", "noscript", "svg", "math", "iframe", "textarea", "title"]);
export const hidden = attrs => attrs.hidden !== undefined || attrs["aria-hidden"] === "true" ||
  /\b(?:hidden|d-none|is-hidden|inactive|collapsed)\b/i.test(attrs.class) ||
  /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\D|$))/i.test(attrs.style);
export const locked = attrs => attrs["data-locked"] === "true" || attrs["aria-disabled"] === "true" ||
  /(?:^|\s)(?:locked|is-locked|fa-lock|icon-lock|paywall|paid|fast-pass)(?:\s|$)/i.test(attrs.class);

// Keep only bounded label fields from the current row. A lock can follow
// the closing anchor, so wait until the entire list item has been read.
export function inspectDiscoveryPage(html, page, links, reader) {
  const current = new URL(page);
  const adapter = series(current);
  const lists = new Set(), adjacent = new Set(), next = new Set();
  const entries = [], seen = new Set();
  const encoder = new TextEncoder();
  let depth = 0, ignored = 0, scope = 0, scopes = 0, anchors = 0, bytes = 0;
  let row, anchorDepth, subjectDepth, badgeDepth, blockedDepth;
  let feedUrl;
  let toolbar, previous, disabledNext = 0, previousCount = 0;
  let paginated = current.searchParams.has("page"), skipped = 0, hasLocks = false, dynamic = false;

  function finishRow() {
    const item = row;
    row = null;
    if (item.locked || !item.raw) { skipped++; return; }
    const entry = parseListEntry({ raw: item.raw, labelText: item.subject || item.text,
      badgeText: item.badge }, current, adapter);
    if (!entry || links.episode(entry.url) !== entry.url || seen.has(entry.url) ||
        (item.id && item.id !== new URL(entry.url).searchParams.get("episode_no"))) {
      skipped++;
      return;
    }
    bytes += encoder.encode(JSON.stringify(entry)).length + 1;
    if (entries.length >= MAX_ROWS || bytes > MAX_BYTES) throw new DiscoveryError("too_many_links");
    seen.add(entry.url);
    entries.push(entry);
  }

  new Parser({
    onopentag(name, attrs) {
      if (++depth > 256) throw new DiscoveryError("too_complex");
      if (ignored) return;
      const container = !reader && (attrs.id === "_listUl" || /\b(episode_lst|episode-list)\b/.test(attrs.class));
      if (inert.has(name) || hidden(attrs)) {
        if (container || (scope && !inert.has(name))) dynamic = true;
        ignored = depth;
        return;
      }
      if (name === "base" && attrs.href) throw new DiscoveryError("ambiguous_base");
      if (container && !scope) { scope = depth; scopes++; }
      if (locked(attrs) && !blockedDepth) blockedDepth = depth;
      // Carousel arrows also use pg_next. Only the reader toolbar can
      // corroborate the newest row of a paginated catalogue.
      if (reader && attrs.id === "toolbar") toolbar = depth;
      if (toolbar && !blockedDepth && name === "span" && /\bpg_next\b/.test(attrs.class) &&
          /\bdim\b/.test(attrs.class)) disabledNext++;
      if (scope && blockedDepth) {
        hasLocks = true;
        if (row) row.locked = true;
      }
      if (!reader) {
        if (/\b(pagination|paginate|pg_area|pg_next|pg_prev)\b/.test(attrs.class) ||
            /^(next|prev)$/i.test(attrs.rel)) paginated = true;
        if (attrs["aria-busy"] === "true" || attrs["data-load-more"] !== undefined ||
            /\b(load-more|loading|skeleton)\b/.test(attrs.class) || (scope && name === "button")) dynamic = true;
      }
      if (scope && !row && (name === "li" || name === "a")) {
        row = { depth, id: attrs["data-episode-no"], text: "", subject: "", badge: "", locked: !!blockedDepth };
      }
      if (row) {
        if (/\b(badge|version)\b/.test(attrs.class)) badgeDepth = depth;
        if (/\b(chapter-label|subj|chapter-name)\b/.test(attrs.class) ||
            attrs["data-chapter-label"] !== undefined) subjectDepth = depth;
      }
      if (name !== "a") return;
      if (++anchors > 3000) throw new DiscoveryError("too_complex");
      const raw = attrs.href?.trim();
      if (scope) {
        if (row.raw || !raw || raw.length > 2048) { skipped++; return; }
        row.raw = raw;
        anchorDepth = depth;
        return;
      }
      if (reader && blockedDepth && attrs.class?.split(/\s+/).includes("_nextEpisode") &&
          raw && !raw.startsWith("#")) hasLocks = true;
      if (!raw || raw.length > 2048 || raw.startsWith("#") || blockedDepth) return;
      let url;
      try { url = new URL(raw, page); } catch { return; }
      if (url.origin !== current.origin || url.username || url.password || url.hash) return;
      if (!reader && current.pathname.endsWith("/list") && current.searchParams.size === 1 &&
          url.href === current.href.replace("/list?", "/rss?")) feedUrl = url.href;
      if (reader) {
        if (links.list(url.href)) lists.add(url.href);
        if (toolbar && attrs.class?.split(/\s+/).includes("_prevEpisode")) {
          previous = links.episode(url.href);
          previousCount++;
        }
        if (attrs.rel === "next" || attrs.class?.split(/\s+/).includes("_nextEpisode")) {
          const episode = links.episode(url.href);
          if (episode) next.add(episode);
        }
      } else if (links.list(url.href) && url.searchParams.get("sort") === current.searchParams.get("sort")) {
        if (url.searchParams.has("page")) paginated = true;
        const nextPage = Number(current.searchParams.get("page") ?? 1) + 1;
        if (url.searchParams.get("page") === String(nextPage)) adjacent.add(url.href);
      }
    },
    ontext(text) {
      if (ignored || !row) return;
      if (badgeDepth) row.badge = (row.badge + text).slice(0, 128);
      else if (subjectDepth) row.subject = (row.subject + text).slice(0, 512);
      else if (anchorDepth) row.text = (row.text + text).slice(0, 512);
    },
    onclosetag() {
      if (row?.depth === depth) finishRow();
      if (depth === ignored) ignored = 0;
      if (depth === scope) scope = 0;
      if (depth === toolbar) toolbar = 0;
      if (depth === blockedDepth) blockedDepth = 0;
      if (depth === anchorDepth) anchorDepth = 0;
      if (depth === subjectDepth) subjectDepth = 0;
      if (depth === badgeDepth) badgeDepth = 0;
      depth--;
    },
  }).end(html);
  if (reader) return { lists, next, hasLocks,
    lastAfter: disabledNext === 1 && previousCount === 1 && !next.size ? previous : null };
  if (scopes !== 1) dynamic = true;
  const complete = !!entries.length && !paginated && !dynamic && !hasLocks && !skipped;
  return { adjacent, bytes, feedUrl, scan: { status: "scanned", origin: current.origin, entries,
    order: listOrder(entries), complete, paginated, skipped, dynamic, hasLocks } };
}
