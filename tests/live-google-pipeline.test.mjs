import assert from "node:assert/strict";
import { createLiveGooglePipeline, createLiveLlmPipeline } from "../src/content/live-google-pipeline.js";
import { createLiveProfile } from "../src/content/live-profile.js";

const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function fixture(create = createLiveGooglePipeline) {
  const abort = new AbortController();
  const { signal } = abort;
  const stats = {};
  const record = (key, n = 1) => { stats[key] = (stats[key] || 0) + n; };
  let time = 0;
  const now = () => time;
  const pipeline = create({ signal, active: () => !signal.aborted, now });
  const api = deferred(), ocr = deferred();
  let calls = 0;
  const input = { key: "page", dataUrl: "bytes", run() { calls++; return ocr.promise; } };
  const url = "https://PRIVATE/123";
  const el = { currentSrc: url, naturalWidth: 800, naturalHeight: 1200, complete: true, isConnected: true };
  const target = { kind: "img", url, el };
  const targets = [{ url: "prior" }, target];
  const selection = { target, index: 1 };
  if (create === createLiveLlmPipeline) {
    input.identity = { index: 1, el, url, naturalWidth: 800, naturalHeight: 1200, readTargets: () => targets };
  }
  const start = (prepare = () => input) => pipeline.during(api.promise, prepare, record);
  const take = (key = input.key, data = input.dataUrl) => pipeline.take(key, data, record, selection);
  return { abort, stats, record, pipeline, api, ocr, input, start, take, now, targets, selection,
    calls: () => calls, advance: ms => { time += ms; } };
}

// An image arriving during a translation can start one OCR. The foreground
// only pays the remaining wait. Report full round trips separately.
{
  const f = fixture();
  const profile = createLiveProfile(f.now);
  const first = profile.begin("Google Translate", "anchor");
  first.translation();
  let available = false;
  const translated = f.pipeline.during(f.api.promise, () => available ? f.input : { reason: "image" }, first.pipeline);
  await flush();
  assert.equal(f.calls(), 0);
  available = true;
  f.advance(200);
  f.pipeline.probe();
  f.pipeline.probe();
  await flush();
  assert.equal(f.calls(), 1);
  f.advance(800);
  f.api.resolve("done");
  assert.equal(await translated, "done");
  first.finish("translated");
  const second = profile.begin("Google Translate", "ahead");
  second.mark("lookahead");
  const pending = f.pipeline.take("page", "bytes", second.pipeline);
  f.advance(500);
  f.ocr.resolve({ ocr: { bubbles: [] } });
  const ahead = await pending;
  assert.equal(ahead.roundTrip, 1300);
  second.recognized(ahead.ocr);
  second.finish("empty");
  assert.equal(f.take(), null);
  const report = profile.report();
  assert.match(report, /summed durations  1\.50 s/);
  assert.match(report, /Lookahead OCR wait  0\.50 s/);
  assert.match(report, /Lookahead OCR round trips  1\.30 s/);
  assert.match(report, /OCR during translation  0\.80 s/);
  assert.match(report, /Ready .* at use  0 \/ 1/);
}

{
  const f = fixture();
  const translated = f.start();
  await flush();
  f.advance(300);
  f.ocr.resolve({ ocr: {} });
  await flush();
  f.pipeline.probe();
  f.advance(400);
  f.api.resolve();
  await translated;
  assert.equal((await f.take()).roundTrip, 300);
  assert.equal(f.stats.ready, 1);
  assert.equal(f.stats.overlap, 300);
  assert.equal(f.calls(), 1);
}

for (const [key, data] of [["other", "bytes"], ["page", "changed"], [null, "bytes"]]) {
  const f = fixture();
  const translated = f.start();
  await flush();
  f.api.resolve();
  await translated;
  assert.equal(f.take(key, data), null);
  assert.equal(f.stats.discarded, 1);
  assert.equal(f.take(), null);
  f.ocr.resolve({});
}

{
  const f = fixture();
  const cache = deferred();
  const translated = f.start(() => cache.promise);
  await flush();
  f.api.resolve();
  await translated;
  cache.resolve(f.input);
  await flush();
  assert.equal(f.calls(), 0);
}

{
  const f = fixture();
  const translated = f.start();
  await flush();
  f.ocr.reject(new Error("unavailable"));
  f.api.resolve();
  await translated;
  assert.equal(await f.take(), null);
  await f.start();
  assert.equal(f.stats.failures, 1);
  assert.equal(f.stats.fallback, 1);
  assert.equal(f.stats.disabled, 1);
  assert.equal(f.calls(), 1);
}

{
  const f = fixture();
  const translated = f.start();
  await flush();
  f.api.reject(new Error("rate limited"));
  await assert.rejects(translated, /rate limited/);
  assert.equal(f.stats.discarded, 1);
  assert.equal(f.take(), null);
  f.ocr.resolve({});
}

{
  const f = fixture();
  const translated = f.start();
  await flush();
  f.api.resolve();
  await translated;
  const pending = f.take();
  f.abort.abort();
  await assert.rejects(pending, { name: "AbortError" });
  f.ocr.resolve({});
  await flush();
  assert.equal(f.stats.late, undefined);
}
console.log("PASS live Google OCR pipeline");

