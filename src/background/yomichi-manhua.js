import { Parser } from "htmlparser2";
import { parseListEntry } from "../shared/yomichi-list.js";
import { manhuaPlusReader, readerRoute } from "../shared/yomichi-routes.js";
import { DiscoveryError, hidden, inert, locked } from "./yomichi-discovery-list.js";

// Only retain the selected option, its neighbor and the toolbar target.
// Multiple desktop/mobile controls must agree. Never use the option value
// (a slug), never evaluate page scripts and never infer the end of a list.
export function inspectManhuaPlus(html, row) {
  const page = new URL(row.readerUrl);
  if (!manhuaPlusReader(page)) throw new DiscoveryError("invalid_target");
  const source = readerRoute(page);
  const adapter = {
    generic: true,
    match(url) {
      const route = readerRoute(url);
      if (route?.scope === source.scope && manhuaPlusReader(url)) return route;
    },
  };
  const entry = (raw, labelText) => {
    if (!raw?.startsWith("/") && !raw?.startsWith("https://")) return null;
    return parseListEntry({ raw, labelText }, page, adapter);
  };
  let depth = 0, ignored = 0, blocked = 0, controls = 0, options = 0;
  let select, option, nextContainer, next, pair, ambiguous = false, hasLocks = false;
  new Parser({
    onopentag(name, attrs) {
      if (++depth > 256) throw new DiscoveryError("too_complex");
      if (ignored) return;
      if (inert.has(name) || hidden(attrs)) {
        if (select || nextContainer) ambiguous = true;
        ignored = depth;
        return;
      }
      if (name === "base" && attrs.href) throw new DiscoveryError("ambiguous_base");
      if (!blocked && (locked(attrs) || attrs.disabled !== undefined)) blocked = depth;
      const classes = attrs.class?.split(/\s+/) ?? [];
      if (classes.includes("nav-next")) nextContainer = depth;
      if (name === "select" && classes.includes("single-chapter-select")) {
        if (++controls > 8 || select) throw new DiscoveryError("too_complex");
        select = { depth };
      }
      if (select && name === "option") {
        if (++options > 8000) throw new DiscoveryError("too_complex");
        option = { depth, raw: attrs["data-redirect"], selected: attrs.selected !== undefined, label: "" };
      }
      if ((select || nextContainer) && blocked) hasLocks = true;
      if (nextContainer && name === "a" && classes.includes("next_page")) {
        const target = entry(attrs.href, attrs.title);
        if (!target || (next && (target.url !== next.url || target.label !== next.label))) ambiguous = true;
        else next = target;
      }
    },
    ontext(text) {
      if (option && !ignored) option.label = (option.label + text).slice(0, 512);
    },
    onclosetag() {
      if (option?.depth === depth) {
        if (option.selected) {
          const current = entry(option.raw, option.label);
          const after = select.previous && entry(select.previous.raw, select.previous.label);
          if (select.selected || current?.url !== row.readerUrl || !after ||
              (pair && (pair[0].label !== current.label || pair[1].url !== after.url ||
                pair[1].label !== after.label))) ambiguous = true;
          else pair = [current, after];
          select.selected = true;
        }
        select.previous = option;
        option = null;
      }
      if (select?.depth === depth) {
        if (!select.selected) ambiguous = true;
        select = null;
      }
      if (nextContainer === depth) nextContainer = 0;
      if (blocked === depth) blocked = 0;
      if (ignored === depth) ignored = 0;
      depth--;
    },
  }).end(html);
  if (hasLocks) return { status: "locked", reason: "locked_navigation" };
  if (ambiguous || !pair || !next || next.url !== pair[1].url || next.label !== pair[1].label ||
      next.url === row.readerUrl) return { status: "assisted", reason: "open_reader" };
  return {
    status: "scanned", navigation: { from: row.readerUrl, to: next.url },
    scan: { status: "scanned", generic: true, origin: page.origin, sourceKey: row.sourceSeriesKey,
      entries: pair, order: "ascending", complete: false, paginated: true },
  };
}
