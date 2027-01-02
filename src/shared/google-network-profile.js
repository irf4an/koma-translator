// Google batch tab workers only. All measurements are nested work, never
// additional wall-clock stages. Worker snapshots are cumulative.
const counters = [
  "gnImages", "gnPrefetch", "gnReader", "gnAttempts", "gnHeaders", "gnBody",
  "gnBytes", "gnEncode", "gnElapsed", "gnDecode", "gnDecodes", "gnCanvas",
  "gnReady", "gnLate", "gnStale", "gnPrefetchFailed", "gnWait", "gnAheadWait", "gnBackoff",
  "gnNetwork", "gnTimeout", "gnAbort", "gnBridge", "gnInvalid", "gnDecodeError",
  "gnApiHeaders", "gnApiBody", "gnApiTimed", "gnPermission", "gnApiSlow", "gnApiSlowOk", "gnApiSamples", "gnImagesSlow",
];
const dynamicKey = /^gn(?:Latency\d{1,9}|Http[1-5]\d\d)$/;
const routes = { gtContext: "Context", gtBatch: "Batch", gtSingle: "Single", gtAlt: "Google alt", gtMemory: "MyMemory" };

export function networkKeys(source) {
  return [...counters, ...Object.keys(source).filter(k => dynamicKey.test(k))];
}

export function countNetwork(profile, key, value = 1) {
  if (profile && Number.isFinite(value) && value >= 0) profile[key] = (profile[key] || 0) + value;
}

// Observe the original promise without chaining a replacement into the pipeline.
export function measureImageStep(trace, stage, promise) {
  if (!trace) return promise;
  const start = performance.now();
  trace.stage = stage;
  if (stage === "headers") trace.attempts = (trace.attempts || 0) + 1;
  const finish = () => { trace[stage] = (trace[stage] || 0) + performance.now() - start; };
  promise.then(finish, finish);
  return promise;
}

export function imageFailure(error, trace) {
  const message = String(error?.message || "");
  if (error?.name === "AbortError") return "gnAbort";
  if (error?.name === "TimeoutError" || /\b(?:timeout|timed out|ERR_TIMED_OUT)\b/i.test(message)) return "gnTimeout";
  const status = /^Image fetch HTTP ([1-5]\d\d)\b/.exec(message);
  if (status) return "gnHttp" + status[1];
  if (/^Permission required/.test(message)) return "gnPermission";
  if (trace?.stage === "encode" || /^(?:Invalid reader image|Image blocked by site)/.test(message)) return "gnInvalid";
  return "gnNetwork";
}

function keepSlowest(profile, key, sample) {
  const rows = profile[key] || [];
  if (rows.some(r => r.page === sample.page && r.total >= sample.total)) return;
  profile[key] = [...rows.filter(r => r.page !== sample.page), sample]
    .sort((a, b) => b.total - a.total).slice(0, 5);
}

export function recordImage(info, trace, total, failure) {
  if (!info) return;
  const { profile, page, source } = info;
  countNetwork(profile, "gnImages");
  countNetwork(profile, "gnElapsed", total);
  if (source === "prefetch") countNetwork(profile, "gnPrefetch");
  if (source === "reader") countNetwork(profile, "gnReader");
  for (const key of ["Attempts", "Headers", "Body", "Bytes", "Encode"]) {
    countNetwork(profile, "gn" + key, trace?.[key.toLowerCase()] || 0);
  }
  if (failure) {
    const known = ["gnAbort", "gnTimeout", "gnBridge", "gnPermission", "gnInvalid", "gnNetwork"].includes(failure);
    countNetwork(profile, known || /^gnHttp[1-5]\d\d$/.test(failure) ? failure : "gnNetwork");
  }
  if (total >= 1000) {
    countNetwork(profile, "gnImagesSlow");
    keepSlowest(profile, "googleSlowImages", {
      page, source, total, headers: trace?.headers || 0, body: trace?.body || 0,
      attempts: trace?.attempts || 0, failed: Boolean(failure),
    });
  }
}

export function observeImageDecode(profile, promise) {
  if (!profile) return promise;
  const start = performance.now();
  const finish = () => {
    countNetwork(profile, "gnDecodes");
    countNetwork(profile, "gnDecode", performance.now() - start);
  };
  promise.then(finish, () => {
    finish();
    countNetwork(profile, "gnDecodeError");
  });
  return promise;
}

export function recordGoogleLatency(profile, page, route, total, issue, timing) {
  if (Number.isFinite(timing?.headers) && Number.isFinite(timing?.body)) {
    countNetwork(profile, "gnApiTimed");
    countNetwork(profile, "gnApiHeaders", timing.headers);
    countNetwork(profile, "gnApiBody", timing.body);
  }
  // Sparse histogram. Merge counts across workers before computing ranks.
  const unit = total < 1000 ? 1 : total < 10000 ? 10 : 100;
  countNetwork(profile, "gnLatency" + Math.round(total / unit) * unit);
  countNetwork(profile, "gnApiSamples");
  if (total < 1000) return;
  countNetwork(profile, "gnApiSlow");
  if (!issue) countNetwork(profile, "gnApiSlowOk");
  keepSlowest(profile, "googleSlowApi", {
    page, total, route: Object.hasOwn(routes, route) ? route : "", failed: Boolean(issue),
  });
}

