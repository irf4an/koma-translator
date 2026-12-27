import assert from "node:assert/strict";
import { createLiveGoogleWindow, proxyCandidate, prefetchExclusion } from "../src/content/live-google-window.js";

globalThis.location = new URL("https://reader.test/ch1");
const url = "https://cdn.test/page";
const el = { currentSrc: url, naturalWidth: 800, naturalHeight: 1200, complete: true, isConnected: true, crossOrigin: null };
const next = { kind: "img", url, el };
const key = (url, width, height) => url + width + "x" + height;
const cacheKey = key(url, 800, 1200);
const ok = { ok: true, dataUrl: "data:image/png;base64,AAA", imageTrace: { bytes: 123, url } };
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
function setup(options = {}) {
  const controller = new AbortController();
  const counts = {};
  const record = (k, v = 1) => { counts[k] = (counts[k] || 0) + v; };
  const win = createLiveGoogleWindow({
    signal: controller.signal, interval: 0, isActive: () => true,
    translationCoolingDown: () => false, hasCache: async () => false,
    request: async () => ok, ...options,
  });
  return {
    win, controller, counts,
    start: (candidate = next) => win.offer(candidate, 1, key, record),
    take: (idx = 1, k = cacheKey, target = next) => win.take(target, idx, k, record),
  };
}

