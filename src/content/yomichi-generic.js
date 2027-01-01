import { extractSeriesTitleFromDocument, isElementHidden, isInDecorativeOrNavContainer } from "./series-scanner.js";
import { scannedSeriesKey, readingUrl } from "../shared/yomichi-history.js";
import { listOrder, MAX_BYTES, MAX_ROWS, parseListEntry } from "../shared/yomichi-list.js";
import { fitsSeries, readerRoute, seriesRoute } from "../shared/yomichi-routes.js";

const locked = ".locked, .is-locked, .fa-lock, .icon-lock, .paywall, .paid, [data-locked=true], [aria-disabled=true], [disabled]";
const unrelated = ".related, .recommendations, .ad, aside, footer, [hidden], [aria-hidden=true]";
const dropdown = "select:is([id*=chapter i],[name*=chapter i],[class*=chapter i],[aria-label*=chapter i]," +
  "[id*=episode i],[name*=episode i],[aria-label*=episode i],[data-chapter-list])";
const nextLink = 'a[rel~=next], a.next-chapter, a.chapter-next, a[data-next-chapter], .nav-next a.next_page, ' +
  '.chapter-nav a.next, a[aria-label="Next chapter" i]';
const prevLink = 'a[rel~=prev], a.prev-chapter, a.chapter-prev, a[data-prev-chapter], .nav-previous a.prev_page, ' +
  '.chapter-nav a.prev, a[aria-label="Previous chapter" i]';
const compact = text => (text || "").replace(/\s+/g, " ").trim();

// A breadcrumb can offer another tab, never a result on its own. Ignore
// recommendations and ambiguous links, including two different editions.
function listLink(doc, page, reader) {
  const links = new Set();
  const nodes = doc.querySelectorAll('.breadcrumb a[href], [aria-label="breadcrumb" i] a[href], ' +
    'a[rel~=up], a[data-series-link], a[rel~=index], a.series-title');
  if (nodes.length > 40) return null;
  for (const node of nodes) {
    if (node.closest(unrelated) || isElementHidden(node, doc) || !URL.canParse(node.href)) continue;
    const url = new URL(node.href);
    if (url.origin === page.origin && fitsSeries(seriesRoute(url), reader)) links.add(url.href);
  }
  return links.size === 1 ? [...links][0] : null;
}

export function labelFor(node) {
  const label = node.querySelector(".chapter-label, .chapter-name, .subj, .chapternum, [data-chapter-label], " +
    "[class*=EpisodeThumbnail_title], [class*=EpisodeListList__title]");
  return compact(label?.textContent || node.getAttribute("data-chapter-label") || node.textContent);
}

// Only an explicit numbered slug can supply a missing navigation label.
// /chapter/<id> and query IDs are opaque even when they contain only digits.
function slugLabel(route) {
  if (!route?.number || !/^(?:ch|chapter|ep|episode)$/i.test(route.family)) return "";
  return (/^ep/i.test(route.family) ? "Episode " : "Chapter ") + route.number;
}

