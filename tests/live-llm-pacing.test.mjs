import assert from "node:assert/strict";
import { createLiveLlmPacing } from "../src/content/live-llm-pacing.js";

const clean = [{ status: 200 }];
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(onSleep) {
  let time = 0;
  const waits = [];
  const controller = new AbortController();
  const pacing = createLiveLlmPacing({
    interval: 350,
    isRateLimitError: e => /429/.test(e.message),
    now: () => time,
    sleep: async (ms, signal) => {
      assert.equal(signal, controller.signal);
      waits.push(ms);
      time += ms;
      onSleep?.();
    },
  });
  const run = (send, valid = () => true) => pacing.run(controller.signal, valid, send);
  const request = (samples = clean) => run((observe, gap) => { observe(samples); return gap; });
  return { ...pacing, run, request, waits, advance: ms => { time += ms; }, controller };
}

{
  const f = fixture();
  assert.equal(f.plan("ready").delay, 350);
  await f.request();
  assert.equal(f.plan(null).delay, 350);
  for (const reason of ["ready", "running", "startup", "spike"]) assert.deepEqual(f.plan(reason), { reason, delay: 0 });
  f.advance(100);
  assert.equal(await f.request(), 350);
  f.advance(880);
  assert.equal(await f.request(), 880);
  assert.deepEqual(f.waits, [250]);
}

// Successful retries, compatibility fallbacks and HTTP failures must
// preserve the entire conservative period, even if the next call succeeds.
for (const [samples, reason, duration] of [
  [[{ status: 503, backoff: 1500 }, ...clean], "retry", 6000],
  [[{ status: 400, compat: 1 }, ...clean], "retry", 6000],
  [[...clean, ...clean], "retry", 6000],
  [[{ status: 429 }, ...clean], "limited", 30000],
]) {
  const f = fixture();
  await f.request(samples);
  assert.deepEqual(f.plan("startup"), { reason, delay: 350 });
  assert.deepEqual(f.plan("spike"), { reason, delay: 350 });
  assert.deepEqual(f.plan("running"), { reason, delay: 350 });
  f.advance(duration - 1);
  await f.request();
  assert.equal(f.plan("ready").delay, 350);
  f.advance(1);
  assert.equal(f.plan("ready").delay, 0);
}

{
  const f = fixture();
  await assert.rejects(f.run(() => { throw Error("HTTP 429"); }), /429/);
  assert.equal(f.plan("ready").reason, "limited");
  f.advance(30000);
  assert.equal(f.plan("ready").delay, 350); // no clean response yet
  await f.request();
  assert.equal(f.plan("ready").delay, 0);
  await f.request([]);
  assert.equal(f.plan("ready").delay, 350);
  await assert.rejects(f.run(() => { throw Error("network"); }), /network/);
  assert.equal(f.plan("ready").reason, "retry");
}

// Manual and automatic requests share one lane. A queued page sees the
// completed context and cannot bypass spacing after a fast response.
{
  const f = fixture();
  const starts = [];
  let release, context;
  const first = f.run(observe => {
    starts.push("first");
    observe(clean);
    return new Promise(resolve => { release = resolve; });
  });
  first.then(value => { context = value; });
  const second = f.run((observe, gap) => {
    assert.equal(context, "updated");
    starts.push("second");
    observe(clean);
    return gap;
  });
  await tick();
  assert.deepEqual(starts, ["first"]);
  assert.equal(f.plan("running").delay, 350);
  f.advance(200);
  release("updated");
  assert.equal(await second, 350);
  assert.deepEqual(f.waits, [150]);
  assert.deepEqual(starts, ["first", "second"]);
}

for (const cancel of [true, false]) {
  let current = true;
  const f = fixture(() => {
    if (cancel) f.controller.abort();
    else current = false;
  });
  await f.request();
  const stale = f.run(() => assert.fail("stale request started"), () => current);
  if (cancel) await assert.rejects(stale, { name: "AbortError" });
  else assert.equal(await stale, null);
  assert.deepEqual(f.waits, [350]);
}
console.log("PASS live LLM adaptive pacing, gaps, cooldowns, serialization and cancellation");
