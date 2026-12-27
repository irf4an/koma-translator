import { mergeDeep } from "../shared/deep-profile.js";
import { describeLlm, sampleNeighbour, readLlmMetrics } from "./live-llm-profile.js";
import { describeLlmReading } from "./live-llm-reading.js";
import { readLlmRecognition, describeLlmRecognition } from "./live-llm-recognition.js";
import { observeLimits, describeLimits } from "./live-google-limits.js";
import { startGooglePage } from "../shared/google-page-profile.js";
import { describeNetwork, readLiveRequests, readLiveTiming } from "./live-network.js";
import { createLiveViewport, describeViewport, describeStartup, visibilityAtDrop } from "./live-viewport.js";
import { describeLiveResources, readOcrResources, readLamaResources, readRecognition } from "./live-resources.js";

const LIMIT = 200;
const stages = {
  pace: "Background pacing", image: "Image to canvas", encode: "Scale + encode",
  cache: "Cache lookup / remove", ocr: "OCR round trip", translate: "Translation",
  overlay: "Overlay setup",
};
const llmStages = { ...stages, prefetch: "Prefetch wait", lookahead: "Lookahead OCR wait", gate: "LLM queue + pacing" };
const googleStages = { ...llmStages, gate: "Translation queue + pacing" };
const missedOffers = {
  noNext: "No next detected target (end or not mounted)",
  outside: "Next target outside lookahead window",
  behind: "Processing behind viewport",
  notImage: "Canvas or background target",
  detached: "Image detached",
  loading: "Image still loading",
  dimensions: "Missing image dimensions",
  cors: "Image has CORS attribute",
  sameOrigin: "Same-origin image",
  scheme: "Unsupported image URL type",
  changed: "Image URL changed",
  sizeChanged: "Image dimensions changed",
  duplicate: "Same URL as current page",
  ambiguous: "Duplicate URL in detected targets",
  inFlight: "Next target in progress",
  overlay: "Next target already has overlay",
  notReady: "Reader readiness check failed",
  busy: "Prefetch slot busy",
  inactive: "Reader inactive",
  cooldown: "Blocked by image cooldown",
  cacheSkip: "Next translation cached",
  timerInterrupted: "Cleared before delay elapsed",
  cacheInterrupted: "Cleared during cache check",
  cacheError: "Cache check failed",
};
const discardedOffers = {
  drop_selection: "Unverified element or index change",
  drop_identity: "Image no longer eligible",
  drop_missing: "Image no longer detected",
  drop_ambiguous: "Ambiguous image URL",
  drop_url: "URL changed",
  drop_size: "Image dimensions changed",
  drop_key: "Cache key changed",
  drop_cancelled: "Reader cancelled",
  drop_expired: "Idle timeout",
  drop_window: "Outside image prefetch window",
  drop_cache: "Foreground cache hit",
  drop_canvas: "Foreground canvas readable",
  drop_cleared: "Slot cleared",
};

function opportunityLines(n, engine) {
  if (!n("checks")) return [];
  const reasons = labels => Object.keys(labels).filter(k => n(k))
    .sort((a, b) => n(b) - n(a)).map(k => "  " + labels[k] + "  " + n(k));
  const missed = Object.keys(missedOffers).reduce((total, key) => total + n(key), 0);
  return [
    "", "Live prefetch opportunities · one check per automatic " + engine + " OCR start",
    "Checked / started / pending  " + n("checks") + " / " + n("started") + " / " + (n("checks") - n("started") - missed),
    "Not started  " + missed, ...reasons(missedOffers),
    ...(n("discarded") ? ["Discarded after start  " + n("discarded"), ...reasons(discardedOffers)] : []),
    "", "Prefetch identity · events can overlap",
    "Index changed / element replaced  " + n("indexChanged") + " / " + n("elementReplaced"),
    "Successful rebinds / rebound images used  " + n("rebound") + " / " + n("reboundUsed"),
    "Different target selected · slot kept  " + n("differentSelected"),
    "Translation / image cooldown active at check  " + n("translationCooling") + " / " + n("imageCooling"),
    "Prefetch started during translation cooldown  " + n("startedDuringTranslationCooldown"),
  ];
}
const seconds = ms => (ms / 1000).toFixed(2) + " s";
const sum = (rows, key) => rows.reduce((n, r) => n + (r[key] || 0), 0);

