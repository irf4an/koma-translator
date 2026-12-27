import assert from "node:assert/strict";
import { createLiveProfile } from "../src/content/live-profile.js";

let time = 120;
const live = createLiveProfile(() => time);
assert.equal(live.report(), "");
const first = live.begin("Google Translate", "ahead", 0);
time = 200;
first.mark("encode");
time = 300;
first.mark("cache");
time = 310;
first.mark("ocr");
first.fallback();
first.network({ background: 970, image: 650, attempts: 2, headers: 500, body: 100,
  bytes: 1048576, encode: 40, setup: 20, rpc: 300, url: "PRIVATE" });
time = 1310;
assert.match(live.report(), /In progress #1 · OCR round trip 1.00 s/);
first.recognized({
  bubbles: [{ text: "PRIVATE" }], inpaintJobId: "PRIVATE",
  deep: { ocrPages: 1, ocrWork: 200, queue: 50, lines: 120, ignored: "PRIVATE" },
});
const diagnostic = first.translation();
diagnostic.input([{ text: "PRIVATE" }]);
const response = Promise.resolve({ ok: true, status: 200, json: ["PRIVATE"], googleTiming: { headers: 140, body: 20 } });
assert.equal(diagnostic.request("gtBatch", () => response, 1), response);
time = 1510;
await response;
first.mark("overlay");
time = 1600;
first.finish("translated");
assert.match(live.report(), /Jobs .*  1 \/ 1 \/ 0 \/ 0/);
time = 2800;
first.refined({ ok: true, inpaintDataUrl: "PRIVATE", lamaDeep: { lamaRun: 1300, lamaTime: 1450 } });
time = 2900;
first.upgraded();
const hit = live.begin("Google Translate", "anchor");
time += 50;
hit.finish("cached");
const llm = live.begin("LLM", "manual");
llm.translation();
llm.llmRequests([{ status: 429, headers: 450, body: 40, provider: "PRIVATE" }]);
time += 500;
llm.finish("limited");
const report = live.report();
assert.doesNotMatch(report, /PRIVATE/);
assert.match(report, /Fresh \(1\)  1.60 s/);
assert.match(report, /Cache hits \(1\)  0.05 s/);
assert.match(report, /summed durations  1.65 s/);
assert.match(report, /Background pacing  0.12 s/);
assert.match(report, /Queue \/ work  0.05 s \/ 0.20 s/);
assert.match(report, /Headers \/ body \/ Base64  0.50 s \/ 0.10 s \/ 0.04 s/);
assert.match(report, /Content ↔ background  0.03 s/);
assert.match(report, /Background ↔ offscreen  0.05 s/);
assert.match(report, /Image payload  1.00 MiB/);
assert.match(report, /API latency P50 .*200 ms \/ 200 ms/);
assert.match(report, /Timed .*  1 \/ 0.14 s \/ 0.02 s/);
assert.match(report, /HTTP latency .*  0.49 s \/ 0.49 s \/ 0.49 s/);
assert.match(report, /Request time \/ backoff  0.20 s \/ 0.00 s/);
assert.match(report, /Upgrade lag after overlay · total  1.30 s/);
assert.match(report, /LLM\n[\s\S]*limited at Translation/);
assert.doesNotMatch(report.split("\nLLM\n")[1], /Requests|Google/);
const pending = live.begin("LLM", "behind");
live.reset();
pending.finish("cancelled");
first.upgraded();
assert.equal(live.report(), "");
for (let i = 0; i < 201; i++) live.begin("LLM", "anchor").finish("empty");
assert.match(live.report(), /no text  0 \/ 0 \/ 200/);
console.log("PASS live profiler stages, cache, engine separation, asynchronous LaMa, privacy, reset and bounds");

// Browser events with a deterministic performance clock. Pacing spans an exit,
// a hidden tab interrupts the next interval, and an ahead page is ready early.
let io;
globalThis.document = new EventTarget();
globalThis.IntersectionObserver = class {
  constructor(handler) { io = this; this.handler = handler; }
  observe() {}
  disconnect() { this.disconnected = true; }
  takeRecords() { return []; }
  show(target, visible) {
    this.handler([{ target, isIntersecting: visible, intersectionRatio: Number(visible), time }]);
  }
};
live.reset();
time = 0;
const [a, b, c, d] = Array.from({ length: 4 }, () => ({ isConnected: true }));
live.viewport.watch([a, b, c, d].map(el => ({ el })));
io.show(a, true);
time = 500;
live.viewport.select(a, time);
time = 550;
io.show(a, false);
time = 620;
const active = live.begin("LLM", "anchor", 500, a);
time = 800;
io.show(a, true);
time = 900;
document.hidden = true;
document.dispatchEvent(new Event("visibilitychange"));
time = 3000;
document.hidden = false;
document.dispatchEvent(new Event("visibilitychange"));
time = 3100;
assert.match(live.report(), /Visible pending #1  0.75 s/);
active.finish("translated");
live.begin("LLM", "ahead", time, b).finish("translated");
const later = live.begin("LLM", "ahead", time, c);
time = 3200;
io.show(b, true);
io.show(c, true);
time = 3300;
later.finish("cached");
live.begin("LLM", "ahead", time, d).finish("translated");
time = 4500;
io.show(c, false);
const reading = live.report();
assert.match(reading, /Ready on entry  1 \/ 3 \(33.3%\)/);
assert.match(reading, /Ahead ready \/ seen \/ processed  1 \/ 2 \/ 3/);
assert.match(reading, /Visible wait · total  0.85 s/);
assert.match(reading, /Before selection \/ processing  0.50 s \/ 0.35 s/);
assert.match(reading, /visibility interrupted  2 \/ 1/);
live.reset();
assert.ok(io.disconnected);
assert.equal(live.report(), "");
console.log("PASS viewport waits across pacing, scrolling, tab visibility, cache, lookahead and reset");

// A,C,B,D enter the viewport in a different order from processing.
{
  time = 0;
  live.viewport.watch([a, b, c, d].map(el => ({ el })));
  io.show(a, true);
  const first = live.begin("LLM", "anchor", time, a);
  time = 1000;
  first.finish("translated");
  const second = live.begin("LLM", "ahead", time, b);
  second.llmPacing("nominal", 350);
  second.mark("lookahead");
  time = 1100;
  second.network(null, 1100);
  second.mark("gate");
  time = 1150;
  second.translation();
  time = 1500;
  second.finish("translated");
  const third = live.begin("LLM", "ahead", time, c);
  third.llmPacing("nominal", 350);
  third.mark("lookahead");
  time = 2000;
  io.show(c, true);
  third.network(null, 700);
  third.translation();
  time = 2300;
  third.finish("translated");
  const fourth = live.begin("LLM", "ahead", time, d);
  time = 2400;
  fourth.finish("cached");
  live.llmWindowIdle(true);
  time = 3000;
  io.show(b, true);
  live.llmWindowIdle(true);
  time = 5000;
  io.show(d, true);
  const report = live.report();
  assert.equal(report, live.report());
  assert.ok(report.includes("Entry interval (3)  1.67 s / 2.00 s / 2.00 s / 2.00 s"));
  assert.ok(report.includes("headroom (2)  2.05 s / 1.50 s / 2.60 s / 2.60 s"));
  assert.ok(report.includes("mean processing  2 / 1.50 s / 0.65 s"));
  assert.ok(report.includes("Startup (first two seen) · ready / seen  0 / 2 · total  1.30 s"));
  assert.ok(report.includes("Steady state (later entries) · ready / seen  2 / 2 · total  0.00 s"));
  assert.ok(report.includes("longest / ongoing  1 / 2.60 s / 2.60 s / 2.60 s"));
  assert.ok(report.includes("absorbed by waits  2 / 0.70 s / 0.50 s"));
  assert.ok(report.includes("Estimated processing time recovered  0.20 s"));
  assert.ok(report.includes("summed durations  2.40 s"));
  time = 5200;
  live.viewport.setEnabled(false);
  time = 7200;
  live.viewport.setEnabled(true);
  live.llmWindowIdle(true);
  time = 7400;
  live.llmWindowIdle(false);
  assert.ok(live.report().includes("longest / ongoing  2 / 3.00 s / 2.80 s / 0.00 s"));
  live.reset();
}

{
  time = 0;
  live.viewport.watch([a, b, c, d].map(el => ({ el })));
  io.show(a, true);
  live.begin("LLM", "anchor", time, a).finish("translated");
  live.begin("LLM", "ahead", time, b).finish("translated");
  live.llmWindowIdle(true);
  time = 500;
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  time = 20500;
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  io.show(b, true);
  io.show(c, true);
  live.begin("LLM", "ahead", time, c).finish("cached");
  time = 20600;
  io.show(d, true);
  live.begin("LLM", "manual", time, d).finish("translated");
  const report = live.report();
  assert.ok(report.includes("Simultaneous / interrupted intervals  1 / 1"));
  assert.ok(report.includes("Headroom excluded across interruptions  1"));
  assert.ok(report.includes("longest / ongoing  1 / 0.50 s / 0.50 s / 0.00 s"));
  assert.ok(report.includes("Steady state (later entries) · ready / seen  1 / 1"));
  assert.doesNotMatch(report, /NaN|Infinity|undefined/);
  live.reset();
  for (let i = 0; i < 201; i++) live.begin("LLM", "ahead").finish("empty");
  assert.match(live.report(), /Startup outside retained history/);
  live.reset();
}
console.log("PASS live LLM reading pace, headroom, startup split, idle and pacing estimates");

{
  live.reset();
  time = 0;
  live.viewport.watch([a, b, c, d].map(el => ({ el })), true);
  function result(start, recognition, recRun) {
    return { bubbles: [{}], deep: {
      liveLlmRecognition: true, recognition, recRun, recRuns: 3, lineCount: 2,
      liveRec: { startTime: performance.timeOrigin + start, primary: 1, english: 2, multi: 1,
        englishMs: recRun - 100, multiMs: 100, alternate: 1, alternateMs: 100, alternateUsed: 1,
        altWinChanged: 1, altFinalChanged: 1, blankCalls: 1, blankWins: 1, blankKept: 1, blankMs: 100,
        secret: "PRIVATE", rawText: "PRIVATE", tensor: Infinity },
    } };
  }
  const front = live.begin("LLM", "anchor", time, a);
  front.mark("ocr");
  time = 300;
  io.show(a, true);
  time = 500;
  io.show(a, false);
  time = 700;
  io.show(a, true);
  time = 1000;
  front.recognized(result(100, 800, 600));
  front.mark("gate");
  time = 1050;
  front.translation();
  time = 2000;
  io.show(b, true);
  front.mark("overlay");
  time = 2100;
  front.finish("translated");
  const ahead = live.begin("LLM", "ahead", time, b);
  ahead.mark("lookahead");
  time = 2700;
  ahead.pipeline("usedOcrStart", 1100);
  ahead.pipeline("usedOverlap", 900);
  ahead.network({}, 1600);
  ahead.recognized(result(1400, 1100, 800));
  ahead.translation();
  time = 3000;
  io.show(b, false);
  time = 3600;
  ahead.finish("translated");
  const ready = live.begin("LLM", "ahead", time, c);
  ready.mark("lookahead");
  ready.pipeline("usedOcrStart", 2800);
  ready.pipeline("usedOverlap", 600);
  ready.network({}, 600);
  ready.recognized(result(2900, 400, 200));
  ready.translation();
  time = 3900;
  ready.finish("translated");
  const badClock = live.begin("LLM", "ahead", time, d);
  badClock.mark("ocr");
  badClock.recognized(result(10, 300, 200));
  badClock.finish("empty");
  const report = live.report();
  for (const line of [
    "LLM deep text recognition · 4 completed passes",
    "Horizontal primary · calls / inference  8 / 1.40 s",
    "Empty EN  4 / 4 / 4 / 0.40 s",
    "Foreground  1 / 0.00 s / 0.80 s / 0.40 s",
    "Lookahead  2 / 1.00 s / 0.40 s / 0.40 s",
    "Visible blocking · translated pages  2 · unaligned passes  1",
    "Paddle inference −10%  0.16 s / 0.09 s / 0.01 s",
    "Paddle inference −25%  0.40 s / 0.30 s / 0.10 s",
  ]) assert.ok(report.includes(line), line);
  assert.doesNotMatch(report, /PRIVATE|Infinity|NaN|undefined|Google text recognition/);
  live.reset();
  assert.equal(live.report(), "");
  console.log("PASS LLM recognition overlap, interrupted visibility, ready OCR, fixed gate estimates and privacy");
}

{
  time = 0;
  live.viewport.watch([a,b,c,d].map(el => ({ el })), true);
  const epoch = performance.timeOrigin;
  const metrics = { provider: "groq", prompts: [{ first: 0, compact: 1, length: 1000, instructions: 500, dialogue: 300, previous: 150,
    glossary: 20, texts: 8, raw: "PRIVATE" }], promptChars: 1000, background: 900, rpc: 920 };
  const first = live.begin("LLM", "anchor", time, a);
  first.translation();
  time = 300;
  io.show(a, true);
  time = 700;
  io.show(a, false);
  time = 1200;
  io.show(a, true);
  time = 6000;
  first.llmRequests([
    { status: 503, startedAt: epoch, headers: 500, retryMs: 1000, backoffAt: epoch + 500, backoff: 1000 },
    { status: 200, startedAt: epoch + 1500, headers: 4400, bodyAt: epoch + 5900, body: 100,
      input: 440, output: 120, cached: 0, reasoning: 20, raw: "PRIVATE" },
  ], { ...metrics, background: 6000, rpc: 6000 });
  first.mark("overlay");
  time = 6100;
  first.finish("translated");
  const second = live.begin("LLM", "ahead", time, b);
  second.translation();
  time = 7800;
  io.show(b, true);
  time = 8100;
  second.llmRequests([{ status: 200, startedAt: epoch + 6100, headers: 2000, input: 460, reasoning: "PRIVATE" }],
    { ...metrics, background: 2000, rpc: 2000 });
  second.mark("overlay");
  time = 8200;
  second.finish("translated");
  const third = live.begin("LLM", "ahead", time, c);
  third.translation();
  time = 9200;
  third.llmRequests([{ status: 200, startedAt: epoch + 8200, headers: 1000, input: -1, output: Infinity }],
    { ...metrics, background: 1000, rpc: 1000 });
  third.mark("overlay");
  time = 9300;
  third.finish("translated");
  time = 9800;
  io.show(c, true);
  const report = live.report();
  for (const line of [
    "Dialogue / prior context / glossary / instructions / JSON framing  900 / 450 / 60 / 1500 / 90",
    "Input  2 / 900 / 440 / 460", "Cached input  1 / 0 / 0 / 0", "Reasoning  1 / 20 / 20 / 20",
    "Texts 6–10  3 / 2.00 s / 4.50 s / 1", "Input tokens 401–600  2 / 2.00 s / 4.50 s / 1",
    "Entered before / during / after translation  0 / 2 / 1",
    "Visible during translation · pages / time / share of visible wait  2 / 5.50 s / 96.5%",
    "Visible headers / body + JSON / backoff · aligned only  4.90 s / 0.10 s / 0.50 s",
    "Visible repeat HTTP incl. missing items · subset, excluding backoff  4.50 s",
    "Visible time in successful HTTP ≥3 s · subset  4.50 s",
    "LLM spike & retry diagnostics · groq",
    "Slow (≥3 s) / successful HTTP / longest streak  1 / 3 / 1",
    "Live retry · calls / translated / suppressed attempts  1 / 1 / 0",
    "Failed HTTP before retry / planned delay / observed backoff  0.50 s / 1.00 s / 1.00 s",
    "Compact / full prompts / calls with invalid output  3 / 0 / 0",
    "Visible pacing + gate / OCR wait / translation / other  0.00 s / 0.00 s / 5.50 s / 0.20 s",
    "Ahead translation before first entry · uninterrupted only  2.70 s",
    "Observed  5.70 s / 1.90 s / 5.30 s / 1 (33.3%) / 0.50 s",
    "HTTP −10%  5.05 s / 1.68 s / 4.85 s / 1 (33.3%) / 0.60 s",
    "HTTP −50%  3.05 s / 1.02 s / 3.05 s / 2 (66.7%) / 0.80 s",
    "HTTP capped at 3 s  4.20 s / 1.40 s / 3.80 s / 1 (33.3%) / 0.50 s / 1.50 s",
  ]) assert.ok(report.includes(line), line);
  assert.doesNotMatch(report, /PRIVATE|Infinity|NaN|undefined/);

  // A tab hide interrupts the foreground period. Two successful HTTP calls
  // have different prompts. A manual overlay must not enter the reading set.
  io.show(d, true);
  const interrupted = live.begin("LLM", "anchor", time, d);
  time = 9900;
  interrupted.translation();
  time = 10000;
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  time = 10600;
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  time = 10900;
  interrupted.llmRequests([{ status: 200, startedAt: epoch + 9900, headers: 800 },
    { status: 200, startedAt: epoch + 10700, headers: 200 }],
    { ...metrics, prompts: [metrics.prompts[0], { first: 1, length: 500, texts: 1, dialogue: 15, previous: 0 }] });
  interrupted.finish("translated");
  const manual = live.begin("LLM", "manual", time, d);
  manual.translation();
  time = 11200;
  manual.finish("translated");
  const updated = live.report();
  assert.ok(updated.includes("Seen / complete visibility traces / aligned HTTP traces  4 / 4 / 4"));
  assert.ok(updated.includes("Visible during translation · pages / time / share of visible wait  3 / 5.90 s"));
  assert.ok(updated.includes("Texts 0–5  1 / 0.20 s / 0.20 s / 0"));
  assert.ok(updated.includes("LLM what-if · 3 aligned pages"));
  live.reset();
  live.viewport.watch([{ el: a }], true);
  io.show(a, true);
  const unaligned = live.begin("LLM", "anchor", time, a);
  unaligned.translation();
  time += 800;
  unaligned.llmRequests([{ status: 200, startedAt: epoch, headers: 800 }],
    { ...metrics, provider: "https://PRIVATE.test/key" });
  unaligned.finish("translated");
  const partial = live.report();
  assert.ok(partial.includes("Seen / complete visibility traces / aligned HTTP traces  1 / 1 / 0"));
  assert.ok(partial.includes("Visible during translation · pages / time / share of visible wait  1 / 0.80 s / 100.0%"));
  assert.doesNotMatch(partial, /LLM what-if|PRIVATE/);
  assert.ok(partial.includes("LLM spike & retry diagnostics · unknown"));
  live.reset();
  console.log("PASS LLM latency, usage coverage, request groups, visibility, retries and HTTP what-if");
}

// Visible stage intervals exclude hidden time, even across a stage change.
time = 0;
live.viewport.watch([{ el: a }]);
io.show(a, true);
time = 100;
const page = live.begin("Google Translate", "ahead", time, a);
page.mark("lookahead");
time = 300;
io.show(a, false);
time = 1200;
page.translation();
time = 1800;
io.show(a, true);
time = 2100;
page.finish("translated");
assert.match(live.report(), /#1 · Translation 0.30 s · Lookahead OCR wait 0.20 s · Before selection 0.10 s/);
assert.match(live.report(), /Visible wait · total  0.60 s/);
const snapshot = live.report();
assert.doesNotMatch(snapshot, /LLM reading pace|Full-window idle|Estimated processing time recovered/);
time = 4000;
io.show(a, false);
assert.equal(live.report(), snapshot);
console.log("PASS Google visible wait split across hidden intervals and repeated snapshots");

// Job replies can arrive after the page leaves the viewport. Use the
// observed state at eviction, not the state at delivery.
live.reset();
time = 0;
live.viewport.watch([a, b, c, d].map(el => ({ el })), true);
const turns = [a, b, c, d].map(el => live.begin("Google Translate", "ahead", time, el));
time = 10;
io.show(a, true);
io.show(b, false);
io.show(c, true);
time = 20;
io.show(c, false);
time = 40;
io.show(a, false);
io.show(b, true);
io.show(d, true);
for (const turn of turns) {
  turn.recognized({ bubbles: [], inpaintJobId: "PRIVATE" });
  turn.finish("translated");
  turn.refined({ ok: true, lamaDeep: { liveGoogle: { dropped: 1, depth: 2, dropTime: performance.timeOrigin + 30 } } });
}
const queueReport = live.report();
assert.match(queueReport, /At eviction .*  1 \/ 1 \/ 1 \/ 1/);
assert.match(queueReport, /#1 · visible · queued/);
assert.match(queueReport, /#2 · unseen · queued/);
assert.match(queueReport, /#3 · left · queued/);
assert.match(queueReport, /#4 · unknown · queued/);
assert.doesNotMatch(queueReport, /PRIVATE|dropTime/);
console.log("PASS live LaMa queue visibility at eviction, including delayed replies");

live.reset();
time = 0;
const scan = () => live.viewport.watch([a,b].map(el => ({ el })), true);
scan();
live.viewport.candidate(b, "unready");
live.viewport.candidate(a, "picked", 1);
const earlier = live.begin("Google Translate", "ahead", time, a);
earlier.mark("ocr");
time = 100;
io.show(b, true);
time = 400;
io.show(b, false);
time = 600;
earlier.translation();
time = 700;
io.show(b, true);
time = 900;
earlier.finish("translated");
time = 1000;
scan();
live.viewport.candidate(a, "covered");
live.viewport.candidate(b, "picked", 0);
live.viewport.select(b, time);
live.begin("Google Translate", "anchor", time, b).finish("translated");
const startup = live.report();
assert.match(startup, /#2 · anchor · offset 0 · 0.00 s \/ 0.10 s \/ 1.00 s \/ 0.60 s/);
assert.match(startup, /prior unready checks 1/);
assert.match(startup, /#1 OCR round trip 0.30 s · #1 Translation 0.20 s · Unattributed 0.10 s/);
assert.equal(live.report(), startup);
console.log("PASS startup timing, earlier-page overlap, readiness and interrupted visibility");

live.reset();
time = 0;
let mutations;
globalThis.MutationObserver = class {
  constructor(fn) { mutations = fn; }
  observe() {}
  disconnect() { mutations = null; }
};
const img = Object.assign(new EventTarget(), {
  isConnected:true, currentSrc:"data:image/svg+xml,PRIVATE", loading:"lazy",
  naturalWidth:0, naturalHeight:0, complete:false,
});
const observe = () => live.viewport.watch([{el:img, kind:"img"}, {el:a}], true);
// Node EventTarget does not propagate capture events through a DOM tree.
function captured(type) {
  const event = new Event(type);
  Object.defineProperty(event, "target", { value: img });
  document.dispatchEvent(event);
}
observe();
io.show(img, true);
live.viewport.candidate(img, "unready");
live.viewport.candidate(a, "picked", 1);
const busy = live.begin("Google Translate", "ahead", time, a);
busy.mark("ocr");
time = 200;
img.currentSrc = "https://PRIVATE/page";
mutations([{ target:img }]);
live.viewport.candidate(img, "unready");
time = 500;
img.complete = true;
captured("error");
time = 600;
img.naturalWidth = img.naturalHeight = 100;
mutations([{ target:img }]);
time = 800;
img.naturalWidth = img.naturalHeight = 800;
captured("load");
time = 1400;
busy.finish("translated");
time = 1500;
observe();
live.viewport.candidate(img, "picked", 0);
live.viewport.select(img, time);
live.begin("Google Translate", "anchor", time, img).finish("translated");
const images = live.report();
assert.ok(images.includes("0.80 s / 0.80 s / 0.70 s · via load · load / error 1 / 1"));
assert.ok(images.includes("Time by reason  0.20 s / 0.30 s / 0.10 s / 0.20 s / 0.00 s"));
assert.ok(images.includes("0.70 s / 0.60 s / 0.10 s"));
assert.doesNotMatch(images, /PRIVATE/);
live.reset();
assert.equal(mutations, null);
console.log("PASS passive readiness from placeholder through load, busy overlap and reset");

// Use the production picker observations, with no new scan or cache lookup.
for (const variant of ["ready", "late", "changed", "cached", "pending"]) {
  live.reset();
  time = 0;
  img.complete = variant !== "late";
  observe();
  live.viewport.candidate(a, "picked", 0);
  live.viewport.select(a, time);
  const first = live.begin("LLM", "anchor", time, a);
  first.mark("ocr");
  time = 100;
  first.recognized({ bubbles: [{}], inpaintJobId: "PRIVATE", deep: { ocrPages: 1 } });
  first.llmOpportunity({ item: { el: img, url: img.currentSrc } }, { overlays: new Map(), inFlight: new Set() });
  first.translation();
  time = 600;
  if (variant === "late") {
    img.complete = true;
    captured("load");
  }
  if (variant === "changed") mutations([{ target: img }]);
  time = 900;
  first.refined({ ok: true, inpaintDataUrl: "PRIVATE" });
  time = 1100;
  first.llmRequests([{ headers: 200, status: 503, backoff: 300 }, { headers: 200, status: 400, compat: 1 },
    { headers: 100, body: 20, status: 200 }], { background: 900, promptChars: 123, missing: 1, secret: "PRIVATE" });
  first.mark("overlay");
  time = 1120;
  first.finish("translated");
  observe();
  live.viewport.candidate(img, "picked", 1);
  live.viewport.select(img, time);
  const second = live.begin("LLM", "ahead", time, img);
  if (variant === "cached") second.finish("cached");
  else if (variant !== "pending") {
    second.mark("ocr");
    second.fallback();
    second.network({ background: 650, image: 250 });
    second.recognized({ bubbles: [], deep: { ocrPages: 1, ocrWork: 400 } });
    time += 700;
    second.finish("empty");
  }
  const report = live.report();
  assert.doesNotMatch(report, /PRIVATE|Google/);
  assert.match(report, /Transient retries .*  1 \/ 1 \/ 1/);
  assert.match(report, /Other background .*  0.08 s \/ 0.10 s/);
  if (variant === "ready" || variant === "late") {
    assert.ok(report.includes("if waiting for LaMa  " + (variant === "ready" ? "0.70" : "0.50") + " s / 0.20 s"));
    assert.match(report, /potential image overlap  1 \/ 0.25 s/);
  } else {
    assert.match(report, /if waiting for LaMa  0.00 s \/ 0.00 s/);
  }
}
live.reset();
console.log("PASS passive LLM overlap, readiness, cache, stale images, retries and privacy");

// Only a matching next OCR with usable input during the hold can count
// toward the retrospective bound. An already loaded <img> can still be
// waiting for the cross-origin proxy.
for (const kind of ["ready", "late", "outside", "unknown"]) {
  live.reset();
  time = 0;
  img.complete = true;
  observe();
  live.viewport.candidate(a, "picked", 0);
  live.viewport.select(a, time);
  const first = live.begin("LLM", "anchor", time, a);
  first.llmOpportunity(kind === "outside" ? { reason: "window" } : { item: { el: img, url: img.currentSrc } },
    { overlays: new Map(), inFlight: new Set() });
  first.translation();
  first.pipeline("opportunities");
  first.pipeline("guardClosed");
  first.pipeline("guardSince", time);
  time = 1000;
  first.pipeline("guardUntil", time);
  first.finish("translated");
  time = 1100;
  observe();
  live.viewport.candidate(img, "picked", 1);
  live.viewport.select(img, time);
  const second = live.begin("LLM", "ahead", time, img);
  if (kind === "unknown") second.fallback();
  else second.prefetch("inputReadyAt", kind === "late" ? 1050 : 600);
  second.mark("ocr");
  time += 700;
  second.network({ background: 680, rpc: 630 });
  second.recognized({ bubbles: [{}], deep: { ocrPages: 1, ocrWork: 480, queue: 50 } });
  second.finish("translated");
  const report = live.report();
  const counts = ["ready", "late", "outside", "unknown"].map(v => Number(kind === v)).join(" / ");
  assert.ok(report.includes("outside at selection / unconfirmed  1 / " + counts));
  assert.ok(report.includes("matched next OCR only  " + (kind === "ready" ? "0.40" : "0.00") + " s"));
  assert.match(report, /Foreground  1 \/ 0.02 s \/ 0.10 s \/ 0.10 s/);
  assert.match(report, /summed durations  1.70 s/);
  assert.doesNotMatch(report, /PRIVATE|NaN|undefined/);
}
live.reset();
console.log("PASS live LLM LaMa guard evidence, proxy arrival and foreground bridge timing");

{
  const { translateTexts, liveGoogleCooldowns } = await import("../src/content/translate.js?liveLimits");
  const profile = createLiveProfile(undefined, liveGoogleCooldowns);
  const element = {};
  let requests = 0;
  globalThis.chrome = { runtime: { id: "test", sendMessage(message, cb) {
    requests++;
    cb(requests === 3 ? { ok: true, status: 200, json: { quotaFinished: true } } : { ok: false, status: 429 });
  } } };
  for (let i = 0; i < 2; i++) {
    const attempt = profile.begin("Google Translate", "anchor", undefined, element);
    attempt.recognized({ deep: { ocrWork: 1200 }, bubbles: [] });
    const diagnostic = attempt.translation();
    await assert.rejects(translateTexts([{ text: "Private line" }, { text: "Second line" }],
      { from: "en", to: "id", diagnostic }), /429/);
    attempt.finish("limited");
  }
  delete globalThis.chrome;
  assert.equal(requests, 3);
  const report = profile.report();
  assert.match(report, /MyMemory  1 \/ 1 \/ 0 \/ \d+ \/ 1/);
  assert.match(report, /without HTTP request  2 \/ 1/);
  assert.match(report, /OCR work on limited attempts \(overlapping\)  2.40 s/);
  assert.doesNotMatch(report, /Private line|https:/);
  profile.begin("Google Translate", "anchor", undefined, element).finish("cached");
  assert.match(profile.report(), /repeated limits \/ recovered \/ unresolved  1 \/ 1 \/ 0/);
  console.log("PASS live Google HTTP 429, quota, local cooldown and recovery");
}

{
  const { createRecovery, formatCooldown } = await import("../src/content/live-google-recovery.js");
  assert.equal(formatCooldown(86388000), "23:59:48");
  assert.equal(formatCooldown(86400000), "24:00:00");
  assert.equal(formatCooldown(3600000), "01:00:00");
  assert.equal(formatCooldown(3599000), "59:59");
  assert.equal(formatCooldown(1), "00:01");
  const { retryAfterMs } = await import("../src/shared/live-retry-after.js");
  assert.equal(retryAfterMs("240"), 240000);
  assert.equal(retryAfterMs(new Date(240000).toUTCString(), 0), 240000);
  assert.equal(retryAfterMs("invalid"), 0);
  const clock = Date.now, schedule = globalThis.setTimeout;
  let time = 1000000, tick, badge, remaining, wakes = 0;
  const controller = new AbortController();
  try {
    Date.now = () => time;
    globalThis.setTimeout = fn => { tick = fn; };
    const stats = createLiveProfile().recovery();
    const gate = createRecovery({ stats, signal: controller.signal, active: () => true,
      remaining: () => remaining, display: (...args) => { badge = args; }, resume: () => wakes++ });
    const el = { isConnected: true, complete: true, src: "test", naturalWidth: 800, naturalHeight: 1200 };
    gate.save({ el, key: "key", url: el.src, width: 800, height: 1200 });
    for (const [index, minutes] of [3, 6, 12, 24, 3].entries()) {
      remaining = 180000;
      assert.ok(gate.defer(el, el.src, false));
      assert.equal(badge[0], String(minutes).padStart(2, "0") + ":00");
      assert.equal(badge[1], index + 1);
      remaining = 0;
      time += minutes * 60000;
      tick();
      if (index === 4) {
        assert.equal(wakes, 4);
        assert.equal(badge[2], true);
        badge[3]();
        badge[3]();
      }
      assert.equal(wakes, index + 1);
      assert.equal(gate.reuse(el, "wrong"), null);
      assert.equal(gate.reuse({ ...el }, "key"), null);
      assert.ok(gate.reuse(el, "key"));
      gate.result(index === 4);
    }
    assert.equal(stats.manualRecovered, 1);
    assert.equal(stats.failed, 4);
    remaining = 240000;
    gate.defer(el, el.src, false);
    assert.equal(badge[0], "04:00");
    assert.equal(badge[1], 1);
    controller.abort();
    tick();
    assert.equal(wakes, 5);
  } finally {
    globalThis.setTimeout = schedule;
    Date.now = clock;
  }
  console.log("PASS live Google escalating delays, manual retry, OCR identity and server deadline");
}

{
  const { translateTexts, liveGoogleCooldowns } = await import("../src/content/translate.js?serviceDeadlines");
  const profile = createLiveProfile(undefined, liveGoogleCooldowns);
  const clock = Date.now;
  const hosts = [];
  let time = clock();
  try {
    Date.now = () => time;
    globalThis.chrome = { runtime: { id: "test", sendMessage({ payload }, cb) {
      hosts.push(new URL(payload.url).hostname);
      if (hosts.length <= 3) {
        cb({ ok: false, status: 429, retryAfterMs: [86400000, 90000, 240000][hosts.length - 1] });
      } else {
        cb({ ok: true, status: 200, json: [[["Hai"]]] });
      }
    } } };
    const input = [{ text: "Hello" }];
    const first = profile.begin("Google Translate", "anchor");
    await assert.rejects(translateTexts(input, { from: "en", to: "id", diagnostic: first.translation() }), /429/);
    first.finish("limited");
    assert.deepEqual(liveGoogleCooldowns(), [86400000, 180000, 600000]);
    time += 180000;
    const second = profile.begin("Google Translate", "anchor");
    await translateTexts(input, { from: "en", to: "id", diagnostic: second.translation() });
    second.finish("translated");
    assert.deepEqual(hosts, ["translate.googleapis.com", "translate.google.com", "api.mymemory.translated.net", "translate.google.com"]);
    assert.deepEqual(liveGoogleCooldowns(), [86220000, 0, 420000]);
    assert.match(profile.report(), /Google GTX  1 \/ 86400\.00 s/);
    // Non-live callers still use only the original provider cooldowns.
    await translateTexts(input, { from: "en", to: "id" });
    assert.equal(hosts.at(-1), "translate.googleapis.com");
  } finally {
    Date.now = clock;
    delete globalThis.chrome;
  }
  console.log("PASS independent live provider deadlines and non-live isolation");
}