// Both the previous and current progressive job must drain, even when an
// image arrives early. Only the residual wait belongs to the next page.
{
  const f = fixture(createLiveLlmPipeline);
  const old = deferred(), current = deferred();
  assert.equal(f.pipeline.canAdvance(), true);
  f.pipeline.track(old.promise);
  f.pipeline.track(current.promise);
  assert.equal(f.pipeline.canAdvance(), false);
  const profile = createLiveProfile(f.now);
  const first = profile.begin("LLM", "anchor");
  first.translation();
  const translated = f.pipeline.during(f.api.promise, () => f.input, first.pipeline);
  f.advance(100);
  current.resolve();
  f.pipeline.probe();
  await flush();
  assert.equal(f.calls(), 0);
  f.advance(200);
  old.reject(new Error("refinement unavailable"));
  await flush();
  assert.equal(f.calls(), 1);
  assert.equal(f.pipeline.canAdvance(), false);
  f.advance(700);
  f.api.resolve();
  await translated;
  first.finish("translated");
  const second = profile.begin("LLM", "ahead");
  f.advance(350);
  second.mark("lookahead");
  const waiting = f.pipeline.take("page", "bytes", second.pipeline, f.selection);
  f.advance(150);
  f.ocr.resolve({ ocr: { bubbles: [{}] } });
  const ahead = await waiting;
  second.network(null, ahead.roundTrip);
  second.recognized(ahead.ocr);
  second.finish("translated");
  const report = profile.report();
  assert.match(report, /summed durations  1\.50 s/);
  assert.match(report, /Lookahead OCR wait  0\.15 s/);
  assert.match(report, /Lookahead OCR round trips  1\.20 s/);
  assert.match(report, /OCR during LLM  0\.70 s/);
  assert.match(report, /Overlap on used pages .*  0\.70 s \/ 0\.00 s/);
  assert.match(report, /LaMa guard · held .*  1 \/ 1 \/ 0/);
  assert.match(report, /Guard time during LLM  0\.30 s/);
  assert.doesNotMatch(report, /Google|refinement unavailable/);
}

// Ending the translation or cancelling the session closes the guard.
for (const cancel of [false, true]) {
  const f = fixture(createLiveLlmPipeline);
  const job = deferred();
  f.pipeline.track(job.promise);
  const translated = f.start();
  f.advance(100);
  if (cancel) f.abort.abort();
  f.api.resolve();
  await translated;
  f.advance(200);
  job.resolve();
  await flush();
  assert.equal(f.calls(), 0);
  assert.equal(f.stats.guardClosed, 1);
  assert.equal(f.stats.guardMs, 100);
}

// A new refinement can also appear while a cache lookup is in flight.
{
  const f = fixture(createLiveLlmPipeline);
  const cache = deferred(), job = deferred();
  const translated = f.start(() => cache.promise);
  await flush();
  f.pipeline.track(job.promise);
  cache.resolve(f.input);
  await flush();
  assert.equal(f.calls(), 0);
  job.resolve();
  await flush();
  assert.equal(f.calls(), 1);
  f.ocr.resolve({ ocr: {} });
  f.api.resolve();
  await translated;
  assert.ok(await f.take());
}

// An index-only rebind consumes the original job exactly once, including
// its progressive refinement. A shift after take is validated separately.
for (const when of ["ready", "pending", "during", "twice"]) {
  const f = fixture(createLiveLlmPipeline);
  const translated = f.start();
  await flush();
  const refinement = Promise.resolve("PRIVATE");
  f.advance(250);
  if (when === "ready") {
    f.ocr.resolve({ ocr: {}, refinement });
    await flush();
  }
  f.advance(100);
  f.api.resolve();
  await translated;
  if (when !== "during") {
    f.targets.shift();
    f.selection.index = 0;
  }
  const waiting = f.take();
  if (when === "during") f.targets.shift();
  if (when === "twice") f.targets.unshift({ url: "another" }, { url: "prior" });
  f.advance(150);
  if (when !== "ready") f.ocr.resolve({ ocr: {}, refinement });
  assert.equal((await waiting).refinement, refinement);
  assert.equal(f.take(), null);
  assert.equal(f.calls(), 1);
  assert.equal(f.stats.rebindAttempts, 1);
  assert.equal(f.stats.rebound, 1);
  assert.equal(f.stats.reboundUsed, 1);
  assert.equal(f.stats[when === "ready" ? "reboundReady" : "reboundLate"], 1);
  assert.equal(f.stats.discarded, undefined);
  assert.equal(f.stats.recoveredOverlap, when === "during" ? undefined : when === "ready" ? 250 : 350);
  assert.equal(f.stats.shiftAfterTake, when === "during" ? 1 : undefined);
  assert.equal(f.stats.work, when === "ready" ? 250 : 500);
}