function describeEarlyAnchor(stats, engine = "Google") {
  if (!stats.checks && !stats.holds && !stats.loadWake) return [];
  const n = key => stats[key] || 0;
  const used = n("ready") + n("late");
  const lines = ["", engine + " early anchor image prefetch",
    "Started / used / ready / still loading at use  " + [n("started"), used, n("ready"), n("late")].join(" / "),
    "Fetch ready before native image load  " + n("beforeLoad"),
    "Fetch total (overlapping) / remaining wait  " + seconds(n("elapsed")) + " / " + seconds(n("wait")),
    "HTTP attempts / payload  " + n("attempts") + " / " + (n("bytes") / 1048576).toFixed(2) + " MiB"];
  if (engine === "LLM") lines.push("Early anchor load wakeups  " + n("loadWake"));
  const outcomes = {
    notLoading: "First target already loaded or not an image", inactive: "Inactive or unavailable",
    ineligible: "Ineligible or ambiguous image", cacheSkip: "Translation cached",
    cacheUnknown: "Cache keys unavailable", cacheError: "Cache check failed",
    interrupted: "Offer interrupted before fetch", tooLate: "Loaded during cache check",
    discarded: "Discarded after start", failed: "Fetch failed",
  };
  for (const [key, label] of Object.entries(outcomes)) if (n(key)) lines.push(label + "  " + n(key));
  if (n("holds")) lines.push("", engine + " startup anchor priority",
    "Holds / anchor picked / timed out / released  " +
      [n("holds"), n("priorityPicked"), n("timeout"), n("released")].join(" / "),
    "Time holding ready neighbours (overlapping)  " + seconds(n("priorityMs")));
  return lines;
}

