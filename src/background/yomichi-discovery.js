import { listAdapter } from "../shared/yomichi-capabilities.js";
import { verifiedList } from "../shared/yomichi-scheduled.js";
import { continuationToken, rememberResult } from "../shared/yomichi-continue-db.js";
import { resultFor } from "../shared/yomichi-continue.js";
import { PREFERENCE_KEY } from "../shared/consts.js";
import { customListCandidate, hasSiteAccess, isResumePage, resolveSiteFeatures } from "../shared/site-features.js";
import { isDiscoveryList, planDiscovery, verifyDiscovery } from "../shared/yomichi-discovery.js";
import { readingUrl } from "../shared/yomichi-history.js";
import { MAX_BYTES, MAX_ROWS } from "../shared/yomichi-list.js";
import { matchedEnds } from "../shared/yomichi-matches.js";
import { wakeWatchQueue, invalidateLinks, result, withHistory } from "../shared/yomichi-store.js";
import { sharedHtml, DiscoveryError } from "./yomichi-discovery-html.js";
import { requestResumeScan } from "./yomichi-resume.js";

const settingsKeys = [PREFERENCE_KEY.CUSTOM_SITES, PREFERENCE_KEY.SITE_FEATURES];
const unavailable = reason => ({ status: "unavailable", reason });

// Only entries with a cached result are indexed. Revocation must survive
// later re-grants, without scanning the library or changing reading times.
export async function dropDiscoveryHints(hosts) {
  if (!hosts.length) return;
  await withHistory(["continuations", "watches"], "readwrite", async ({ continuations, watches }) => {
    const rows = await result(continuations.index("destination").getAll());
    const removed = key => hosts.some(host => {
      const domain = key.split("|")[0];
      return host === "*" || domain === host || domain.endsWith("." + host);
    });
    const keys = rows.filter(row => removed(row.sourceSeriesKey) || removed(row.hint.sourceKey));
    await invalidateLinks(continuations, keys.map(row => row.sourceSeriesKey), false);
    for (const watch of await result(watches.getAll())) {
      if (!watch.automatic || (!removed(watch.sourceKey) && !removed(watch.anchorKey))) continue;
      wakeWatchQueue(watches);
      watches.put({ ...watch, paused: true, revision: crypto.randomUUID(), nextCheckAt: null,
        baseline: null, failure: "access_disabled" });
    }
  });
}

// Read the selected visit and only its confirmed work, even in a large collection.
function snapshotFor({ chapterKey, sourceKey }, capture) {
  return withHistory(["chapters", "works", "summaries", "matches", "positions", "continuations"], "readonly", async stores => {
    const row = await result(stores.chapters.get(chapterKey));
    if (!row) throw new DiscoveryError("missing_visit");
    if (capture) capture.token = await continuationToken(stores, row);
    const snapshot = { rows: [row], works: [], matches: [] };
    if (!sourceKey || sourceKey === row.sourceSeriesKey) return snapshot;
    const work = await result(stores.works.index("members").get(row.sourceSeriesKey));
    if (!work?.members.includes(sourceKey)) throw new DiscoveryError("unlinked_source");
    const [matches, heads] = await Promise.all([
      result(stores.matches.index("urls").getAll(chapterKey)),
      Promise.all(work.members.filter(key => key !== row.sourceSeriesKey)
        .map(key => result(stores.summaries.get(key)))),
    ]);
    if (heads.some(head => !head)) throw new DiscoveryError("unlinked_source");
    const linked = { rows: [row, ...heads.map(head => head.latest)], works: [work], matches };
    const [anchor] = matchedEnds(linked, row, sourceKey);
    if (anchor && !linked.rows.some(visit => visit.chapterKey === anchor.url)) {
      const exact = await result(stores.chapters.get(anchor.url));
      if (exact?.sourceSeriesKey === sourceKey) linked.rows.push(exact);
    }
    return linked;
  });
}

