// L5D.1 diagnostics run after a decision. Never retain a target, OCR input,
// provider data or a cache key in the report. One job belongs to one LLM call.
const reasons = {
  index: "Index changed",
  element: "Element replaced",
  both: "Index and element changed",
  different: "Different source selected",
  source: "Live source changed",
  size: "Dimensions changed",
  ambiguous: "Ambiguous target",
  missing: "Target absent from latest scan",
  noKey: "Missing cache key",
  key: "Cache key changed",
  noInput: "Image input unavailable",
  bytes: "Encoded input changed",
  detached: "Target detached",
  loading: "Image no longer ready",
  cached: "Foreground cache hit",
  idle: "Reader idle",
  superseded: "Next translation started",
  translation: "Translation rejected",
  stale: "Current page stale",
  cancelled: "Reader cancelled",
  inactive: "Reader inactive or closed",
  other: "Other mismatch",
};

// This is called only after the reader has rejected a job.
// Shared changes (e.g. a different image also changes its key) are flags,
// while the first applicable reason gets the entire discarded duration.
export function explainLlmMismatch(job, selection, key, dataUrl) {
  const { identity: old, record } = job;
  const target = selection?.target;
  const el = target?.el;
  const comparable = old && el && target.kind === "img";
  const index = comparable && old.index !== selection.index;
  const element = comparable && old.el !== el;
  const different = comparable && target.url !== old.url;
  const source = comparable && (el.currentSrc || el.src) !== old.url;
  const size = comparable && (el.naturalWidth !== old.naturalWidth || el.naturalHeight !== old.naturalHeight);
  const changedKey = key && job.key !== key;
  const changedBytes = dataUrl && job.dataUrl !== dataUrl;
  if (index) record("indexChanged");
  if (element) record("elementChanged");
  if (different || source) record("sourceChanged");
  if (size) record("dimensionsChanged");
  if (changedKey) record("keyChanged");
  if (changedBytes) record("inputChanged");
  if (selection?.ambiguous) return "ambiguous";
  if (different) return "different";
  if (source) return "source";
  if (comparable && !el.isConnected) return "detached";
  if (comparable && !el.complete) return "loading";
  if (size) return "size";
  if (selection?.missing) return "missing";
  if (!key) return "noKey";
  if (changedKey) return "key";
  if (!dataUrl) return "noInput";
  if (changedBytes) return "bytes";
  if (index || element) return index && element ? "both" : index ? "index" : "element";
  return "other";
}

export function recordLlmDrop(job, reason) {
  job.record("drop_" + (Object.hasOwn(reasons, reason) ? reason : "other"));
  job.record(job.end == null ? "dropRunning" : "dropReady");
}

// Use durations from each clock domain, as in describeNetwork. Discarded
// results never reach page.network(), so sample them at worker completion.
function bridge(roundTrip, trace, deep) {
  if (!Number.isFinite(roundTrip) || !Number.isFinite(trace?.background) ||
      !(trace.rpc > 0) || !deep?.ocrPages || !Number.isFinite(deep.ocrWork)) return;
  return {
    content: Math.max(0, roundTrip - trace.background),
    offscreen: Math.max(0, trace.rpc - deep.ocrWork - (deep.queue || 0)),
  };
}

export function recordLlmOcrTiming(job, result) {
  const sample = bridge(job.end - job.start, result?.trace, result?.ocr?.deep);
  if (!sample) return;
  job.record("specContent", sample.content);
  job.record("specOffscreen", sample.offscreen);
}

const sum = (rows, key) => rows.reduce((n, r) => n + (r[key] || 0), 0);

function describeRebinding(rows, seconds) {
  const jobs = rows.map(r => r.pipelineStats).filter(Boolean);
  const n = key => sum(jobs, key);
  return ["", "LLM OCR index rebinding",
    "Index changes / successful rebinds / rejected  " +
      [n("rebindAttempts"), n("rebound"), n("rebindRejected")].join(" / "),
    "Rebound OCR used / ready / still running at take  " +
      [n("reboundUsed"), n("reboundReady"), n("reboundLate")].join(" / "),
    "Index first changed after take  " + n("shiftAfterTake"),
    "Recovered overlap with LLM  " + seconds(n("recoveredOverlap")),
    "Recovered overlap is included in overlap on used pages."];
}

function describeDiscards(rows, seconds) {
  const dropped = rows.filter(r => r.pipelineStats?.discarded);
  const jobs = dropped.map(r => r.pipelineStats);
  const n = key => sum(jobs, key);
  const lines = ["", "LLM OCR discards · source attempt, count / OCR work / overlap with LLM",
    "Ready / still running at discard / rejected after take  " +
      [n("dropReady"), n("dropRunning"), n("dropAfterTake")].join(" / ")];
  if (!jobs.length) return lines;
  for (const [reason, label] of Object.entries(reasons)) {
    const group = jobs.filter(j => j["drop_" + reason]);
    if (group.length) lines.push("  " + label + "  " +
      [group.length, seconds(sum(group, "discardedMs")), seconds(sum(group, "overlap"))].join(" / "));
  }
  const candidates = jobs.filter(j => j.drop_index || j.drop_element || j.drop_both);
  lines.push("Changed index / element / source / size / key / bytes · flags can overlap  " +
      ["indexChanged", "elementChanged", "sourceChanged", "dimensionsChanged", "keyChanged", "inputChanged"].map(n).join(" / "),
    "Same input, index or element only · candidates / work  " + candidates.length + " / " + seconds(sum(candidates, "discardedMs")),
    "Still draining  " + jobs.filter(j => j.discardedMs == null).length);
  for (const r of dropped.sort((a, b) => (b.pipelineStats.discardedMs || 0) - (a.pipelineStats.discardedMs || 0)).slice(0, 5)) {
    const j = r.pipelineStats;
    const reason = Object.keys(reasons).find(k => j["drop_" + k]);
    lines.push("#" + r.id + " · " + (reasons[reason] || reasons.other) + " · " +
      (j.discardedMs == null ? "pending" : seconds(j.discardedMs)));
  }
  return lines;
}

