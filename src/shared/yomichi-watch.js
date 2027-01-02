import { listAdapter } from "./yomichi-capabilities.js";
import { verifiedList } from "./yomichi-scheduled.js";
import { chooseContinuation, RESULT_AGE } from "./yomichi-continue.js";
import { planDiscovery, verifyDiscovery } from "./yomichi-discovery.js";
import { listOrder, MAX_ROWS } from "./yomichi-list.js";
import { isKnownComicHost } from "./sites.js";
import { readerVariant, scanEnd, visitEnd } from "./yomichi-matches.js";
import { adjacent, parseResumeLabel } from "./yomichi-resume.js";
import { manhuaPlusReader } from "./yomichi-routes.js";

// Only plans issued by planDiscovery can nominate an HTML adapter.
function watchCapability(plan, record) {
  const saved = record?.seriesList;
  const list = saved && verifiedList(saved.url, plan);
  if (list && saved.version === list.version && saved.sourceKey === plan.sourceKey)
    return { mode: listAdapter(new URL(list.url).host), automatic: true, list };
  let mode = "manual";
  if (plan.status === "reader_html" && plan.anchor?.url === plan.readerUrl) {
    const url = new URL(plan.readerUrl);
    if (/^(www\.)?webtoons\.com$/.test(url.hostname)) mode = "list";
    else if (manhuaPlusReader(url)) mode = "next";
  }
  return { mode, automatic: mode !== "manual" };
}

export function resolveWatch({ members, workId, snapshot, enabled, now, sourceKey, ...options }) {
  const pick = chooseContinuation(members, workId, snapshot.matches, enabled, now);
  const stop = reason => ({ status: "needs-selection", reason });
  if (!pick.row || pick.action === "choose") return stop(pick.reason);
  const key = sourceKey ?? pick.row.sourceSeriesKey;
  if (!enabled.has(key)) return stop("access_disabled");
  const plan = planDiscovery({ ...options, snapshot, chapterKey: pick.row.chapterKey, sourceKey: key });
  // A custom reader can require a mounted list before Y6 can build a plan.
  const reader = new URL(pick.row.readerUrl);
  if (key === pick.row.sourceSeriesKey && reader.protocol === "https:" &&
      options.enabledOrigins?.has(reader.origin) && (!isKnownComicHost(reader.hostname) || reader.hostname === "weebcentral.com") &&
      isKnownComicHost(reader.hostname, options.customSites) &&
      (plan.reason === "unsupported_site" || (plan.status !== "unavailable" && !plan.anchor))) {
    const anchor = visitEnd(pick.row) ?? { key, url: pick.row.chapterKey, label: pick.row.chapterLabel,
      ...readerVariant(pick.row.chapterKey) };
    Object.assign(plan, { status: "assisted", sourceKey: key, chapterKey: pick.row.chapterKey,
      readerUrl: pick.row.readerUrl, anchor });
  }
  if (!plan.anchor) return stop(plan.reason || "missing_match");
  const { language, edition, url } = plan.anchor;
  const scope = JSON.stringify([workId, key, language, edition, plan.chapterKey, url]);
  return { status: "ready", scope, plan, capability: watchCapability(plan, members.find(m => m.row.sourceSeriesKey === key)?.watch) };
}

const position = p => JSON.stringify([p.kind, p.season, p.volume, p.part, p.number]);

