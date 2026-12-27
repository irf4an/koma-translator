import { networkKeys, percentiles } from "../shared/google-network-profile.js";

// Use durations from each execution context. Their performance clock origins
// differ, so absolute timestamps cannot be subtracted across the bridge.
const fields = ["background", "image", "attempts", "headers", "body", "bytes", "encode", "setup", "rpc", "failed"];
const ms = n => Number.isFinite(n) && n >= 0 ? n : 0;
const sum = (rows, key) => rows.reduce((n, r) => n + ms(r[key]), 0);

export function readLiveTiming(trace) {
  if (!Number.isFinite(trace?.background)) return;
  return Object.fromEntries(fields.map(k => [k, ms(trace[k])]));
}

export function readLiveRequests(samples) {
  if (!Array.isArray(samples)) return [];
  return samples.map(s => {
    const request = { headers: ms(s?.headers), body: ms(s?.body), status: ms(s?.status), backoff: ms(s?.backoff) };
    // Translate worker timestamps onto the reader clock before comparing
    // them to viewport intervals. Never retain the raw response or epoch.
    if (Number.isFinite(s?.startedAt)) request.start = s.startedAt - performance.timeOrigin;
    if (Number.isFinite(s?.bodyAt)) request.bodyStart = s.bodyAt - performance.timeOrigin;
    if (Number.isFinite(s?.backoffAt)) request.waitStart = s.backoffAt - performance.timeOrigin;
    for (const key of ["input", "output", "cached", "reasoning", "retryMs", "serverWait", "suppressed"]) {
      if (Number.isSafeInteger(s?.[key]) && s[key] >= 0) request[key] = s[key];
    }
    return request;
  });
}

function ranks(samples, seconds) {
  if (!samples.length) return "—";
  const sorted = [...samples].sort((a, b) => a - b);
  return [.5, .95, 1].map(p => seconds(sorted[Math.ceil(sorted.length * p) - 1])).join(" / ");
}

export function describeNetwork(rows, seconds) {
  const lines = [];
  const traced = rows.filter(r => r.network);
  const traces = traced.map(r => r.network);
  const images = traced.filter(r => r.fetchFallback);
  if (traced.length) {
    const times = (...keys) => keys.map(k => seconds(sum(traces, k))).join(" / ");
    const complete = traced.filter(r => r.deep.ocrPages && r.network.rpc);
    const delta = fn => seconds(complete.reduce((n, r) => n + Math.max(0, fn(r)), 0));
    lines.push("", "Inside OCR round trip · " + traces.length + " traces",
      "Background image fetch · total  " + times("image"),
      "Images / HTTP attempts / failed images  " + images.length + " / " + sum(traces, "attempts") + " / " + sum(traces, "failed"),
      "Headers / body / Base64  " + times("headers", "body", "encode"),
      "Image payload  " + (sum(traces, "bytes") / 1048576).toFixed(2) + " MiB",
      "Image fetch P50 / P95 / max  " + ranks(images.map(r => r.network.image), seconds),
      "Offscreen setup / round trip  " + times("setup", "rpc"),
      "Estimated bridge overhead · " + complete.length + " completed OCR passes",
      "Content ↔ background  " + delta(r => (r.aheadRoundTrip ?? r.ocr) - r.network.background),
      "Background ↔ offscreen  " + delta(r => r.network.rpc - r.deep.ocrWork - (r.deep.queue || 0)));
    const slow = images.sort((a, b) => b.network.image - a.network.image).slice(0, 5);
    if (slow.length) lines.push("Slowest image fetches  " + slow.map(r => "#" + r.id + " " + seconds(r.network.image)).join(" · "));
  }
  const google = {};
  for (const { google: g } of rows) {
    if (!g) continue;
    for (const key of networkKeys(g)) if (g[key]) google[key] = (google[key] || 0) + g[key];
  }
  if (google.gnApiSamples) {
    lines.push("", "Google + fallback API · " + google.gnApiSamples + " requests",
      "API latency P50 / P95 (approx.)  " + percentiles(google),
      "Requests ≥1 s / successful  " + (google.gnApiSlow || 0) + " / " + (google.gnApiSlowOk || 0),
      "Timed / headers / body + JSON  " + (google.gnApiTimed || 0) + " / " +
        seconds(google.gnApiHeaders || 0) + " / " + seconds(google.gnApiBody || 0));
  }
  const requests = rows.flatMap(r => r.requests || []);
  if (requests.length) {
    const totals = requests.map(r => r.headers + r.body);
    lines.push("", "LLM HTTP · " + requests.length + " requests including retries",
      "Headers / body + JSON  " + seconds(sum(requests, "headers")) + " / " + seconds(sum(requests, "body")),
      "HTTP latency P50 / P95 / max  " + ranks(totals, seconds),
      "HTTP 429 / 5xx / other failures  " + [r => r.status === 429, r => r.status >= 500,
        r => r.status === 0 || (r.status >= 400 && r.status < 500 && r.status !== 429)]
        .map(test => requests.filter(test).length).join(" / "));
  }
  return lines;
}
