import { syncNotices } from "./yomichi-notices.js";
import { verifyDiscovery } from "../shared/yomichi-discovery.js";
import { PREFERENCE_KEY } from "../shared/consts.js";
import { hasSiteAccess, resolveSiteFeatures } from "../shared/site-features.js";
import { notifyHistoryChanged, result, withHistory } from "../shared/yomichi-store.js";
import { loadWatch } from "./yomichi-watch-context.js";
import { finishWatch } from "../shared/yomichi-watch-db.js";
import { cooldownUntil, DiscoveryError, manualReading, sharedHtml } from "./yomichi-discovery-html.js";

const alarm = "yomichi.watch";
const marker = "yomichi.queue";
const minute = 60000;
const settingsKeys = [PREFERENCE_KEY.CUSTOM_SITES, PREFERENCE_KEY.SITE_FEATURES];
let running = false, scheduling = Promise.resolve();

function due(range, limit) {
  return withHistory(["watches"], "readonly", db =>
    result(db.watches.index("due").getAll(range, limit)));
}

function schedule() {
  scheduling = scheduling.then(async () => {
    const [first] = await due(null, 1);
    if (!first) return chrome.alarms.clear(alarm);
    const when = Math.max(Date.now() + minute, first.nextCheckAt);
    const current = await chrome.alarms.get(alarm);
    if (!current || current.scheduledTime > when || current.scheduledTime < first.nextCheckAt || current.scheduledTime <= Date.now())
      await chrome.alarms.create(alarm, { when });
  }).catch(() => chrome.alarms.create(alarm, { delayInMinutes: 5 }));
  return scheduling;
}

async function update(ticket, changes) {
  await withHistory(["watches"], "readwrite", async ({ watches }) => {
    const old = await result(watches.get(ticket.sourceKey));
    if (old?.revision !== ticket.revision) return;
    watches.put({ ...old, ...changes, revision: changes.paused ? crypto.randomUUID() : old.revision });
  });
  if (changes.paused) notifyHistoryChanged("progress");
}

async function monitor(ticket) {
  if (!ticket.automatic || ticket.paused || ticket.conflict)
    return update(ticket, { nextCheckAt: null });
  const { sourceKey } = ticket;
  const { watch, row, item, snapshot } = await loadWatch(ticket);
  const { host, origin } = new URL(row.readerUrl);
  const spacing = "yomichi.spacing." + sourceKey.split("|")[0];
  const until = Math.max((await chrome.storage.local.get(spacing))[spacing] || 0, cooldownUntil(origin));
  if (until > Date.now() || manualReading()) return update(ticket, { nextCheckAt: Math.max(until, Date.now() + minute) });
  const signal = AbortSignal.timeout(8000);
  async function check() {
    signal.throwIfAborted();
    const [settings, grant, current] = await Promise.all([
      chrome.storage.local.get(settingsKeys), hasSiteAccess(host),
      withHistory(["watches"], "readonly", db => result(db.watches.get(sourceKey))),
    ]);
    if (current?.revision !== ticket.revision || current.paused || !current.automatic)
      throw new DiscoveryError("stale");
    if (!resolveSiteFeatures(host, settings, grant).yomichi) throw new DiscoveryError("access_disabled");
  }
  await check();
  let reply;
  if (navigator.onLine === false) reply = { reason: "offline" };
  else {
    await chrome.storage.local.set({ [spacing]: Date.now() + minute });
    try {
      reply = await sharedHtml(row, watch.plan.anchor, signal, check, true, watch.capability.list,
        watch.capability.mode === "list" && ticket.feed && { ...ticket.feed, tip: ticket.baseline?.tip?.url });
    } catch (error) {
      const reason = signal.aborted ? "timeout" : error instanceof DiscoveryError ? error.message : "network_error";
      reply = { reason, retryAt: cooldownUntil(origin) };
      if (reply.retryAt > Date.now()) await chrome.storage.local.set({ [spacing]: Math.max(Date.now() + minute, reply.retryAt) });
    }
  }
  const fresh = await loadWatch(ticket);
  if (fresh.watch.scope !== watch.scope) throw new DiscoveryError("stale");
  const output = { ...watch.plan, ...reply, workId: item.group.workId };
  if (watch.capability.list) output.listUrl = watch.capability.list.url;
  if (reply.scan) output.decision = verifyDiscovery(snapshot, watch.plan, reply.scan, reply.navigation, !!watch.capability.list);
  await finishWatch(item.group, { ...ticket, scope: watch.scope, chapterKey: watch.plan.chapterKey }, output, fresh.access, true);
}

export async function drain() {
  if (running) return;
  running = true;
  try {
    // A domain already processed this turn cannot be eligible again within a minute.
    const domains = new Set();
    for (const ticket of await due(IDBKeyRange.upperBound(Date.now()), 3)) {
      if (manualReading()) break;
      const domain = ticket.sourceKey.split("|")[0];
      if (domains.has(domain)) continue;
      domains.add(domain);
      try { await monitor(ticket); }
      catch (error) {
        if (error instanceof DiscoveryError && error.message === "access_disabled")
          await update(ticket, { paused: true, failure: error.message, baseline: null, nextCheckAt: null });
        else await update(ticket, { nextCheckAt: Date.now() + 10 * minute });
      }
    }
  } finally {
    running = false;
    await Promise.all([syncNotices(), schedule()]);
  }
}

export async function restore() {
  if ((await chrome.storage.local.get(marker))[marker]) { await schedule(); await syncNotices(); }
}
chrome.alarms.onAlarm.addListener(event => {
  if (event.name === alarm) void drain();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (!running && area === "local" && changes[marker]) {
    void schedule();
    void syncNotices();
  }
});
chrome.runtime.onInstalled.addListener(restore);
chrome.runtime.onStartup.addListener(restore);
