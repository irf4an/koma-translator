import assert from "node:assert/strict";
import { runByokTextTranslate, testByokConnection } from "../src/background/byok.js";
import { createBatchLlmProfile } from "../src/shared/batch-llm-profile.js";
import { formatProfile } from "../src/shared/batch-profile.js";

// Exercise the real transport and retries under a deterministic clock.
let now = 0;
const timers = new Map();
const replies = [];
const starts = [];
const originals = { performance, fetch, setTimeout, clearTimeout };
const settings = { provider: "gemini", apiKey: "fixture", model: "gemini-3.5-flash-lite" };
const translate = options => runByokTextTranslate({ ...settings, batchDownload: true, texts: ["Hello"], ...options });
const flush = () => new Promise(resolve => setImmediate(resolve));
async function wakeAt(time) {
  now = time;
  for (const [fn, due] of timers) {
    if (due > now) continue;
    timers.delete(fn);
    fn();
  }
  await flush();
}

try {
  globalThis.performance = { timeOrigin: 0, now: () => now };
  globalThis.setTimeout = (fn, ms) => {
    timers.set(fn, now + ms);
    return fn;
  };
  globalThis.clearTimeout = fn => timers.delete(fn);
  globalThis.fetch = async url => {
    starts.push(now);
    const status = replies.shift() ?? 200;
    const text = '{"items":[{"i":0,"t":"Halo"}]}';
    return { status, ok: status === 200, text: async () => "", json: async () => url.includes("googleapis")
      ? { candidates: [{ content: { parts: [{ text }] } }] }
      : { choices: [{ message: { content: text } }] } };
  };

  const profile = createBatchLlmProfile();
  const trace = async (page, options) => {
    const liveRequests = [], liveMetrics = {};
    let success = false;
    try {
      await translate({ ...options, liveRequests, liveMetrics });
      success = true;
      return liveRequests;
    } finally {
      profile.record(0, page, liveRequests, liveMetrics, success);
    }
  };
  // A rejected first attempt still occupies its slot. The next 14 starts
  // must be immediate, even when spaced less than four seconds apart.
  replies.push(429);
  await assert.rejects(trace(0));
  for (let i = 1; i < 14; i++) {
    now = i * 3000;
    await trace(i);
  }
  now = 42000;
  replies.push(503, 400, 400, 200, 200);
  const result = trace(14, { texts: ["One", "Two"] });
  await flush();
  assert.equal(starts.length, 15);
  assert.deepEqual([...timers.values()], [43500], "Existing 1500 ms retry backoff");
  await wakeAt(43500);
  assert.deepEqual([...timers.values()], [60000], "Only the remaining 16.5 seconds are needed");
  await wakeAt(59999);
  assert.equal(starts.length, 15);
  for (const t of [60000, 63000, 66000, 69000]) await wakeAt(t);
  const attempts = await result;
  assert.deepEqual(attempts.map(q => q.status), [503, 400, 400, 200, 200]);
  assert.deepEqual(attempts.map(q => q.rpmWait), [0, 16500, 3000, 3000, 3000]);
  assert.deepEqual(attempts.map(q => q.startedAt), starts.slice(-5));
  assert.ok(attempts.every(q => q.headers === 0));
  const llmProviders = profile.snapshot();
  const [s] = llmProviders;
  assert.deepEqual([s.peakRpm, s.rpmLimit, s.rpmWaits, s.rpmWait, s.rpmLongest], [15, 15, 4, 25500, 16500]);
  assert.deepEqual([s.backoff, s.transient, s.compat, s.repairs, s.rateLimited], [1500, 1, 2, 1, 1]);
  const report = formatProfile({ llmProviders }, 69000);
  assert.ok(report.includes("Gemini RPM guard · limit / waits  15 / 4"));
  assert.ok(report.includes("Guard wait · total / longest  25.50 s / 16.50 s"));
  assert.match(formatProfile({ llmProviders }, 69000, true), /Pembatas RPM Gemini/);

  // At capacity, cancellation releases the timer without a fetch. Two
  // waiters waking together must recheck availability before dispatch.
  const controller = new AbortController();
  const cancelled = translate({ batchSignal: controller.signal });
  assert.equal(timers.size, 1);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(timers.size, 0);
  const simultaneous = Promise.all([translate(), translate()]);
  assert.deepEqual([...timers.values()], [72000, 72000]);
  await wakeAt(72000);
  assert.deepEqual([...timers.values()], [75000]);
  await wakeAt(75000);
  await simultaneous;
  assert.deepEqual(starts.slice(-2), [72000, 75000]);
  for (let i = 15; i < starts.length; i++) assert.ok(starts[i] - starts[i - 15] >= 60000);

  // A full Gemini batch window cannot delay these paths or give them guard diagnostics.
  const other = [];
  await translate({ provider: "groq", model: "openai/gpt-oss-20b", liveRequests: other });
  await translate({ batchDownload: false, liveRequests: other });
  await translate({ batchDownload: false, liveReader: true, liveRequests: other });
  await testByokConnection(settings);
  assert.ok(other.every(q => !("rpmWait" in q)));
  assert.deepEqual(starts.slice(-4), [75000, 75000, 75000, 75000]);
  assert.equal(timers.size, 0);
  now = 135000;
  const fresh = await trace(17);
  assert.equal(fresh[0].rpmWait, 0);
} finally {
  Object.assign(globalThis, originals);
}
console.log("PASS Gemini batch rolling RPM, retry parity, cancellation, simultaneous starts and isolation");
