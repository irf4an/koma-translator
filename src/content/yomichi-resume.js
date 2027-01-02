import { extractSeriesTitleFromDocument, isElementHidden, isInDecorativeOrNavContainer } from "./series-scanner.js";
import { readingRecord } from "../shared/yomichi-history.js";
import { scanGeneric } from "./yomichi-generic.js";
import { series, parseListEntry, listOrder, MAX_ROWS, MAX_BYTES } from "../shared/yomichi-list.js";

const LOCKED = ".locked, .is-locked, [data-locked=true], [aria-disabled=true], .fa-lock, .icon-lock";
const MORE = ".pagination, .paginate, .pg_area, .load-more, [data-load-more], a[rel=next], a[rel=prev], [aria-busy=true]";
const compact = text => (text || "").replace(/\s+/g, " ").trim();

function chapter(anchor, page, adapter) {
  const label = anchor.querySelector(".chapter-label, .subj, .chapter-name, [data-chapter-label]");
  return parseListEntry({
    raw: anchor.getAttribute("href")?.trim(), base: anchor.baseURI,
    labelText: (label || anchor).textContent,
    badgeText: anchor.querySelector(".badge, .version")?.textContent,
  }, page, adapter);
}

// Read only the already mounted series list. No batch pagination, guessed
// ordinal labels, synthetic URLs, image reads or changes to the document.
export function scanResumeList(doc, pageUrl) {
  const page = new URL(pageUrl);
  const adapter = series(page);
  if (adapter?.generic || (!adapter && !/^(www\.)?(mangafire\.to|webtoons\.com)$/.test(page.hostname)))
    return scanGeneric(doc, page, adapter);
  if (!adapter || !/^https?:$/.test(page.protocol) || page.username || page.password) {
    return { status: "unsupported" };
  }
  const title = compact(extractSeriesTitleFromDocument(doc, pageUrl)).slice(0, 300);
  const entries = [], seen = new Set(), keys = new Set();
  const encoder = new TextEncoder();
  let bytes = 4096, lockedCount = 0, skipped = 0, truncated = false;
  const scope = ":is(" + adapter.selector + ")";
  const paginated = page.searchParams.has("page") ||
    [...doc.querySelectorAll(MORE)].some(node => !isElementHidden(node, doc)) ||
    [...doc.querySelectorAll(scope + " button")].some(node =>
      /^(load more|show more|lihat lainnya|muat lagi)\b/i.test(compact(node.textContent)) && !isElementHidden(node, doc));
  const anchors = doc.querySelectorAll(scope + " a[href]");
  let examined = 0;
  for (const anchor of anchors) {
    if (++examined > MAX_ROWS * 3) { truncated = true; break; }
    if (isInDecorativeOrNavContainer(anchor) || anchor.closest(".related,.recommendations,.ad,.pagination") ||
        isElementHidden(anchor, doc)) continue;
    if (anchor.closest(LOCKED) || anchor.querySelector(LOCKED) || anchor.closest("li")?.querySelector(LOCKED)) {
      lockedCount++;
      continue;
    }
    const item = chapter(anchor, page, adapter);
    if (!item) { skipped++; continue; }
    if (seen.has(item.url)) continue;
    bytes += encoder.encode(JSON.stringify(item)).length + 1;
    if (entries.length === MAX_ROWS || bytes > MAX_BYTES) { truncated = true; break; }
    seen.add(item.url);
    entries.push(item);
    const record = readingRecord({ readerUrl: item.url, title, chapterLabel: item.label }, 1);
    if (record) keys.add(record.sourceSeriesKey);
  }
  const locked = doc.querySelectorAll(scope + " :is(" + LOCKED + ")");
  const hasLocks = [...locked].some(node => !isElementHidden(node, doc));
  return {
    status: entries.length ? "scanned" : "incomplete", origin: page.origin, title,
    sourceKey: keys.size === 1 ? keys.values().next().value : null,
    entries, order: listOrder(entries), paginated, truncated, hasLocks, lockedCount, skipped,
    complete: !!entries.length && !paginated && !truncated && !skipped && !lockedCount && !hasLocks,
  };
}
