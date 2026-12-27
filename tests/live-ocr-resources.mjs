// Compare each engine's normal canvas path with and without diagnostics.
import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright-core";

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
});
try {
  const page = await browser.newPage();
  const origin = "http://127.0.0.1:4444";
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
      body: '<script src="/vendor/ort/ort.webgpu.min.js"></script>' });
    if (!/^\/(vendor\/|src\/|tests\/fixture\/manga.png$)/.test(url.pathname)) return route.abort();
    return route.fulfill({ path: path.resolve("." + url.pathname) });
  });
  await page.goto(origin);
  const checks = await page.evaluate(async () => {
    let receive;
    window.chrome = { runtime: { getURL: p => location.origin + "/" + p,
      onMessage: { addListener(fn) { receive = fn; } } } };
    await import("/src/offscreen/ocr.js");
    const img = new Image();
    img.src = "/tests/fixture/manga.png";
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d").drawImage(img, 0, 0);
    const dataUrl = canvas.toDataURL();
    async function run(liveGoogleResources, liveGoogleRegionReadback = true, liveLlmRecognition = false, liveDiagnostics = true) {
      const reply = await new Promise(resolve => receive({
        target: "offscreen", type: "offscreen_ocr",
        payload: { dataUrl, sourceLang: "ja", aiInpainting: false, deepProfile: true,
          liveDiagnostics, liveGoogleRegionReadback, liveGoogleResources, liveLlmRecognition },
      }, {}, resolve));
      if (!reply.ok) throw Error(reply.error);
      return reply.result;
    }
    const baseline = await run(false);
    const observed = await run(true);
    const plain = await run(false, false, true, false);
    const start = performance.timeOrigin + performance.now();
    const llm = await run(false, false, true);
    const ld = llm.deep, lr = ld.liveRec;
    const identical = (a, b) => ["bubbles", "rawText", "sourceWidth", "sourceHeight", "inpaintDataUrl"]
      .every(k => JSON.stringify(a[k]) === JSON.stringify(b[k]));
    const d = observed.deep;
    const r = d.liveRec;
    const rejections = ["overlap", "claimed", "empty", "filtered", "noise", "sfx", "sign", "panel", "duplicate", "postFilter"];
    return {
      matchingOutput: identical(baseline, observed) && identical(plain, llm),
      isolated: !plain.deep.liveRec && !plain.deep.liveLlmRecognition && !d.liveLlmRecognition &&
        !plain.deep.liveLlmBatch && !d.liveLlmBatch && !baseline.deep.liveLlmBatch &&
        ld.liveLlmRecognition && !ld.liveGoogle && !ld.google,
      shadow: Object.values(ld.liveLlmBatch).every(n => Number.isFinite(n) && n >= 0) &&
        ld.liveLlmBatch.conditional > 0 && !ld.liveLlmBatch.fixed &&
        ld.liveLlmBatch.conditional + (lr.alternate || 0) + (lr.vertical || 0) === ld.recRuns,
      timed: lr.startTime >= start && lr.startTime + ld.recognition <= performance.timeOrigin + performance.now() &&
        Object.values(lr).every(n => Number.isFinite(n) && n >= 0),
      sameCalls: ld.recRuns === plain.deep.recRuns && ld.recRuns === (lr.english || 0) + (lr.multi || 0) &&
        Math.abs(ld.recRun - (lr.englishMs || 0) - (lr.multiMs || 0)) < 0.001,
      noCounters: !baseline.deep.liveRec && !baseline.deep.google,
      calls: d.recRuns, baselineCalls: baseline.deep.recRuns,
      widths: ["english", "multi"].flatMap(m => ["small", "medium", "wide"].map(w => r[m+w] || 0))
        .reduce((n, v) => n + v, 0),
      comparisons: ["latin", "blank", "shortLow", "shortOnly", "low"].reduce((n, k) => n + (r[k+"Calls"] || 0), 0),
      alternate: r.alternate || 0,
      lines: (r.english || 0) + (r.multi || 0),
      sizes: (r.small || 0) + (r.medium || 0) + (r.wide || 0),
      clusters: d.clusterCount, candidates: r.primary + (r.fallback || 0),
      outcomes: observed.bubbles.length + rejections.reduce((v, k) => v + (r[k] || 0), 0),
      output: observed.bubbles.length > 0 && !!observed.inpaintDataUrl,
      numericOnly: Object.values(r).every(n => Number.isFinite(n) && n >= 0),
    };
  });
  assert.ok(checks.output && checks.calls > 0, JSON.stringify(checks));
  assert.ok(checks.isolated && checks.timed && checks.sameCalls && checks.shadow, JSON.stringify(checks));
  assert.ok(checks.matchingOutput && checks.noCounters && checks.numericOnly, JSON.stringify(checks));
  for (const k of ["baselineCalls", "sizes", "lines", "widths"]) assert.equal(checks[k], checks.calls);
  assert.equal(checks.comparisons, checks.alternate);
  assert.equal(checks.clusters, checks.candidates);
  assert.equal(checks.clusters, checks.outcomes);
  console.log("PASS live OCR fixture, identical results with diagnostics", checks.calls, "calls,", checks.clusters, "clusters");
} finally {
  await browser.close();
}