// Even an accepted provisional index cannot override a later stale match.
for (const change of ["duplicate", "removed", "replaced", "loading", "size", "source", "detached", "scanError", "abort"]) {
  const f = fixture(createLiveLlmPipeline);
  const translated = f.start();
  await flush();
  f.api.resolve();
  await translated;
  f.targets.shift();
  f.selection.index = 0;
  const waiting = f.take();
  const { el, url } = f.selection.target;
  if (change === "duplicate") f.targets.push({ kind: "img", url, el: { ...el } });
  if (change === "removed") f.targets.length = 0;
  if (change === "replaced") f.targets[0] = { kind: "img", url, el: { ...el } };
  if (change === "loading") el.complete = false;
  if (change === "size") el.naturalHeight++;
  if (change === "source") el.currentSrc += "?changed";
  if (change === "detached") el.isConnected = false;
  if (change === "scanError") f.input.identity.readTargets = () => { throw Error("PRIVATE"); };
  if (change === "abort") {
    f.abort.abort();
    await assert.rejects(waiting, { name: "AbortError" });
  }
  f.advance(450);
  f.ocr.resolve({ ocr: {} });
  if (change !== "abort") assert.equal(await waiting, null);
  await flush();
  assert.equal(f.stats.discarded, 1);
  assert.equal(f.stats.discardedMs, 450);
  assert.equal(f.stats.late, undefined);
  assert.equal(f.stats.rebindRejected, 1);
  assert.equal(f.stats.reboundUsed, undefined);
  assert.equal(f.stats.recoveredOverlap, undefined);
  if (change === "duplicate") assert.equal(f.stats.drop_ambiguous, 1);
  assert.doesNotMatch(JSON.stringify(f.stats), /PRIVATE/);
}
console.log("PASS live LLM OCR pipeline, LaMa guard, index rebinding and post-wait validation");

// A speculative error during an otherwise valid rebind must keep the
// existing serial retry and must never contribute recovered time.
{
  const f = fixture(createLiveLlmPipeline);
  const translated = f.start();
  await flush();
  f.api.resolve();
  await translated;
  f.targets.shift();
  f.selection.index = 0;
  const waiting = f.take();
  f.ocr.reject(new Error("PRIVATE"));
  assert.equal(await waiting, null);
  assert.equal(f.stats.failures, 1);
  assert.equal(f.stats.fallback, 1);
  assert.equal(f.stats.rebindRejected, 1);
  assert.equal(f.stats.recoveredOverlap, undefined);
  assert.equal(f.stats.reboundUsed, undefined);
}

// A mismatch must stay rejected. Only the fixed category can leave the
// pipeline, including when a job ends after the reader discarded it.
for (const reason of ["element", "both", "different", "source", "size", "key", "noKey",
  "bytes", "noInput", "ambiguous", "loading", "detached", "idle", "cached", "stale", "translation", "cancelled"]) {
  const f = fixture(createLiveLlmPipeline);
  const { selection } = f;
  const { el } = selection.target;
  const translated = f.start();
  await flush();
  f.advance(100);
  if (reason === "translation") {
    f.api.reject(new Error("PRIVATE"));
    await assert.rejects(translated, /PRIVATE/);
  } else {
    f.api.resolve();
    await translated;
    if (reason === "cancelled") f.abort.abort();
    else if (["idle", "cached", "stale"].includes(reason)) f.pipeline.discard(reason);
    else {
      if (reason !== "element") selection.index++;
      if (reason === "element" || reason === "both") selection.target.el = { ...el };
      if (reason === "different") selection.target.url = "PRIVATE-other";
      if (reason === "source") el.currentSrc = "PRIVATE-changed";
      if (reason === "size") el.naturalWidth++;
      if (reason === "ambiguous") selection.ambiguous = true;
      if (reason === "loading") el.complete = false;
      if (reason === "detached") el.isConnected = false;
      const key = ["noKey", "ambiguous"].includes(reason) ? null : ["key", "different"].includes(reason) ? "PRIVATE-key" : "page";
      const bytes = reason === "noInput" ? null : ["different", "bytes"].includes(reason) ? "PRIVATE-input" : "bytes";
      assert.equal(f.pipeline.take(key, bytes, f.record, selection), null);
      assert.equal(f.stats.rebindRejected, reason === "element" ? undefined : 1);
      assert.equal(f.stats.reboundUsed, undefined);
    }
  }
  assert.equal(f.stats["drop_" + reason], 1, reason);
  assert.equal(f.stats.dropRunning, 1);
  assert.equal(f.stats.discardedMs, undefined);
  f.advance(600);
  f.ocr.resolve({ ocr: { bubbles: [{ text: "PRIVATE" }], deep: { ocrPages: 1, ocrWork: 400, queue: 50 } },
    trace: { background: 680, rpc: 620, raw: "PRIVATE" } });
  await flush();
  f.pipeline.discard();
  assert.equal(f.stats.discarded, 1);
  assert.equal(f.stats.discardedMs, 700);
  assert.equal(f.stats.overlap, 100);
  assert.equal(f.stats.specContent, 20);
  assert.equal(f.stats.specOffscreen, 170);
  assert.equal(f.calls(), 1);
  assert.doesNotMatch(JSON.stringify(f.stats), /PRIVATE/);
}
console.log("PASS live LLM discard categories, late completion, bridge attribution and privacy");
