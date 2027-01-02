import { readerVariant } from "../shared/yomichi-matches.js";
import { acceptCover } from "./yomichi-cover.js";
import { listAdapter } from "../shared/yomichi-capabilities.js";
import { loadWatch } from "./yomichi-watch-context.js";
import { verifiedList } from "../shared/yomichi-scheduled.js";
import { controlWatch, canAddWatch, finishWatch } from "../shared/yomichi-watch-db.js";
import { verifyDiscovery } from "../shared/yomichi-discovery.js";
import { MAX_ROWS, MAX_BYTES } from "../shared/yomichi-list.js";
import { customListCandidate, isResumePage, hasSiteAccess, resolveSiteFeatures } from "../shared/site-features.js";
import { PREFERENCE_KEY } from "../shared/consts.js";
import { normalizeHostKey } from "../shared/sites.js";
import { compareReadingVisits, normalizeReadingTitle } from "../shared/yomichi-identity.js";
import { readingRecord, readingUrl } from "../shared/yomichi-history.js";
import { mergeEvidence, mergeVisitedPair } from "../shared/yomichi-auto-merge.js";
import { relatedPairs, splitReadingSource } from "../shared/yomichi-links.js";
import { IDENTITY_STORES, withHistory, result, notifyHistoryChanged } from "../shared/yomichi-store.js";

// Check the indexed title before touching the page's chapter list. A local
// alias can lead to a linked source whose title differs on the other site.
function possibleSource(title, host, url) {
  const name = normalizeReadingTitle(title);
  if (name.length < 2 || name.length > 300) return false;
  const coverPage = url.startsWith("https://");
  const stores = ["summaries", "works", "watches"];
  if (coverPage) stores.push("covers");
  return withHistory(stores, "readonly", async db => {
    const keys = await result(db.summaries.index("title").getAllKeys(name, 16));
    const watches = await Promise.all(keys.filter(k => k.split("|")[0] === host)
      .map(k => result(db.watches.get(k))));
    const tickets = watches.filter(w => w && !w.paused && !w.conflict)
      .map(({ sourceKey, revision }) => ({ sourceKey, revision }));
    const linked = tickets.length || keys.some(key => key.split("|")[0] !== host) ||
      (await Promise.all(keys.map(key => result(db.works.index("members").getKey(key))))).some(Boolean);
    if (coverPage) {
      const own = keys.filter(k => k.split("|")[0] === host);
      // Older Comix reader titles can include a trailing separator. This
      // lookup is for artwork only, never for linking or watch decisions.
      if (!own.length && host === "comix.li") {
        const clean = name.replace(/\s+[·•]$/, "");
        const variants = [clean, clean + " ·", clean + " •"].filter(s => s !== name);
        const aliases = await Promise.all(variants.map(s => result(db.summaries.index("title").getAllKeys(s, 16))));
        own.push(...aliases.flat().filter(k => k.split("|")[0] === host));
      }
      const key = own.length === 1 && own[0];
      if (!own.length || (key && !await result(db.covers.getKey(key)))) {
        const head = key && (await result(db.summaries.get(key))).latest;
        return { cover: head ? { key, stamp: head.lastReadAt } : {}, onlyCover: !linked,
          tickets: tickets.length ? tickets : undefined };
      }
    }
    return tickets.length ? { tickets } : !!linked;
  });
}

