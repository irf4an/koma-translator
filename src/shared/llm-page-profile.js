// Keep the slowest five pages and a bounded set of numeric retry counters.
// Never retain image URLs, prompts, dialogue or raw error messages.
const labels = {
  reader: ["Reader", "Reader"],
  image: ["Image", "Gambar"],
  wait: ["OCR wait", "Tunggu OCR"],
  ocr: ["OCR", "OCR"],
  llm: ["LLM", "LLM"],
  lama: ["LaMa wait", "Tunggu LaMa"],
  render: ["Render", "Render"],
  save: ["Save", "Simpan"],
  drain: ["Drain", "Tunggu pipeline"],
  retry: ["Backoff", "Jeda retry"],
};
const keys = Object.keys(labels);
const retryKey = stage => "retry_" + stage;
const limits = ["429", "quota", "403", "5xx", "timeout", "other"];
export const llmCounters = [
  "suspensions", "recoveries", "pipelineTrips", ...keys.map(retryKey),
  ...limits.map(reason => "reason_" + reason),
];

function topPages(rows) {
  return rows.sort((a, b) => b.total - a.total).slice(0, 5);
}

export function startLlmPage(profile, page, count, now = () => performance.now()) {
  const start = now();
  let last = start;
  let stage = "reader";
  let done = false;
  const row = { page, count, retries: 0 };
  function mark(next) {
    const time = now();
    const elapsed = time - last;
    row[stage] = (row[stage] || 0) + elapsed;
    if (stage === "llm") profile.maxLlmRequest = Math.max(profile.maxLlmRequest || 0, elapsed);
    last = time;
    stage = next;
  }
  return {
    mark,
    retry(error, limited = false) {
      const message = String(error?.message || "");
      const reason = /\b429\b/.test(message) ? "429"
        : limited ? "quota"
        : /\b403\b/.test(message) ? "403"
        : /\b5\d\d\b/.test(message) ? "5xx"
        : /timeout|timed out/i.test(message) ? "timeout" : "other";
      for (const key of [retryKey(stage), "reason_" + reason]) {
        profile[key] = (profile[key] || 0) + 1;
      }
      row.retries++;
      row.lastStage = stage;
      row.lastReason = reason;
    },
    finish() {
      if (done) return;
      done = true;
      mark(null);
      row.total = last - start;
      profile.slowPages = topPages([...(profile.slowPages || []), row]);
      profile.maxOcrWait = Math.max(profile.maxOcrWait || 0, row.wait || 0);
      profile.maxPageLlm = Math.max(profile.maxPageLlm || 0, row.llm || 0);
    },
  };
}

// Worker snapshots are cumulative. A resumed chapter can report a page again.
export function mergeLlmPages(target, next, chapter) {
  if (!Array.isArray(next.slowPages)) return;
  for (const key of ["maxOcrWait", "maxPageLlm", "maxLlmRequest"]) {
    if (Number.isFinite(next[key])) target[key] = Math.max(target[key] || 0, next[key]);
  }
  const rows = [...(target.slowPages || [])];
  for (const row of next.slowPages.slice(0, 5)) {
    if (!Number.isInteger(row?.page) || !Number.isFinite(row.total)) continue;
    const prior = rows.findIndex(r => r.position === chapter.position && r.page === row.page);
    if (prior >= 0 && rows[prior].total >= row.total) continue;
    if (prior >= 0) rows.splice(prior, 1);
    rows.push({ ...row, ...chapter });
  }
  target.slowPages = topPages(rows);
}

export function formatLlmPages(profile, id, seconds) {
  if (!profile.slowPages?.length && !profile.suspensions && !profile.pipelineTrips) return [];
  const label = key => labels[key][id ? 1 : 0];
  const retryStages = keys.filter(k => profile[retryKey(k)]).map(k => label(k) + " " + profile[retryKey(k)]);
  const causes = limits.filter(k => profile["reason_" + k]).map(k => k + " " + profile["reason_" + k]);
  return [
    id ? "Kondisi pipeline LLM" : "LLM pipeline health",
    (id ? "Ditangguhkan" : "Suspensions") + "  " + (profile.suspensions || 0),
    (id ? "Pulih" : "Successful recoveries") + "  " + (profile.recoveries || 0),
    (id ? "Pemutus sirkuit aktif" : "Circuit trips") + "  " + (profile.pipelineTrips || 0),
    (id ? "Retry per tahap" : "Retries by stage") + "  " + (retryStages.join(", ") || "0"),
    ...(causes.length ? [(id ? "Penyebab" : "Causes") + "  " + causes.join(", ")] : []),
    (id ? "Tunggu OCR terlama" : "Longest OCR wait") + "  " + seconds(profile.maxOcrWait || 0),
    (id ? "Permintaan LLM terlama" : "Longest LLM request") + "  " + seconds(profile.maxLlmRequest || 0),
    (id ? "LLM terlama per halaman" : "Longest LLM per page") + "  " + seconds(profile.maxPageLlm || 0),
    "",
    id ? "Halaman paling lambat" : "Slowest pages",
    ...(profile.slowPages || []).flatMap(row => {
      const ch = row.number ?? ("#" + (row.position || 1));
      const breakdown = keys.filter(k => row[k] >= 5).sort((a,b) => row[b] - row[a])
        .map(k => label(k) + " " + seconds(row[k]));
      return [
        "Ch. " + ch + (id ? " · Hal. " : " · Page ") + row.page + "/" + row.count + " · " + seconds(row.total),
        breakdown.join(" · "),
        ...(row.retries ? ["Retry ×" + row.retries + " · " + label(row.lastStage) + " (" + row.lastReason + ")"] : []),
        "",
      ];
    }),
  ];
}
