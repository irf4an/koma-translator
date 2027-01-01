import assert from "node:assert/strict";
import { noteBatchLine, finishBatchGroup, readBatchShadow } from "../src/shared/llm-recognition-batch.js";
import { createLiveResourceClock } from "../src/offscreen/live-google-resources.js";
import { createLiveProfile } from "../src/content/live-profile.js";
import { readLamaResources } from "../src/content/live-resources.js";
import { recordLineRun, compareFallback, linkFallbackLine, linkFallbackWords,
  linkFallbackBubble, countFinalFallbacks } from "../src/offscreen/live-recognition.js";
import { beginOcrActivity, endOcrActivity, runLamaInpaintCrops } from "../src/offscreen/lama-inpaint.js";

// One LaMa crop spanning two OCRs and a queued job ending inside an OCR.
let time = 0;
const clock = createLiveResourceClock(() => time);
const first = {}, second = {}, crop = {}, queue = {}, dropped = {};
clock.setOcr(first);
time = 100;
clock.setBlocker("task");
clock.setInference(crop);
time = 120;
const finishWait = clock.queued(queue);
time = 200;
clock.setOcr(null);
time = 320;
const drop = clock.queued(dropped, 1);
time = 400;
clock.setOcr(second);
time = 450;
drop(true);
time = 500;
clock.setInference(null);
clock.setBlocker("ocr");
time = 600;
clock.setOcr(null);
clock.setBlocker(null);
time = 640;
finishWait(false);
assert.equal(first.overlap, 100);
assert.equal(second.overlap, 100);
assert.equal(crop.overlap, 200);
assert.deepEqual(queue, { depth: 0, taskWait: 520, queuedDuringOcr: 280, behindTask: 380, idleGate: 100 });
assert.deepEqual(dropped, { depth: 1, taskWait: 130, queuedDuringOcr: 50, dropped: 1,
  behindTask: 130, idleGate: 0, dropTime: performance.timeOrigin + 450 });

for (const key of ["dropped", "emptyMask", "noModel", "inferenceError", "invalidOutput", "error"]) {
  const turn = { ok: true, lamaDeep: { liveGoogle: { [key]: 1 } } };
  assert.equal(readLamaResources(turn).reason, key);
  assert.equal(readLamaResources({ ...turn, inpaintDataUrl: "PRIVATE" }).reason, undefined);
}
assert.equal(readLamaResources(null).reason, "missing");

time = 0;
const profile = createLiveProfile(() => time);
const rec = { primary: 2, noise: 1, rejectedCalls: 2, rejectedMs: 70, text: "PRIVATE", read: NaN };
const box = { x: 7, y: 10, w: 180, h: 24 };
recordLineRun(rec, box, "en", false, false, undefined, 100, 10);
recordLineRun(rec, { ...box }, "en", false, false, undefined, 100, 20);
recordLineRun(rec, box, "multi", false, false, "alternate", 196, 30);
recordLineRun(rec, box, "en", true, false, undefined, 420, 40);
recordLineRun(rec, box, "multi", false, false, "vertical", 321, 50);
assert.equal(rec.sameBox, 1);
assert.equal(rec.sameBoxMs, 20);
assert.equal(rec.alternateMs, 30);
const next = {};
recordLineRun(next, box, "en", false, false, undefined, 100, 10);
assert.equal(next.sameBox, undefined);
const deep = { liveGoogle: true, ocrPages: 1, grouping: 240, recRuns: 5,
  liveRec: rec, clusterCount: 2, bubbleCount: 1, recognition: 220, recRun: 150,
  google: { regionRead: 200, regionCalls: 2, raw: "PRIVATE", crop: -1, pageRead: NaN } };
