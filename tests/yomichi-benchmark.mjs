// Run after bun run build. All probes live in a disposable Chrome profile.
// Measure the same scripted scroll in both modes, with no app instrumentation.
import assert from "node:assert/strict";
import { MESSAGE } from "../src/shared/consts.js";
import { READING_DELAY_MS } from "../src/shared/yomichi-history.js";
import { chapterPath, pageCount, withReaderFixture } from "./fixture/yomichi.mjs";

// Installed via chrome.scripting in the extension's isolated world. A WeakSet
// counts active observers without retaining the targets or callback closures.
async function installObservers({ tabId, confirmType, scanType }) {
  await chrome.scripting.executeScript({ target: { tabId }, args: [confirmType, scanType], func: function (confirmType, scanType) {
    const counters = globalThis.readerProbe = { confirmations: 0, scans: 0 };
    chrome.runtime.onMessage.addListener(message => {
      if (message.type === confirmType) counters.confirmations++;
      if (message.type === scanType) counters.scans++;
    });
    for (const name of ["IntersectionObserver", "MutationObserver"]) {
      const stats = counters[name] = { started: 0, active: 0, peak: 0 };
      const active = new WeakSet();
      const proto = globalThis[name].prototype;
      const { observe, disconnect } = proto;
      proto.observe = function (...args) {
        const result = observe.apply(this, args);
        if (!active.has(this)) {
          active.add(this);
          stats.started++;
          stats.peak = Math.max(stats.peak, ++stats.active);
        }
        return result;
      };
      proto.disconnect = function () {
        if (active.delete(this)) stats.active--;
        return disconnect.call(this);
      };
    }
  } });
}

function installWorkerProbe({ types, tabId }) {
  const counters = globalThis.workerProbe = {
    records: 0, writes: 0, positions: 0, positionWrites: 0, jobs: 0, status: 0, other: 0, network: 0, localIcons: 0, saveMs: [],
  };
  const jobs = new Set([types.OFFSCREEN_OCR, types.OFFSCREEN_INPAINT_REFINE, types.OFFSCREEN_PROCESS_PAGE,
    types.BYOK_TRANSLATE, types.TRANSLATE_FETCH, types.FETCH_IMAGE, types.FETCH_MANGA_COVER]);
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.tab?.id !== tabId) return;
    if (message.type === types.YOMICHI_RECORD_READING) counters.records++;
    else if (message.type === types.YOMICHI_POSITION) counters.positions++;
    else if (message.type === types.CHAPTER_DB_GET_STATUS) counters.status++;
    else if (jobs.has(message.type)) counters.jobs++;
    else counters.other++;
  });
  // Match each worker database open to its own commit, excluding dwell and
  // tab confirmation. Do not retain a connection after the save.
  const starts = new WeakMap();
  const open = indexedDB.open.bind(indexedDB);
  indexedDB.open = (name, ...args) => {
    const start = performance.now();
    const request = open(name, ...args);
    if (name === "koma-yomichi") {
      request.addEventListener("success", () => starts.set(request.result, start), { once: true });
    }
    return request;
  };
  // Count committed writes, including overwrites. Row count alone would miss
  // accidental repeated saves and intentional rereads of the same chapter.
  for (const method of ["put", "add"]) {
    const original = IDBObjectStore.prototype[method];
    IDBObjectStore.prototype[method] = function (...args) {
      const request = original.apply(this, args);
      if (this.transaction.db.name === "koma-yomichi" && this.name === "positions") {
        this.transaction.addEventListener("complete", () => counters.positionWrites++, { once: true });
      }
      if (this.transaction.db.name === "koma-yomichi" && this.name === "chapters") {
        const start = starts.get(this.transaction.db);
        this.transaction.addEventListener("complete", () => {
          counters.writes++;
          counters.saveMs.push(Number((performance.now() - start).toFixed(2)));
        }, { once: true });
      }
      return request;
    };
  }
  const fetch = globalThis.fetch;
  globalThis.fetch = function (...args) {
    // Chrome implements action.setIcon({ path }) with fetch of packaged icons.
    const url = new URL(args[0]?.url || args[0], location.href);
    if (url.origin === location.origin && /^\/(?:dist\/)?img\/icon(16|32|48|128)(-gray)?\.png$/.test(url.pathname)) {
      counters.localIcons++;
    } else counters.network++;
    return fetch.apply(this, args);
  };
}

async function snapshot(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  const { metrics } = await cdp.send("Performance.getMetrics");
  const get = key => metrics.find(m => m.name === key).value;
  return { script: get("ScriptDuration"), heap: get("JSHeapUsedSize"), elapsed: get("Timestamp") };
}

