// Isolated WASM experiment. No reader, extension storage, user content or
// providers. Never import this harness into the production worker.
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
  const results = await page.evaluate(async () => {
    window.chrome = { runtime: { getURL: p => location.origin + "/" + p } };
    const { recognizeLineBox } = await import("/src/offscreen/paddle-ocr.js");
    const { finishBatchGroup } = await import("/src/shared/llm-recognition-batch.js");
    const img = new Image();
    img.src = "/tests/fixture/manga.png";
    await img.decode();
    // Short and long fixture lines, drawn at controlled tensor widths.
    const crops = [[155, 143, 105], [604, 256, 112], [231, 602, 102], [628, 766, 83],
      [204, 641, 159], [606, 805, 129], [549, 294, 220], [89, 181, 242]];
    function sample(model, width, i) {
      const canvas = document.createElement("canvas");
      canvas.width = width - 12;
      canvas.height = 48;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, 48);
      if (model === "en") {
        const labels = width < 150 ? ["OK!", "NO", "RUN", "YES"] :
          width < 300 ? ["Go ahead", "Wait!", "Hello", "Be ready"] :
          ["Are you ready?", "Time for lunch!", "Go to the park", "Wait a second"];
        ctx.font = (i % 2 ? "bold " : "") + "34px Arial";
        ctx.fillStyle = "black";
        ctx.fillText(labels[i], 3, 36, canvas.width - 6);
      } else {
        const [x, y, w] = crops[i + (width < 150 ? 0 : 4)];
        ctx.drawImage(img, x, y, w, 32, 2, 3, canvas.width - 4, 42);
      }
      const box = { x: 0, y: 0, w: canvas.width, h: canvas.height };
      return () => recognizeLineBox(canvas, box, { recKind: model });
    }

    // Capture the real serial preprocessing and reuse the real decoder for
    // each batched output slice. Only this isolated browser intercepts run().
    const proto = ort.InferenceSession.prototype;
    const run = proto.run;
    async function intercept(infer, hook) {
      proto.run = hook;
      try { return await infer(); }
      finally { proto.run = run; }
    }
    async function serialSample(infer) {
      const row = { infer };
      row.reference = await intercept(infer, function(feeds, ...args) {
        const input = feeds[this.inputNames[0]];
        row.session = this;
        row.width = input.dims[3];
        row.height = input.dims[2];
        row.input = new ort.Tensor("float32", input.data.slice(), input.dims);
        return run.call(this, feeds, ...args);
      });
      return row;
    }
    function pack(rows) {
      const { width, height } = rows[0];
      const data = new Float32Array(rows.length * 3 * height * width);
      // The serial normalizer maps white to +1. Right-pad each NCHW plane
      // independently without rescaling or shifting any source pixels.
      if (rows.some(row => row.width !== width)) data.fill(1);
      for (let i = 0; i < rows.length; i++) {
        const { input, width: w } = rows[i];
        const offset = i * 3 * height * width;
        if (w === width) data.set(input.data, offset);
        else for (let y = 0; y < 3 * height; y++) {
          data.set(input.data.subarray(y * w, (y + 1) * w), offset + y * width);
        }
      }
      return new ort.Tensor("float32", data, [rows.length, 3, height, width]);
    }
    async function compare(rows, output, stats) {
      const [n, seq, classes] = output.dims;
      if (n !== rows.length || !seq || !classes || output.data.length !== n * seq * classes)
        throw Error("Unexpected recognition output shape");
      for (let i = 0; i < n; i++) {
        const { session, width, infer, reference } = rows[i];
        const slice = output.data.slice(i * seq * classes, (i + 1) * seq * classes);
        const actual = await intercept(infer, async () => ({
          [session.outputNames[0]]: new ort.Tensor("float32", slice, [1, seq, classes]),
        }));
        stats.rows++;
        if (width !== rows[0].width) stats.padded++;
        if (reference.text) stats.nonempty++;
        if (actual.text !== reference.text) stats.textDiff++;
        if (actual.confidence !== reference.confidence) stats.confDiff++;
        // Threshold crossings are a risk signal only. Other fallback triggers
        // and page history are deliberately absent from these line fixtures.
        if (stats.model === "en") {
          for (const threshold of [78, 82]) {
            if ((actual.confidence < threshold) !== (reference.confidence < threshold)) stats["cross" + threshold]++;
          }
        }
        stats.maxDelta = Math.max(stats.maxDelta, Math.abs(actual.confidence - reference.confidence));
      }
    }
    const median = values => {
      values.sort((a, b) => a - b);
      return (values[1] + values[2]) / 2;
    };
    async function check(model, width, size, padded, stats) {
      const rows = [];
      const step = width < 150 ? 3 : 5;
      for (let i = 0; i < size; i++) {
        rows.push(await serialSample(sample(model, width - (padded ? i * step : 0), i)));
      }
      const plan = {};
      finishBatchGroup(plan, rows.map(r => ({ model, height: r.height, width: r.width, outputBytes: 0, ms: 0 })), model);
      if (plan[(padded ? "pad" : "exact") + size] !== 1) throw Error("Fixture outside shadow plan");
      const session = rows[0].session;
      const execute = async input => (await session.run({ [session.inputNames[0]]: input }))[session.outputNames[0]];
      const batch = pack(rows);
      try {
        stats.shape = session.inputMetadata[0].shape.join("×");
        const out = await execute(batch);
        try {
          stats.peak = Math.max(stats.peak, batch.data.byteLength + out.data.byteLength);
          await compare(rows, out, stats);
        } finally { out.dispose(); }

        // Warmed by the correctness checks above. Alternate order for four
        // paired trials. Keep packing separate from model execution.
        const serial = [], batched = [], packing = [];
        const measure = async (inputs, times) => {
          const start = performance.now();
          for (const input of inputs) (await execute(input)).dispose();
          times.push(performance.now() - start);
        };
        const inputs = rows.map(r => r.input);
        for (let k = 0; k < 4; k++) {
          const start = performance.now();
          pack(rows).dispose();
          packing.push(performance.now() - start);
          if (k % 2 === 0) await measure(inputs, serial);
          await measure([batch], batched);
          if (k % 2 === 1) await measure(inputs, serial);
        }
        stats.serial += median(serial);
        stats.batch += median(batched);
        stats.pack += median(packing);
      } finally {
        batch.dispose();
        for (const row of rows) row.input.dispose();
      }
    }
    const results = [];
    for (const model of ["en", "multi"]) {
      for (const padded of [false, true]) {
        for (const size of [2, 3, 4]) {
          const stats = { model, paddedPlan: padded, size, rows: 0, padded: 0, nonempty: 0, textDiff: 0,
            confDiff: 0, maxDelta: 0, cross78: 0, cross82: 0, peak: 0, serial: 0, batch: 0, pack: 0 };
          for (const width of [115, 224, 372]) await check(model, width, size, padded, stats);
          results.push(stats);
        }
      }
    }
    return results;
  });
  console.log("WASM threads=1 · widths 115/224/372 · summed per-shape medians of 4 warm trials (ms)");
  for (const r of results) {
    assert.equal(r.rows, 3 * r.size);
    assert.equal(r.padded, r.paddedPlan ? 3 * (r.size - 1) : 0);
    assert.ok(r.nonempty > 0 && r.serial > 0 && r.batch > 0 && r.peak > 0);
    if (r.size === 2 && !r.paddedPlan) console.log(r.model, r.shape);
    console.log(r.model, r.paddedPlan ? "pad" : "exact", "B" + r.size,
      "rows/padded/nonempty", [r.rows, r.padded, r.nonempty].join("/"),
      "text/conf/maxDelta", [r.textDiff, r.confDiff, r.maxDelta].join("/"),
      "serial/batch/pack", [r.serial, r.batch, r.pack].map(n => n.toFixed(2)).join("/"),
      "peak I/O MiB", (r.peak / 1048576).toFixed(2));
  }
  for (const padded of [false, true]) {
    const subset = results.filter(r => r.paddedPlan === padded);
    const total = key => subset.reduce((n, r) => n + r[key], 0);
    console.log(padded ? "PAD" : "EXACT", "rows", total("rows"), "text differences", total("textDiff"),
      "confidence differences", total("confDiff"), "EN threshold crossings 78/82", total("cross78") + "/" + total("cross82"),
      "inference + pack vs serial",
      ((total("batch") + total("pack")) / total("serial")).toFixed(3) + "×");
    if (!padded) assert.equal(total("textDiff") + total("confDiff"), 0, "Equal-width output parity regression");
  }
  console.log("PASS isolated Paddle shadow experiment completed. Live recognition remains serial.");
} finally {
  await browser.close();
}
