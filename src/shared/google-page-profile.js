import { recordGoogleLatency } from "./google-network-profile.js";
import { formatGoogleErrors, googleErrorCounters, googleErrorKeys, googleIssueLabel, observeGoogleResponse } from "./google-error-profile.js";
// Request timings are nested inside the existing local translation timer.
// Keep them out of the additive stage table. Store only numbers and stage IDs.
const routes = ["gtContext", "gtBatch", "gtSingle", "gtAlt", "gtMemory"];
const missed = {
  gtEmptyMask: ["Empty LaMa mask", "Mask LaMa kosong"],
  gtNoCrop: ["No LaMa inference", "Tanpa inferensi LaMa"],
  gtLamaEnded: ["Inference ended before OCR", "Inferensi selesai sebelum OCR"],
  gtLamaError: ["LaMa error", "Galat LaMa"],
  gtPrepFailed: ["Lookahead unavailable", "Lookahead tidak tersedia"],
  gtUnknown: ["No matching timing", "Data waktu tidak tersedia"],
};

export function formatGoogleMisses(profile, id) {
  return Object.entries(missed).filter(([key]) => profile[key])
    .map(([key, labels]) => "  " + labels[id ? 1 : 0] + "  " + profile[key]);
}

export const googleCounters = [
  ...Object.keys(missed), ...googleErrorCounters,
  ...routes, "gtRequests", "gtRequestMs", "gtFallback", "gt429", "gt5xx", "gtErrors", "gtQuota",
  "gtEntries", "gtCharacters", "gtSfx", "gtOverlay", "gtMarkerMiss",
  "gtRetries", "gtBackoff", "gtPageRetries", "gtImageRetries", "gtCooldown",
];
const labels = {
  reader: ["Reader", "Reader"], image: ["Image", "Gambar"], wait: ["OCR wait", "Tunggu OCR"],
  ocr: ["OCR", "OCR"], local: ["Translation", "Terjemahan"], lama: ["LaMa wait", "Tunggu LaMa"],
  render: ["Render", "Render"], save: ["Save", "Simpan"], drain: ["Drain", "Tunggu pipeline"],
  retry: ["Page backoff", "Jeda halaman"], backoff: ["API backoff", "Jeda API"],
};
const topFive = rows => rows.sort((a, b) => b.total - a.total).slice(0, 5);

export function googleStageLabel(phase, id) {
  const match = /^google:(\d+):([a-z]+)(?::(\d+):(\d+)(?::([a-z0-9]+))?)?$/.exec(phase || "");
  if (!match || !Object.hasOwn(labels, match[2])) return "";
  const details = match[3] ? " · API ×" + match[3] + (Number(match[4]) ? " · Retry ×" + match[4] : "") : "";
  const lastError = match[5] ? (id ? " · Terakhir " : " · Last error ") + googleIssueLabel(match[5], id) : "";
  return (id ? "Hal. " : "Page ") + match[1] + " · " + labels[match[2]][id ? 1 : 0] + details + lastError;
}

