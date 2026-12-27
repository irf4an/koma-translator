import { visibleMs } from "./live-llm-reading.js";
import { waitMs } from "./live-viewport.js";

const sum = (rows, get) => rows.reduce((n, r) => n + get(r), 0);
const mean = values => sum(values, v => v) / values.length;
const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
const successful = q => q.status >= 200 && q.status < 300;
const http = q => q.headers + q.body;
const millis = value => value.toFixed(1) + " ms";
const percent = (n, d) => d ? (100 * n / d).toFixed(1) + "%" : "—";

function describePreparation(calls) {
  const measured = calls.filter(r => r.llm?.timed && r.llm.prompts.length);
  if (!measured.length) return [];
  const prompts = measured.flatMap(r => r.llm.prompts);
  const chars = key => sum(prompts, p => p[key]);
  const timings = (...keys) => keys.map(key => millis(sum(measured, r => r.llm[key]))).join(" / ");
  const parts = ["dialogue", "previous", "glossary", "instructions"].map(chars);
  const framing = chars("length") - sum(parts, n => n);
  const rpc = measured.filter(r => r.llm.rpc != null);
  const lines = [
    "", "LLM request preparation · " + measured.length + " timed calls, nested in translation",
    "Settings / context / glossary / prompt assembly  " + [timings("settingsMs"),
      ...["contextMs", "glossaryMs", "promptMs"].map(k => millis(chars(k)))].join(" / "),
    "Request serialization / translation parsing / completeness checks  " + timings("serializeMs", "parseMs", "checkMs"),
  ];
  if (rpc.length) {
    lines.push("Reader work / bridge estimate · " + rpc.length + " calls  " +
      [sum(rpc, r => Math.max(0, r.translate - r.llm.rpc)),
        sum(rpc, r => Math.max(0, r.llm.rpc - r.llm.background))].map(millis).join(" / "));
  }
  lines.push("Built prompts incl. missing items  " + prompts.length + " · characters  " + chars("length"),
    "Dialogue / prior context / glossary / instructions / JSON framing  " + [...parts, framing].join(" / "),
    "Non-dialogue share / overhead per dialogue character  " +
      percent(chars("length") - parts[0], chars("length")) + " / " +
      (parts[0] ? ((chars("length") - parts[0]) / parts[0]).toFixed(2) + "×" : "—"));
  return lines;
}

// Group individual successful HTTP attempts by what was actually sent.
// A second prompt can contain a much smaller subset of the original page.
function describeWorkload(calls, seconds) {
  const rows = [];
  for (const r of calls) {
    for (const [index, q] of (r.requests || []).entries()) {
      if (!successful(q)) continue;
      const p = r.llm?.prompts.findLast(prompt => prompt.first <= index);
      rows.push({ id: r.id, ms: http(q), texts: p?.texts, dialogue: p?.dialogue, previous: p?.previous,
        input: q.input, output: q.output, cached: q.cached, reasoning: q.reasoning });
    }
  }
  if (!rows.length) return [];
  const lines = ["", "LLM provider tokens · " + rows.length + " successful HTTP requests",
    "Reported requests / total / P50 / P95"];
  for (const [key, label] of [["input", "Input"], ["output", "Output"], ["cached", "Cached input"], ["reasoning", "Reasoning"]]) {
    const values = rows.map(r => r[key]).filter(Number.isFinite);
    lines.push(label + "  " + (values.length ? [values.length, sum(values, v => v),
      percentile(values, .5), percentile(values, .95)].join(" / ") : "—"));
  }
  lines.push("Missing usage is excluded. Token categories may overlap.",
    "", "LLM HTTP by workload · count / P50 / P95 / ≥3 s",
    "Headers include network and provider time. Each dimension reuses the same requests.");
  for (const [field, label, limits] of [
    ["texts", "Texts", [5, 10, 15]], ["dialogue", "Dialogue chars", [200, 400, 600]],
    ["previous", "Context chars", [0, 300, 600]], ["input", "Input tokens", [400, 600, 800]],
    ["output", "Output tokens", [100, 200, 400]],
  ]) {
    let low = 0;
    for (const high of [...limits, Infinity]) {
      const times = rows.filter(r => r[field] >= low && r[field] <= high).map(r => r.ms);
      const band = high === Infinity ? low + "+" : low === high ? low : low + "–" + high;
      if (times.length) lines.push(label + " " + band + "  " + [times.length, seconds(percentile(times, .5)),
        seconds(percentile(times, .95)), times.filter(ms => ms >= 3000).length].join(" / "));
      low = high + 1;
    }
  }
  lines.push("Slowest successful HTTP · time / texts / dialogue / context chars / input / output tokens");
  for (const r of rows.sort((a, b) => b.ms - a.ms).slice(0, 5)) {
    lines.push("#" + r.id + "  " + [seconds(r.ms), r.texts, r.dialogue, r.previous, r.input, r.output]
      .map(n => n ?? "—").join(" / "));
  }
  return lines;
}

