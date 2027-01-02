import { verifiedList } from "./yomichi-scheduled.js";
import { compactWatch, result, nextWatchTime, wakeWatchQueue, IDENTITY_STORES, notifyHistoryChanged, withHistory } from "./yomichi-store.js";
import { shelfItem } from "./yomichi-continue-db.js";
import { requireCurrent } from "./yomichi-links.js";
import { evaluateWatch, resolveWatch, watchEvidence } from "./yomichi-watch.js";
import { parseResumeLabel } from "./yomichi-resume.js";
import { resultFor } from "./yomichi-continue.js";

export function watchContext(item, sourceKey, access) {
  const { group, members, matches } = item;
  const rows = members.map(m => m.row);
  const works = group.workId ? [{ workId: group.workId, members: group.sources.map(s => s.key) }] : [];
  const snapshot = { rows, works, matches };
  const watch = resolveWatch({ snapshot, sourceKey, members, workId: group.workId, now: Date.now(), ...access });
  return { watch, snapshot };
}

export const watchRecords = item => item.members.map(m => m.watch).filter(Boolean).map(compactWatch);

function comparable(watch) {
  const { anchor } = watch.plan;
  const p = parseResumeLabel(anchor.label);
  return p.kind && !p.special && JSON.stringify([watch.plan.chapterKey, anchor.language, anchor.edition,
    p.kind, p.season, p.volume, p.part, p.number]);
}

export function canAddWatch(item, watch, access) {
  const existing = watchRecords(item);
  if (!item.group.workId || !existing.length || existing.length >= 3 || watch.status !== "ready") return false;
  const scope = comparable(watch);
  return !!scope && existing.every(r => {
    const other = watchContext(item, r.sourceKey, access).watch;
    return !r.conflict && r.groupId === existing[0].groupId && other.status === "ready" && comparable(other) === scope;
  });
}

// A fresh UUID also protects a stopped and re-created watch against an old reply.
export async function controlWatch(item, sourceKey, action, access) {
  const saved = await withHistory([...IDENTITY_STORES, "positions"], "readwrite", async db => {
    const current = await shelfItem(db, item.group);
    const existing = watchRecords(current);
    requireCurrent(current.members.every((m, i) => m.watch?.revision === item.members[i].watch?.revision));
    const previous = existing.find(record => record.sourceKey === sourceKey);
    wakeWatchQueue(db.watches);
    if (action === "stop") {
      requireCurrent(existing.length > 0);
      for (const record of existing) {
        db.watches.delete(record.sourceKey);
        if (record.groupId) db.watchGroups.delete(record.groupId);
      }
      return;
    }
    const revision = crypto.randomUUID();
    if (action === "remove" || action === "primary") {
      requireCurrent(previous && existing.length > 1 && !previous.conflict);
      if (action === "primary") requireCurrent(!previous.paused && watchContext(current, sourceKey, access).watch.status === "ready");
      const group = await result(db.watchGroups.get(previous.groupId));
      const rest = existing.filter(r => action !== "remove" || r !== previous);
      if (action === "remove") db.watches.delete(sourceKey);
      group.primary = action === "primary" ? sourceKey : (rest.find(r => r.primarySource) || rest[0]).sourceKey;
      group.unseen = rest.some(r => r.unseen) ? 1 : 0;
      db.watchGroups.put(group);
      for (const r of rest) db.watches.put({ ...r, primarySource: r.sourceKey === group.primary, revision: crypto.randomUUID() });
      return;
    }
    if (action === "pause") {
      requireCurrent(previous && !previous.paused);
      db.watches.put({ ...previous, revision, paused: true, nextCheckAt: null });
      return;
    }
    if (action === "automatic" || action === "manual") {
      requireCurrent(previous && !previous.paused && !previous.conflict);
      const automatic = action === "automatic";
      const { watch } = watchContext(current, sourceKey, access);
      requireCurrent(!automatic || watch.capability?.automatic);
      db.watches.put({ ...previous, revision, automatic,
        nextCheckAt: automatic && previous.checkPolicy !== "until-anchor-changes" ? nextWatchTime(Date.now()) : null });
      return;
    }
    requireCurrent(action === "start" || action === "add" || (action === "check" && previous && !previous.paused) ||
      (action === "resume" && previous?.paused));
    const { watch } = watchContext(current, sourceKey, access);
    requireCurrent(watch.status === "ready" && current.members.every((m, i) =>
      m.state.revision === item.members[i].state.revision));
    const { plan, scope } = watch;
    if (action === "add") requireCurrent(!previous && canAddWatch(current, watch, access));
    if (action === "start") for (const r of existing) {
      if (r !== previous) db.watches.delete(r.sourceKey);
      if (r.groupId && r.groupId !== previous?.groupId) db.watchGroups.delete(r.groupId);
    }
    const groupId = previous?.groupId || (action === "add" && existing[0].groupId) || crypto.randomUUID();
    if (!await result(db.watchGroups.get(groupId)))
      db.watchGroups.put({ id: groupId, primary: sourceKey, unseen: 0 });
    const keep = previous?.scope === scope && !previous.conflict;
    const record = { ...(keep || previous?.unseen ? previous : {}), groupId,
      primarySource: action === "start" || (previous?.primarySource ?? (action !== "add")), conflict: false, sourceKey, revision, scope, paused: false,
      anchorKey: current.members.find(m => m.row.chapterKey === plan.chapterKey).row.sourceSeriesKey,
      chapterKey: plan.chapterKey, language: plan.anchor.language, edition: plan.anchor.edition,
      automatic: !!(previous?.automatic && watch.capability.automatic),
      nextCheckAt: previous?.automatic && watch.capability.automatic ? nextWatchTime(Date.now()) : null };
    if (watch.capability.list) record.seriesList = watch.capability.list;
    db.watches.put(record);
    return record;
  });
  notifyHistoryChanged("progress");
  return saved;
}