async function checkHistory(sender) {
  const tab = await chrome.tabs.get(sender.tab.id);
  if (tab.url !== chrome.runtime.getURL("src/reader/reader.html#history") || tab.incognito ||
      tab.pendingUrl || tab.discarded) throw new DiscoveryError("stale");
}

async function run(input, sender, manager, signal) {
  const capture = {};
  const [snapshot, tabs] = await Promise.all([snapshotFor(input, capture), chrome.tabs.query({}), checkHistory(sender)]);
  const { chapterKey, sourceKey, version } = input;
  const origins = new Set(snapshot.rows.map(row => new URL(row.readerUrl).origin));
  const settings = await chrome.storage.local.get(settingsKeys);
  const enabledOrigins = new Set();
  for (const origin of origins) {
    const host = new URL(origin).host;
    if (resolveSiteFeatures(host, settings, await hasSiteAccess(host)).yomichi) enabledOrigins.add(origin);
  }
  const readers = new Set(snapshot.rows.map(row => row.readerUrl));
  const eligibleTabs = (await Promise.all(tabs.filter(tab =>
    (input.tabId === undefined || tab.id === input.tabId) && URL.canParse(tab.url) &&
    enabledOrigins.has(new URL(tab.url).origin) &&
    (isResumePage(tab.url) || readers.has(readingUrl(tab.url)) || customListCandidate(tab.url)))
    .map(async tab => await manager.isWorkerTab(tab.id) ? null : tab))).filter(Boolean);
  const plan = planDiscovery({ snapshot, chapterKey, sourceKey, eligibleTabs, enabledOrigins,
    customSites: settings[PREFERENCE_KEY.CUSTOM_SITES] });
  if (plan.status === "unavailable") return plan;
  // A chosen or newly opened tab must never fall through to a network read.
  if (input.tabId !== undefined && plan.tabId !== input.tabId) return unavailable("stale_tab");
  const reader = snapshot.rows.find(row => row.chapterKey === plan.readerUrl);
  const { origin, host } = new URL(plan.readerUrl);
  const fingerprint = JSON.stringify(snapshot);
  // A manual refresh can reuse an existing grant when the list tab is closed.
  const readTicket = () => withHistory(["watches"], "readonly", db => result(db.watches.get(sourceKey)));
  const ticket = sourceKey && listAdapter(host) && plan.status === "assisted"
    ? await readTicket() : null;
  const list = ticket?.automatic && !ticket.paused && !ticket.conflict &&
    ticket.chapterKey === chapterKey && ticket.seriesList?.sourceKey === sourceKey &&
    ticket.seriesList.version === 1 && verifiedList(ticket.seriesList.url, plan);
  async function check() {
    signal.throwIfAborted();
    const [settings, access, current] = await Promise.all([
      chrome.storage.local.get(settingsKeys), hasSiteAccess(host), snapshotFor(input), checkHistory(sender),
    ]);
    if (!resolveSiteFeatures(host, settings, access).yomichi) throw new DiscoveryError("access_disabled");
    if (list && (await readTicket())?.revision !== ticket.revision) throw new DiscoveryError("stale");
    if (JSON.stringify(current) !== fingerprint) throw new DiscoveryError("stale");
    signal.throwIfAborted();
  }
  let response;
  if (list) {
    response = await sharedHtml(reader, plan.anchor, signal, check, false, list);
    response.listUrl = list.url;
  } else if (plan.status === "reader_html") {
    response = await sharedHtml(reader, plan.anchor, signal, check);
  } else if (plan.status === "scan_tab") {
    await check();
    const scan = await requestResumeScan({ tabId: plan.tabId, url: plan.listUrl, version }, sender, manager);
    if (scan.status === "incomplete" && scan.hasLocks) return { status: "locked", reason: "locked_entries" };
    if (plan.readerTab && scan.status === "incomplete" && isDiscoveryList(reader, scan.seriesUrl)) {
      response = { status: "assisted", reason: "open_series", listUrl: scan.seriesUrl };
    } else {
      if (scan.status !== "scanned") return unavailable(scan.status);
      if (scan.generic) {
        // Opaque reader IDs have title-based history keys. Only bind a scan
        // after seeing the exact stored URL, never from a matching title.
        const key = plan.anchor?.url ?? plan.readerUrl;
        if (!scan.entries.some(entry => entry.url === key)) return unavailable("ambiguous_identity");
        if (plan.sourceKey.includes("|title|")) scan.sourceKey = plan.sourceKey;
      }
      if (scan.sourceKey !== plan.sourceKey || scan.origin !== origin) return unavailable("ambiguous_identity");
      response = { status: "scanned", scan, navigation: plan.readerTab ? scan.navigation : undefined };
      delete scan.navigation;
    }
  }
  if (response?.scan) {
    response.decision = verifyDiscovery(snapshot, plan, response.scan, response.navigation, !!list);
    if (!input.watch) delete response.navigation;
  }
  await check();
  const output = { ...plan, ...response, visitedAt: snapshot.rows[0].lastReadAt,
    workId: snapshot.works[0]?.workId };
  if (output.scan?.entries.length > MAX_ROWS ||
      new TextEncoder().encode(JSON.stringify(output)).length > MAX_BYTES - 32) return unavailable("too_many_links");
  if (!input.watch && (response?.decision || response?.status === "locked")) {
    const hint = resultFor(output, Date.now());
    await rememberResult(snapshot.rows[0], capture.token, hint, signal);
    signal.throwIfAborted();
  }
  return output;
}