export function startGooglePage(profile, page, count, now = () => performance.now(), onSlowStage, delay = 4000) {
  const start = now();
  const row = { page, count };
  let last = start;
  let stage = "reader";
  let finished = false;
  // Only slow pages need intermediate UI updates. Never await the UI or
  // write pending time to cumulative counters (it will be recorded on finish).
  let reported = false;
  let lastPhase;
  let lastIssue;
  function publish() {
    if (!reported) return;
    const requests = row.gtRequests && ["local", "backoff", "retry"].includes(stage)
      ? ":" + row.gtRequests + ":" + ((row.gtRetries || 0) + (row.gtPageRetries || 0)) : "";
    const issue = requests && lastIssue ? ":" + lastIssue : "";
    const phase = stage ? "google:" + page + ":" + stage + requests + issue : "downloading";
    if (phase !== lastPhase) onSlowStage(phase);
    lastPhase = phase;
  }
  const timer = onSlowStage && setTimeout(() => {
    reported = true;
    publish();
  }, delay);
  function add(key, n = 1) {
    row[key] = (row[key] || 0) + n;
  }
  function mark(next) {
    const time = now();
    add(stage, time - last);
    stage = next;
    last = time;
    publish();
  }
  return {
    mark,
    add,
    imageInfo: { profile, page, source: "foreground" },
    observeOcr(ocr) {
      const d = ocr?.deep;
      if (!d?.google || d.ocrWork <= (row.ocrDetail?.total || 0)) return;
      row.ocrDetail = {
        page, count, total: d.ocrWork, overlap: ocr.googleConcurrency?.overlap || 0,
        lines: d.lines, local: d.localLines, bubble: d.bubbles, recognition: d.recognition,
        mask: d.mask, calls: d.google.regionCalls, read: d.google.regionRead, run: d.google.regionRun,
        recRuns: d.recRuns,
      };
    },
    // Count inputs once, even if the whole page must be retried.
    input(entries) {
      if (row.gtEntries != null) return;
      row.gtEntries = entries.length;
      row.gtCharacters = entries.reduce((sum, entry) => sum + Array.from(entry.text || "").length, 0);
    },
    request(route, send, expected = 0) {
      const trace = { request: (row.gtRequests || 0) + 1, expected };
      const sent = now();
      const promise = send(trace);
      add(route);
      add("gtRequests");
      publish();
      const settle = (res, error) => {
        const ms = now() - sent;
        add("gtRequestMs", ms);
        row.peak = Math.max(row.peak || 0, ms);
        if (res?.status === 429) add("gt429");
        else if (res?.status >= 500 && res.status < 600) add("gt5xx");
        else if (!res?.ok) add("gtErrors");
        const issue = observeGoogleResponse(row, add, route, trace, res, error, ms);
        recordGoogleLatency(profile, page, route, ms, issue, res?.googleTiming);
        if (issue) {
          lastIssue = issue;
          publish();
        }
      };
      // Observe the same promise; never replace the response or delay its consumer.
      promise.then(settle, error => settle(null, error));
      return promise;
    },
    retry() {
      add(stage === "image" ? "gtImageRetries" : "gtRetries");
    },
    pageRetry() {
      add("gtPageRetries");
      row.lastRetry = stage;
    },
    finish() {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      mark(null);
      row.total = last - start;
      row.gtBackoff = row.backoff || 0;
      for (const key of [...googleCounters, ...googleErrorKeys(row)]) {
        if (row[key]) profile[key] = (profile[key] || 0) + row[key];
      }
      profile.gtPeak = Math.max(profile.gtPeak || 0, row.peak || 0);
      if (row.worstIssue) {
        profile.googleErrorPages = topFive([...(profile.googleErrorPages || []), row.worstIssue]);
        delete row.worstIssue;
      }
      if (row.ocrDetail) {
        profile.googleSlowOcr = topFive([...(profile.googleSlowOcr || []), row.ocrDetail]);
        delete row.ocrDetail;
      }
      profile.googleSlow = topFive([...(profile.googleSlow || []), row]);
    },
  };
}

export function mergeGooglePages(target, next, chapter) {
  mergeSlowest(target, next, chapter, "googleSlowApi");
  mergeSlowest(target, next, chapter, "googleSlowImages");
  if (!Array.isArray(next.googleSlow)) return;
  if (Number.isFinite(next.gtPeak)) target.gtPeak = Math.max(target.gtPeak || 0, next.gtPeak);
  mergeSlowest(target, next, chapter, "googleSlow");
  mergeSlowest(target, next, chapter, "googleSlowOcr");
  mergeSlowest(target, next, chapter, "googleErrorPages");
}

function mergeSlowest(target, next, chapter, key) {
  if (!Array.isArray(next[key])) return;
  const rows = [...(target[key] || [])];
  for (const row of next[key].slice(0, 5)) {
    if (!Number.isInteger(row?.page) || !Number.isFinite(row.total)) continue;
    const i = rows.findIndex(r => r.position === chapter.position && r.page === row.page);
    if (i >= 0 && rows[i].total >= row.total) continue;
    if (i >= 0) rows.splice(i, 1);
    rows.push({ ...row, ...chapter });
  }
  target[key] = topFive(rows);
}

