// L5F.2 shadow plans. No tensors, text, positions or references to OCR results.
// One local list per horizontal recognition pass, including a separate one for
// a polarity rescue. Never group across clusters, models or input heights.
const limit = 128;
const maxBatch = 4;
const maxPadding = 16;

export function noteBatchLine(lines, model, height, width, outputBytes, ms) {
  if (lines.length < limit) lines.push({ model, height, width, outputBytes, ms });
}

function add(stats, key, n = 1) {
  stats[key] = (stats[key] || 0) + n;
}

function summarize(stats, lines, prefix, fixed) {
  const padded = prefix === "pad";
  for (let i = 0; i < lines.length;) {
    const first = lines[i];
    let end = i + 1;
    while (end < lines.length && end - i < maxBatch) {
      const next = lines[end];
      const delta = first.width - next.width;
      if (next.model !== first.model || next.height !== first.height ||
          delta > (padded ? maxPadding : 0) || delta * 10 > next.width) break;
      end++;
    }
    const size = end - i;
    if (size > 1) {
      add(stats, prefix + size);
      add(stats, prefix + (first.model === "en" ? "En" : first.model === "ko" ? "Ko" : "Multi"), size);
      if (fixed) add(stats, prefix + "FixedSaved", size - 1);
      // Largest actual row gives the projected float input + logits at the
      // common width. This excludes runtime scratch memory and copies.
      const bytes = size * (3 * first.height * first.width * 4 + first.outputBytes);
      stats[prefix + "Peak"] = Math.max(stats[prefix + "Peak"] || 0, bytes);
      for (let j = i; j < end; j++) {
        const line = lines[j];
        add(stats, prefix + "Ms", line.ms);
        if (padded) {
          add(stats, "padPixels", (first.width - line.width) * line.height);
          add(stats, "originalPixels", line.width * line.height);
          if (line.width !== first.width) add(stats, "paddedRows");
        }
      }
    }
    i = end;
  }
}

export function finishBatchGroup(stats, lines, sourceLang) {
  // English and Korean select a fixed primary model before reading any rows.
  const fixed = sourceLang === "en" || sourceLang === "ko";
  add(stats, fixed ? "fixed" : "conditional", lines.length);
  if (lines.length < 2) return;
  lines.sort((a, b) => (a.model === b.model ? 0 : a.model < b.model ? -1 : 1) ||
    a.height - b.height || b.width - a.width);
  summarize(stats, lines, "exact", fixed);
  summarize(stats, lines, "pad", fixed);
}

const fields = ["fixed", "conditional", "paddedRows", "originalPixels", "padPixels",
  ...["exact", "pad"].flatMap(prefix =>
    ["2", "3", "4", "En", "Ko", "Multi", "FixedSaved", "Peak", "Ms"].map(key => prefix + key))];

export function readBatchShadow(stats) {
  if (!stats) return;
  const out = {};
  for (const key of fields) {
    if (Number.isFinite(stats[key]) && stats[key] > 0) out[key] = stats[key];
  }
  return out;
}

export function describeBatchShadow(rows, seconds) {
  const passes = rows.filter(row => row.rec.batch);
  if (!passes.length) return [];
  const total = key => passes.reduce((n, row) => n + (row.rec.batch[key] || 0), 0);
  const calls = passes.reduce((n, row) => n + (row.deep.recRuns || 0), 0);
  const excluded = passes.reduce((n, row) => n + row.rec.vertical + row.rec.alternate, 0);
  const tracked = total("fixed") + total("conditional");
  const plan = (label, prefix) => {
    const n = key => total(prefix + key);
    const groups = [n("2"), n("3"), n("4")];
    const saved = groups[0] + 2 * groups[1] + 3 * groups[2];
    const peak = Math.max(...passes.map(r => r.rec.batch[prefix + "Peak"] || 0));
    return [
      label + " · batches ×2 / ×3 / ×4  " + groups.join(" / "),
      "  Grouped EN / multilingual / Korean rows / serial inference  " + [n("En"), n("Multi"), n("Ko"), seconds(n("Ms"))].join(" / "),
      "  Projected Paddle calls / fewer / fewer with fixed model only  " + [calls - saved, saved, n("FixedSaved")].join(" / "),
      "  Largest group input + output  " + (peak / 1048576).toFixed(2) + " MiB",
    ];
  };
  return [
    "", "LLM Paddle batching shadow · " + passes.length + " passes, serial execution only",
    "Primary fixed (EN or KO) / state-dependent / excluded fallback + vertical / untracked  " +
      [total("fixed"), total("conditional"), excluded, Math.max(0, calls - tracked - excluded)].join(" / "),
    ...plan("Exact width", "exact"),
    ...plan("Allow right padding ≤" + maxPadding + " px and ≤10%", "pad"),
    "  Rows needing padding / extra grouped input pixels  " + total("paddedRows") + " / " +
      (100 * total("padPixels") / (total("originalPixels") || 1)).toFixed(1) + "%",
    "Independent estimates within each cluster. State-dependent groups use observed model choices.",
    "Grouped inference is existing work. No live batching, speedup or accuracy validation.",
  ];
}
