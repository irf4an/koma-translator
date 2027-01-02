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
  // This fixture measures WASM OCR and fast inpaint. Keep idle WebGPU
  // LaMa initialization from competing with the subsequent model switch.
  await page.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: undefined }));
  const origin = "http://127.0.0.1:4444";
  const detectors = [];
  const chineseAssets = [];
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith("/vendor/models/det")) detectors.push(path.basename(url.pathname));
    if (url.pathname.includes("_v6_small.")) chineseAssets.push(path.basename(url.pathname));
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
  assert.deepEqual(detectors, ["det_v6_tiny.onnx"], "English warmup and Japanese page and region OCR share Tiny");

  // Alternate languages within a single offscreen document. Run the same
  // pixels through both detection paths to catch a stale session after a switch.
  const boxes = await page.evaluate(async () => {
    const { detectPageLines } = await import("/src/offscreen/paddle-ocr.js");
    const img = new Image();
    img.src = "/tests/fixture/manga.png";
    await img.decode();
    const results = {};
    for (const sourceLang of ["en", "zh-CN", "ja", "zh-TW", "auto", "ko"]) {
      const type = ["ko", "zh-TW"].includes(sourceLang) ? "region" : "page";
      results[sourceLang] = await detectPageLines(img, img.naturalWidth, img.naturalHeight, { sourceLang, type });
    }
    return results;
  });
  assert.deepEqual(detectors, ["det_v6_tiny.onnx", "det.onnx"]);
  assert.ok(boxes.en.length && boxes["zh-CN"].length);
  assert.notDeepEqual(boxes.en, boxes["zh-CN"]);
  assert.deepEqual(boxes.ja, boxes.en);
  assert.deepEqual(boxes.ko, boxes.en);
  assert.deepEqual(boxes["zh-TW"], boxes["zh-CN"]);
  assert.deepEqual(boxes.auto, boxes.en);
  console.log("PASS Tiny and v5 session reuse across page and region detection");
  assert.deepEqual(chineseAssets, [], "Detection and Japanese recognition do not load v6 Small");
  const chinese = await page.evaluate(async () => {
    const { recognizeClusterWithPaddle } = await import("/src/offscreen/paddle-ocr.js");
    const canvas = document.createElement("canvas");
    canvas.width = 340;
    canvas.height = 72;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = '40px "Microsoft YaHei", "Malgun Gothic", sans-serif';
    ctx.fillStyle = "black";
    ctx.fillText("今天天氣很好", 10, 51);
    const line = { x: 3, y: 5, w: Math.ceil(ctx.measureText("今天天氣很好").width) + 14, h: 55 };
    const result = [];
    for (const sourceLang of ["zh-CN", "ja", "zh-TW"]) {
      const ocr = await recognizeClusterWithPaddle(canvas, [line],
        { x: 0, y: 0, w: canvas.width, h: canvas.height, mode: "dark-on-light" },
        { sourceLang, pageState: { lockedRecKind: "en" } });
      result.push(ocr.words?.map(w => w.text).join(""));
    }
    return result;
  });
  assert.deepEqual(chineseAssets.sort(), ["dict_v6_small.txt", "rec_v6_small.onnx"]);
  assert.equal(chinese[0], "今天天氣很好");
  assert.equal(chinese[2], chinese[0]);
  console.log("PASS Chinese v6 Small recognition and dictionary reuse across language switches");

  // Switch models in the same worker. Use synthetic dialogue so the fixture
  // does not depend on a reader URL or a copy of an episode.
  const korean = await page.evaluate(async () => {
    const { recognizeClusterWithPaddle } = await import("/src/offscreen/paddle-ocr.js");
    const { cleanBubbleText } = await import("/src/offscreen/text-filter.js");
    const canvas = document.createElement("canvas");
    canvas.width = 420;
    canvas.height = 120;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = '38px "Malgun Gothic", "Noto Sans CJK KR", sans-serif';
    ctx.fillStyle = "black";
    const lines = ["오늘 날씨가", "정말 좋아요"].map((text, i) => {
      ctx.fillText(text, 8, i * 60 + 39);
      return { x: 2, y: i * 60, w: Math.ceil(ctx.measureText(text).width) + 12, h: 50 };
    });
    const cluster = { x: 0, y: 0, w: canvas.width, h: canvas.height, mode: "dark-on-light" };
    const deep = { liveRec: {}, liveLlmRecognition: true, liveLlmBatch: {} };
    const run = async profile => {
      const result = await recognizeClusterWithPaddle(canvas, lines, cluster, {
        sourceLang: "ko", pageState: { lockedRecKind: "en" }, deep: profile,
      });
      return cleanBubbleText(result.words || []);
    };
    return { plain: await run(), observed: await run(deep), deep };
  });
  assert.equal(korean.plain, "오늘 날씨가\n정말 좋아요");
  assert.equal(korean.observed, korean.plain);
  assert.equal(korean.deep.liveRec.korean, 2);
  assert.equal(korean.deep.recRuns, 2);
  assert.equal(korean.deep.liveLlmBatch.fixed, 2);
  console.log("PASS Korean recognition, word spacing and diagnostics parity");
} finally {
  await browser.close();
}
