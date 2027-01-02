import { listAdapter } from "./yomichi-capabilities.js";
import { customListCandidate, isResumePage } from "./site-features.js";
import { isKnownComicHost, normalizeHostKey } from "./sites.js";
import { readingRecord, readingUrl } from "./yomichi-history.js";
import { fitsSeries, manhuaPlusReader, readerRoute, seriesRoute } from "./yomichi-routes.js";
import { buildReadingIdentity } from "./yomichi-identity.js";
import { matchedEnds, savedPosition, visitEnd } from "./yomichi-matches.js";
import { parseResumeLabel, resolveResume } from "./yomichi-resume.js";

const languageKeys = ["lang", "language"];
const editionKeys = ["edition", "version", "variant"];
const teamKeys = ["group", "team", "scanlator"];
const selectors = [languageKeys, editionKeys, teamKeys];
const numeric = /^\d+$/;

// Multiple aliases for one selector are ambiguous even if the values agree.
function validParams(params, allowed) {
  for (const [key, value] of params) {
    if (!allowed.includes(key) || params.getAll(key).length !== 1 || !value) return false;
  }
  return selectors.every(keys => keys.filter(key => params.has(key)).length <= 1);
}

function selector(params, keys) {
  return keys.map(key => params.get(key)).find(Boolean);
}

function identify(row) {
  const record = readingRecord(row, row?.lastReadAt);
  if (!record || record.chapterKey !== row.chapterKey || record.readerUrl !== row.readerUrl ||
      record.sourceSeriesKey !== row.sourceSeriesKey) return null;
  const url = new URL(record.readerUrl);
  if (url.protocol !== "https:" || url.port) return null;
  const host = normalizeHostKey(url.hostname);
  const params = url.searchParams;
  const [domain, type, id] = record.sourceSeriesKey.split("|");
  if (host !== domain) return null;
  let language, prefix, route;
  const allowed = selectors.flat();
  if (host === "mangafire.to") {
    const read = /^\/read\/[\w.-]+\.([a-z0-9]+)\/([a-z]{2}(?:-[a-z]{2})?)\/(?:ch|chapter)-[\w.-]+$/i.exec(url.pathname);
    const title = /^\/title\/([a-z0-9]*\d[a-z0-9]*)-[\w.-]+\/chapter\/[\w.-]+$/i.exec(url.pathname);
    if (type !== "id" || (read || title)?.[1] !== id) return null;
    language = read?.[2];
  } else if (host === "webtoons.com") {
    const viewer = /^\/([a-z-]+)\/([\w.-]+)\/([\w.-]+)\/(?:[\w.-]+\/)?viewer$/i.exec(url.pathname);
    if (!viewer || type !== "title_no" || !numeric.test(id) || params.get("title_no") !== id ||
        !numeric.test(params.get("episode_no"))) return null;
    allowed.push("title_no", "episode_no");
    language = viewer[1];
    prefix = viewer.slice(1, 4).join("/");
  } else {
    route = readerRoute(url);
    if (!route) return { unsupported: true, url, host };
    if (route.family === "naver") allowed.push("titleId", "no");
    if (host === "comic-walker.com") allowed.push("co");
    language = route.language;
  }
  const explicit = selector(params, languageKeys);
  if (!validParams(params, allowed) || (language && explicit && explicit !== language)) return null;
  return { host, id, prefix, url, route, language: language || explicit };
}

// Only validate an observed address. Never synthesize a series URL from a
// chapter slug. A matching list still needs Y3 verification of its entries.
function matchesList(source, raw) {
  if (typeof raw !== "string" || raw.length > 4096 || !isResumePage(raw)) return false;
  const page = new URL(raw);
  if (page.origin !== source.url.origin || page.username || page.password || page.hash) return false;
  const params = page.searchParams;
  const allowed = selectors.flat();
  if (source.route) {
    if (!fitsSeries(seriesRoute(page), source.route)) return false;
    if (source.route.family === "naver") allowed.push("titleId");
  } else if (source.host === "webtoons.com") {
    if (page.pathname.replace(/\/$/, "") !== "/" + source.prefix + "/list" ||
        params.get("title_no") !== source.id) return false;
    allowed.push("title_no", "sort");
    if (params.has("sort") && !["newest", "oldest"].includes(params.get("sort"))) return false;
  } else {
    const slug = page.pathname.split("/")[2];
    const id = /\.([a-z0-9]+)$/i.exec(slug)?.[1] || /^([a-z0-9]*\d[a-z0-9]*)-/i.exec(slug)?.[1];
    if (id !== source.id) return false;
  }
  allowed.push("page");
  if (!validParams(params, allowed) || (params.has("page") && !numeric.test(params.get("page")))) return false;
  return selectors.every(keys => {
    const value = selector(params, keys);
    return !value || value === (keys === languageKeys ? source.language : selector(source.url.searchParams, keys));
  });
}