// Only audited series lists can establish an end. A partial list can
// still prove a neighbor. Opaque IDs must remain bound to the exact URL.
function releaseAdapter(watch, scan) {
  const host = new URL(scan.origin).hostname;
  if (watch.capability.mode === "list" && !scan.generic)
    return item => new URL(item.url).searchParams.get("episode_no");
  if (host === "weebcentral.com" || listAdapter(host) ||
      (host === "mangafire.to" && watch.plan.anchor.language && watch.plan.anchor.edition))
    return item => item.url;
  return null;
}
export function watchEvidence(snapshot, watch, reply, checkedAt) {
  const { scope, plan, capability } = watch;
  const { scan, navigation } = reply;
  const fail = (reason, blocked = false) => ({ scope, checkedAt, reason, blocked });
  if (["locked", "blocked", "access_disabled"].includes(reply.status) ||
      ["access_required", "access_disabled", "locked_navigation", "locked_entries"].includes(reply.reason))
    return fail(reply.reason || reply.status, true);
  if (reply.status && reply.status !== "scanned") return fail(reply.reason || reply.status);
  if (!Array.isArray(scan?.entries) || !scan.entries.length || scan.entries.length > MAX_ROWS)
    return fail(reply.reason || "missing_list");
  const verifiedEnd = !!verifiedList(reply.listUrl, plan);
  const adapterName = listAdapter(new URL(plan.anchor.url).host);
  if ((adapterName === "katana" || adapterName === "oni") && !verifiedEnd) return fail("changed_list");
  const d = verifyDiscovery(snapshot, plan, scan, navigation, verifiedEnd);
  if (!["ready", "no_next_visible"].includes(d.status)) return fail(d.reason, d.status === "locked");
  const next = scan.entries[d.next] ?? null;
  const anchor = scan.entries[d.same];
  if (anchor?.url !== plan.anchor.url) return fail("changed_anchor");
  if (scan.entries.some(item => item.locked) ||
      new Set(scan.entries.map(item => item.url)).size !== scan.entries.length) return fail("ambiguous_entries");
  const adapter = releaseAdapter(watch, scan);
  const list = !!adapter && capability.mode !== "next";
  const complete = list && scan.complete === true;
  const latest = list && d.reason === "verified_latest";
  if (!complete && !latest && !next) return fail("unknown_end");
  const rows = complete ? [...scan.entries] : [anchor, ...(next ? [next] : [])];
  if (complete && rows.length > 1) {
    if (listOrder(rows) !== scan.order || scan.order === "unknown") return fail("uncertain_order");
    if (scan.order === "descending") rows.reverse();
    rows.splice(0, rows.indexOf(anchor));
  }
  const chain = [];
  let prior;
  for (const item of rows) {
    // Title-only keys are local to a generic tab. Y6 requires the exact
    // stored anchor and verifies the navigation before we accept a neighbor.
    const local = scan.generic && plan.sourceKey.includes("|title|") &&
      plan.chapterKey === plan.anchor.url && new URL(item.url).origin === scan.origin;
    const end = local ? { language: item.language || null, edition: item.edition || null } : scanEnd(scan, item);
    const p = parseResumeLabel(item.label);
    if (!end || end.language !== plan.anchor.language || end.edition !== plan.anchor.edition ||
        item.locked || !p.kind || p.special || (prior && !adjacent(prior, p))) return fail("uncertain_sequence");
    const id = list ? adapter(item) : position(p);
    if (!id || (list && capability.mode === "list" && (!/^\d+$/.test(id) || (prior && BigInt(id) <= BigInt(chain.at(-1).id)))))
      return fail("uncertain_id");
    chain.push({ id, position: position(p), label: item.label, url: item.url });
    prior = p;
  }
  if ((rows[1] ?? null) !== next) return fail("conflicting_next");
  return { scope, checkedAt, next, chain, tip: complete || latest ? chain.at(-1) : null };
}

export function evaluateWatch({ watch, previous, evidence, now }) {
  const { scope, capability } = watch;
  const old = previous?.scope === scope ? previous : null;
  const stop = (reason, blocked = false) => ({
    availability: blocked ? "blocked" : "incomplete", change: "unchanged", reason,
    notifyEligible: false, nextBaseline: blocked && old ? { ...old, recovering: true,
      checkedAt: evidence.checkedAt } : old, checkPolicy: blocked ? "pause" : "manual",
  });
  const { checkedAt, next, chain, tip } = evidence;
  if (scope !== evidence.scope || !Number.isSafeInteger(now) || !Number.isSafeInteger(checkedAt) ||
      checkedAt <= 0 || checkedAt > now || now - checkedAt >= RESULT_AGE ||
      checkedAt <= (old?.checkedAt ?? 0)) return stop("stale");
  if (!chain?.length) return stop(evidence.reason, evidence.blocked);
  const baseline = !old || old.recovering || (!old.tip && !!tip);
  let change = baseline ? "baseline" : "unchanged";
  if (!baseline && old.tip && tip) {
    const i = chain.findIndex(item => item.id === old.tip.id && item.position === old.tip.position);
    if (i < 0) return stop("disconnected_tip");
    if (i < chain.length - 1) change = "new-release";
  }
  const notifyEligible = change === "new-release";
  return {
    availability: next ? "available" : "up-to-date", next, latestVerified: tip, change, notifyEligible,
    reason: tip ? "verified_end" : "verified_neighbor",
    changeId: notifyEligible ? JSON.stringify([watch.plan.sourceKey, watch.plan.anchor.language,
      watch.plan.anchor.edition, tip.id]) : null,
    nextBaseline: { scope, checkedAt, tip: tip ?? (baseline ? null : old.tip) },
    checkPolicy: capability.mode === "next" && next ? "until-anchor-changes" :
      capability.automatic ? "scheduled" : "manual",
  };
}
