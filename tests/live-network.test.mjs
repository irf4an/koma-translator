import assert from "node:assert/strict";

// Exercise the real background dispatch with local responses only.
const event = { addListener() {} };
let dispatch;
let sent;
const store = { get: async () => ({ byokProvider: "groq", byokApiKey: "PRIVATE", toLang: "id" }) };
globalThis.chrome = {
  runtime: {
    onMessage: { addListener(fn) { dispatch = fn; } }, onStartup: event, onInstalled: event,
    getContexts: async () => [{}], getURL: path => path,
    sendMessage: async message => {
      sent = message;
      return { ok: true, result: { bubbles: [] } };
    },
  },
  storage: { onChanged: event, local: store, sync: store },
  contextMenus: { onClicked: event }, commands: { onCommand: event },
  tabs: { onUpdated: event, onActivated: event },
};
const bodies = [];
globalThis.fetch = async (url, options) => {
  if (options.method === "POST") {
    bodies.push(options.body);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ items: [{ i: 0, t: "Hai" }] }) } }],
      usage: { prompt_tokens: 301, completion_tokens: 82, prompt_tokens_details: { cached_tokens: 12, id: "PRIVATE" },
        completion_tokens_details: { reasoning_tokens: 0 }, extra: "PRIVATE" } });
  }
  if (url.endsWith("/bad")) return new Response("", { status: 429 });
  return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { headers: { "content-type": "image/png" } });
};
await import("../src/background/main.js");
const call = (type, payload) => new Promise(resolve => {
  assert.equal(dispatch({ target: "background", type, payload }, {}, resolve), true);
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
assert.doesNotMatch(JSON.stringify(measuredLlm.liveRequests), /PRIVATE/);
await call("byok_translate", { ...base, liveDiagnostics: true });
assert.equal(bodies.at(-1), bodies[0]);
await call("byok_translate", llm);
assert.equal(bodies.at(-1), bodies[1]);
const normalFetch = globalThis.fetch;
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