// No writes on a series page. Only return the minimum needed by the card.
export async function arrivalHint(title, url, sample, capture) {
  const name = normalizeReadingTitle(title);
  if (name.length < 2 || name.length > 300) return null;
  const host = normalizeHostKey(new URL(url).hostname);
  const current = sample && readingRecord({ ...sample, title }, 1);
  const key = current?.sourceSeriesKey;
  if (sample && (!key || new URL(current.readerUrl).origin !== new URL(url).origin)) return null;
  return withHistory(IDENTITY_STORES, "readonly", async db => {
    const work = key && await result(db.works.index("members").get(key));
    // Bound ambiguous searches, but let a single linked work grow past the
    // initial index window. Read its membership once, not once per member.
    const index = db.summaries.index("title");
    let heads = work ? await Promise.all(work.members.map(k => result(db.summaries.get(k)))) :
      await result(index.getAll(name, 16));
    const first = heads.find(h => h && h.key.split("|")[0] !== host);
    if (!first) return null;
    const group = work || await result(db.works.index("members").get(first.key));
    if (!work && heads.length === 16) {
      if (!group || group.members.length < 15) return null;
      heads = await result(index.getAll(name, group.members.length + 2));
      if (heads.length > group.members.length + 1) return null;
    }
    const members = new Set(group?.members || [first.key]);
    const others = heads.filter(h => h && h.key.split("|")[0] !== host);
    if (others.some(h => !members.has(h.key))) return null;
    const dismissed = key ? await relatedPairs(db.dismissals, key) : [];
    if (dismissed.some(pair => pair.some(k => k !== key && members.has(k)))) return null;
    const sources = work ? heads.filter(h => h && members.has(h.key)) : others;
    const candidates = await Promise.all(sources.map(async h => {
      const state = await result(db.continuations.get(h.key));
      const row = state?.primary && state.primary !== h.latest.chapterKey ?
        await result(db.chapters.get(state.primary)) : h.latest;
      if (!row || row.sourceSeriesKey !== h.key) return null;
      return { row, revision: state?.revision ?? 0, selected: !!group && state?.selectedWork === group.workId };
    }));
    const valid = candidates.filter(Boolean);
    const chosen = valid.find(c => c.selected) || valid.reduce((best, candidate) =>
      !best || compareReadingVisits(candidate.row, best.row) < 0 ? candidate : best, null);
    if (!chosen) return null;
    const { row } = chosen;
    if (capture && key && !work && valid.length === members.size &&
        heads.every(h => h.key === key || members.has(h.key)) && valid.filter(c => c.selected).length <= 1) {
      capture.source = row;
      capture.key = key;
      capture.group = group;
      capture.candidates = valid;
    }
    let anchor;
    const newer = work && heads.reduce((latest, head) =>
      head && head.latest.lastReadAt > latest.lastReadAt ? head.latest : latest, row);
    if (newer && newer !== row) {
      if (capture) capture.opening = row.chapterKey;
      const describe = visit => ({ host: visit.sourceSeriesKey.split("|")[0], label: visit.chapterLabel });
      return { linked: true, choose: true, main: describe(row), recent: describe(newer) };
    }
    if (work && row.sourceSeriesKey === key) {
      // Opaque IDs can identify the exact local visit without a cross-site mapping.
      anchor = { url: row.readerUrl, ...readerVariant(row.readerUrl) };
    } else if (work) {
      const pairs = await result(db.matches.index("urls").getAll(row.chapterKey));
      anchor = pairs.flatMap(p => p.ends).find(e => e.key === key);
    }
    return { host: row.sourceSeriesKey.split("|")[0], label: row.chapterLabel,
      stamp: row.lastReadAt, linked: !!work, anchor };
  });
}

// One trusted recommendation click per tab. A worker restart loses the
// intent and leaves both visits available for manual review.
const pending = new Map();
const undoable = new Map();
function remember(map, tabId, entry, ms) {
  entry.until = Date.now() + ms;
  map.set(tabId, entry);
  setTimeout(() => { if (map.get(tabId) === entry) map.delete(tabId); }, ms);
}

export function clearArrival(tabId, url) {
  if (!pending.has(tabId) && !undoable.has(tabId)) return;
  const target = url && readingUrl(url);
  for (const map of [pending, undoable]) {
    if (map.has(tabId) && map.get(tabId).url !== target) map.delete(tabId);
  }
}

export async function completeArrival(sender, chapter, visit) {
  const tabId = sender.tab.id;
  const intent = pending.get(tabId);
  if (!intent) return null;
  pending.delete(tabId);
  if (intent.url !== chapter.readerUrl || visit.startedAt < intent.at || Date.now() > intent.until) return null;
  const work = await mergeVisitedPair(intent.evidence, chapter, visit.lastReadAt);
  if (!work) return null;
  const { target, previousSelection } = intent.evidence;
  remember(undoable, tabId, { work, added: target.sourceSeriesKey, previousSelection,
    url: intent.url, documentId: sender.documentId }, 30000);
  return { until: undoable.get(tabId).until, id: work.workId, host: work.members[0].split("|")[0], count: work.members.length };
}