for (const lookahead of [false, true]) {
  const page = profile.begin("Google Translate", "ahead");
  page.mark(lookahead ? "lookahead" : "ocr");
  time += lookahead ? 300 : 2000;
  page.network({ background: 1900, rpc: 1850 }, lookahead ? 2100 : undefined);
  page.recognized({ bubbles: [], inpaintJobId: "PRIVATE", deep: {
    ...deep, ocrWork: lookahead ? 1800 : 1700, google: { ...deep.google, overlap: lookahead ? 500 : 0 },
  } });
  page.finish("translated");
  page.refined({ ok: true, lamaDeep: { liveGoogle: lookahead ? dropped : { ...queue, ...crop, emptyMask: 1 } } });
}
const report = profile.report();
assert.match(report, /summed durations  2.30 s/);
assert.match(report, /Foreground  1 \/ 1.70 s \/ 1.70 s \/ 5.0 \/ 0.24 s \/ 2 \/ 100.0 ms/);
assert.match(report, /Lookahead  1 \/ 1.80 s/);
assert.match(report, /With LaMa inference  1 \/ 1.80 s/);
assert.match(report, /Without LaMa inference  1 \/ 1.70 s/);
assert.match(report, /#2 · lookahead · round trip 2.10 s/);
assert.match(report, /Queue full  1 · #2/);
assert.match(report, /Empty mask  1 · #1/);
assert.match(report, /Task wait .*  0.65 s \/ 0.33 s/);
assert.match(report, /Task wait split .*  0.51 s \/ 0.10 s \/ 0.04 s/);
assert.match(report, /Already waiting .*  1 \/ 1 \/ 0/);
assert.match(report, /At eviction .*  0 \/ 0 \/ 0 \/ 1/);
assert.match(report, /Clusters \/ rejected .*  4 \/ 2 \/ 0 \/ 2/);
assert.match(report, /Repeated horizontal .*  2 \/ 0.04 s \/ 0/);
assert.match(report, /EN \/ multilingual calls  6 \/ 4/);
assert.match(report, /Avg inference by width  15.0 ms \/ 30.0 ms \/ 45.0 ms/);
assert.match(report, /Slowest recognition/);
assert.doesNotMatch(report, /PRIVATE|NaN|Infinity/);
assert.equal(profile.report(), report);
profile.reset();
const byok = profile.begin("LLM", "anchor");
byok.recognized({ bubbles: [], deep });
byok.finish("empty");
assert.doesNotMatch(profile.report(), /Google OCR resources|Google LaMa resources|Slowest OCR|Google text recognition/);
console.log("PASS live Google OCR and LaMa timings, overlap, job outcomes and engine isolation");

// Exercise the actual two-slot scheduler. Hold the idle gate closed until
// the oldest job has been evicted. No model or network is needed in Node.
const side = 80;
const rgba = new Uint8ClampedArray(side * side * 4).fill(150);
const lums = new Uint8Array(side * side).fill(150);
const glyph = { x: 30, y: 30, w: 18, h: 18, medH: 14 };
const pixels = Array.from({ length: 20 }, (_, i) => (32 + (i % 5)) * side + 33 + Math.floor(i / 5));
function run(liveGoogle, blobs) {
  const item = { cluster: { ...glyph, blobs }, style: "halo" };
  return runLamaInpaintCrops(rgba, lums, side, side, [item], new Uint8ClampedArray(rgba.length),
    { deep: { liveGoogle } });
}
const empty = {};
await run(empty, []);
assert.equal(empty.emptyMask, 1);
const tasks = [{}, {}, {}];
beginOcrActivity();
const queued = tasks.map(stats => run(stats, [{ ...glyph, pixels }]));
endOcrActivity();
await Promise.all(queued);
assert.equal(tasks[0].dropped, 1);
assert.deepEqual(tasks.map(t => t.depth), [0, 1, 2]);
assert.ok(tasks[0].dropTime > 0);
assert.equal(tasks[1].noModel, 1);
assert.equal(tasks[2].noModel, 1);
console.log("PASS real LaMa queue cap, empty mask and unavailable model diagnostics");

const stats = { alternate: 3, alternateUsed: 2, alternateMs: 25, altRejectedMs: 10, rejectedMs: 15 };
const original = { confidence: 79, text: "PRIVATE" };
const winner = { text: "PRIVATE2" };
compareFallback(stats, "low", original, winner, winner, 0);
const line = {};
linkFallbackLine(winner, line);
const raw = [];
linkFallbackWords([{}, line], raw);
const kept = {}, filtered = {};
linkFallbackBubble(raw, [{line:"0:0:2"}, {line:"0:0:2"}], kept);
linkFallbackBubble(raw, [{line:"0:0:1"}], filtered);
countFinalFallbacks(stats, [kept, filtered]);
const unchanged = { ...original };
compareFallback(stats, "latin", original, unchanged, unchanged, 25);
compareFallback(stats, "shortOnly", original, { text: "" }, original, 25);
assert.equal(stats.altFinal, 1);
assert.equal(stats.c78Kept, 1);
assert.equal(stats.lowKept, 1);
assert.equal(stats.altSame, 1);
assert.equal(stats.altEmpty, 1);
assert.equal(stats.altWinChanged, 1);
assert.ok(Object.values(stats).every(Number.isFinite));
profile.reset();
const turn = profile.begin("Google Translate", "anchor");
turn.recognized({ bubbles: [], deep: { ...deep, liveRec: stats } });
turn.finish("translated");
const fallback = profile.report();
assert.match(fallback, /78–81  3 \/ 2 \/ 66.7% \/ 1 \/ 1/);
assert.match(fallback, /counted once  0.03 s/);
assert.doesNotMatch(fallback, /PRIVATE|NaN|Infinity/);
console.log("PASS recognition comparison, filtered line survival, privacy and cost intersection");

// Nested thresholds use the original English score. A changed line may
// disappear during filtering. Never infer a final change just from a win.
const shadow = { sourceAuto: 1 };
const accepted = [];
for (const confidence of [89, 90, 94, 95, 97, 98, 100]) {
  const before = shadow.alternateMs || 0;
  const primary = { text: "PRIVATE", confidence };
  const alternative = { text: confidence === 100 ? primary.text : "PRIVATE2" };
  const chosen = confidence === 94 ? primary : alternative;
  shadow.alternateMs = before + 20;
  compareFallback(shadow, "shortOnly", primary, alternative, chosen, before, confidence === 98);
  const line = {}, raw = [], bubble = {};
  linkFallbackLine(chosen, line);
  linkFallbackWords([line], raw);
  linkFallbackBubble(raw, [{line:"0:0:1"}], bubble);
  if (confidence !== 95) accepted.push(bubble);
}
compareFallback(shadow, "latin", {confidence:99, text:"PRIVATE"}, winner, winner, 140);
compareFallback(shadow, "shortOnly", {confidence:95, text:"PRIVATE"}, null, winner, 140);
countFinalFallbacks(shadow, accepted);
assert.deepEqual([shadow.shadow90Calls, shadow.shadow95Calls, shadow.shadow98Calls], [6,4,2]);
assert.deepEqual([shadow.shadow90Wins, shadow.shadow90Changes, shadow.shadow90Final, shadow.shadow90Kept], [5,4,4,3]);
assert.equal(shadow.shadow95Kept, 2);
assert.equal(shadow.shadow98Kept, 1);
assert.ok(Object.values(shadow).every(Number.isFinite));
profile.reset();
for (const liveRec of [shadow, { sourceEn: 1 }]) {
  const t = profile.begin("Google Translate", "ahead");
  t.recognized({ bubbles: [], deep: { ...deep, recognition: 1000, liveRec } });
  t.finish("translated");
}
const simulation = profile.report();
assert.ok(simulation.includes("≥90  7 / 1 / 5 / 4 / 4 / 3 / 1 / 0.12 s / 12.0%"));
assert.ok(simulation.includes("English · 1 passes\n  ≥90  0 / 0"));
assert.doesNotMatch(simulation, /PRIVATE|NaN|Infinity/);
console.log("PASS 90/95/98 shadow boundaries, language separation and retained changes");

// L5F.2 only groups within one horizontal primary pass. Widths are actual
// tensor widths, including the normal white margins.
{
  function group(stats, widths, source = "en") {
    const lines = [];
    for (const row of widths) {
      const [width, model = "en", height = 48] = Array.isArray(row) ? row : [row];
      noteBatchLine(lines, model, height, width, 1000, 10);
    }
    finishBatchGroup(stats, lines, source);
  }
  const fixed = {};
  const korean = {};
  group(korean, [[160, "ko"], [160, "ko"]], "ko");
  assert.equal(korean.fixed, 2);
  assert.equal(readBatchShadow(korean).exactKo, 2);
  assert.equal(korean.exactMulti, undefined);
  assert.equal(korean.exactFixedSaved, 1);
  group(fixed, [160, 176, 160, 160, 160]);
  group(fixed, [160]);
  assert.equal(fixed.exact4, 1);
  assert.equal(fixed.exact2, undefined);
  assert.equal(fixed.pad4, 1);
  assert.equal(fixed.pad2, undefined);
  assert.equal(fixed.padPeak, 4 * (3 * 48 * 176 * 4 + 1000));
  assert.equal(fixed.padPixels, 3 * 16 * 48);
  assert.equal(fixed.exactMs, 40);
  const conditional = {};
  group(conditional, [[110, "multi"], [100, "multi"], [110, "en"], [110, "en", 32]], "auto");
  group(conditional, [100, 111], "auto");
  group(conditional, [200, 217], "auto");
  assert.equal(conditional.pad2, 1);
  assert.equal(conditional.padMulti, 2);
  assert.equal(conditional.paddedRows, 1);
  assert.equal(conditional.exact2, undefined);
  assert.equal(conditional.padFixedSaved, undefined);
  const bounded = {};
  group(bounded, Array(200).fill(120));
  assert.equal(bounded.fixed, 128);
  assert.equal(bounded.exact4, 32);
  assert.deepEqual(readBatchShadow({ exact2: 3, pad2: Infinity, pad3: -1, text: "PRIVATE" }), { exact2: 3 });
  profile.reset();
  for (const [stats, calls] of [[fixed, 8], [conditional, 10]]) {
    const t = profile.begin("LLM", "ahead");
    t.recognized({ bubbles: [], deep: { liveLlmRecognition: true, liveRec: { alternate: 1, vertical: 1 },
      liveLlmBatch: stats, recRuns: calls } });
    t.finish("empty");
  }
  const report = profile.report();
  for (const line of [
    "LLM Paddle batching shadow · 2 passes",
    "Primary fixed (EN or KO) / state-dependent / excluded fallback + vertical / untracked  6 / 8 / 4 / 0",
    "Projected Paddle calls / fewer / fewer with fixed model only  15 / 3 / 3",
    "Projected Paddle calls / fewer / fewer with fixed model only  14 / 4 / 3",
    "Grouped EN / multilingual / Korean rows / serial inference  4 / 2 / 0 / 0.06 s",
  ]) assert.ok(report.includes(line), line);
  assert.doesNotMatch(report, /PRIVATE|NaN|Infinity|undefined/);
  profile.reset();
  for (const engine of ["LLM", "Google Translate"]) {
    const t = profile.begin(engine, "ahead");
    t.recognized({ bubbles: [], deep: { liveRec: {}, liveLlmBatch: fixed } });
    t.finish("empty");
  }
  assert.doesNotMatch(profile.report(), /Paddle batching shadow/);
  console.log("PASS live LLM batching shadow boundaries, model isolation, fixed choices, privacy and caps");
}