export function formatGooglePages(profile, id, seconds) {
  if (!profile.googleSlow?.length) return [];
  const t = (en, ind) => id ? ind : en;
  const group = (...keys) => keys.map(k => profile[k] || 0).join(" / ");
  const label = key => labels[key]?.[id ? 1 : 0] || "?";
  const n = profile.gtRequests || 0;
  return [
    t("Google translation health", "Statistik terjemahan Google"),
    t("Input texts / characters  ", "Teks / karakter masukan  ") + group("gtEntries", "gtCharacters"),
    t("Overlay pages / local SFX  ", "Halaman overlay / SFX lokal  ") + group("gtOverlay", "gtSfx"),
    t("Translation requests  ", "Permintaan terjemahan  ") + n,
    t("Context / batch / single  ", "Konteks / batch / tunggal  ") + group("gtContext", "gtBatch", "gtSingle"),
    t("Google alt / MyMemory  ", "Google alternatif / MyMemory  ") + group("gtAlt", "gtMemory"),
    t("Fallback requests  ", "Request fallback  ") + group("gtFallback"),
    t("Marker mismatches  ", "Penanda tak sesuai  ") + group("gtMarkerMiss"),
    t("Cooldown / quota  ", "Jeda layanan / kuota  ") + group("gtCooldown", "gtQuota"),
    t("HTTP 429 / 5xx / other errors  ", "HTTP 429 / 5xx / galat lain  ") + group("gt429", "gt5xx", "gtErrors"),
    t("Retries API / page / image  ", "Retry API / halaman / gambar  ") + group("gtRetries", "gtPageRetries", "gtImageRetries"),
    t("API backoff  ", "Jeda API  ") + seconds(profile.gtBackoff || 0),
    t("Request time  ", "Total waktu request  ") + seconds(profile.gtRequestMs || 0),
    t("Average / longest  ", "Rata-rata / terlama  ") +
      (n ? seconds((profile.gtRequestMs || 0) / n) + " / " + seconds(profile.gtPeak || 0) : "—"),
    t("Request time and API backoff are included in translation.", "Waktu request dan jeda API sudah termasuk dalam terjemahan."),
    "",
    ...formatGoogleErrors(profile, id, seconds),
    t("Slowest Google pages", "Halaman Google paling lambat"),
    ...profile.googleSlow.flatMap(row => {
      const breakdown = Object.keys(labels).filter(k => row[k] >= 5)
        .sort((a,b) => row[b] - row[a]).map(k => label(k) + " " + seconds(row[k]));
      const issues = [["gt429", "429"], ["gt5xx", "5xx"], ["gtErrors", "Error"], ["gtFallback", "Fallback"], ["gtAlt", "Alt"],
        ["gtMemory", "MyMemory"], ["gtRetries", "API retry"], ["gtImageRetries", "Image retry"],
        ["gtPageRetries", "Page retry " + label(row.lastRetry)]];
      return [
        "Ch. " + (row.number ?? "#" + (row.position || 1)) + t(" · Page ", " · Hal. ") +
          row.page + "/" + row.count + " · " + seconds(row.total),
        breakdown.join(" · "),
        [t("Requests ", "Request ") + (row.gtRequests || 0), ...issues.filter(([k]) => row[k])
          .map(([k, name]) => name + " ×" + row[k])].join(" · "),
        "",
      ];
    }),
    ...(profile.googleSlowOcr?.length ? [
      t("Slowest Google OCR passes by page", "Proses OCR Google terlama per halaman"),
      ...profile.googleSlowOcr.flatMap(row => {
        const sec = key => seconds(row[key] || 0);
        return [
          "Ch. " + (row.number ?? "#" + (row.position || 1)) + t(" · Page ", " · Hal. ") +
            row.page + "/" + row.count + " · " + sec("total") + " · Overlap " + sec("overlap"),
          t("Page / region / bubble / recognition / mask  ", "Halaman / area / balon / pengenalan / mask  ") +
            ["lines", "local", "bubble", "recognition", "mask"].map(sec).join(" / "),
          t("Region calls / readback / inference  ", "Panggilan area / baca piksel / inferensi  ") +
            [row.calls || 0, sec("read"), sec("run")].join(" / ") + " · Paddle rec ×" + (row.recRuns || 0),
          "",
        ];
      }),
    ] : []),
  ];
}
