import { triggers, confidenceBands, fallbackFields, shadowThresholds } from "../shared/live-fallback.js";

// Compact, numeric copies only. Never keep OCR results, image references,
// provider errors, worker job IDs or document identifiers in the profiler.
function counters(source, fields) {
  const out = {};
  for (const key of fields) {
    const n = source?.[key];
    out[key] = Number.isFinite(n) && n > 0 ? n : 0;
  }
  return out;
}

export function readOcrResources(deep) {
  if (!deep?.liveGoogle) return;
  return counters(deep.google, ["overlap", "inputRead", "crop", "regionCalls", "regionCanvas",
    "regionRead", "regionTensor", "regionRun", "regionPost", "pageRead", "bubbleRead"]);
}

const rejected = ["overlap", "claimed", "empty", "filtered", "noise", "sfx", "sign", "panel", "duplicate"];

export function readRecognition(deep) {
  if (!deep?.liveGoogle || !deep.liveRec) return;
  return recognitionCounters(deep.liveRec);
}

export function recognitionCounters(source) {
  return counters(source, [
    ...fallbackFields,
    "regions", "primary", "fallback", ...rejected, "postFilter", "rejectedCalls", "rejectedMs",
    "ready", "canvas", "read", "tensor", "post", "english", "englishMs", "multi", "multiMs",
    "korean", "koreanMs",
    "small", "smallMs", "medium", "mediumMs", "wide", "wideMs",
    "alternate", "alternateUsed", "alternateMs", "vertical", "tight", "tightUsed",
    "rescue", "rescueUsed", "rescueCalls", "sameBox", "sameBoxMs", "unchecked",
  ]);
}

const reasons = {
  dropped: "Queue full", emptyMask: "Empty mask", noModel: "Model unavailable",
  inferenceError: "Inference failed", invalidOutput: "Invalid output", error: "Worker error",
  missing: "No job or reply", noResult: "No usable crop",
};

export function readLamaResources(response) {
  const source = response?.lamaDeep?.liveGoogle;
  const stats = counters(source, ["overlap", "taskWait", "queuedDuringOcr", "cropIdle", "behindTask", "idleGate"]);
  if (Number.isInteger(source?.depth) && source.depth >= 0) stats.depth = source.depth;
  if (!response?.ok || !response.inpaintDataUrl) {
    stats.reason = !source ? "missing" : Object.keys(reasons).find(k => source[k] === 1) || "noResult";
  }
  return stats;
}

const total = (rows, field, key) => rows.reduce((n, r) => n + (r[field]?.[key] || 0), 0);
const trip = r => r.aheadRoundTrip ?? r.ocr ?? 0;

function describeShadow(rows, seconds) {
  const lines = ["", "Adaptive fallback shadow · short-only EN, no calls skipped",
    "Confidence ≥ · eligible / failed / wins / changed wins / final wins / changed kept / CJK flips / inference / % recognition"];
  for (const [name, passes] of [
    ["Auto", rows.filter(r => r.rec.sourceAuto)],
    ["English", rows.filter(r => r.rec.sourceEn)],
    ["Other source", rows.filter(r => !r.rec.sourceAuto && !r.rec.sourceEn)],
  ]) {
    if (!passes.length) continue;
    const recognition = total(passes, "deep", "recognition");
    lines.push(name + " · " + passes.length + " passes");
    for (const limit of shadowThresholds) {
      const n = field => total(passes, "rec", "shadow" + limit + field);
      const ids = passes.filter(r => r.rec["shadow" + limit + "Kept"]).map(r => "#" + r.id);
      lines.push("  ≥" + limit + "  " + [n("Calls") + n("Failed"), n("Failed"), n("Wins"), n("Changes"),
        n("Final"), n("Kept"), n("Flip"), seconds(n("Ms")),
        recognition ? (100 * n("Ms") / recognition).toFixed(1) + "%" : "—"].join(" / "));
      if (ids.length) lines.push("    Changed lines retained on " + ids.slice(0, 10).join(", "));
    }
  }
  lines.push("Thresholds overlap. Inference is potential work saved. Later decisions are not replayed.");
  return lines;
}