async function replay(yomichi) {
  let report;
  await withReaderFixture(async ({ context, root, driver, history, requests, waitForReader }) => {
    await driver.evaluate(yomichi => chrome.storage.local.set({
      siteFeatures: { "mangafire.to": { translation: false, yomichi } },
    }), yomichi);
    const reader = context.pages()[0];
    const cdp = await context.newCDPSession(reader);
    await cdp.send("Performance.enable");
    await reader.goto("https://mangafire.to" + chapterPath + "1");
    await reader.bringToFront();
    await waitForReader(reader, yomichi);
    assert.equal(await reader.locator(".reader-page").count(), pageCount);
    // Exclude startup, first layout and IndexedDB creation from steady-state
    // measurements. Both modes start the trace at the top of the same strip.
    await reader.waitForTimeout(READING_DELAY_MS + 1000);
    assert.equal((await history()).length, Number(yomichi), "warm-up");
    const tabId = await driver.evaluate(async () =>
      (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id);
    await driver.evaluate(installObservers, { tabId, confirmType: MESSAGE.YOMICHI_CONFIRM_READING,
      scanType: MESSAGE.YOMICHI_SCAN_LIST });
    const worker = context.serviceWorkers().find(worker => worker.url().startsWith(root));
    assert.ok(worker, "loaded extension worker");
    await worker.evaluate(installWorkerProbe, { tabId, types: MESSAGE });

    const visits = [67, 68, 67]; // rereading 67 must update its time, without adding a duplicate
    const skipped = [69, 70, 71, 72, 73, 74, 75, 76];
    const route = [visits[0], ...skipped, ...visits.slice(1)];
    const beforeRequests = { ...requests };
    assert.deepEqual(beforeRequests, { documents: 1, images: 1, unexpected: 0 }, "only fixture resources");
    const before = await snapshot(cdp);
    const steps = await reader.evaluate(async ({ route, skipped, delay }) => {
      let steps = 0;
      const height = document.documentElement.scrollHeight - innerHeight;
      for (const chapter of route) {
        history.pushState({}, "", "chapter-" + chapter);
        document.title = "Solo Leveling Chapter " + chapter;
        const duration = skipped.includes(chapter) ? 800 : delay + 1200;
        const start = performance.now();
        const count = duration / 100;
        for (let i = 0; i < count; i++) {
          scrollTo(0, Math.round(height * i / (count - 1)));
          steps++;
          await new Promise(resolve => setTimeout(resolve, start + (i + 1) * 100 - performance.now()));
        }
      }
      return steps;
    }, { route, skipped, delay: READING_DELAY_MS });
    const after = await snapshot(cdp);
    const counts = await worker.evaluate(() => globalThis.workerProbe);
    const probe = await driver.evaluate(async tabId => (await chrome.scripting.executeScript({
      target: { tabId }, func: () => globalThis.readerProbe,
    }))[0].result, tabId);

    const expected = yomichi ? visits.length : 0;
    assert.deepEqual(requests, beforeRequests, "no reader requests during scroll or chapter changes");
    assert.equal(counts.network, 0, "no worker network requests");
    assert.equal(probe.scans, 0, "scrolling must never trigger a Y3 list scan");
    assert.equal(counts.other, 0, "no extra reader messages");
    assert.equal(counts.jobs, 0, "no image fetch, OCR, inpainting or translation");
    assert.equal(counts.records, expected, "one record message per valid visit");
    assert.equal(probe.confirmations, expected, "one worker confirmation per visit");
    assert.equal(counts.writes, expected, "one committed chapter write per visit");
    assert.ok(counts.positions <= (yomichi ? route.length + expected * 2 : 0));
    assert.ok(counts.positionWrites <= expected * 2);
    assert.ok(counts.saveMs.every(value => Number.isFinite(value) && value >= 0));
    assert.equal(counts.status, 2 * route.length, "Y1 offline status requests");
    for (const key of ["IntersectionObserver", "MutationObserver"]) {
      assert.deepEqual(probe[key], { started: yomichi ? route.length : 0, peak: Number(yomichi), active: 0 }, key);
    }
    assert.equal(await reader.locator(".mt-badge, .mt-layer").count(), 0);
    assert.deepEqual((await history()).map(row => row.chapterLabel),
      yomichi ? ["Chapter 67", "Chapter 68", "Chapter 1"] : [], "reread order and skipped chapters");
    const ms = seconds => Number((seconds * 1000).toFixed(2));
    const kib = bytes => Math.round(bytes / 1024);
    report = {
      mode: yomichi ? "yomichi" : "off", chapters: route.length, steps,
      elapsedMs: ms(after.elapsed - before.elapsed), scriptMs: ms(after.script - before.script),
      heapStartKiB: kib(before.heap), heapEndKiB: kib(after.heap), heapDeltaKiB: kib(after.heap - before.heap),
      ...counts, ...probe,
    };
  });
  return report;
}

const saves = [];
for (let run = 1; run <= 3; run++) {
  const off = await replay(false);
  const on = await replay(true);
  assert.equal(on.steps, off.steps);
  assert.equal(on.other, off.other, "same unrelated messages");
  assert.equal(on.localIcons, off.localIcons);
  console.log(JSON.stringify({ run, off, on }));
  saves.push(...on.saveMs);
}
saves.sort((a, b) => a - b);
console.log(JSON.stringify({ workerSaveMs: { min: saves[0], median: saves[4], max: saves.at(-1) } }));
console.log("PASS Yomichi scroll replay, observer cleanup and committed writes");
