import { triggers } from "../shared/live-fallback.js";
import { recognitionCounters } from "./live-resources.js";
import { readBatchShadow, describeBatchShadow } from "../shared/llm-recognition-batch.js";
import { visibleMs as visible } from "./live-llm-reading.js";

// Worker and content documents have different time origins. Keep only
// relative times and numeric counters on the existing bounded profile rows.
export function readLlmRecognition(deep, waitStart) {
  if (!deep?.liveLlmRecognition || !deep.liveRec) return;
  const rec = recognitionCounters(deep.liveRec);
  rec.batch = readBatchShadow(deep.liveLlmBatch);
  const { startTime, verticalMs, tightMs } = deep.liveRec;
  if (Number.isFinite(startTime)) rec.start = startTime - performance.timeOrigin;
  rec.waitStart = waitStart;
  rec.verticalMs = Number.isFinite(verticalMs) && verticalMs > 0 ? verticalMs : 0;
  rec.tightMs = Number.isFinite(tightMs) && tightMs > 0 ? tightMs : 0;
  return rec;
}

function overlap(start, end, from, to) {
  return Math.max(0, Math.min(end, to) - Math.max(start, from));
}

function measure(row) {
  const { rec, deep, pipelineStats: job } = row;
  const ahead = row.aheadRoundTrip != null;
  const jobStart = ahead ? job?.usedOcrStart : rec.waitStart;
  const jobEnd = jobStart + (ahead ? row.aheadRoundTrip : row.ocr);
  const start = rec.start;
  const end = start + (deep.recognition || 0);
  // A small clock quantization difference between contexts is possible.
  if (!Number.isFinite(start) || !Number.isFinite(jobEnd) ||
      start < jobStart - 2 || end > jobEnd + 2) return;
  const during = ahead ? overlap(start, end, jobStart, jobStart + (job.usedOverlap || 0)) : 0;
  const blocking = overlap(start, end, rec.waitStart, jobEnd);
  const seen = visible(row, Math.max(start, rec.waitStart), Math.min(end, jobEnd));
  return { row, ahead, during, blocking, seen, wait: Math.max(0, jobEnd - rec.waitStart) };
}

// Local what-if only. Hold the selection, worker start and provider gate
// fixed. A ready lookahead cannot move the overlay earlier. Never propagate
// potential savings to later pages or count an invisible overlay tail.
function estimate(samples, fraction, seconds) {
  let work = 0, earlier = 0, visibleGain = 0;
  for (const { row, wait } of samples) {
    if (row.outcome !== "translated") continue;
    const saved = (row.deep.recRun || 0) * fraction;
    const gain = Math.max(0, Math.min(saved, wait) - (row.gate || 0));
    work += saved;
    earlier += gain;
    visibleGain += visible(row, row.end - gain, row.end);
  }
  return "Paddle inference −" + fraction * 100 + "%  " + [work, earlier, visibleGain].map(seconds).join(" / ");
}

export function describeLlmRecognition(done, seconds) {
  const rows = done.filter(r => r.rec);
  if (!rows.length) return [];
  const sum = (key, source = "rec") => rows.reduce((n, r) => n + (r[source][key] || 0), 0);
  const d = key => sum(key, "deep");
  const counts = (...keys) => keys.map(k => sum(k)).join(" / ");
  const times = (...keys) => keys.map(k => seconds(sum(k))).join(" / ");
  const pair = (calls, ms) => calls + " / " + seconds(ms);
  const samples = rows.map(measure).filter(Boolean);
  const phase = group => [group.length, ...["during", "blocking", "seen"].map(key =>
    seconds(group.reduce((n, s) => n + s[key], 0)))].join(" / ");
  const lines = [
    "", "LLM deep text recognition · " + rows.length + " completed passes",
    "Detected lines / primary clusters / recovery clusters / final bubbles  " +
      [d("lineCount"), sum("primary"), sum("fallback"), d("bubbleCount")].join(" / "),
    "Cluster recognition / Paddle inference  " + [seconds(d("recognition")), seconds(d("recRun"))].join(" / "),
    "Model ready / crop + resize / pixel read / tensor / decode  " + times("ready", "canvas", "read", "tensor", "post"),
    "Paddle calls  " + d("recRuns") + " · EN calls / inference  " + pair(sum("english"), sum("englishMs")) +
      " · multilingual  " + pair(sum("multi"), sum("multiMs")) +
      (sum("korean") ? " · Korean  " + pair(sum("korean"), sum("koreanMs")) : ""),
    "Width ≤128 / 129–320 / >320 px · calls then inference  " +
      counts("small", "medium", "wide") + " · " + times("smallMs", "mediumMs", "wideMs"),
    "Horizontal primary · calls / inference  " + pair(d("recRuns") - sum("alternate") - sum("vertical"),
      Math.max(0, d("recRun") - sum("alternateMs") - sum("verticalMs"))),
    "Horizontal fallback · calls / inference  " + pair(sum("alternate"), sum("alternateMs")),
    "Vertical incl. retries · calls / inference  " + pair(sum("vertical"), sum("verticalMs")),
    "Tighter retries / selected / inference  " + counts("tight", "tightUsed") + " / " + times("tightMs"),
    "Polarity rescues / selected / calls  " + counts("rescue", "rescueUsed", "rescueCalls"),
    "Tesseract clusters / calls / time  " + d("tessClusters") + " / " + pair(d("tessCalls"), d("tessTime")),
    "Rejected clusters · Paddle calls / inference  " + pair(sum("rejectedCalls"), sum("rejectedMs")),
    "", "LLM recognition fallback · horizontal second model",
    "Selected / changed winners / changed kept / failed  " + counts("alternateUsed", "altWinChanged", "altFinalChanged", "altFailed"),
    "Trigger · comparisons / selected / changed kept / inference",
  ];
  for (const [key, label] of Object.entries(triggers)) {
    if (sum(key + "Calls")) lines.push(label + "  " + counts(key + "Calls", key + "Wins", key + "Kept") + " / " + times(key + "Ms"));
  }
  lines.push("Changed kept means a changed winner retained ≥1 word in final bubbles. Accuracy is unverified.",
    "", "LLM recognition timing · nested in OCR, never add to elapsed time",
    "Passes / during LLM / blocking OCR wait / visible during blocking",
    "Foreground  " + phase(samples.filter(s => !s.ahead)),
    "Lookahead  " + phase(samples.filter(s => s.ahead)),
    "Visible blocking · translated pages  " + samples.filter(s => s.seen > 0).length +
      " · unaligned passes  " + (rows.length - samples.length),
    "What-if · translated pages only · work saved / earlier overlays / visible wait saved",
    estimate(samples, .10, seconds), estimate(samples, .25, seconds),
    "Fixed selection and gate availability. Estimates exclude downstream effects.",
    "Slowest recognition · cluster time / inference / calls / fallback calls / during LLM / blocking / visible");
  for (const { row, during, blocking, seen } of samples.sort((a, b) =>
    (b.row.deep.recognition || 0) - (a.row.deep.recognition || 0)).slice(0, 5)) {
    const { id, deep, rec } = row;
    lines.push("#" + id + "  " + [seconds(deep.recognition || 0), seconds(deep.recRun || 0), deep.recRuns || 0,
      rec.alternate, seconds(during), seconds(blocking), seconds(seen)].join(" / "));
  }
  return lines.concat(describeBatchShadow(rows, seconds));
}