export function isDiscoveryList(row, url) {
  const source = identify(row);
  return !!source?.url && !source.unsupported && matchesList(source, url);
}

// Build once per document. WEBTOON follows a link to a separate list.
export function discoveryLinks(row) {
  const source = identify(row);
  if (source?.host !== "webtoons.com") return null;
  return {
    list: url => matchesList(source, url),
    episode(raw) {
      const record = readingRecord({ ...row, readerUrl: raw }, 1);
      if (record?.sourceSeriesKey !== row.sourceSeriesKey) return null;
      const target = identify(record);
      return target?.url.origin === source.url.origin && target.prefix === source.prefix
        ? record.readerUrl : null;
    },
  };
}

// Use readReadingSnapshot({ includeMatches: true, chapterKey }).
// enabledOrigins and eligibleTabs come from worker permission/site checks.
// sourceKey is supplied only after an explicit choice of another Y2 source.
export function planDiscovery({ snapshot, chapterKey, sourceKey, enabledOrigins, eligibleTabs = [], customSites }) {
  const stop = reason => ({ status: "unavailable", reason });
  const reference = snapshot.rows.find(row => row.chapterKey === chapterKey);
  if (!reference) return stop("missing_visit");
  const original = identify(reference);
  if (!original) return stop("ambiguous_identity");
  let reader = reference;
  let anchor = visitEnd(reference);
  if (sourceKey !== undefined && sourceKey !== reference.sourceSeriesKey) {
    const group = buildReadingIdentity(snapshot.rows, snapshot).groupFor(reference.sourceSeriesKey);
    const target = group?.sources.find(item => item.key === sourceKey);
    if (!target || !group.workId) return stop("unlinked_source");
    const ends = [...matchedEnds(snapshot, reference, sourceKey)];
    if (ends.length > 1) return stop("ambiguous_match");
    // A saved endpoint may have come from a scan without a visit. Use only
    // a real visit for fetching. The anchor is a hint until savedPosition
    // rechecks the URL, language and edition against the destination list.
    anchor = ends[0] ?? null;
    reader = snapshot.rows.find(row => row.sourceSeriesKey === sourceKey && row.chapterKey === anchor?.url)
      ?? target.latest;
  }
  const source = reader === reference ? original : identify(reader);
  if (!source) return stop("ambiguous_identity");
  const custom = !isKnownComicHost(source.host) && isKnownComicHost(source.host, customSites);
  if (source.unsupported && !custom) return stop("unsupported_site");
  if (!enabledOrigins?.has(source.url.origin))
    return stop(isKnownComicHost(source.host, customSites) ? "access_disabled" : "unsupported_site");
  // MangaOni has title-based history. Bind a local anchor only to its own
  // saved visit. Cross-site anchors still require a direct saved match.
  if (!anchor && custom && listAdapter(source.host) === "oni" && reader === reference)
    anchor = { key: reader.sourceSeriesKey, url: reader.readerUrl, label: reader.chapterLabel, language: null, edition: null };
  const plan = { chapterKey, sourceKey: reader.sourceSeriesKey, readerUrl: reader.readerUrl, anchor };
  const available = eligibleTabs.filter(tab => Number.isInteger(tab.id) && tab.id >= 0 && !tab.incognito &&
    !tab.discarded && !tab.pendingUrl);
  // Unfamiliar routes can only nominate a mounted custom list. The worker
  // still requires the exact saved URL and matching label in the returned scan.
  const lists = available.filter(tab => (!source.unsupported && matchesList(source, tab.url)) ||
    (custom && (source.unsupported || !isResumePage(tab.url)) && customListCandidate(tab.url) &&
      new URL(tab.url).origin === source.url.origin && readingUrl(tab.url) !== plan.readerUrl));
  const readers = source.route ? available.filter(tab => readingUrl(tab.url) === plan.readerUrl) : [];
  // Prefer a scoped list over the reader. For opaque chapter IDs the exact
  // reader is stronger evidence than any title page on the same origin.
  const tabs = readers.length && (!lists.length || !source.route.scope) ? readers : lists;
  const pages = new Set(tabs.map(tab => tab.url));
  if (pages.size > 1) return { ...plan, status: "choose_tab", reason: "multiple_lists",
    choices: tabs.map(tab => ({ tabId: tab.id, listUrl: tab.url })) };
  if (tabs.length) {
    const tab = tabs.find(item => item.active) ?? tabs[0];
    return { ...plan, status: "scan_tab", tabId: tab.id, listUrl: tab.url,
      ...(tabs === readers ? { readerTab: true } : {}) };
  }
  if (manhuaPlusReader(source.url)) return { ...plan, status: "reader_html" };
  if (source.unsupported && custom && plan.anchor && listAdapter(source.host))
    return { ...plan, status: "assisted", reason: "open_series" };
  if (source.unsupported) return stop("unsupported_site");
  if (source.route) return { ...plan, status: "assisted", reason: "open_reader" };
  // MangaFire's initial HTML did not expose a list link in the Y5.1 probe.
  if (source.host === "mangafire.to") return { ...plan, status: "assisted", reason: "needs_rendered_list" };
  return { ...plan, status: "reader_html" };
}

