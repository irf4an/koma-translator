import { formatGoogleNetwork, networkKeys } from "./google-network-profile.js";
import { googleErrorKeys } from "./google-error-profile.js";
import { formatLlmPages, llmCounters, mergeLlmPages } from "./llm-page-profile.js";
import { formatBatchLlm } from "./batch-llm-profile.js";
import { formatGoogleMisses, formatGooglePages, googleCounters, mergeGooglePages } from "./google-page-profile.js";
import { formatDeep, mergeDeep } from "./deep-profile.js";

// Milliseconds except for counters. Keep snapshots bounded and free of page content.
export const stages = {
  discovery: ["Reader scan", "Pindai reader"],
  reader: ["Reader page", "Halaman reader"],
  image: ["Image load", "Muat gambar"],
  headlessImageWait: ["Headless image wait", "Tunggu gambar headless"],
  headlessOcrWait: ["Headless OCR wait", "Tunggu OCR headless"],
  lines: ["Text detection", "Deteksi teks"],
  bubbles: ["Bubble detection", "Deteksi balon"],
  recognition: ["Text recognition", "Pengenalan teks"],
  mask: ["Fast inpaint", "Inpaint awal"],
  ocr: ["Other OCR + queue", "OCR lain + antrean"],
  pipelineWait: ["Wait for next OCR", "Tunggu OCR berikutnya"],
  googleWait: ["Google lookahead wait", "Tunggu OCR Google"],
  drain: ["Pipeline drain", "Tunggu pipeline"],
  llm: ["LLM translation", "Terjemahan LLM"],
  local: ["Local engine translation", "Terjemahan mesin lokal"],
  refine: ["Extra LaMa wait", "Tunggu tambahan LaMa"],
  render: ["Render + encode", "Render + enkode"],
  save: ["Save page", "Simpan halaman"],
  retry: ["Page retry delay", "Jeda ulang halaman"],
  pace: ["Page pacing", "Jeda halaman"],
  pause: ["Chapter pause", "Jeda chapter"],
};

export async function timed(profile, key, task) {
  const start = performance.now();
  try {
    return await task();
  } finally {
    profile[key] = (profile[key] || 0) + (performance.now() - start);
  }
}

const missReasons = {
  missTextless: ["No text detected on prior page", "Teks sebelumnya tak terdeteksi"],
  missOverlay: ["Previous overlay reused", "Overlay sebelumnya dipakai"],
  missUnmounted: ["Next image not mounted", "Gambar belum muncul"],
  missUrl: ["No usable image URL", "URL gambar belum tersedia"],
  missCanvas: ["Direct canvas path", "Gambar dibaca dari kanvas"],
  missPace: ["Prefetch pacing", "Jeda prefetch"],
  missBusy: ["Prefetch busy", "Prefetch masih sibuk"],
  missImage: ["Image still loading", "Gambar masih dimuat"],
  missLama: ["LaMa still running", "LaMa masih berjalan"],
  missBoth: ["Image and LaMa pending", "Menunggu gambar dan LaMa"],
  missEarly: ["LLM finished before OCR", "LLM selesai sebelum OCR"],
  missFetch: ["Image fetch failed", "Gagal memuat gambar"],
  missStale: ["Reader target changed", "Target reader berubah"],
  missFailure: ["Lookahead OCR failed", "OCR di depan gagal"],
  missRetry: ["Page retry", "Percobaan ulang halaman"],
  missDisabled: ["Pipeline disabled", "Pipeline dinonaktifkan"],
  missSkipped: ["Previous page skipped", "Halaman sebelumnya dilewati"],
  missOther: ["Unclassified", "Belum terklasifikasi"],
};

// Commit once per saved destination, never per prefetch probe or page retry.
export function recordLookahead(profile, transition) {
  if (!transition) return;
  if (transition.watched) {
    profile.readerWatches = (profile.readerWatches || 0) + 1;
    if (transition.late) {
      profile.latePrefetch = (profile.latePrefetch || 0) + 1;
      if (transition.used) profile.lateOcrUsed = (profile.lateOcrUsed || 0) + 1;
    }
  }
  const key = transition.used ? "aheadPages"
    : Object.hasOwn(missReasons, transition.reason) ? transition.reason : "missOther";
  profile[key] = (profile[key] || 0) + 1;
}