function describeRecognition(rows, seconds) {
  if (!rows.length) return [];
  const n = k => total(rows, "rec", k);
  const d = k => total(rows, "deep", k);
  const counts = (...keys) => keys.map(n).join(" / ");
  const times = (...keys) => keys.map(k => seconds(n(k))).join(" / ");
  const mean = k => n(k) ? (n(k + "Ms") / n(k)).toFixed(1) + " ms" : "—";
  const buckets = labels => Object.entries(labels).filter(([k]) => n(k + "Calls")).map(([k, label]) => {
    const calls = n(k + "Calls"), wins = n(k + "Wins");
    return label + "  " + [calls, wins, (100 * wins / calls).toFixed(1) + "%", n(k + "Changes"),
      n(k + "Kept"), seconds(n(k + "Ms"))].join(" / ");
  });
  const widths = model => ["small", "medium", "wide"].map(size => {
    const key = model + size;
    return n(key) + " × " + mean(key);
  }).join(" / ");
  const lines = [
    "", "Google text recognition · " + rows.length + " passes, nested times",
    "Detected lines / AI regions / primary clusters / recovery clusters  " +
      [d("lineCount"), n("regions"), n("primary"), n("fallback")].join(" / "),
    "Clusters / rejected / removed after OCR / final bubbles  " +
      [d("clusterCount"), rejected.reduce((v, k) => v + n(k), 0), n("postFilter"), d("bubbleCount")].join(" / "),
    "Rejected · overlap / claimed / empty / filtered / noise  " + counts(...rejected.slice(0, 5)),
    "Rejected · SFX / sign / panel / duplicate  " + counts(...rejected.slice(5)),
    "Rejected clusters · Paddle calls / inference  " + n("rejectedCalls") + " / " + seconds(n("rejectedMs")),
    "Tesseract clusters / calls / time  " + [d("tessClusters"), d("tessCalls"), seconds(d("tessTime"))].join(" / "),
    "Paddle calls / model ready / canvas / read / tensor / inference / post  " +
      [d("recRuns"), times("ready", "canvas", "read", "tensor"), seconds(d("recRun")), times("post")].join(" / "),
    "EN / multilingual calls  " + counts("english", "multi") + " · avg inference  " + mean("english") + " / " + mean("multi"),
    ...(n("korean") ? ["Korean calls  " + n("korean") + " · avg inference  " + mean("korean")] : []),
    "Tensor width ≤128 / 129–320 / >320 px · calls  " + counts("small", "medium", "wide"),
    "Avg inference by width  " + ["small", "medium", "wide"].map(mean).join(" / "),
    "Other model · calls / selected / inference  " + counts("alternate", "alternateUsed") + " / " + times("alternateMs"),
    "Vertical calls / tighter retries / selected  " + counts("vertical", "tight", "tightUsed"),
    "Inverted clusters / selected / calls  " + counts("rescue", "rescueUsed", "rescueCalls"),
    "Repeated horizontal box + model + polarity · calls / inference / unchecked  " +
      [n("sameBox"), times("sameBoxMs"), n("unchecked")].join(" / "),
    "", "Google recognition fallback · horizontal lines",
    "Alternative text · changed / identical / empty / failed  " + counts("altChanged", "altSame", "altEmpty", "altFailed"),
    "Selected / changed winners  " + counts("alternateUsed", "altWinChanged"),
    "In final bubbles · selected lines / changed winners / bubbles  " + counts("altFinal", "altFinalChanged", "altFinalBubbles"),
    "Alternative calls inside rejected clusters / inference  " + n("altRejected") + " / " + times("altRejectedMs"),
    "Alternative or rejected inference · counted once  " + seconds(n("alternateMs") + n("rejectedMs") - n("altRejectedMs")),
    "Trigger · comparisons / wins / win rate / changed wins / changed kept / inference",
    ...buckets(triggers),
    "Primary confidence · same columns",
    ...buckets(confidenceBands),
    "Kept means ≥1 word survived. Selection does not measure accuracy.",
    ...describeShadow(rows, seconds),
    "Width ≤128 / 129–320 / >320 px · calls × avg inference",
    "EN  " + widths("english"), "Multilingual  " + widths("multi"),
    ...(n("korean") ? ["Korean  " + widths("korean")] : []), "",
    "Slowest recognition · cluster time / Paddle inference / calls / other model / repeats / rejected calls / final bubbles",
  ];
  for (const { id, deep, rec, texts } of rows.filter(r => r.deep.recognition)
    .sort((a, b) => b.deep.recognition - a.deep.recognition).slice(0, 5)) {
    lines.push("#" + id + "  " + [seconds(deep.recognition), seconds(deep.recRun || 0), deep.recRuns || 0,
      rec.alternate, rec.sameBox, rec.rejectedCalls, texts].join(" / "),
      "  Canvas + read / tensor / post / Tesseract  " + [rec.canvas + rec.read, rec.tensor, rec.post, deep.tessTime || 0]
        .map(seconds).join(" / ") + " · narrow / medium / wide  " + [rec.small, rec.medium, rec.wide].join(" / "));
  }
  return lines;
}