// A scan describes one list, never an inferred global catalogue. Send indices
// into that same scan so the worker doesn't duplicate long URLs and labels.
export function verifyDiscovery(snapshot, plan, scan, navigation, verifiedEnd = false) {
  const stop = (status, reason) => ({ status, reason });
  const reference = snapshot.rows.find(row => row.chapterKey === plan.chapterKey);
  if (!reference || scan.sourceKey !== plan.sourceKey || scan.origin !== new URL(plan.readerUrl).origin)
    return stop("incomplete", "changed_source");
  if (scan.hasLocks || scan.lockedCount) return stop("locked", "locked_entries");
  if (scan.dynamic) return stop("assisted", "needs_rendered_list");
  if (scan.skipped || scan.truncated) return stop("incomplete", "partial_list");
  const linked = reference.sourceSeriesKey !== scan.sourceKey;
  const confirmed = linked && savedPosition(snapshot, reference, scan);
  if (linked && !confirmed) return stop("confirm_position", "missing_confirmation");
  const key = linked ? confirmed.url : reference.chapterKey;
  const anchor = scan.entries.find(item => item.url === key);
  if (!anchor) return stop("incomplete", "missing_anchor");
  const parsed = parseResumeLabel(anchor.label);
  if (!parsed.kind || parsed.special) return stop("incomplete", "uncertain_anchor");
  if (scan.generic) {
    const saved = parseResumeLabel((linked ? confirmed.label : reference.chapterLabel)
      .replace(/(\d)-(\d)/, "$1.$2"));
    if (saved.kind !== parsed.kind || saved.special || saved.number !== parsed.number ||
        saved.season !== parsed.season || saved.volume !== parsed.volume || saved.part !== parsed.part)
      return stop("incomplete", "uncertain_anchor");
  }
  const duplicate = scan.entries.some(item => {
    if (item.url === key) return false;
    const other = parseResumeLabel(item.label);
    return !other.special && other.kind === parsed.kind && other.number === parsed.number &&
      other.season === parsed.season && other.volume === parsed.volume && other.part === parsed.part;
  });
  if (duplicate) return stop("choose_edition", "multiple_positions");
  const proof = navigation?.from === plan.readerUrl && plan.readerUrl === key &&
    (scan.complete || scan.paginated) ? navigation : null;
  if (proof?.lastAfter && !proof.to && scan.paginated && !scan.complete && scan.order === "descending" &&
      scan.entries[0] === anchor && scan.entries[1]?.url === proof.lastAfter) {
    const previous = resolveResume({ ...scan, reference, confirmedUrl: proof.lastAfter },
      { from: proof.lastAfter, to: key });
    if (previous.next?.url === key) return { status: "no_next_visible", reason: "verified_latest", same: 0 };
  }
  const result = resolveResume({ ...scan, reference, confirmedUrl: key,
    generic: scan.generic && !verifiedEnd }, proof);
  const decision = { status: result.status, reason: result.reason, same: scan.entries.indexOf(anchor) };
  if (result.next) decision.next = scan.entries.findIndex(item => item.url === result.next.url);
  return decision;
}