assert.equal(proxyCandidate(next, location.origin), true);
{
  const state = { inFlight: new Set(), overlays: new Map() };
  const why = change => prefetchExclusion({
    next, role: "ahead", index: 1, total: 4, target: { url: "other" }, ...change,
  }, state, () => true);
  assert.equal(why({}), null);
  assert.equal(why({ next: null }), "outside");
  assert.equal(why({ next: null, total: 2 }), "noNext");
  assert.equal(why({ role: "behind" }), "behind");
  assert.equal(why({ next: { ...next, ambiguous: true } }), "ambiguous");
  assert.equal(why({ next: { ...next, el: { ...el, complete: false } } }), "loading");
  assert.equal(why({ next: { ...next, el: { ...el, currentSrc: "other" } } }), "changed");
  state.inFlight.add(el);
  assert.equal(why({}), "inFlight");
  state.inFlight.clear();
  state.overlays.set(el, {});
  assert.equal(why({}), "overlay");
}
assert.equal(proxyCandidate(next, "https://cdn.test"), false);
assert.equal(proxyCandidate({ ...next, kind: "canvas" }, location.origin), false);
for (const change of [{ crossOrigin: "anonymous" }, { complete: false }, { isConnected: false }, { currentSrc: "blob:changed" }]) {
  assert.equal(proxyCandidate({ ...next, el: { ...el, ...change } }, location.origin), false);
}
{
  let time = 0;
  const { win } = setup({ interval: 120, now: () => time });
  win.offer(null);
  time = 50;
  assert.equal(win.delay(), 70);
  time = 1500;
  assert.equal(win.delay(), 0);
  win.pause(true);
  time += 25000;
  assert.equal(win.delay(), 120);
  time += 6000;
  assert.equal(win.delay(), 0);
}
{
  const s = setup();
  s.start();
  s.start();
  await tick();
  assert.equal(await s.take(), ok.dataUrl);
  assert.equal(s.take(), null);
  assert.equal(s.counts.started, 1);
  assert.equal(s.counts.ready, 1);
  assert.equal(s.counts.checks, 2);
  assert.equal(s.counts.busy, 1);
  assert.equal(s.counts.bytes, 123);
  assert.ok(!JSON.stringify(s.counts).includes(url));
}
for (const options of [{ hasCache: async k => k === cacheKey }, { isActive: () => false }]) {
  const s = setup(options);
  s.start();
  await tick();
  assert.equal(s.take(), null);
  assert.equal(s.counts.started, undefined);
}
for (const mismatch of [s => s.take(2), s => s.take(1, "changed")]) {
  const s = setup();
  s.start();
  await tick();
  assert.equal(mismatch(s), null);
  assert.equal(s.counts.discarded, 1);
  assert.equal((s.counts.drop_selection || 0) + (s.counts.drop_key || 0), 1);
}
for (const mode of ["late", "abort", "stale", "failed", "limited"]) {
  let resolve;
  const s = setup({ request: () => new Promise(r => { resolve = r; }) });
  s.start();
  await tick();
  const taken = s.take();
  if (mode === "abort") s.controller.abort();
  if (mode === "stale") el.currentSrc = "https://cdn.test/recycled";
  resolve(mode === "limited" ? { imageFailure: "gnHttp429" } : mode === "failed" ? null : ok);
  if (mode === "abort") await assert.rejects(taken, { name: "AbortError" });
  else if (mode === "limited") await assert.rejects(taken, /429/);
  else assert.equal(await taken, mode === "late" ? ok.dataUrl : null);
  el.currentSrc = url;
  assert.equal(s.counts.started, 1);
}
{
  let resolve;
  const s = setup({ hasCache: () => new Promise(r => { resolve = r; }) });
  s.start();
  await tick();
  assert.equal(s.take(), null);
  resolve(false);
  await tick();
  assert.equal(s.counts.cacheInterrupted, 1);
  assert.equal(s.counts.started, undefined);
}
// A reader idle notification may arrive even before the proxy starts. The
// image may be consumed when the anchor advances, never by an idle callback.
{
  const s = setup();
  s.start({ ...next, beyondTranslation: true });
  s.win.idle();
  await tick();
  s.win.reconcile([null, next], 0, 3);
  s.win.idle();
  assert.equal(s.counts.ready, undefined);
  assert.equal(await s.take(), ok.dataUrl);
  assert.equal(s.counts.extendedStarted, 1);
  assert.equal(s.counts.extendedUsed, 1);
  assert.equal(s.counts.idleUsed, 1);
  assert.equal(s.counts.started, 1);
}
{
  let time = 0;
  const s = setup({ now: () => time });
  s.start();
  await tick();
  s.win.idle();
  time = 29_000;
  s.win.idle();
  time = 30_000;
  assert.equal(s.take(), null);
  assert.equal(s.counts.drop_expired, 1);
}
{
  const s = setup({ idleMs: 1 });
  s.start();
  await tick();
  s.win.idle();
  await tick();
  assert.equal(s.counts.drop_expired, 1);
  assert.equal(s.take(), null);
}
{
  let resolve;
  const s = setup({ request: () => new Promise(r => { resolve = r; }), idleMs: 5 });
  s.start();
  await tick();
  s.win.idle();
  const taken = s.take();
  await tick();
  resolve(ok);
  assert.equal(await taken, ok.dataUrl);
  assert.equal(s.counts.late, 1);
  assert.equal(s.counts.drop_expired, undefined);
}
for (const reason of ["missing", "window", "url", "cancelled", "ambiguous", "size", "identity"]) {
  const s = setup();
  s.start();
  await tick();
  s.win.idle();
  if (reason === "cancelled") s.controller.abort();
  if (reason === "window") s.win.reconcile([null, next], 2, 5);
  if (reason === "missing") s.win.reconcile([], 0, 3);
  if (reason === "url") {
    el.currentSrc = url + "?new-token";
    s.win.reconcile([null, { ...next, url: el.currentSrc }], 0, 3);
    el.currentSrc = url;
  }
  if (reason === "ambiguous") s.win.reconcile([next, { ...next, el: { ...el } }], 1, 3);
  if (reason === "size") s.win.reconcile([{ ...next, el: { ...el, naturalWidth: 900 } }], 0, 3);
  if (reason === "identity") s.win.reconcile([{ ...next, el: { ...el, crossOrigin: "anonymous" } }], 0, 3);
  assert.equal(s.take(), null);
  assert.equal(s.counts["drop_" + reason], 1);
}
// Rebind only after a unique match in the current reader snapshot. The old
// index may now be outside the window even though the new index is inside.
for (const replace of [false, true]) {
  const s = setup();
  s.start();
  await tick();
  s.win.idle();
  const moved = replace ? { ...next, el: { ...el } } : next;
  s.win.reconcile([null, null, moved], 2, 5);
  s.win.reconcile([null, null, moved], 2, 5);
  assert.equal(await s.take(2, cacheKey, moved), ok.dataUrl);
  assert.equal(s.counts.indexChanged, 1);
  assert.equal(s.counts.elementReplaced || 0, Number(replace));
  assert.equal(s.counts.rebound, 1);
  assert.equal(s.counts.reboundUsed, 1);
  assert.equal(s.counts.started, 1);
}
{
  const s = setup();
  s.start();
  await tick();
  const replacement = { ...next, el: { ...el } };
  s.win.reconcile([null, replacement], 0, 3);
  assert.equal(s.take(1, "different-language", replacement), null);
  assert.equal(s.counts.drop_key, 1);
}
{
  let resolve;
  const s = setup({ request: () => new Promise(r => { resolve = r; }) });
  s.start();
  await tick();
  const other = { kind: "img", url: url + "2", el: { ...el, currentSrc: url + "2" } };
  s.win.reconcile([other, next], 0, 3);
  assert.equal(s.take(0, "other", other), null);
  s.win.skip(other, 0, "cache");
  s.win.skip(other, 0, "canvas");
  s.start(other);
  assert.equal(s.counts.differentSelected, 3);
  assert.equal(s.counts.started, 1);
  const replacement = { ...next, el: { ...el } };
  s.win.reconcile([other, replacement], 0, 3);
  const pending = s.take(1, cacheKey, replacement);
  resolve(ok);
  assert.equal(await pending, ok.dataUrl);
  assert.equal(s.counts.discarded, undefined);
  assert.equal(s.counts.reboundUsed, 1);
}
{
  let active = true;
  const s = setup({ isActive: () => active });
  s.start();
  await tick();
  active = false;
  s.win.reconcile([next], 0, 3);
  assert.equal(s.take(0), null);
  assert.equal(s.counts.drop_cancelled, 1);
}
for (const providerCooldown of [false, true]) {
  const s = setup({ translationCoolingDown: () => providerCooldown });
  if (!providerCooldown) s.win.pause(true, "translation");
  s.start();
  await tick();
  assert.equal(await s.take(), ok.dataUrl);
  assert.equal(s.counts.translationCooling, 1);
  assert.equal(s.counts.startedDuringTranslationCooldown, 1);
  assert.equal(s.counts.imageCooling, undefined);
}
{
  let time = 0;
  let attempts = 0;
  const s = setup({
    now: () => time,
    request: async () => ++attempts === 1 ? { imageFailure: "gnHttp429" } : ok,
  });
  s.start();
  await tick();
  await assert.rejects(s.take(), /429/);
  time = 29_999;
  s.start();
  assert.equal(s.counts.cooldown, 1);
  assert.equal(s.counts.imageCooling, 1);
  assert.equal(s.counts.translationCooling, undefined);
  assert.equal(attempts, 1);
  time++;
  s.start();
  await tick();
  assert.equal(await s.take(), ok.dataUrl);
}
function startup(options = {}, overrides = {}) {
  const s = setup(options);
  const target = { ...next, el: { ...el, complete: false, naturalWidth: 0, naturalHeight: 0 } };
  const stats = {};
  const offer = () => s.win.earlyAnchor([target], 0, {
    eligible: () => true, keyForSize: key, cachedBeforeSize: async () => false,
    record: (k, v = 1) => { stats[k] = (stats[k] || 0) + v; }, ...overrides,
  });
  return { ...s, target, stats, offer,
    ready() {
      Object.assign(target.el, el);
      s.win.reconcile([target], 0, 3);
    },
    consume: () => s.take(0, cacheKey, target),
  };
}
{
  let requests = 0;
  const s = startup({ request: async () => { requests++; return ok; } });
  s.offer();
  s.win.idle();
  await tick();
  s.win.reconcile([s.target], 0, 3);
  s.offer();
  s.start();
  assert.equal(s.counts.busy, 1);
  assert.equal(requests, 1);
  s.ready();
  assert.equal(s.win.peek(s.target, 0, cacheKey), null);
  assert.equal(await s.consume(), ok.dataUrl);
  assert.equal(s.stats.ready, 1);
  assert.equal(s.counts.ready, undefined);
  assert.equal(s.consume(), null);
}
for (const overrides of [
  { crossOrigin: "anonymous" }, { isConnected: false }, { complete: true },
  { src: url + "?changed" }, { currentSrc: "", src: url, srcset: url + " 1x" },
]) {
  const s = startup();
  Object.assign(s.target.el, overrides);
  s.offer();
  await tick();
  assert.equal(s.stats.started, undefined);
}
for (const cached of [true, null]) {
  const s = startup({}, { cachedBeforeSize: async () => cached });
  s.offer();
  await tick();
  assert.equal(s.stats[cached ? "cacheSkip" : "cacheUnknown"], 1);
  assert.equal(s.stats.started, undefined);
}
{
  const s = startup({ hasCache: async k => k === cacheKey });
  Object.assign(s.target.el, el, { complete: false });
  s.offer();
  await tick();
  assert.equal(s.stats.cacheSkip, 1);
  assert.equal(s.stats.started, undefined);
}
{
  let finish;
  const s = startup({}, { cachedBeforeSize: () => new Promise(resolve => { finish = resolve; }) });
  s.offer();
  s.ready();
  assert.equal(s.consume(), null);
  finish(false);
  await tick();
  assert.equal(s.stats.interrupted, 1);
  assert.equal(s.stats.started, undefined);
}
for (const change of ["url", "size", "element", "index", "cached", "abort", "expired"]) {
  let now = 0;
  const s = startup({ now: () => now });
  s.offer();
  s.win.idle();
  await tick();
  s.ready();
  if (change === "url") s.target.el.currentSrc += "?other";
  if (change === "size") s.target.el.naturalWidth++;
  if (change === "element") s.target.el = { ...el };
  if (change === "index") s.win.reconcile([{ url: "other" }, s.target], 1, 4);
  if (change === "cached") s.win.skip(s.target, 0, "cache");
  if (change === "abort") s.controller.abort();
  if (change === "expired") now = 31_000;
  assert.equal(s.consume(), null, change);
  assert.equal(s.stats.discarded, 1, change);
}
for (const outcome of ["late", "error", "429", "changed"]) {
  let release;
  const s = startup({ request: () => new Promise(resolve => { release = resolve; }) });
  s.offer();
  await tick();
  s.ready();
  const pending = s.consume();
  if (outcome === "changed") s.target.el.currentSrc += "?other";
  release(outcome === "429" ? { imageFailure: "gnHttp429" } : outcome === "error" ? null : ok);
  if (outcome === "429") await assert.rejects(pending, /429/);
  else assert.equal(await pending, outcome === "late" ? ok.dataUrl : null);
  assert.equal(s.stats.late, outcome === "late" ? 1 : undefined);
}
console.log("PASS live Google early anchor, pacing, identity, retention, rebind, expiry, ambiguity and independent cooldowns");
