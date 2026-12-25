// Keep only fixed categories and numeric HTTP codes. Never copy exception
// messages, URLs, text or provider responses into a batch snapshot.
const reasons = {
  network: ["Network / fetch", "Jaringan / fetch"],
  timeout: ["Reported timeout", "Batas waktu terlapor"],
  abort: ["Aborted", "Dibatalkan"],
  bridge: ["Extension messaging", "Komunikasi ekstensi"],
  missing: ["No background response", "Background tidak menjawab"],
  validation: ["Request rejected locally", "Request ditolak secara lokal"],
  json: ["Invalid JSON", "JSON tidak valid"],
  body: ["Response read failed", "Gagal membaca respons"],
  shape: ["Unexpected payload", "Format respons tidak sesuai"],
  empty: ["Empty translation", "Terjemahan kosong"],
  provider: ["Provider error in payload", "Galat penyedia dalam respons"],
  unknown: ["Unclassified", "Tidak terklasifikasi"],
};
const routes = {
  gtContext: "Context", gtBatch: "Batch", gtSingle: "Single", gtAlt: "Google alt", gtMemory: "MyMemory",
};

export function classifyGoogleException(error, stage) {
  if (error?.name === "AbortError") return "abort";
  if (stage === "bridge" || stage === "validation") return stage;
  if (stage === "body" && error?.name === "SyntaxError") return "json";
  if (error?.name === "TimeoutError" || /\b(?:timed out|timeout|ERR_TIMED_OUT)\b/i.test(error?.message || "")) {
    return "timeout";
  }
  if (stage === "body" || stage === "network") return stage;
  return "unknown";
}

function responseIssue(route, res, trace, error) {
  if (error) return classifyGoogleException(error, trace.stage);
  if (!res) return "missing";
  if (!res.ok) {
    if (Number.isInteger(res.status) && res.status >= 100 && res.status <= 599) return "http" + res.status;
    return Object.hasOwn(reasons, res.googleError) ? res.googleError : "unknown";
  }
  const data = res.json;
  if (route === "gtMemory") {
    if (data?.quotaFinished || Number(data?.responseStatus) >= 400) return "provider";
    if (typeof data?.responseData?.translatedText !== "string") return "shape";
    return data.responseData.translatedText.trim() ? null : "empty";
  }
  if (!Array.isArray(data)) return "shape";
  if (!data.length) return "empty";
  if (route === "gtBatch") {
    if (trace.expected && data.length !== trace.expected) return "shape";
    for (const item of data) {
      const text = Array.isArray(item) ? item[0] : item;
      if (typeof text !== "string") return "shape";
      if (!text.trim()) return "empty";
    }
    return null;
  }
  if (!Array.isArray(data[0])) return "shape";
  return data[0].some(seg => typeof seg?.[0] === "string" && seg[0].trim()) ? null : "empty";
}

export function googleErrorKeys(source) {
  return Object.keys(source).filter(key => /^gtIssue_http[1-5]\d\d$/.test(key));
}

export const googleErrorCounters = [
  "gtIssues", "gtIssueMs", ...Object.keys(reasons).map(k => "gtIssue_" + k),
  ...Object.keys(routes).map(k => "gtRoute_" + k),
];

export function observeGoogleResponse(row, add, route, trace, res, error, ms) {
  const issue = responseIssue(route, res, trace, error);
  if (!issue) return null;
  add("gtIssues");
  add("gtIssueMs", ms);
  add("gtIssue_" + issue);
  if (Object.hasOwn(routes, route)) add("gtRoute_" + route);
  if (!row.worstIssue || ms > row.worstIssue.total) {
    row.worstIssue = { page: row.page, count: row.count, total: ms, issue,
      route: Object.hasOwn(routes, route) ? route : "", request: trace.request };
  }
  return issue;
}

export function googleIssueLabel(key, id) {
  if (!Object.hasOwn(reasons, key) && !/^http[1-5]\d\d$/.test(key)) return "?";
  return /^http[1-5]\d\d$/.test(key) ? "HTTP " + key.slice(4) : reasons[key]?.[id ? 1 : 0] || "?";
}

export function formatGoogleErrors(profile, id, seconds) {
  const t = (en, ind) => id ? ind : en;
  const lines = [
    t("Google translation error diagnostics", "Diagnostik galat terjemahan Google"),
    t("Requests with issues / time  ", "Request bermasalah / durasi  ") +
      (profile.gtIssues || 0) + " / " + seconds(profile.gtIssueMs || 0),
  ];
  if (profile.gtIssues) {
    for (const key of [...Object.keys(reasons), ...googleErrorKeys(profile).sort().map(k => k.slice(8))]) {
      const count = profile["gtIssue_" + key];
      if (count) lines.push("  " + googleIssueLabel(key, id) + "  " + count);
    }
    lines.push(Object.entries(routes).filter(([key]) => profile["gtRoute_" + key])
      .map(([key, label]) => label + " ×" + profile["gtRoute_" + key]).join(" · "));
    lines.push(t("Slowest affected request per page", "Request bermasalah terlama per halaman"));
    for (const r of profile.googleErrorPages || []) {
      lines.push("Ch. " + (r.number ?? "#" + (r.position || 1)) + t(" · Page ", " · Hal. ") +
        r.page + "/" + r.count + " · #" + r.request + " · " + (routes[r.route] || "?") +
        " · " + googleIssueLabel(r.issue, id) + " · " + seconds(r.total));
    }
    lines.push(t("Includes response problems on HTTP success. Time is included in request time.",
      "Termasuk masalah respons saat HTTP sukses. Durasi sudah termasuk waktu request."));
  }
  return [...lines, ""];
}
