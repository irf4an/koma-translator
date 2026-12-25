// Per-pass counters only. A page belongs to the overlap group if any of its
// OCR work intersects the preceding Google job's final inference.
const detectors = ["page", "region", "bubble"];
const steps = ["Canvas", "Read", "Tensor", "Run", "Post"];
const stages = ["ocrWork", "lines", "localLines", "bubbles", "recognition", "mask", "recRuns",
  "inputRead", "crop", ...detectors.flatMap(type => ["Calls", ...steps].map(step => type + step))];
const metric = (group, key) => group + key[0].toUpperCase() + key.slice(1);
export const resourceTotals = ["parallel", "serial"].flatMap(group =>
  ["Passes", "Crops", "Inference", ...stages].map(key => metric(group, key)));

// Each mark closes the preceding interval. Do not allocate a timer or read
// the clock for other engines. No additional pixel reads or GPU fences.
export function detectorTimer(metrics, type) {
  let last = performance.now();
  return step => {
    const now = performance.now();
    const key = type + step;
    metrics[key] = (metrics[key] || 0) + now - last;
    if (step === "Post") metrics[type + "Calls"] = (metrics[type + "Calls"] || 0) + 1;
    last = now;
  };
}

export function groupGoogleOcr(deep, overlap) {
  const group = overlap > 0 ? "parallel" : "serial";
  deep[group + "Passes"] = 1;
  for (const key of stages) {
    const value = deep.google[key] ?? deep[key];
    if (value) deep[metric(group, key)] = value;
  }
}

export function formatGoogleResources(d, id, seconds) {
  if (!d.parallelPasses && !d.serialPasses) return [];
  const t = (en, ind) => id ? ind : en;
  const lines = [
    t("Google resource diagnostics", "Diagnostik sumber daya Google"),
    t("Whole OCR passes grouped by overlap. Timings are nested.",
      "Seluruh proses OCR dikelompokkan menurut overlap. Durasi saling mencakup."),
  ];
  for (const group of ["parallel", "serial"]) {
    const n = key => d[metric(group, key)] || 0;
    const avg = (key, count) => n(count) ? seconds(n(key) / n(count)) : "—";
    const times = (...keys) => keys.map(key => seconds(n(key))).join(" / ");
    lines.push("", group === "parallel" ? t("With overlap", "Dengan overlap") : t("Without overlap", "Tanpa overlap"),
      t("OCR passes / total / avg  ", "Proses OCR / total / rerata  ") +
        [n("Passes"), seconds(n("ocrWork")), avg("ocrWork", "Passes")].join(" / "),
      t("LaMa crops / inference / avg  ", "Crop LaMa / inferensi / rerata  ") +
        [n("Crops"), seconds(n("Inference")), avg("Inference", "Crops")].join(" / "));
    if (!n("Passes")) continue;
    lines.push(
      t("Page / region / bubble detection  ", "Deteksi halaman / area / balon  ") + times("lines", "localLines", "bubbles"),
      t("Recognition / calls / fast inpaint  ", "Pengenalan / panggilan / inpaint awal  ") +
        [seconds(n("recognition")), n("recRuns"), seconds(n("mask"))].join(" / "),
      t("Page readback / region crop prep  ", "Baca piksel halaman / persiapan crop  ") + times("inputRead", "crop"),
      t("Detector totals in ms by stage", "Total detektor per tahap dalam ms"),
      t("Canvas / getImageData / tensor / inference / post", "Kanvas / getImageData / tensor / inferensi / pascaproses"),
    );
    for (const [i, type] of detectors.entries()) {
      const name = (id ? ["Halaman", "Area", "Balon"] : ["Page", "Region", "Bubble"])[i];
      const calls = n(type + "Calls");
      lines.push(name + " (" + calls + ")  " + steps.map(step => n(type + step).toFixed(1)).join(" / "));
      if (type === "region" && calls) {
        lines.push(t("Region per call (ms)  ", "Area per panggilan (ms)  ") +
          steps.map(step => (n(type + step) / calls).toFixed(1)).join(" / "));
      }
    }
  }
  return [...lines, ""];
}