function compare(label, rows, seconds) {
  const n = rows.length;
  if (!n) return label + "  0";
  const work = rows.map(r => r.deep.ocrWork || 0).sort((a, b) => a - b);
  const calls = total(rows, "resources", "regionCalls");
  const read = calls ? (total(rows, "resources", "regionRead") / calls).toFixed(1) + " ms" : "—";
  return label + "  " + [n, seconds(total(rows, "deep", "ocrWork") / n),
    seconds(work[Math.ceil(.95 * n) - 1]), (total(rows, "deep", "recRuns") / n).toFixed(1),
    seconds(total(rows, "deep", "grouping") / n), calls, read].join(" / ");
}

function slowPass(r, seconds) {
  const d = r.deep, m = r.resources;
  const parts = [
    ["Image fetch", r.network?.image], ["Worker queue", d.queue], ["Decode", d.decode],
    ["Canvas", d.canvas], ["Detection", d.lines], ["Grouping", d.grouping],
    ["Bubbles", d.bubbles], ["Recognition", d.recognition], ["Contours", d.contours],
    ["Fast inpaint", d.mask],
    ["Outside worker", trip(r) - (d.ocrWork || 0) - (d.queue || 0) - (r.network?.image || 0)],
  ];
  const label = r.aheadRoundTrip == null ? "foreground" : "lookahead";
  return [
    "#" + r.id + " · " + label + " · round trip " + seconds(trip(r)) +
      " · work " + seconds(d.ocrWork || 0) + " · LaMa overlap " + seconds(m.overlap),
    parts.filter(([, value]) => value >= 5).sort((a, b) => b[1] - a[1])
      .map(([name, value]) => name + " " + seconds(value)).join(" · "),
    "Regions " + m.regionCalls + " · re-detection " + seconds(d.localLines || 0) +
      " · region read " + seconds(m.regionRead) + " · recognition calls " + (d.recRuns || 0) +
      " · bubbles " + r.texts,
  ];
}

