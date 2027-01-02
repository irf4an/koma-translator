import assert from "node:assert/strict";
import { translateTextsWithByok } from "../src/content/translate.js";
import { MESSAGE } from "../src/shared/consts.js";

// Exercise the real background dispatch with local responses only.
const event = { addListener() {} };
let dispatch;
let tabRemoved;
let sent;
const store = { get: async () => ({ byokProvider: "groq", byokApiKey: "PRIVATE", toLang: "id" }) };
globalThis.chrome = {
  alarms: { onAlarm: event },
  runtime: {
    onConnect: event,
    onMessage: { addListener(fn) { dispatch = fn; } }, onStartup: event, onInstalled: event,
    getContexts: async () => [{}], getURL: path => path,
    sendMessage: async message => {
      sent = message;
      return { ok: true, result: { bubbles: [] } };
    },
  },
  storage: { onChanged: event, local: store, sync: store },
  contextMenus: { onClicked: event }, commands: { onCommand: event },
  tabs: { onUpdated: event, onActivated: event, onRemoved: { addListener(fn) { tabRemoved = fn; } } },
};
const bodies = [];
globalThis.fetch = async (url, options) => {
  if (options.method === "POST") {
    bodies.push(options.body);
    return Response.json({ model: "openai/gpt-oss-20b", choices: [{ message: { content: JSON.stringify({ items: [{ i: 0, t: "Hai" }] }) } }],
      usage: { prompt_tokens: 301, completion_tokens: 82, total_tokens: 383, prompt_tokens_details: { cached_tokens: 12, id: "PRIVATE" },
        completion_tokens_details: { reasoning_tokens: 0 }, extra: "PRIVATE" } });
  }
  if (url.endsWith("/bad")) return new Response("", { status: 429 });
  return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { headers: { "content-type": "image/png" } });
};
await import("../src/background/main.js");
const call = (type, payload, sender = {}) => new Promise(resolve => {
  assert.equal(dispatch({ target: "background", type, payload }, sender, resolve), true);
});
const image = { imageUrl: "https://example.test/PRIVATE", width: 800, height: 1200 };
const plain = await call("offscreen_ocr", image);
assert.equal(plain.liveTiming, undefined);
const original = sent.payload.dataUrl;
assert.match(original, /^data:image\/png/);
const measured = await call("offscreen_ocr", { ...image, liveDiagnostics: true });
assert.equal(sent.payload.dataUrl, original);
assert.deepEqual(measured.result, plain.result);
assert.equal(measured.liveTiming.attempts, 1);
assert.equal(measured.liveTiming.bytes, 8);
for (const step of ["image", "headers", "body", "encode", "setup", "rpc", "background"]) {
  assert.ok(measured.liveTiming[step] >= 0, step);
}
assert.doesNotMatch(JSON.stringify(measured.liveTiming), /PRIVATE/);
const bad = await call("offscreen_ocr", { imageUrl: image.imageUrl + "/bad", liveDiagnostics: true });
assert.equal(bad.ok, false);
assert.equal(bad.liveTiming.failed, 1);
// Only explicit live LLM work starts offscreen setup during an image
// transfer. An unsuccessful warmup cannot break the ordinary OCR check.
let checks = 0;
chrome.runtime.getContexts = async () => {
  if (++checks === 2) throw Error("unavailable");
  return [{}];
};
await call("fetch_image", image);
assert.equal(checks, 0);
await call("offscreen_ocr", { ...image, liveDiagnostics:true, liveGoogleResources:true });
assert.equal(checks, 1);
const warm = await call("offscreen_ocr", { ...image, liveDiagnostics:true, liveLlmRecognition:true });
assert.equal(checks, 3);
assert.equal(warm.ok, true);
assert.equal(sent.payload.dataUrl, original);
await call("fetch_image", { ...image, warmLlm:true });
assert.equal(checks, 4);
const base = { texts: ["PRIVATE"], targetLang: "id" };
const normal = await call("byok_translate", base);
const llm = { ...base, liveReader: true };
const measuredLlm = await call("byok_translate", { ...llm, liveDiagnostics: true });
assert.ok(normal.ok, normal.error);
assert.equal(normal.liveRequests, undefined);
assert.equal(normal.liveMetrics, undefined);
assert.equal(measuredLlm.liveMetrics.texts, 1);
assert.equal(measuredLlm.liveMetrics.chars, 7);
assert.ok(measuredLlm.liveMetrics.promptChars > 7);
assert.ok(measuredLlm.liveMetrics.background >= 0);
assert.doesNotMatch(JSON.stringify(measuredLlm.liveMetrics), /PRIVATE/);
assert.deepEqual(measuredLlm.result, normal.result);
const [full, compact] = bodies.map(body => JSON.parse(body));
assert.ok(compact.messages[0].content.length < full.messages[0].content.length);
const payloadOf = body => JSON.parse(body.messages[0].content.split("INPUT:\n").at(-1));
assert.deepEqual(payloadOf(full).items, [{ i: 0, s: "PRIVATE" }]);
assert.deepEqual(payloadOf(compact).items, {0: "PRIVATE"});
assert.deepEqual({ ...compact, messages: full.messages }, full);
assert.equal(measuredLlm.liveMetrics.provider, "groq");
assert.equal(measuredLlm.liveMetrics.prompts[0].compact, 1);
assert.equal(measuredLlm.liveMetrics.prompts[0].dialogue, 7);
for (const key of ["settingsMs", "serializeMs", "parseMs", "checkMs"]) assert.ok(measuredLlm.liveMetrics[key] >= 0);
const {input, output, cached, reasoning} = measuredLlm.liveRequests[0];
assert.deepEqual([input, output, cached, reasoning], [301, 82, 12, 0]);
assert.equal(measuredLlm.liveRequests.length, 1);
assert.equal(measuredLlm.liveRequests[0].status, 200);
assert.equal(measuredLlm.liveRequests[0].reportedModel, undefined);
assert.equal(measuredLlm.liveRequests[0].total, undefined);
assert.doesNotMatch(JSON.stringify(measuredLlm.liveRequests), /PRIVATE/);
await call("byok_translate", { ...base, liveDiagnostics: true });
assert.equal(bodies.at(-1), bodies[0]);
await call("byok_translate", llm);
assert.equal(bodies.at(-1), bodies[1]);
const normalFetch = globalThis.fetch;
// Real worker dispatch, local tab and provider. A page can fail with 429,
// retry and incur both an HTTP compatibility retry and a transient retry.
{
  const sender = { tab: { id: 88 } };
  const listenForWorker = () => new Promise(resolve => Object.assign(chrome.tabs, {
    onUpdated: { ...event, removeListener() {} },
    create: async () => sender.tab, get: async () => ({ ...sender.tab, status: "complete" }),
    remove: async () => {}, query: async () => [],
    sendMessage: async (id, message) => {
      if (message.type === MESSAGE.BATCH_RUN_CHAPTER) resolve(message.payload);
      return { ok: true, accepted: true };
    },
  }));
  const worker = listenForWorker();
  const chapterId = "https://example.test/PRIVATE";
  const start = await call(MESSAGE.BATCH_START, { mode: "translated", chapters: [{ id: chapterId, url: chapterId }] });
  assert.ok(start.ok, start.error);
  const { jobId } = await worker;
  const payload = { ...base, batchDownload: true, batchTrace: { jobId, pageIndex: 0 } };
  const translate = () => call(MESSAGE.BYOK_TRANSLATE, payload, sender);
  const status = [429, 503, 400, 200];
  const sentBodies = [];
  globalThis.fetch = async (url, options) => {
    sentBodies.push(options.body);
    const code = status.shift();
    return code === 200 ? normalFetch(url, options) : new Response("PRIVATE", { status: code });
  };
  const stale = await call(MESSAGE.BYOK_TRANSLATE, payload, {});
  assert.equal(stale.ok, false, "A stale headless pass cannot use the active tab job");
  assert.equal(sentBodies.length, 0);
  const failed = await translate();
  assert.equal(failed.ok, false);
  const ok = await translate();
  assert.deepEqual(ok, normal);
  assert.equal(sentBodies.length, 4);
  assert.equal(sentBodies[0], bodies[1]);
  assert.equal(sentBodies[2], sentBodies[0]);
  assert.ok(sentBodies.every(b => !b.includes(jobId)));
  await call(MESSAGE.BATCH_CHAPTER_PROGRESS, { jobId, chapterId, final: true, ok: true,
    status: "complete", completedPages: 1, pageCount: 1 }, sender);
  const { state } = await new Promise(resolve => dispatch({ target: "background", type: MESSAGE.BATCH_GET_STATE }, {}, resolve));
  const [s] = state.profile.llmProviders;
  assert.equal(s.rpmLimit, undefined);
  assert.deepEqual([s.provider, s.model, s.reportedModel], ["groq", "openai/gpt-oss-20b", "openai/gpt-oss-20b"]);
  assert.deepEqual([s.calls, s.failed, s.requests, s.ok, s.rateLimited, s.server, s.other, s.peakRpm], [2, 1, 4, 1, 1, 1, 1, 4]);
  assert.deepEqual([s.compact, s.full, s.transient, s.compat, s.repairs], [2, 0, 1, 1, 0]);
  assert.ok(s.backoff >= 1400);
  assert.deepEqual([s.pages, s.input, s.output, s.total, s.cached, s.reasoning], [1, 301, 82, 383, 12, 0]);
  assert.doesNotMatch(JSON.stringify(state.profile), /PRIVATE|https:|startedAt|bodyAt/);
  globalThis.fetch = normalFetch;

  // Closing a worker tab must cancel a queued request for the 16th slot.
  const originalGet = store.get;
  store.get = async () => ({ ...await originalGet(), byokProvider: "gemini", byokModel: "gemini-3.5-flash-lite" });
  const nextWorker = listenForWorker();
  await call(MESSAGE.BATCH_START, { mode: "translated", chapters: [{ id: chapterId, url: chapterId }] });
  payload.batchTrace.jobId = (await nextWorker).jobId;
  let geminiCalls = 0;
  globalThis.fetch = async () => {
    geminiCalls++;
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"items":[{"i":0,"t":"Hai"}]}' }] } }] });
  };
  for (let i = 0; i < 15; i++) {
    payload.batchTrace.pageIndex = i;
    assert.deepEqual(await translate(), normal);
  }
  payload.batchTrace.pageIndex = 15;
  const queued = translate();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(geminiCalls, 15);
  tabRemoved(sender.tab.id);
  assert.equal((await queued).ok, false);
  assert.equal(geminiCalls, 15);
  const afterClose = await new Promise(resolve => dispatch({ target: "background", type: MESSAGE.BATCH_GET_STATE }, {}, resolve));
  const [gemini] = afterClose.state.profile.llmProviders;
  assert.deepEqual([gemini.requests, gemini.peakRpm, gemini.rpmLimit, gemini.rpmWaits], [15, 15, 15, 0]);
  globalThis.fetch = normalFetch;
  store.get = originalGet;
}
console.log("PASS batch LLM worker provider, token and retry diagnostics");
// Exercise the actual BYOK bridge. Batch borrows the live prompt, never
// the live adaptive retry policy, diagnostics or provider fallback state.
{
  const send = chrome.runtime.sendMessage;
  const timer = globalThis.setTimeout;
  const messages = [], attempts = [], sleeps = [];
  const options = { from: "en", to: "id", previousContext: [{s: "Good day", t: "Selamat siang"}] };
  const translate = flags => translateTextsWithByok([{ text: "Hello" }], { ...options, ...flags });
  try {
    chrome.runtime.sendMessage = (message, reply) => {
      messages.push(message.payload);
      assert.equal(dispatch(message, {}, reply), true);
    };
    await translate({});
    const singleBody = JSON.parse(bodies.at(-1));
    assert.equal(messages[0].batchDownload, undefined);
    assert.ok(Array.isArray(payloadOf(singleBody).items));
    globalThis.setTimeout = (fn, ms) => { sleeps.push(ms); queueMicrotask(fn); };
    globalThis.fetch = async (url, init) => {
      attempts.push(init.body);
      if (attempts.length === 1) return new Response("", {status: 503, headers: {"Retry-After": "60"}});
      return normalFetch(url, init);
    };
    const batch = await translate({ batchDownload: true });
    assert.equal(batch[0].translated, "Hai");
    assert.deepEqual(messages[1], { ...messages[0], batchDownload: true });
    assert.equal(messages[1].liveReader, undefined);
    assert.equal(messages[1].liveDiagnostics, undefined);
    assert.deepEqual(sleeps, [1500]);
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0], attempts[1]);
    const batchBody = JSON.parse(attempts[0]);
    assert.deepEqual(payloadOf(batchBody).items, {0:"Hello"});
    assert.deepEqual(payloadOf(batchBody).prev, options.previousContext);
    assert.ok(batchBody.messages[0].content.length < singleBody.messages[0].content.length);
    globalThis.fetch = async () => Response.json({choices:[{message:{content:"invalid"}}]});
    await assert.rejects(translate({batchDownload:true}), /invalid JSON/);
    globalThis.fetch = normalFetch;
    await translate({batchDownload:true});
    assert.deepEqual(JSON.parse(bodies.at(-1)), singleBody);
    await translate({liveReader:true});
    assert.deepEqual(JSON.parse(bodies.at(-1)), batchBody);
  } finally {
    globalThis.fetch = normalFetch;
    globalThis.setTimeout = timer;
    chrome.runtime.sendMessage = send;
  }
}
console.log("PASS compact batch LLM bridge, fixed retry, context and isolated fallback");
let sentCount = 0;
globalThis.fetch = async (...args) => {
  sentCount++;
  if (sentCount === 1) return new Response("", { status: 503 });
  if (sentCount === 2) return new Response("", { status: 400 });
  return normalFetch(...args);
};
const retried = await call("byok_translate", { ...llm, liveDiagnostics: true });
assert.deepEqual(retried.result, normal.result);
assert.deepEqual(retried.liveRequests.map(q => q.status), [503, 400, 200]);
assert.ok(retried.liveRequests[0].backoff >= 1400);
assert.equal(retried.liveRequests[1].compat, 1);
assert.ok(retried.liveRequests[0].backoffAt >= retried.liveRequests[0].startedAt);
assert.equal(retried.liveMetrics.prompts.length, 1);
assert.equal(retried.liveRequests[0].input, undefined);
assert.equal(retried.liveRequests[2].input, 301);
assert.ok(retried.liveMetrics.background >= retried.liveRequests[0].backoff);
for (const status of [429, 503]) {
  globalThis.fetch = async () => new Response("", {status, headers: {"Retry-After":"60"}});
  const stopped = await call("byok_translate", { ...llm, liveDiagnostics:true });
  assert.equal(stopped.ok, false);
  assert.equal(stopped.liveRequests.length, 1);
  assert.equal(stopped.liveRequests[0].suppressed, status === 503 ? 1 : undefined);
}
globalThis.fetch = async () => Response.json({ choices: [{message: {content:"PRIVATE"}}] });
const invalid = await call("byok_translate", { ...llm, liveDiagnostics:true });
assert.equal(invalid.ok, false);
assert.equal(invalid.liveMetrics.invalid, 1);
assert.doesNotMatch(JSON.stringify(invalid.liveMetrics), /PRIVATE/);
globalThis.fetch = normalFetch;
const restored = await call("byok_translate", { ...llm, liveDiagnostics:true });
assert.equal(restored.liveMetrics.prompts[0].compact, 0);
assert.equal(bodies.at(-1), bodies[0]);
console.log("PASS live-only image and BYOK network timings, failure and uninstrumented payload parity");
