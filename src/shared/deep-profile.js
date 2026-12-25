import { formatGoogleResources, resourceTotals } from "./google-resource-profile.js";

// Independent work totals, never additive blocking stages. All values are
// monotone numeric counters in one page, worker run, or batch.
const totals = [
  ...resourceTotals,
  "ocrPages", "aheadPages", "ocrWork", "queue", "bridge", "decode", "canvas", "input", "inputEncode",
  "grouping", "lines", "localLines", "bubbles", "recognition", "contours", "mask", "lineCount", "bubbleCount",
  "clusterCount", "detRuns", "bubbleRuns", "recRuns", "detRun", "bubbleRun", "recRun", "modelReady",
  "tessCalls", "tessClusters", "tessTime", "fastOnly", "lamaJobs", "lamaDone", "lamaTime",
  "lamaQueue", "lamaInit", "lamaPrep", "lamaRun", "lamaPost", "lamaEncode", "lamaCrops",
  "lamaPixels", "maskPixels", "renderPages", "renderTime", "inpaintDecode", "fonts", "renderCanvas", "layout", "draw", "webp", "base64", "bytes",
];
const peaks = ["peakOcr", "peakLama", "peakRender"];

export function addMetric(stats, key, value = 1) {
  if (stats) stats[key] = (stats[key] || 0) + value;
}

export function elapsedMetric(stats, key, start) {
  if (stats) addMetric(stats, key, performance.now() - start);
}

export function mergeDeep(target, source, previous = {}) {
  if (!target || !source) return;
  for (const key of totals) {
    const value = source[key];
    if (!Number.isFinite(value) || value <= (previous[key] || 0)) continue;
    addMetric(target, key, value - (previous[key] || 0));
    previous[key] = value;
  }
  for (const key of peaks) {
    if (Number.isFinite(source[key])) target[key] = Math.max(target[key] || 0, source[key]);
  }
}

export function recordOcrWork(stats, result) {
  if (!stats) return;
  addMetric(stats, "ocrPages");
  addMetric(stats, "bubbleCount", result?.bubbles?.length || 0);
  for (const key of ["lines", "bubbles", "recognition", "mask"]) {
    addMetric(stats, key, result?.timings?.[key] || 0);
  }
  stats.peakOcr = stats.ocrWork || 0;
}

export function recordRender(stats, start, encodeStart, blob) {
  if (!stats) return;
  const end = performance.now();
  addMetric(stats, "base64", end - encodeStart);
  addMetric(stats, "renderPages");
  addMetric(stats, "renderTime", end - start);
  addMetric(stats, "bytes", blob.size);
  stats.peakRender = Math.max(stats.peakRender || 0, end - start);
}

export function formatDeep(d, id, seconds) {
  if (!d?.ocrPages && !d?.renderPages) return [];
  const t = (en, ind) => id ? ind : en;
  const n = key => d[key] || 0;
  const counts = (...keys) => keys.map(n).join(" / ");
  const times = (...keys) => keys.map(k => seconds(n(k))).join(" / ");
  const avg = (total, count) => seconds(total / Math.max(1, count));

  const lines = [
    ...formatGoogleResources(d, id, seconds),
    t("Deep profile · overlapping work", "Profil detail · proses paralel"),
    t("Do not add these times to the batch total.", "Durasi ini tidak dijumlahkan ke total batch."),
    "",
    t("OCR · all passes", "OCR · semua proses"),
    t("Passes / lookahead  ", "Proses / lookahead  ") + counts("ocrPages", "aheadPages"),
    t("OCR work  ", "Kerja OCR  ") + times("ocrWork"),
    t("Average / longest  ", "Rata-rata / terlama  ") + avg(n("ocrWork"), n("ocrPages")) + " / " + times("peakOcr"),
    t("Queue / bridge overhead  ", "Antrean / komunikasi  ") + times("queue", "bridge"),
    t("Input prep / encode  ", "Persiapan / enkode input  ") + times("input", "inputEncode"),
    t("Decode / preprocessing  ", "Dekode / praproses  ") + times("decode", "canvas"),
    t("Text detection  ", "Deteksi teks  ") + times("lines"),
    t("Region grouping incl. re-detection  ", "Pengelompokan termasuk deteksi ulang  ") + times("grouping"),
    t("Region re-detection  ", "Deteksi ulang area  ") + times("localLines"),
    t("Bubble detection  ", "Deteksi balon  ") + times("bubbles"),
    t("Cluster recognition  ", "Pengenalan klaster  ") + times("recognition"),
    t("Contours / fast inpaint  ", "Kontur / inpaint awal  ") + times("contours", "mask"),
    t("Lines / clusters / bubbles  ", "Baris / klaster / balon  ") + counts("lineCount", "clusterCount", "bubbleCount"),
    "",
    t("Inside OCR · WASM models", "Rincian OCR · model WASM"),
    t("Model readiness  ", "Tunggu model  ") + times("modelReady"),
    "Paddle det  " + times("detRun") + " (" + n("detRuns") + t(" calls)", " panggilan)"),
    "Bubble detector  " + times("bubbleRun") + " (" + n("bubbleRuns") + t(" calls)", " panggilan)"),
    "Paddle rec  " + times("recRun") + " (" + n("recRuns") + t(" calls)", " panggilan)"),
    t("Tesseract clusters / calls  ", "Klaster / panggilan Tesseract  ") + counts("tessClusters", "tessCalls"),
    t("Tesseract fallback  ", "Fallback Tesseract  ") + times("tessTime"),
    "",
    t("LaMa · WebGPU requested", "LaMa · target WebGPU"),
    t("Fast-only passes  ", "Hanya inpaint awal  ") + n("fastOnly"),
    t("AI jobs / refined  ", "Proses AI / berhasil  ") + counts("lamaJobs", "lamaDone"),
  ];
  if (d.lamaJobs) lines.push(
    "Total  " + times("lamaTime"),
    t("Average / longest  ", "Rata-rata / terlama  ") + avg(n("lamaTime"), d.lamaJobs) + " / " + times("peakLama"),
    t("Queue / model ready  ", "Antrean / tunggu model  ") + times("lamaQueue", "lamaInit"),
    t("Mask + tensor prep  ", "Persiapan mask + tensor  ") + times("lamaPrep"),
    t("Inference  ", "Inferensi  ") + times("lamaRun"),
    t("Postprocess / PNG  ", "Pascaproses / PNG  ") + times("lamaPost", "lamaEncode"),
    t("Crops / input pixels  ", "Potongan / piksel input  ") + counts("lamaCrops", "lamaPixels"),
    t("Masked input  ", "Area mask input  ") + (d.lamaPixels ? (100 * n("maskPixels") / d.lamaPixels).toFixed(2) + "%" : "—"),
  );
  if (d.renderPages) lines.push(
    "",
    t("Rendering · pages  ", "Render · halaman  ") + d.renderPages,
    t("Inpaint decode / fonts before render  ", "Dekode inpaint / font sebelum render  ") + times("inpaintDecode", "fonts"),
    t("Canvas preparation  ", "Persiapan kanvas  ") + times("renderCanvas"),
    t("Text layout / draw  ", "Tata letak / gambar teks  ") + times("layout", "draw"),
    "WebP / Base64  " + times("webp", "base64"),
    t("Average / longest  ", "Rata-rata / terlama  ") + avg(n("renderTime"), d.renderPages) + " / " + times("peakRender"),
    t("Average output  ", "Ukuran rata-rata  ") + (n("bytes") / d.renderPages / 1024).toFixed(1) + " KiB",
  );
  return [...lines, ""];
}