export function describeLiveResources(rows, seconds) {
  const passes = rows.filter(r => r.resources);
  const lines = [];
  if (passes.length) {
    const ms = key => total(passes, "resources", key);
    const times = (...keys) => keys.map(key => seconds(ms(key))).join(" / ");
    lines.push("", "Google OCR resources · consumed passes, nested times",
      "Passes / avg work / P95 work / rec calls per pass / avg grouping / region calls / read per call",
      compare("Foreground", passes.filter(r => r.aheadRoundTrip == null), seconds),
      compare("Lookahead", passes.filter(r => r.aheadRoundTrip != null), seconds),
      compare("With LaMa inference", passes.filter(r => r.resources.overlap > 0), seconds),
      compare("Without LaMa inference", passes.filter(r => !r.resources.overlap), seconds),
      "OCR during LaMa inference  " + seconds(ms("overlap")),
      "Input / page detector / bubble detector readback  " + times("inputRead", "pageRead", "bubbleRead"),
      "Region crop prep / re-detection  " + seconds(ms("crop")) + " / " + seconds(total(passes, "deep", "localLines")),
      "Region canvas / read / tensor / inference / post  " +
        times("regionCanvas", "regionRead", "regionTensor", "regionRun", "regionPost"),
      "", "Slowest OCR round trips · completed, before overlap deductions");
    for (const r of passes.sort((a, b) => trip(b) - trip(a)).slice(0, 3)) lines.push(...slowPass(r, seconds));
    lines.push(...describeRecognition(passes.filter(r => r.rec), seconds));
  }

  const jobs = rows.filter(r => r.lama);
  if (jobs.length) {
    const t = key => seconds(total(jobs, "lama", key));
    const overlap = jobs.filter(r => r.lama.overlap > 0);
    const dropped = jobs.filter(r => r.lama.reason === "dropped");
    const missed = jobs.filter(r => !r.refined);
    lines.push("", "Google LaMa resources · returned jobs",
      "Task wait incl. dropped / during OCR / crop idle wait  " + [t("taskWait"), t("queuedDuringOcr"), t("cropIdle")].join(" / "),
      "Inference overlapping OCR · jobs / time  " + overlap.length + " / " + t("overlap"),
      "Queue overlap can include another running job. Timings share the offscreen worker.",
      "No refinement / refined awaiting or missing upgrade  " + missed.length + " / " +
        jobs.filter(r => r.refined && r.upgradeEnd == null).length);
    for (const [reason, label] of Object.entries(reasons)) {
      const group = missed.filter(r => r.lama.reason === reason);
      if (group.length) lines.push("  " + label + "  " + group.length + " · " +
        group.slice(0, 5).map(r => "#" + r.id).join(", "));
    }
    if (dropped.length) lines.push("Dropped task wait  " + seconds(total(dropped, "lama", "taskWait")));
    const queued = jobs.filter(r => r.lama.depth != null);
    if (queued.length) {
      const depth = [0, 1, 2].map(i => queued.filter(r => r.lama.depth === i).length);
      lines.push("Already waiting at enqueue · 0 / 1 / 2 jobs  " + depth.join(" / "),
        "Task wait split · behind LaMa / OCR idle gate / other  " +
          [t("behindTask"), t("idleGate"), seconds(queued.reduce((v, { lama }) =>
            v + Math.max(0, lama.taskWait - lama.behindTask - lama.idleGate), 0))].join(" / "));
    }
    if (dropped.length) {
      const categories = ["visible", "left", "unseen", "unknown"];
      lines.push("At eviction · visible / left view / not yet seen / unknown  " +
        categories.map(k => dropped.filter(r => r.lama.visibility === k).length).join(" / "));
      for (const { id, lama } of dropped.slice(0, 10)) {
        lines.push("#" + id + " · " + lama.visibility + " · queued " + seconds(lama.taskWait) +
          " · behind LaMa " + seconds(lama.behindTask) + " · OCR gate " + seconds(lama.idleGate));
      }
    }
    const refined = jobs.filter(r => r.refined).sort((a, b) => (b.deep.lamaTime || 0) - (a.deep.lamaTime || 0));
    if (refined.length) lines.push("Slowest refinements · task wait / inference / job time / lag after overlay",
      ...refined.slice(0, 5).map(r => "#" + r.id + "  " + [seconds(r.lama.taskWait), seconds(r.deep.lamaRun || 0),
        seconds(r.deep.lamaTime || 0), r.upgradeEnd == null ? "—" : seconds(Math.max(0, r.upgradeEnd - r.end))].join(" / ")));
    const slow = jobs.filter(r => r.lama.taskWait + r.lama.cropIdle >= 5)
      .sort((a, b) => (b.lama.taskWait + b.lama.cropIdle) - (a.lama.taskWait + a.lama.cropIdle));
    if (slow.length) lines.push("Longest LaMa waits · task / during OCR / crop idle",
      ...slow.slice(0, 3).map(({ id, lama }) => "#" + id + "  " +
        [lama.taskWait, lama.queuedDuringOcr, lama.cropIdle].map(seconds).join(" / ")));
  }
  return lines;
}