export function percentiles(profile) {
  const bins = Object.keys(profile).filter(k => k.startsWith("gnLatency") && dynamicKey.test(k))
    .map(k => [Number(k.slice(9)), profile[k]]).sort((a, b) => a[0] - b[0]);
  return [0.50, 0.95].map(p => {
    let rank = Math.ceil(profile.gnApiSamples * p);
    for (const [ms, count] of bins) {
      rank -= count;
      if (rank <= 0) return ms + " ms";
    }
    return "—";
  }).join(" / ");
}

export function formatGoogleNetwork(profile, id, seconds) {
  if (!profile.gnImages && !profile.gnApiSamples && !profile.gnCanvas && !profile.gnDecodes) return [];
  const t = (en, ind) => id ? ind : en;
  const counts = (...keys) => keys.map(k => profile[k] || 0).join(" / ");
  const times = (...keys) => keys.map(k => seconds(profile[k] || 0)).join(" / ");
  const lines = [
    t("Google network & image loading", "Jaringan Google & pemuatan gambar"),
    t("API latency P50 / P95 (approx.)  ", "Latensi API P50 / P95 (perkiraan)  ") + percentiles(profile),
    t("API ≥1 s / successful  ", "API ≥1 dtk / berhasil  ") + counts("gnApiSlow", "gnApiSlowOk"),
    t("Parsed API responses / headers / body + JSON  ", "Respons API terbaca / header / isi + JSON  ") +
      counts("gnApiTimed") + " / " + times("gnApiHeaders", "gnApiBody"),
    t("Image loads / prefetch / reader fetch  ", "Pemuatan / prefetch / fetch reader  ") + counts("gnImages", "gnPrefetch", "gnReader"),
    t("Fetch attempts / canvas hits  ", "Percobaan fetch / kanvas terpakai  ") + counts("gnAttempts", "gnCanvas"),
    t("Image round trips / ≥1 s  ", "Waktu muat gambar / ≥1 dtk  ") + times("gnElapsed") + " / " + counts("gnImagesSlow"),
    t("Fetch to headers / body read  ", "Fetch hingga header / baca isi  ") + times("gnHeaders", "gnBody"),
    t("Image bytes / Data URL encoding  ", "Ukuran gambar / enkode Data URL  ") +
      ((profile.gnBytes || 0) / 1048576).toFixed(2) + " MiB / " + times("gnEncode"),
    t("Image decodes / time  ", "Dekode gambar / waktu  ") + counts("gnDecodes") + " / " + times("gnDecode"),
    t("Prefetch ready / late / failed / stale  ", "Prefetch siap / terlambat / gagal / usang  ") + counts("gnReady", "gnLate", "gnPrefetchFailed", "gnStale"),
    t("Image wait in lookahead / foreground  ", "Tunggu gambar di lookahead / halaman aktif  ") + times("gnAheadWait", "gnWait"),
    t("Image retry backoff  ", "Jeda retry gambar  ") + times("gnBackoff"),
    t("Network / timeout / abort / messaging  ", "Jaringan / timeout / batal / komunikasi  ") +
      counts("gnNetwork", "gnTimeout", "gnAbort", "gnBridge"),
    t("Invalid image / decode / permission  ", "Gambar invalid / dekode / izin  ") +
      counts("gnInvalid", "gnDecodeError", "gnPermission"),
  ];
  for (const k of Object.keys(profile).filter(k => /^gnHttp\d{3}$/.test(k)).sort()) {
    lines.push(t("Image HTTP ", "HTTP gambar ") + k.slice(6) + " ×" + profile[k]);
  }
  for (const [key, title] of [["googleSlowApi", t("Slow API", "API lambat")], ["googleSlowImages", t("Slow images", "Gambar lambat")]]) {
    if (!profile[key]?.length) continue;
    lines.push("", title + t(" · worst per page ≥1 s", " · terlama per halaman ≥1 dtk"));
    for (const r of profile[key]) {
      const source = key === "googleSlowApi" ? routes[r.route] : r.source;
      lines.push("Ch. " + (r.number ?? "#" + (r.position || 1)) + t(" · Page ", " · Hal. ") +
        r.page + " · " + source + " · " + seconds(r.total) + (r.failed ? t(" · issue", " · galat") : " · OK"));
      if (key === "googleSlowImages") lines.push(t("Attempts / headers / body  ", "Percobaan / header / isi  ") +
        [r.attempts, seconds(r.headers), seconds(r.body)].join(" / "));
    }
  }
  return [...lines, t("Overlapping times include cache hits. Do not add to batch time.",
    "Waktu tumpang tindih termasuk akses cache. Jangan tambahkan ke total batch."), ""];
}