// A worker sends cumulative counters on progress and again on completion.
export function mergeProfile(target, next, previous = {}, chapter = {}) {
  if (!next) return;
  if (next.deep) {
    target.deep = { ...target.deep };
    mergeDeep(target.deep, next.deep, previous.deep ??= {});
  }
  mergeLlmPages(target, next, chapter);
  mergeGooglePages(target, next, chapter);
  for (const key of [...Object.keys(stages), "lama", "tabPages", "headlessPages", "prefetchRequests", "prefetchHits",
    "headlessPrefetch", "headlessHits", "headlessImageWork", "headlessOcrStarted", "headlessOcrUsed", "headlessAheadOcr",
    "headlessOcrFallbacks", "headlessImageRetry",
    "aheadPages", "aheadOcr", "ocrOverlap", "pipelineFailures", "readerWatches", "latePrefetch", "lateOcrUsed",
    "googlePages", "googleStarted", "googleUsed", "googleOcr", "googleOverlap", "googleFailures",
    "googleCandidates", "googleConcurrentPages", "googleLamaOverlap", "googleGateWait", "googleSerial",
    ...llmCounters, ...googleCounters, ...googleErrorKeys(next), ...networkKeys(next), ...Object.keys(missReasons)]) {
    const value = next[key];
    if (!Number.isFinite(value) || value < 0) continue;
    const delta = value - (previous[key] || 0);
    if (delta <= 0) continue;
    target[key] = (target[key] || 0) + delta;
    previous[key] = value;
  }
}

// Split the outer OCR round trip without adding its nested stages twice.
export function splitOcr(profile, parts) {
  for (const key of ["lines", "bubbles", "recognition", "mask"]) {
    const ms = Math.min(profile.ocr || 0, parts?.[key] || 0);
    if (ms > 0) {
      profile.ocr -= ms;
      profile[key] = (profile[key] || 0) + ms;
    }
  }
}