// Keep only numeric measurements and fixed labels. Late LaMa callbacks update
// the original row, so a reset or chapter change cannot contaminate a new run.
export function createLiveProfile(now = () => performance.now(), cooldowns) {
  const viewport = createLiveViewport(now, time => llmWindowIdle(false, time));
  let rows = [];
  // Attach idle spans to the previous completed page so the report's
  // rolling limit also bounds idle state. Repeated empty scans coalesce.
  function llmWindowIdle(full, time = now()) {
    const row = rows.at(-1);
    if (row?.engine !== "LLM" || !row.outcome) return;
    if (full && row.idleStart == null && viewport.foregroundEpoch() != null) {
      row.idleStart = time;
      row.idleCount = (row.idleCount || 0) + 1;
    } else if (!full && row.idleStart != null) {
      const duration = Math.max(0, time - row.idleStart);
      row.idleTotal = (row.idleTotal || 0) + duration;
      row.idleMax = Math.max(row.idleMax || 0, duration);
      row.idleStart = null;
    }
  }
  let sequence = 0;
  let anchor = {};
  let llmAnchor = {};
  const newRecovery = () => ({ pauses: 0, elapsed: 0, prevented: 0, attempts: 0, failed: 0, recovered: 0,
    until: 0, peakStreak: 0, manualRetries: 0, manualRecovered: 0, reused: 0 });
  let recovery = newRecovery();
  let elements = new WeakMap();
  function anchorRecorder(byok = false) {
    const stats = byok ? llmAnchor : anchor;
    return (key, value = 1) => { stats[key] = (stats[key] || 0) + value; };
  }
  function reset() {
    viewport.disconnect();
    rows = [];
    sequence = 0;
    anchor = {};
    llmAnchor = {};
    recovery = newRecovery();
    elements = new WeakMap();
  }
  function begin(engine, role, selected = now(), element) {
    let last = now();
    llmWindowIdle(false, selected);
    const row = { id: ++sequence, engine, role, selected, stage: "image", stageStart: last, pace: last - selected, deep: {} };
    row.view = viewport.bind(element, selected);
    if (engine === "LLM") row.beginEpoch = viewport.foregroundEpoch();
    if (row.view) {
      row.view.stages = [{ key: "pace", start: selected, end: last }, { key: row.stage, start: last, end: Infinity }];
    }
    if (engine === "Google Translate" && element && typeof element === "object") {
      if (!elements.has(element)) elements.set(element, row.id);
      row.elementId = elements.get(element);
    }
    rows.push(row);
    if (rows.length > LIMIT) rows.shift();
    let diagnostic;
    function mark(stage) {
      const time = now();
      if (row.engine === "LLM" && row.stage === "pace") row.pace += time - last;
      else row[row.stage] = time - last;
      if (row.view?.stages) {
        row.view.stages.at(-1).end = time;
        if (stage) row.view.stages.push({ key: stage, start: time, end: Infinity });
      }
      last = time;
      row.stage = stage;
      row.stageStart = time;
    }
    function finish(outcome) {
      if (row.outcome) return;
      row.lastStage = row.stage;
      mark(null);
      diagnostic?.finish();
      row.end = last;
      if (row.engine === "LLM") row.endEpoch = viewport.foregroundEpoch();
      if (row.view) row.view.end = last;
      row.total = last - selected;
      row.outcome = outcome;
    }
    return {
      finish,
      mark,
      setEngine(value) { row.engine = value; },
      fallback() { row.fetchFallback = 1; },
      prefetch(event, value = 1) {
        const metrics = row.prefetchStats ??= {};
        metrics[event] = (metrics[event] || 0) + value;
      },
      pipeline(event, value = 1) {
        const metrics = row.pipelineStats ??= {};
        metrics[event] = (metrics[event] || 0) + value;
      },
      network(trace, aheadRoundTrip) {
        row.network = readLiveTiming(trace);
        row.aheadRoundTrip = aheadRoundTrip;
      },
      llmOpportunity(neighbour, state) {
        row.neighbour = sampleNeighbour(neighbour, state, viewport);
      },
      llmPacing(event, value = 1) {
        const metrics = row.llmPace ??= {};
        metrics[event] = value;
      },
      llmRequests(samples, metrics) {
        row.requests = readLiveRequests(samples);
        row.llm = readLlmMetrics(metrics, samples);
      },
      recognized(result) {
        mergeDeep(row.deep, result.deep);
        if (row.engine === "Google Translate") {
          row.resources = readOcrResources(result.deep);
          row.rec = readRecognition(result.deep);
        } else if (row.engine === "LLM") {
          row.rec = readLlmRecognition(result.deep, row.stageStart);
        }
        row.texts = result.bubbles.length;
        if (result.inpaintJobId) row.refineStart = now();
      },
      translation() {
        mark("translate");
        if (row.engine === "LLM") row.translationStart = last;
        if (row.engine === "Google Translate") {
          row.google = {};
          diagnostic = startGooglePage(row.google, row.id, 0, now);
          observeLimits(row, diagnostic);
          diagnostic.mark("local");
        }
        return diagnostic;
      },
      refined(response) {
        row.refineEnd = now();
        mergeDeep(row.deep, response?.lamaDeep);
        if (row.engine === "Google Translate") {
          row.lama = readLamaResources(response);
          if (row.lama.reason === "dropped") {
            viewport.flush();
            row.lama.visibility = visibilityAtDrop(row.view, response.lamaDeep.liveGoogle.dropTime);
          }
        }
        row.refined = Boolean(response?.ok && response.inpaintDataUrl);
      },
      upgraded() { row.upgradeEnd = now(); },
    };
  }
  function report() {
    viewport.flush();
    if (!rows.length) return "";
    const lines = [
      "Live translation · last " + rows.length + " attempts (max " + LIMIT + ")",
      "From target selection to DOM setup, including pacing.",
      "Stage totals exclude earlier queueing and browser paint.",
      "Reading waits include observed time before selection.",
      "# = processing order, not website page number.",
    ];
    const time = now();
    for (const engine of new Set(rows.map(r => r.engine))) {
      const group = rows.filter(r => r.engine === engine);
      lines.push("", engine);
      for (const r of group.filter(r => !r.outcome)) {
        const labels = engine === "LLM" ? llmStages : googleStages;
        lines.push("In progress #" + r.id + " · " + labels[r.stage] + " " + seconds(time - r.stageStart));
      }
      const done = group.filter(r => r.outcome);
      if (done.length) lines.push(...describe(done));
      if (engine === "Google Translate") lines.push(...describeLimits(group, cooldowns?.(), seconds), ...describeEarlyAnchor(anchor));
      if (engine === "Google Translate" && recovery.pauses) {
        const r = recovery;
        lines.push("", "Google cooldown recovery",
          "Deferred selections  " + group.filter(row => row.outcome === "deferred").length,
          "Automatic pauses / recoveries  " + r.pauses + " / " + r.recovered,
          "Recovery attempts / failed  " + r.attempts + " / " + r.failed,
          "Total paused duration  " + seconds(r.elapsed + (r.since == null ? 0 : performance.now() - r.since)),
          "OCR starts prevented  " + r.prevented,
          "Peak consecutive pauses  " + r.peakStreak,
          "OCR reused / manual retries / manual recoveries  " + r.reused + " / " + r.manualRetries + " / " + r.manualRecovered,
          "Manual retry required  " + (r.manual ? "yes" : "no"),
          "Remaining cooldown  " + seconds(Math.max(0, r.until - Date.now(), Math.min(...cooldowns()))));
      }
      if (engine === "Google Translate") lines.push(...describeStartup(group, googleStages, seconds));
      if (engine === "LLM") {
        lines.push(...describeLlm(group, seconds));
        lines.push(...describeLlmRecognition(done, seconds));
        lines.push(...describeLlmReading(group, time, seconds, rows[0].id > 1));
        lines.push(...describeEarlyAnchor(llmAnchor, "LLM"));
        lines.push(...describeStartup(group, llmStages, seconds, "LLM"));
      }
      lines.push(...describeViewport(group, time, seconds, engine === "Google Translate" ? googleStages : llmStages));
    }
    return lines.join("\n");
  }
  return { reset, begin, report, viewport, llmWindowIdle, anchorRecorder, recovery: () => recovery };
}