// One port per history dialog. Disconnecting it cancels work even when the
// view disappears. Superseded requests never deliver a result to a new view.
export function connectDiscovery(port, manager) {
  const { sender } = port;
  if (sender?.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.documentId ||
      !Number.isInteger(sender.tab?.id) || sender.tab.incognito ||
      sender.url?.split("#")[0] !== chrome.runtime.getURL("src/reader/reader.html")) {
    port.disconnect();
    return;
  }
  let job, lastVersion = -1;
  function finish(active, response) {
    if (job !== active) return;
    job = null;
    clearTimeout(active.timer);
    chrome.storage.onChanged.removeListener(active.changed);
    chrome.permissions.onRemoved.removeListener(active.revoked);
    active.controller.abort();
    if (response) port.postMessage({ ...response, version: active.version });
  }
  const cancel = () => { if (job) finish(job); };
  port.onDisconnect.addListener(cancel);
  port.onMessage.addListener(message => {
    const { version, chapterKey, sourceKey, tabId } = message ?? {};
    const watch = message?.watch === true;
    if (!Number.isSafeInteger(version) || version <= lastVersion) return;
    lastVersion = version;
    if (typeof chapterKey !== "string" || !chapterKey || chapterKey.length > 4096 ||
        (tabId !== undefined && (!Number.isInteger(tabId) || tabId < 0)) ||
        (sourceKey !== undefined && (typeof sourceKey !== "string" || !sourceKey || sourceKey.length > 4096))) {
      cancel();
      port.postMessage({ ...unavailable("invalid_request"), version });
      return;
    }
    if (job && job.chapterKey === chapterKey && job.sourceKey === sourceKey && job.tabId === tabId && job.watch === watch) {
      job.version = version;
      return;
    }
    cancel();
    const active = job = { version, chapterKey, sourceKey, tabId, watch, controller: new AbortController() };
    active.revoked = () => finish(active, unavailable("access_changed"));
    active.changed = (changes, area) => {
      if (area === "local" && settingsKeys.some(key => changes[key])) active.revoked();
    };
    chrome.storage.onChanged.addListener(active.changed);
    chrome.permissions.onRemoved.addListener(active.revoked);
    active.timer = setTimeout(() => finish(active, unavailable("timeout")), 8000);
    run({ version, chapterKey, sourceKey, tabId, watch }, sender, manager, active.controller.signal).then(
      response => finish(active, response),
      error => finish(active, unavailable(error instanceof DiscoveryError ? error.message : "network_error")),
    );
  });
}