function measure(row) {
  const start = row.translationStart;
  const end = start + row.translate;
  const first = row.view.first;
  const requests = row.requests || [];
  const sample = { row, visible: visibleMs(row, start, end), wait: waitMs(row.view, row.end),
    before: first < start, during: first >= start && first < end, headers: 0, body: 0, retry: 0, backoff: 0,
    slow: 0, aligned: requests.length > 0, sameEpoch: row.beginEpoch != null && row.beginEpoch === row.endEpoch &&
      row.endEpoch === row.view.firstEpoch };
  sample.ahead = row.role === "ahead" && sample.sameEpoch ? Math.max(0, Math.min(end, first) - start) : 0;
  // Worker times were rebased to the reader clock. Allow only quantization
  // noise at each boundary. Drop incomplete substage traces as a whole.
  function intersect(at, duration) {
    if (!duration) return 0;
    if (!Number.isFinite(at) || at < start - 2 || at + duration > end + 2) {
      sample.aligned = false;
      return 0;
    }
    return visibleMs(row, Math.max(start, at), Math.min(end, at + duration));
  }
  for (const [i, q] of requests.entries()) {
    if (!Number.isFinite(q.start)) sample.aligned = false;
    const headers = intersect(q.start, q.headers);
    const body = intersect(q.bodyStart, q.body);
    sample.headers += headers;
    sample.body += body;
    sample.backoff += intersect(q.waitStart, q.backoff);
    if (i > 0) sample.retry += headers + body;
    if (successful(q) && http(q) >= 3000) sample.slow += headers + body;
  }
  return sample;
}

// Change successful request time only. Keep selection, pacing, failed
// attempts, backoff, other pages and postprocessing fixed. Earlier completion
// only helps visible wait during the removed tail of the overlay interval.
function describeScenarios(pages, seconds) {
  const matched = pages.filter(p => p.aligned && p.sameEpoch && p.row.requests.some(successful));
  if (!matched.length) return [];
  const baseline = sum(matched, p => p.wait);
  const lines = ["", "LLM what-if · " + matched.length + " aligned pages in one foreground period each",
    "Visible wait total / avg / P95 / ready on entry / mean headroom when ready / wait saved"];
  for (const [label, reduce] of [
    ["Observed", () => 0], ["HTTP −10%", ms => ms * .1], ["HTTP −25%", ms => ms * .25],
    ["HTTP −50%", ms => ms * .5], ["HTTP capped at 3 s", ms => Math.max(0, ms - 3000)],
  ]) {
    const waits = [], leads = [];
    for (const { row, wait } of matched) {
      const gain = sum(row.requests, q => successful(q) ? reduce(http(q)) : 0);
      const end = row.end - Math.min(gain, row.translate);
      waits.push(Math.max(0, wait - visibleMs(row, end, row.end)));
      if (end <= row.view.first) leads.push(row.view.first - end);
    }
    const total = sum(waits, v => v);
    lines.push(label + "  " + [seconds(total), seconds(mean(waits)), seconds(percentile(waits, .95)),
      leads.length + " (" + percent(leads.length, matched.length) + ")", leads.length ? seconds(mean(leads)) : "—",
      seconds(baseline - total)].join(" / "));
  }
  lines.push("Successful HTTP only. Fixed selection, backoff and subsequent pages. Overlapping waits are summed.");
  return lines;
}