export async function finishWatch(group, ticket, reply, access, scheduled = false, visit = false) {
  const { sourceKey, revision, scope } = ticket;
  const committed = await withHistory([...IDENTITY_STORES, "positions"], "readwrite", async db => {
    const item = await shelfItem(db, group);
    const existing = watchRecords(item);
    const old = existing.find(record => record.sourceKey === sourceKey);
    if (!old || old.paused || old.revision !== revision) return false;
    const { watch, snapshot } = watchContext(item, sourceKey, access);
    if (watch.status !== "ready" || watch.scope !== scope) return false;
    const now = Date.now();
    const evidence = watchEvidence(snapshot, watch, reply, now);
    const decision = evaluateWatch({ watch, previous: old.baseline, evidence, now });
    if (visit && !decision.next && !decision.latestVerified) return false;
    const next = { ...old, scope, chapterKey: watch.plan.chapterKey,
      anchorKey: item.members.find(m => m.row.chapterKey === watch.plan.chapterKey).row.sourceSeriesKey,
      language: watch.plan.anchor.language, edition: watch.plan.anchor.edition,
      revision: crypto.randomUUID(), checkPolicy: decision.checkPolicy,
      baseline: decision.nextBaseline, availability: decision.availability };
    if (decision.availability === "available" || decision.availability === "up-to-date") {
      // Bind only a verified, mounted series list. No implicit scheduling.
      const list = !scheduled && verifiedList(visit?.url || reply.listUrl, watch.plan);
      if (list) next.seriesList = list;
      if (reply.feedUrl && watch.capability.mode === "list")
        next.feed = { url: reply.feedUrl, listUrl: reply.listUrl, checkedAt: now };
      next.lastSuccess = now;
      next.failure = null;
      next.nextToRead = decision.next || null;
      // Retain the exact edge for secondary sources without changing the
      // selected reading site. A later click still revalidates discovery.
      next.verifiedAnchor = decision.next && item.group.workId ? watch.plan.anchor.url : null;
      const tip = decision.latestVerified;
      if (tip) next.latestVerified = tip;
      const ledger = old.groupId && await result(db.watchGroups.get(old.groupId));
      const others = existing.filter(r => r.sourceKey !== sourceKey);
      const equivalent = others.every(r => {
        const peer = watchContext(item, r.sourceKey, access).watch;
        return r.paused || peer.reason === "access_disabled" ||
          (peer.status === "ready" && comparable(peer) === comparable(watch));
      });
      const release = tip && JSON.stringify([next.language, next.edition, tip.position]);
      // When a second source lags, require it to pass the shared high-water mark.
      const advanced = !ledger?.position || evidence.chain?.some(p => p.position === ledger.position) ||
        (old.baseline?.tip && ledger.anchor !== watch.plan.chapterKey);
      if (ledger && tip && equivalent && advanced && decision.change === "baseline" && !ledger.unseen) {
        db.watchGroups.put({ ...ledger, release, anchor: watch.plan.chapterKey, position: tip.position });
      }
      if (decision.notifyEligible && decision.changeId !== old.changeId && equivalent &&
          advanced && ledger?.release !== release) {
        if (ledger) db.watchGroups.put({ ...ledger, release, anchor: watch.plan.chapterKey, position: tip.position, unseen: 1, changeId: decision.changeId });
        for (const peer of others) if (peer.unseen)
          db.watches.put({ ...peer, unseen: 0, pendingNotice: false });
        next.changeId = decision.changeId;
        next.unseen = 1;
        next.destination = tip.url;
        next.releaseLabel = tip.label;
        next.pendingNotice = !visit?.visibleCard;
        if (!scheduled) wakeWatchQueue(db.watches);
      }
      // Keep the Y7 launch hint independent from the durable comparison.
      const hint = resultFor(reply, now);
      if (old.primarySource !== false && hint && hint.from === ticket.chapterKey && hint.sourceKey === sourceKey) {
        const { state } = item.members.find(m => m.row.chapterKey === ticket.chapterKey);
        db.continuations.put({ ...state, hint, revision: state.revision + 1 });
      }
    } else {
      next.failure = decision.reason;
      if (reply.forgetFeed) delete next.feed;
    }
    if (old.automatic) {
      if (!scheduled) wakeWatchQueue(db.watches);
      next.nextCheckAt = null;
      if (!next.failure) {
        next.failures = 0;
        if (decision.checkPolicy === "scheduled") next.nextCheckAt = nextWatchTime(now);
      } else if (["timeout", "network_error", "http_error", "rate_limited", "offline", "feed_mismatch"].includes(next.failure)) {
        next.failures = Math.min(7, (old.failures || 0) + 1);
        next.nextCheckAt = Math.max(reply.retryAt || 0, now + 600000 * 2 ** (next.failures - 1));
      } else {
        // A changed list revokes background checks but keeps on-visit monitoring.
        if (watch.capability.list) {
          next.automatic = false;
          delete next.seriesList;
        } else next.paused = true;
        if (next.baseline) next.baseline = { ...next.baseline, recovering: true };
      }
    }
    db.watches.put(next);
    return true;
  });
  if (committed) notifyHistoryChanged("progress");
  return committed;
}

export async function markSeen(record) {
  await withHistory(["watches"], "readwrite", async ({ watches, watchGroups }) => {
    const current = await result(watches.get(record.sourceKey));
    if (!current?.unseen || current.changeId !== record.changeId) return;
    wakeWatchQueue(watches);
    const ledger = current.groupId && await result(watchGroups.get(current.groupId));
    if (ledger) watchGroups.put({ ...ledger, unseen: 0 });
    watches.put({ ...compactWatch(current), unseen: 0, pendingNotice: false });
  });
  notifyHistoryChanged("progress");
}