export function formatProfile(profile, elapsed, id = false) {
  const tab = profile.tabPages || 0;
  const headless = profile.headlessPages || 0;
  const pages = tab + headless;
  const misses = Object.entries(missReasons).filter(([key]) => profile[key] > 0)
    .sort(([a], [b]) => profile[b] - profile[a]);
  const missed = misses.reduce((sum, [key]) => sum + profile[key], 0);
  const seconds = ms => (ms / 1000).toFixed(2) + " s";
  const rows = Object.entries(stages)
    .filter(([key]) => profile[key] > 0 || (tab && key === "pace") ||
      (profile.aheadOcr && key === "pipelineWait") || (profile.googlePages && key === "googleWait"))
    .map(([key, labels]) => [labels[id ? 1 : 0], profile[key] || 0]);
  // The tab path includes only blocking waits for speculative work.
  const rest = elapsed - rows.reduce((sum, [, ms]) => sum + ms, 0);
  if (!headless && rest > 0) rows.push([id ? "Waktu lain" : "Other time", rest]);
  rows.sort((a, b) => b[1] - a[1]);
  return [
    (id ? "Halaman baru" : "New pages") + "  " + pages + "  (tab " + tab + ", headless " + headless + ")",
    "Total  " + seconds(elapsed) + (pages ? "  ·  " + seconds(elapsed / pages) + (id ? "/halaman" : "/page") : ""),
    ...(tab ? [
      (id ? "Prefetch terpakai  " : "Prefetch used  ") + (profile.prefetchHits || 0) + "/" + (profile.prefetchRequests || 0),
    ] : []),
    "",
    ...rows.map(([name, ms]) => name.padEnd(24) + seconds(ms).padStart(10)),
    "",
    ...(profile.headlessPrefetch ? [
      id ? "Pipeline LLM headless" : "Headless LLM pipeline",
      (id ? "Prefetch terpakai / dimulai" : "Image prefetch used / started") + "  " +
        (profile.headlessHits || 0) + "/" + profile.headlessPrefetch,
      (id ? "OCR terpakai / diminta" : "Lookahead OCR used / requested") + "  " +
        (profile.headlessOcrUsed || 0) + "/" + (profile.headlessOcrStarted || 0),
      (id ? "OCR kembali ke serial" : "Serial OCR fallbacks") + "  " + (profile.headlessOcrFallbacks || 0),
      ...(profile.headlessImageRetry ? [
        (id ? "Jeda retry prefetch" : "Prefetch retry delay") + "  " + seconds(profile.headlessImageRetry),
      ] : []),
      (id ? "Muat gambar / OCR terpakai" : "Image fetch / reused OCR work") + "  " +
        seconds(profile.headlessImageWork || 0) + " / " + seconds(profile.headlessAheadOcr || 0),
      id ? "Tabel hanya menghitung sisa waktu tunggu." : "Only remaining waits count in the table.",
      "",
    ] : []),
    ...(profile.googlePages ? [
      id ? "Pipeline Google Translate" : "Google Translate pipeline",
      (id ? "OCR terpakai / dimulai" : "Lookahead used / started") + "  " +
        (profile.googleUsed || 0) + "/" + (profile.googleStarted || 0),
      (id ? "Total OCR di depan" : "Lookahead OCR total") + "  " + seconds(profile.googleOcr || 0),
      (id ? "OCR sebelum ditunggu" : "OCR before page wait") + "  " + seconds(profile.googleOverlap || 0),
      (id ? "OCR bersamaan LaMa / kandidat" : "Concurrent OCR pages / candidates") + "  " +
        (profile.googleConcurrentPages || 0) + "/" + (profile.googleCandidates || 0),
      ...formatGoogleMisses(profile, id),
      (id ? "OCR saat inferensi LaMa" : "OCR during LaMa inference") + "  " + seconds(profile.googleLamaOverlap || 0),
      (id ? "Tunggu mulai inferensi LaMa" : "LaMa start wait") + "  " + seconds(profile.googleGateWait || 0),
      (id ? "Worker kembali berurutan" : "Workers reverted to serial") + "  " + (profile.googleSerial || 0),
      (id ? "Kegagalan pipeline" : "Pipeline failures") + "  " + (profile.googleFailures || 0),
      id ? "Tabel hanya menghitung sisa waktu tunggu." : "Only the remaining wait is counted in the table.",
      "",
    ] : []),
    ...(missed || profile.aheadPages || profile.aheadOcr || profile.pipelineFailures ? [
      (id ? "Peluang lookahead" : "Eligible transitions") + "  " + (missed + (profile.aheadPages || 0)),
      (id ? "Halaman OCR di depan" : "Lookahead pages used") + "  " + (profile.aheadPages || 0),
      (id ? "Peluang terlewat" : "Missed opportunities") + "  " + missed,
      ...misses.map(([key, labels]) => "  " + labels[id ? 1 : 0] + "  " + profile[key]),
      ...(profile.readerWatches ? [
        "",
        (id ? "Pemantauan reader" : "Reader watches") + "  " + profile.readerWatches,
        (id ? "Prefetch susulan" : "Late prefetch started") + "  " + (profile.latePrefetch || 0),
        (id ? "OCR susulan terpakai" : "Late lookahead used") + "  " + (profile.lateOcrUsed || 0),
        (id ? "Tanpa prefetch susulan" : "No late prefetch") + "  " + (profile.readerWatches - (profile.latePrefetch || 0)),
        "",
      ] : []),
      (id ? "Total OCR di depan" : "Lookahead OCR total") + "  " + seconds(profile.aheadOcr || 0),
      (id ? "OCR bersamaan LLM" : "OCR during LLM") + "  " + seconds(profile.ocrOverlap || 0),
      (id ? "Kegagalan pipeline" : "Pipeline failures") + "  " + (profile.pipelineFailures || 0),
      id ? "Tabel hanya menghitung waktu tunggu tambahan untuk OCR di depan."
        : "Table counts only the extra wait for lookahead OCR.",
      "",
    ] : []),
    ...formatGooglePages(profile, id, seconds),
    ...formatGoogleNetwork(profile, id, seconds),
    ...formatLlmPages(profile, id, seconds),
    ...formatBatchLlm(profile, id, seconds),
    ...formatDeep(profile.deep, id, seconds),
    ...(profile.lama ? [
      (id ? "LaMa paralel (total)  " : "LaMa parallel (total)  ") + seconds(profile.lama),
      id ? "Tabel hanya menghitung sisa waktu tunggu LaMa setelah terjemahan."
        : "Table counts only the extra LaMa wait after translation.",
    ] : []),
    headless ? (id ? "Tahap paralel bisa tumpang tindih." : "Parallel page times can overlap.")
      : (id ? "Waktu lain termasuk persiapan dan verifikasi." : "Other time includes setup and verification."),
  ].join("\n");
}