export function scanGeneric(doc, page, list) {
  const current = list ? null : readingUrl(page.href);
  const reader = current && readerRoute(new URL(current));
  if (!list && !reader) return { status: "unsupported" };
  const adapter = list || {
    generic: true,
    match(url) {
      const other = readerRoute(url);
      if (other && reader.scope === other.scope && reader.family === other.family &&
          reader.language === other.language) return other;
    },
  };
  const title = list?.title || compact(extractSeriesTitleFromDocument(doc, page.href)).slice(0, 300);
  const entries = [], seen = new Map(), keys = new Set(), families = new Set();
  let bytes = 4096, skipped = 0, lockedCount = 0, truncated = false, opaqueList;
  const encoder = new TextEncoder();
  function add(item) {
    if (!item) { skipped++; return; }
    const serialized = JSON.stringify(item);
    if (seen.has(item.url)) {
      if (seen.get(item.url) !== serialized) skipped++;
      return;
    }
    bytes += encoder.encode(serialized).length + 1;
    if (entries.length >= MAX_ROWS || bytes > MAX_BYTES) { truncated = true; return; }
    const parsed = new URL(item.url);
    const route = list?.root ? list.match(parsed) : readerRoute(parsed);
    families.add(JSON.stringify([route.scope, route.family, route.language]));
    const key = scannedSeriesKey(parsed, title || "Series", item.label);
    if (key && (title || !key.includes("|title|"))) keys.add(key);
    seen.set(item.url, serialized);
    entries.push(item);
  }
  function parse(node, edge = false) {
    const option = node.tagName === "OPTION";
    const raw = (option ? node.getAttribute("data-redirect") || node.getAttribute("value") :
      node.getAttribute("href"))?.trim();
    if (option && !/^(?:https?:\/\/|\/|\.\.?\/)/i.test(raw || "")) return null;
    const verified = list?.verifiedRows?.get(node);
    let labelText = verified?.text ?? (list?.label ? list.label(node) : labelFor(node));
    if (edge) {
      const direction = /^(?:next|prev(?:ious)?|lanjut|berikutnya|sebelumnya)(?: chapter| episode)?$/i;
      const hint = node.title || node.getAttribute("aria-label");
      if (!labelText || direction.test(labelText) || /^[←→›‹<>»«]+$/.test(labelText))
        labelText = hint && !direction.test(hint) ? hint : "";
      labelText = labelText.replace(/^(?:next|prev(?:ious)?)\s+(?=(?:ch|ep))/i, "");
      if (!labelText && raw && URL.canParse(raw, node.baseURI))
        labelText = slugLabel(readerRoute(new URL(raw, node.baseURI)));
    }
    const item = parseListEntry({ raw, base: node.baseURI, labelText,
      badgeText: node.getAttribute("data-edition") || node.querySelector(".badge, .version")?.textContent }, page, adapter, verified);
    const language = node.getAttribute("hreflang") || node.getAttribute("data-language");
    if (item && language) {
      if (!/^[a-z]{2,3}(?:-[a-z]{2,4})?$/i.test(language) ||
          (item.language && item.language.toLowerCase() !== language.toLowerCase())) return null;
      item.language = language.toLowerCase();
    }
    return item;
  }
  function blocked(node) {
    return node.closest(locked) || node.querySelector(locked) || node.closest("li")?.querySelector(locked);
  }
  const controls = list?.root ? [] : doc.querySelectorAll(dropdown);
  if (controls.length > 8) return { status: "incomplete" };
  const selects = [...controls].filter(node => !node.closest(unrelated) && !isElementHidden(node, doc));
  const local = reader && page.hostname === "manhuaplus.com" && selects.length &&
    selects.every(node => node.matches(".single-chapter-select"));
  const scope = list?.selector && ":is(" + list.selector + ")";
  const fallback = scope && !selects.length && !doc.querySelector(scope);
  const nodes = list?.root ? (list.nodes ?? list.root.querySelectorAll("a[href]")) :
    local ? [] : selects.length ? selects[0].querySelectorAll("option") :
    list ? doc.querySelectorAll((fallback ? ":is(main, [role=main], #root, #__next)" : scope) + " a[href]") : [];
  if (!local && selects.length > 1) {
    if (nodes.length > MAX_ROWS) return { status: "incomplete" };
    for (const other of selects.slice(1)) {
      if (other.options.length !== nodes.length ||
          [...nodes].some((node, i) => !node.isEqualNode(other.options[i]))) skipped++;
    }
  }
  let examined = 0;
  for (const node of nodes) {
    if (truncated || ++examined > MAX_ROWS * 3) { truncated = true; break; }
    // learnList just checked these exact nodes, with no intervening await.
    // Keep the lock and edition checks here, including locks on sibling badges.
    if (list?.verifiedRows?.has(node)) {
      if (blocked(node)) lockedCount++;
      else add(parse(node));
      continue;
    }
    if (node.closest(".related, .recommendations, .ad, aside, footer")) continue;
    if (isElementHidden(node, doc)) {
      if (!fallback && (node.tagName !== "OPTION" || node.value)) skipped++;
      continue;
    }
    if (node.tagName === "A" && isInDecorativeOrNavContainer(node, node.ownerDocument?.body)) continue;
    if (node.tagName === "OPTION" && !node.value && !node.hasAttribute("data-redirect")) continue;
    // Without a list container require a stable series path on every link.
    if (fallback) {
      if (!URL.canParse(node.href)) continue;
      const route = readerRoute(new URL(node.href));
      if (!route?.scope || !fitsSeries(seriesRoute(page), route)) continue;
    }
    if (blocked(node)) { lockedCount++; continue; }
    const item = parse(node);
    if (item && scope && !selects.length && !readerRoute(new URL(item.url)).scope) {
      const container = node.closest(scope);
      if (opaqueList && container !== opaqueList) return { status: "incomplete" };
      opaqueList = container;
    }
    add(item);
  }
  const hasLocks = lockedCount > 0 || !!list?.root?.querySelector(locked) ||
    !!(scope && [...doc.querySelectorAll(scope + " :is(" + locked + ")")]
    .some(node => !isElementHidden(node, doc)));
  const paginated = !!local || page.searchParams.has("page") || [...doc.querySelectorAll(
    ".load-more, [data-load-more], [aria-busy=true]" +
    (list ? ", .pagination, .paginate, a[rel~=next], a[rel~=prev]" : ""))]
    .some(node => !isElementHidden(node, doc));
  let navigation;
  if (reader) {
    const edge = selector => {
      const links = new Map();
      const candidates = doc.querySelectorAll(selector);
      if (candidates.length > 16) { skipped++; return; }
      for (const node of candidates) {
        if (node.closest(unrelated) || isElementHidden(node, doc) || !node.hasAttribute("href")) continue;
        if (blocked(node)) { lockedCount++; continue; }
        const item = parse(node, true);
        if (!item || item.url === current || (links.has(item.url) && links.get(item.url).label !== item.label)) skipped++;
        else links.set(item.url, item);
      }
      if (links.size > 1) skipped++;
      else return [...links.values()][0];
    };
    const next = edge(nextLink), previous = edge(prevLink);
    // ManhuaPlus repeats the picker in several toolbars. Check the selected
    // option and its immediate neighbor in each, plus the actual Next link.
    if (local && next) {
      for (const select of selects) {
        const active = select.selectedOptions[0], after = active?.previousElementSibling;
        if (!active || !after || blocked(active) || blocked(after)) { skipped++; continue; }
        const anchor = parse(active), following = parse(after);
        if (anchor?.url !== current || following?.url !== next.url || following.label !== next.label) {
          skipped++;
          continue;
        }
        add(anchor);
        add(following);
        navigation = { from: current, to: next.url };
      }
    } else if (!selects.length && reader.scope && next) {
      const active = doc.querySelector("[data-current-chapter], .current-chapter, .chapter-nav [aria-current=page]");
      const labelText = active?.getAttribute("data-current-chapter") ||
        (active && labelFor(active)) || slugLabel(reader) || compact(doc.querySelector("h1")?.textContent);
      const anchor = parseListEntry({ raw: current, labelText }, page, adapter);
      if (anchor) {
        if (previous) add(previous);
        add(anchor);
        add(next);
      }
    }
    if (!seen.has(current)) {
      return { status: "incomplete", hasLocks: hasLocks || !!lockedCount,
        seriesUrl: listLink(doc, page, reader) };
    }
    const index = entries.findIndex(item => item.url === current);
    const step = listOrder(entries) === "descending" ? -1 : 1;
    if ((next && entries[index + step]?.url !== next.url) ||
        (!local && previous && entries[index - step]?.url !== previous.url)) skipped++;
  }
  if (families.size > 1 || keys.size > 1) return { status: "incomplete", hasLocks };
  return {
    status: entries.length ? "scanned" : "incomplete", generic: true, origin: page.origin, title,
    sourceKey: keys.size === 1 ? [...keys][0] : null, entries, order: listOrder(entries),
    paginated, truncated, hasLocks, lockedCount, skipped, navigation,
    complete: !!entries.length && !paginated && !truncated && !skipped && !lockedCount && !hasLocks,
  };
}