export async function handleArrival(payload, sender, manager) {
  const tab = sender.tab;
  if (!tab?.active || tab.incognito || sender.frameId !== 0 || !sender.documentId ||
      sender.documentLifecycle !== "active" || tab.url !== payload?.url ||
      sender.origin !== new URL(tab.url).origin) return null;
  if (!payload.undo && !isResumePage(tab.url) && !customListCandidate(tab.url)) return null;
  if (payload.cancel) {
    if (pending.get(tab.id)?.id === payload.cancel) pending.delete(tab.id);
    return null;
  }
  const host = new URL(tab.url).hostname;
  const [settings, access, worker, win] = await Promise.all([
    chrome.storage.local.get([PREFERENCE_KEY.SITE_FEATURES, PREFERENCE_KEY.CUSTOM_SITES]),
    hasSiteAccess(host), manager.isWorkerTab(tab.id), chrome.windows.get(tab.windowId),
  ]);
  if (worker || !win.focused || !resolveSiteFeatures(host, settings, access).yomichi) return null;
  if (payload.probe) return possibleSource(payload.title, normalizeHostKey(host), tab.url);
  if (payload.cover) return acceptCover(tab.url, payload.cover);
  if (payload.visit) {
    const { scan, revision, visibleCard, offer, consent } = payload.visit;
    if ((!revision && !offer) || scan?.origin !== sender.origin || scan.status !== "scanned" ||
        !Array.isArray(scan.entries) || scan.entries.length > MAX_ROWS ||
        new TextEncoder().encode(JSON.stringify(scan.entries)).length > MAX_BYTES) return false;
    const ticket = await withHistory(["watches"], "readonly", db => result(db.watches.get(scan.sourceKey)));
    if (ticket?.paused || ticket?.conflict || (!offer && ticket?.revision !== revision)) return false;
    if (offer && (!listAdapter(host) || ticket?.automatic)) return false;
    const { watch, snapshot, item, access } = await loadWatch(ticket || { sourceKey: scan.sourceKey }, true);
    const list = verifiedList(tab.url, watch.plan);
    const decision = verifyDiscovery(snapshot, watch.plan, scan, undefined, !!list);
    if (!["ready", "no_next_visible"].includes(decision.status)) return false;
    const current = await chrome.tabs.get(tab.id);
    if (!current.active || current.incognito || current.pendingUrl || current.url !== tab.url ||
        !(await chrome.windows.get(tab.windowId)).focused) return false;
    if (offer) {
      if (!list || scan.entries[decision.same]?.url !== watch.plan.anchor.url) return false;
      const command = ticket ? "automatic" : item.members.some(m => m.watch) ? "add" : "start";
      if ((ticket && !watch.capability.list) || (command === "add" && !canAddWatch(item, watch, access))) return false;
      const token = JSON.stringify([watch.scope, ticket?.revision, command]);
      if (!consent) return { token, command };
      if (consent !== token) return false;
      const started = await controlWatch(item, scan.sourceKey, command, access);
      if (ticket) return true;
      return finishWatch(item.group, started, { ...watch.plan, listUrl: list.url, status: "scanned", scan, decision,
        workId: item.group.workId }, access, false, { visibleCard: true, url: tab.url });
    }
    return finishWatch(item.group, { ...ticket, scope: watch.scope, chapterKey: watch.plan.chapterKey },
      { ...watch.plan, listUrl: list?.url, status: "scanned", scan, decision, workId: item.group.workId },
      access, false, { visibleCard, url: tab.url });
  }
  if (payload.undo) {
    const entry = undoable.get(tab.id);
    if (!entry || entry.work.workId !== payload.undo || entry.documentId !== sender.documentId ||
        entry.url !== readingUrl(tab.url) || Date.now() >= entry.until) return false;
    await splitReadingSource(entry.work, entry.added, { previousSelection: entry.previousSelection });
    undoable.delete(tab.id);
    notifyHistoryChanged("auto-merge");
    return true;
  }
  const capture = payload.follow || payload.history ? {} : null;
  const hint = await arrivalHint(payload.title, tab.url, payload.sample, capture);
  const current = await chrome.tabs.get(tab.id);
  if (!current.active || current.pendingUrl || current.url !== tab.url) return null;
  if (payload.follow) {
    pending.delete(tab.id);
    if (!hint || hint.host !== payload.follow.host || hint.stamp !== payload.follow.stamp ||
        hint.label !== payload.follow.label) return null;
    const { match, next } = payload.follow;
    const evidence = mergeEvidence(capture.source, payload.title, sender.origin, match, next, capture);
    if (evidence && evidence.target.sourceSeriesKey === payload.follow.key && capture.key === payload.follow.key) {
      const id = crypto.randomUUID();
      remember(pending, tab.id, { id, url: next.url, evidence, at: Date.now() }, 60000);
      return { ok: true, id };
    }
    return { ok: true };
  }
  if (payload.history && hint) {
    const url = chrome.runtime.getURL("src/reader/reader.html#history");
    if (capture.opening) {
      // Pass the saved chapter privately to this history tab only.
      const target = await chrome.tabs.create({ url: "about:blank", active: false });
      const key = "yomichi.choose." + target.id;
      await chrome.storage.session.set({ [key]: { chapter: capture.opening, until: Date.now() + 15000 } });
      try {
        await chrome.tabs.update(target.id, { url, active: true });
      } finally {
        setTimeout(() => void chrome.storage.session.remove(key), 15000);
      }
    } else await chrome.tabs.create({ url });
    return null;
  }
  return hint;
}