function describeVisible(calls, seconds) {
  const seen = calls.filter(r => r.role !== "manual" && r.outcome === "translated" && r.view?.first != null);
  if (!seen.length) return [];
  const pages = seen.filter(r => Number.isFinite(r.translationStart) && r.view.history?.[0]?.time <= r.view.first).map(measure);
  const aligned = pages.filter(p => p.aligned);
  const before = pages.filter(p => p.before).length, during = pages.filter(p => p.during).length;
  const blocked = pages.filter(p => p.visible > 0);
  const total = sum(pages, p => p.visible);
  const lines = ["", "LLM visible wait · automatic fresh overlays",
    "Seen / complete visibility traces / aligned HTTP traces  " + [seen.length, pages.length, aligned.length].join(" / "),
    "Entered before / during / after translation  " + [before, during, pages.length - before - during].join(" / "),
    "Visible during translation · pages / time / share of visible wait  " +
      [blocked.length, seconds(total), percent(total, sum(pages, p => p.wait))].join(" / "),
    "Visible headers / body + JSON / backoff · aligned only  " +
      ["headers", "body", "backoff"].map(k => seconds(sum(aligned, p => p[k]))).join(" / "),
    "Visible repeat HTTP incl. missing items · subset, excluding backoff  " + seconds(sum(aligned, p => p.retry)),
    "Visible time in successful HTTP ≥3 s · subset  " + seconds(sum(aligned, p => p.slow)),
    "Ahead translation before first entry · uninterrupted only  " + seconds(sum(pages, p => p.ahead))];
  if (blocked.length) {
    lines.push("Longest visible translation · visible / full translation / visible backoff / page wait");
    for (const p of blocked.sort((a, b) => b.visible - a.visible).slice(0, 5)) {
      lines.push("#" + p.row.id + "  " + [seconds(p.visible), seconds(p.row.translate),
        p.aligned ? seconds(p.backoff) : "—", seconds(p.wait)].join(" / "));
    }
  }
  return lines.concat(describeScenarios(pages, seconds));
}

// Keep successful outliers distinct from slow calls made up of several
// attempts. Sort by actual HTTP start, including manual and format retries.
function describeSpikes(calls, seconds) {
  const lines = [];
  const providers = new Set(calls.map(r => r.llm?.provider).filter(Boolean));
  for (const provider of providers) {
    const rows = calls.filter(r => r.llm?.provider === provider);
    const requests = rows.flatMap(r => r.requests || []);
    const ok = requests.filter(successful);
    const spikes = ok.filter(q => http(q) >= 3000);
    const retry = requests.filter(q => q.retryMs != null);
    const prompts = rows.flatMap(r => r.llm.prompts);
    const compact = prompts.filter(p => p.compact === 1);
    const groups = [[0, 1000], [1000, 3000], [3000, Infinity]];
    const buckets = groups.map(() => ({ count: 0, slow: 0 }));
    let previous, streak = 0, peak = 0;
    for (const q of requests.filter(q => Number.isFinite(q.start)).sort((a, b) => a.start - b.start)) {
      const slow = successful(q) && http(q) >= 3000;
      streak = slow ? streak + 1 : 0;
      peak = Math.max(peak, streak);
      if (previous && successful(q)) {
        const gap = q.start - previous.start;
        const bucket = buckets[groups.findIndex(([lo, hi]) => gap >= lo && gap < hi)];
        bucket.count++;
        if (slow) bucket.slow++;
      }
      previous = q;
    }
    const retried = rows.filter(r => r.llm.retries);
    lines.push("", "LLM spike & retry diagnostics · " + provider,
      "Slow (≥3 s) / successful HTTP / longest streak  " + [spikes.length, ok.length, peak].join(" / "),
      "Slow / successful by start gap <1 s, 1–3 s, ≥3 s  " +
        buckets.map(b => b.slow + "/" + b.count).join(" · "),
      "Slow HTTP total / excess above 3 s  " + seconds(sum(spikes, http)) + " / " +
        seconds(sum(spikes, q => http(q) - 3000)),
      "HTTP 502 / 503 / 504  " + [502, 503, 504].map(code => requests.filter(q => q.status === code).length).join(" / "),
      "Live retry · calls / translated / suppressed attempts  " +
        [retried.length, retried.filter(r => r.outcome === "translated").length, requests.filter(q => q.suppressed).length].join(" / "),
      "Failed HTTP before retry / planned delay / observed backoff  " +
        [sum(retry, http), sum(retry, q => q.retryMs), sum(retry, q => q.backoff)].map(seconds).join(" / "),
      "Retry-After · received / longest  " + requests.filter(q => q.serverWait).length + " / " +
        seconds(requests.reduce((max, q) => Math.max(max, q.serverWait || 0), 0)),
      "Compact / full prompts / calls with invalid output  " +
        [compact.length, prompts.length - compact.length, rows.filter(r => r.llm.invalid).length].join(" / "),
      "Compact calls with missing items / unresolved  " +
        ["missing", "unresolved"].map(k => rows.filter(r => r.llm.prompts[0]?.compact && r.llm[k]).length).join(" / "));
  }
  return lines;
}

export function describeLlmLatency(calls, seconds) {
  return [...describePreparation(calls), ...describeWorkload(calls, seconds), ...describeSpikes(calls, seconds),
    ...describeVisible(calls, seconds)];
}