function describeBridge(rows, seconds) {
  const foreground = [], used = [], dropped = [], afterDiscard = [];
  for (const r of rows) {
    const p = r.pipelineStats;
    if (p?.discarded && p.specOffscreen != null) {
      dropped.push({ content: p.specContent, offscreen: p.specOffscreen });
    }
    const sample = bridge(r.aheadRoundTrip ?? r.ocr, r.network, r.deep);
    if (!sample) continue;
    if (r.aheadRoundTrip != null) used.push(sample);
    else {
      foreground.push(sample);
      if (p?.afterDiscard) afterDiscard.push(sample);
    }
  }
  const lines = ["", "LLM OCR bridge estimates · timed passes / content ↔ background / background ↔ offscreen / longest offscreen gap"];
  for (const [label, samples] of [["Foreground", foreground], ["  After discard (subset)", afterDiscard],
    ["Lookahead used", used], ["Lookahead discarded", dropped]]) {
    lines.push(label + "  " + (samples.length ? [samples.length, seconds(sum(samples, "content")),
      seconds(sum(samples, "offscreen")), seconds(Math.max(...samples.map(s => s.offscreen)))].join(" / ") : "0 / —"));
  }
  return lines;
}

// Retrospective evidence only. Use the existing L5A observation and the
// actual transfer consumed by the next page. Never probe while guarded.
function describeGuard(group, seconds) {
  let closed = 0, ready = 0, late = 0, outside = 0, unconfirmed = 0, overlap = 0;
  let released = 0, started = 0, used = 0;
  for (const [i, r] of group.entries()) {
    const p = r.pipelineStats;
    if (!r.outcome || !p) continue;
    if (p.guardReleased) {
      released++;
      if (p.started) started++;
      if (p.consumed) used++;
    }
    if (!p.guardClosed) continue;
    closed++;
    if (["behind", "window", "boundary"].includes(r.neighbour?.reason)) { outside++; continue; }
    const next = group[i + 1];
    if (!r.neighbour?.token || r.outcome !== "translated" || !next?.outcome || next.role === "manual" ||
        next.id !== r.id + 1 || next.selected < r.end || next.view?.image?.token !== r.neighbour.token ||
        !next.deep.ocrPages || !Number.isFinite(next.ocr) || next.fetchFallback || next.view.image.since == null) {
      unconfirmed++;
      continue;
    }
    const available = Math.max(p.guardSince, next.view.image.since, next.prefetchStats?.inputReadyAt ?? 0);
    const windowMs = p.guardUntil - available;
    if (windowMs <= 0) { late++; continue; }
    ready++;
    overlap += Math.min(windowMs, next.ocr);
  }
  return ["", "LLM LaMa guard · retrospective",
    "Released calls / started OCR / used  " + [released, started, used].join(" / "),
    "Closed calls / matched input ready / late / outside at selection / unconfirmed  " +
      [closed, ready, late, outside, unconfirmed].join(" / "),
    "Potential overlap while held · matched next OCR only  " + seconds(overlap),
    "No extra probes. Eligibility changes during a hold may be unobserved."];
}

export function describeLlmDiagnostics(group, seconds, distribution) {
  const rows = group.filter(r => r.outcome);
  if (!rows.some(r => r.pipelineStats?.opportunities)) return [];
  const fresh = rows.filter(r => r.outcome === "translated" && r.role !== "manual");
  const foreground = fresh.filter(r => r.aheadRoundTrip == null);
  const lines = describeRebinding(rows, seconds).concat(describeDiscards(rows, seconds));
  lines.push("", "LLM fresh automatic latency · avg / P50 / P95 / max");
  for (const [label, pages] of [["Foreground", foreground],
    ["  After discard (subset)", foreground.filter(r => r.pipelineStats?.afterDiscard)],
    ["Lookahead used", fresh.filter(r => r.aheadRoundTrip != null)],
    ["  Rebound OCR (subset)", fresh.filter(r => r.pipelineStats?.reboundUsed)]]) {
    lines.push(label + " (" + pages.length + ")  " + distribution(pages, "total", seconds));
    if (pages.length) lines.push("  Avg blocking OCR / translation  " +
      seconds((sum(pages, "ocr") + sum(pages, "lookahead")) / pages.length) + " / " +
      seconds(sum(pages, "translate") / pages.length));
  }
  return lines.concat(describeBridge(rows, seconds), describeGuard(group, seconds),
    "Overlapping work and estimates are separate from stage totals.");
}
