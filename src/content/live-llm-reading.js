import { waitMs } from "./live-viewport.js";

// Use recorded foreground intersections only. Never extend an interrupted
// wait across tab hides or extrapolate beyond retained visibility history.
export function visibleMs(row, start, end) {
  const events = row.view?.history;
  if (row.outcome !== "translated" || !events) return 0;
  let ms = 0;
  for (let i = 0; i < events.length; i++) {
    if (events[i].visible) ms += Math.max(0, Math.min(end, events[i + 1]?.time ?? end) - Math.max(start, events[i].time));
  }
  return ms;
}

const sum = values => values.reduce((n, ms) => n + ms, 0);
const mean = values => sum(values) / values.length;

function distribution(values, seconds) {
  if (!values.length) return "—";
  const sorted = [...values].sort((a, b) => a - b);
  const at = p => sorted[Math.ceil(sorted.length * p) - 1];
  return [mean(sorted), at(.5), at(.95), sorted.at(-1)].map(seconds).join(" / ");
}

function waitSummary(label, pages, time, seconds) {
  const waits = pages.map(r => waitMs(r.view, time));
  const ready = pages.filter(r => r.end <= r.view.first).length;
  return label + " · ready / seen  " + ready + " / " + pages.length +
    " · total  " + seconds(sum(waits)) + " · " + distribution(waits, seconds);
}

function describeIdle(group, time, seconds) {
  let count = 0, total = 0, longest = 0, open = 0;
  for (const r of group) {
    if (!r.idleCount) continue;
    if (r.idleStart != null) open = Math.max(0, time - r.idleStart);
    count += r.idleCount;
    total += r.idleTotal || 0;
    longest = Math.max(longest, r.idleMax || 0);
  }
  return "Full-window idle · spans / total / longest / ongoing  " +
    [count, seconds(total + open), seconds(Math.max(longest, open)), seconds(open)].join(" / ");
}

function describePacing(pages, seconds) {
  // Local counterfactual: insert the old page sleep but hold OCR completion
  // and provider availability fixed. Existing waits can absorb that sleep.
  const used = pages.filter(r => r.llmPace?.nominal > 0 &&
    (r.aheadRoundTrip != null || r.llmPace.startup || r.llmPace.spike) &&
    !r.llmPace.fallback && (r.outcome === "translated" || r.outcome === "empty"));
  let omitted = 0, absorbed = 0;
  for (const r of used) {
    const delay = r.llmPace.nominal;
    omitted += delay;
    absorbed += Math.min(delay, (r.lookahead || 0) + (r.gate || 0));
  }
  return [
    "Adaptive pacing · used pages / nominal delay skipped / absorbed by waits  " +
      [used.length, seconds(omitted), seconds(absorbed)].join(" / "),
    "Estimated processing time recovered  " + seconds(omitted - absorbed),
    "Assumes unchanged OCR and LLM availability. Visible savings may differ.",
  ];
}

function startupBreakdown(seen, seconds) {
  // Keep the same two entries as the startup/steady split. The original
  // foreground history may have rolled off even when the row is retained.
  const rows = seen.slice(0, 2).filter(r => r.outcome === "translated" && r.view.history?.[0]?.time <= r.view.first);
  if (!rows.length) return [];
  const parts = { beforeReady: 0, ready: 0, unknown: 0, pace: 0, ocr: 0, translate: 0, other: 0 };
  for (const r of rows) {
    const since = r.view.image?.since;
    const before = visibleMs(r, r.view.first, r.selected);
    if (Number.isFinite(since)) {
      const ready = visibleMs(r, Math.max(since, r.view.first), r.selected);
      parts.ready += ready;
      parts.beforeReady += before - ready;
    } else parts.unknown += before;
    for (const {key, start, end} of r.view.stages || []) {
      const part = key === "pace" || key === "gate" ? "pace" :
        key === "ocr" || key === "lookahead" ? "ocr" : key === "translate" ? "translate" : "other";
      parts[part] += visibleMs(r, start, Math.min(r.end, end));
    }
  }
  return ["LLM startup bottlenecks · fresh traces among first two seen  " + rows.length,
    "Visible before selection · before latest ready / ready / unknown  " +
      [parts.beforeReady, parts.ready, parts.unknown].map(seconds).join(" / "),
    "Visible pacing + gate / OCR wait / translation / other  " +
      [parts.pace, parts.ocr, parts.translate, parts.other].map(seconds).join(" / ")];
}

export function describeLlmReading(group, time, seconds, truncated) {
  const automatic = group.filter(r => r.role !== "manual");
  if (!automatic.length) return [];
  const seen = automatic.filter(r => r.view?.first != null &&
    (r.outcome === "translated" || r.outcome === "cached"))
    .sort((a, b) => a.view.first - b.view.first || a.id - b.id);
  const intervals = [], leads = [], processing = [], matched = [];
  let interrupted = 0, skippedLeads = 0;
  for (const [i, r] of seen.entries()) {
    const prior = seen[i - 1];
    const fresh = r.outcome === "translated" && r.beginEpoch != null && r.beginEpoch === r.endEpoch;
    if (fresh) processing.push(r.total);
    if (r.end <= r.view.first) {
      if (r.endEpoch === r.view.firstEpoch) leads.push(r.view.first - r.end);
      else skippedLeads++;
    }
    if (!prior) continue;
    if (prior.view.firstEpoch !== r.view.firstEpoch) {
      interrupted++;
      continue;
    }
    const interval = r.view.first - prior.view.first;
    intervals.push(interval);
    if (fresh && r.endEpoch === r.view.firstEpoch) matched.push({ interval, duration: r.total });
  }

  const lines = ["", "LLM reading pace & headroom · automatic overlays",
    "First viewport entries in time order, including cache hits. Gaps across hidden periods excluded.",
    "Avg / P50 / P95 / max",
    "Entry interval (" + intervals.length + ")  " + distribution(intervals, seconds),
    "Simultaneous / interrupted intervals  " + intervals.filter(ms => ms === 0).length + " / " + interrupted,
    "Ready before entry · headroom (" + leads.length + ")  " + distribution(leads, seconds),
    "Headroom excluded across interruptions  " + skippedLeads,
    "Fresh processing · seen (" + processing.length + ")  " + distribution(processing, seconds)];
  if (matched.length) {
    const entry = mean(matched.map(m => m.interval));
    const work = mean(matched.map(m => m.duration));
    lines.push("Matched fresh pages / mean entry interval / mean processing  " +
      [matched.length, seconds(entry), seconds(work)].join(" / "),
      "Processing within preceding entry interval  " +
        matched.filter(m => m.duration <= m.interval).length + " / " + matched.length);
  }
  lines.push(describeIdle(group, time, seconds),
    "Idle requires a covered lookahead and a further mounted target. Ongoing time is included.",
    "Visible wait · total then avg / P50 / P95 / max");
  if (truncated) {
    lines.push("Startup outside retained history. Split omitted.");
  } else {
    lines.push(waitSummary("Startup (first two seen)", seen.slice(0, 2), time, seconds),
      waitSummary("Steady state (later entries)", seen.slice(2), time, seconds), ...startupBreakdown(seen, seconds));
  }
  return lines.concat(describePacing(automatic, seconds));
}