function latency(rows) {
  const times = rows.map(r => r.total).sort((a, b) => a - b);
  const percentile = p => times[Math.ceil(times.length * p) - 1];
  return [sum(rows, "total") / rows.length, percentile(.5), percentile(.95), times.at(-1)].map(seconds).join(" / ");
}

function describe(rows) {
  const count = (...keys) => keys.map(k => rows.filter(r => r.outcome === k).length).join(" / ");
  const fresh = rows.filter(r => r.outcome === "translated");
  const cached = rows.filter(r => r.outcome === "cached");
  const lines = [
    "Translated / cached / no text  " + count("translated", "cached", "empty"),
    "Skipped / stale / cancelled  " + count("small", "stale", "cancelled"),
    "Failed / rate limited  " + count("failed", "limited"),
    "Latency · avg / P50 / P95 / max",
  ];
  if (fresh.length) lines.push("Fresh (" + fresh.length + ")  " + latency(fresh));
  for (const role of ["anchor", "ahead", "behind", "manual"]) {
    const subset = fresh.filter(r => r.role === role);
    if (subset.length) lines.push("  " + role + " (" + subset.length + ")  " + latency(subset));
  }
  if (cached.length) lines.push("Cache hits (" + cached.length + ")  " + latency(cached));
  lines.push("", "Completed attempts · summed durations  " + seconds(sum(rows, "total")));
  const labels = rows[0].engine === "Google Translate" ? googleStages : llmStages;
  const breakdown = row => Object.keys(labels).sort((a, b) => (row[b] || 0) - (row[a] || 0))
    .map(k => labels[k] + "  " + seconds(row[k] || 0));
  lines.push(...breakdown(Object.fromEntries(Object.keys(labels).map(k => [k, sum(rows, k)]))));
  lines.push("Background image fetches inside OCR  " + sum(rows, "fetchFallback"));
  const pipelines = rows.map(r => r.pipelineStats).filter(Boolean);
  if (pipelines.length) {
    const llm = labels === llmStages;
    const p = key => sum(pipelines, key);
    lines.push(
      "", llm ? "LLM live OCR pipeline · LaMa guard" : "Google live OCR pipeline",
      "Translation opportunities / started / used  " + [p("opportunities"), p("started"), p("ready") + p("late")].join(" / "),
      "Ready / still running at use  " + p("ready") + " / " + p("late"),
      ...(llm ? [
        "LaMa guard · held / released / LLM finished first  " + [p("guarded"), p("guardReleased"), p("guardClosed")].join(" / "),
        "Guard time during LLM  " + seconds(p("guardMs")),
      ] : []),
      "No forward target / image unavailable / cached  " + [p("outside"), p("image"), p("cached")].join(" / "),
      ...(p("outside") ? [
        "  Window covered / detected boundary / empty list  " + [p("windowFull"), p("boundary"), p("emptyList")].join(" / "),
        "  Forward image unready / behind selected  " + p("unready") + " / " + p("behindOnly"),
      ] : []),
      "Unstable / inactive / busy / other  " + [p("unstable"), p("inactive"), p("busy"), p("unavailable")].join(" / "),
      "Discarded / failures / serial retries / disabled  " + [p("discarded"), p("failures"), p("fallback"), p("disabled")].join(" / "),
      "Lookahead OCR round trips  " + seconds(p("work")),
      ...(llm ? [
        "OCR during LLM  " + seconds(p("overlap")),
        "Overlap on used pages / discarded OCR work  " + seconds(p("usedOverlap")) + " / " + seconds(p("discardedMs")),
      ] : ["OCR during translation  " + seconds(p("overlap"))]),
      "Round trips include discarded work. Only remaining OCR wait counts in stage totals.",
    );
  }
  const items = rows.map(r => r.prefetchStats).filter(Boolean);
  if (items.length || labels === googleStages) {
    const engine = labels === googleStages ? "Google" : "LLM";
    const n = key => sum(items, key);
    lines.push("", engine + " live image prefetch",
      "Used / started  " + (n("ready") + n("late")) + " / " + n("started"),
      "Beyond translation window · used / started  " + n("extendedUsed") + " / " + n("extendedStarted"),
      "Used after idle / expired  " + n("idleUsed") + " / " + n("drop_expired"),
      "Ready / still loading at use  " + n("ready") + " / " + n("late"),
      "Cache skips / discarded / failed  " + n("cacheSkip") + " / " + n("discarded") + " / " + n("failed"),
      "Fetch total (overlapping)  " + seconds(n("elapsed")),
      "HTTP attempts / payload  " + n("attempts") + " / " + (n("bytes") / 1048576).toFixed(2) + " MiB",
      "Headers / body / Base64  " + ["headers", "body", "encode"].map(k => seconds(n(k))).join(" / "),
      "Only remaining prefetch wait counts in stage totals.",
      ...opportunityLines(n, engine));
  }
  lines.push(...describeNetwork(rows, seconds));
  const d = {};
  for (const r of rows) mergeDeep(d, r.deep);
  const times = (...keys) => keys.map(k => seconds(d[k] || 0)).join(" / ");
  if (d.ocrPages) lines.push(
    "", "Inside OCR · " + d.ocrPages + " passes",
    "Queue / work  " + times("queue", "ocrWork"),
    "Decode / preprocessing  " + times("decode", "canvas"),
    "Text detection / grouping  " + times("lines", "grouping"),
    "Bubble detection / recognition  " + times("bubbles", "recognition"),
    "Contours / fast inpaint  " + times("contours", "mask"),
    "Detected bubbles  " + sum(rows, "texts"),
  );
  const translations = rows.filter(r => r.translate != null);
  if (translations.length) {
    lines.push("", "Translation calls / longest  " + translations.length + " / " +
      seconds(Math.max(...translations.map(r => r.translate))));
    const google = translations.map(r => r.google).filter(Boolean);
    if (google.length) {
      const values = (...keys) => keys.map(k => sum(google, k)).join(" / ");
      lines.push(
        "Requests / fallback / retries  " + values("gtRequests", "gtFallback", "gtRetries"),
        "HTTP 429 / 5xx / other errors  " + values("gt429", "gt5xx", "gtErrors"),
        "Request time / backoff  " + seconds(sum(google, "gtRequestMs")) + " / " + seconds(sum(google, "gtBackoff")),
      );
    }
  }
  const jobs = rows.filter(r => r.refineStart != null);
  if (jobs.length) {
    const returned = jobs.filter(r => r.refineEnd != null);
    const applied = jobs.filter(r => r.upgradeEnd != null);
    lines.push("", "Progressive LaMa · separate from stage totals",
      "Jobs / pending / refined / applied  " + [jobs.length, jobs.length - returned.length,
        returned.filter(r => r.refined).length, applied.length].join(" / "),
      "Queue / inference / total work  " + times("lamaQueue", "lamaRun", "lamaTime"),
      "Upgrade lag after overlay · total  " +
        seconds(applied.reduce((n, r) => n + Math.max(0, r.upgradeEnd - r.end), 0)));
  }
  if (labels === googleStages) lines.push(...describeLiveResources(rows, seconds));
  lines.push("", "Slowest attempts");
  for (const r of [...rows].sort((a, b) => b.total - a.total).slice(0, 5)) {
    const error = ["failed", "limited", "cancelled"].includes(r.outcome) ? " at " + labels[r.lastStage] : "";
    lines.push("#" + r.id + " · " + r.role + " · " + r.outcome + error + " · " + seconds(r.total),
      breakdown(r).filter(s => !s.endsWith("  0.00 s")).join(" · "));
  }
  return lines;
}
