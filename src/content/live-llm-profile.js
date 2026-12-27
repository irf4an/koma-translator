import { sampleImageReadiness } from "./detect.js";
import { describeLlmDiagnostics } from "./live-llm-pipeline-profile.js";
import { describeLlmLatency } from "./live-llm-latency.js";
import { BYOK_PROVIDERS } from "../shared/consts.js";

const numeric = n => Number.isFinite(n) && n >= 0 ? n : 0;
const total = (rows, fn) => rows.reduce((n, row) => n + numeric(fn(row)), 0);
const count = (rows, test) => rows.filter(test).length;
const httpTime = r => total(r.requests || [], q => q.headers + q.body);

// Keep a numeric identity from the existing reader observation. Never hold
// an element, source, prompt, response or provider error in a report row.
export function sampleNeighbour({ item, reason }, state, viewport) {
  if (!item) return { reason };
  const { el, url } = item;
  const token = viewport.imageToken(el);
  if (!token || !url || !el.isConnected || (el.currentSrc || el.src) !== url) return { reason: "unstable" };
  if (state.inFlight.has(el) || state.overlays.has(el)) return { reason: "covered" };
  return { token, reason: sampleImageReadiness(el).reason === "ready" ? "ready" : "loading" };
}

export function readLlmMetrics(metrics, samples) {
  const out = {};
  for (const key of ["background", "texts", "chars", "context", "promptChars", "missing", "unresolved"]) {
    out[key] = numeric(metrics?.[key]);
  }
  out.timed = Number.isFinite(metrics?.background);
  out.provider = BYOK_PROVIDERS.find(([code]) => code === metrics?.provider)?.[0] ?? "unknown";
  out.invalid = metrics?.invalid === 1;
  if (Number.isFinite(metrics?.rpc)) out.rpc = numeric(metrics.rpc);
  for (const key of ["settingsMs", "serializeMs", "parseMs", "checkMs"]) out[key] = numeric(metrics?.[key]);
  const fields = ["first", "promptMs", "contextMs", "glossaryMs", "texts", "dialogue", "previous",
    "glossary", "instructions", "length", "compact"];
  // One original prompt plus at most one missing-index prompt. Transport
  // and compatibility retries reuse the corresponding prompt.
  out.prompts = Array.isArray(metrics?.prompts) ? metrics.prompts.slice(0, 2).map(p =>
    Object.fromEntries(fields.map(k => [k, numeric(p?.[k])]))) : [];
  const list = Array.isArray(samples) ? samples : [];
  out.retries = count(list, q => Number.isFinite(q?.backoff));
  out.backoff = total(list, q => q?.backoff);
  out.compat = count(list, q => q?.compat === 1);
  return out;
}

function distribution(rows, key, seconds) {
  const values = rows.map(r => r[key]).filter(Number.isFinite).sort((a, b) => a - b);
  if (!values.length) return "—";
  const at = p => values[Math.ceil(values.length * p) - 1];
  return [values.reduce((n, v) => n + v, 0) / values.length, at(.5), at(.95), at(1)].map(seconds).join(" / ");
}

export function describeLlm(group, seconds) {
  const rows = group.filter(r => r.outcome);
  const calls = rows.filter(r => r.translate != null);
  if (!calls.length) return [];
  const fresh = rows.filter(r => r.outcome === "translated");
  const measured = calls.filter(r => r.llm?.timed);
  const sum = key => total(calls, r => r.llm?.[key]);
  const lines = ["", "Live LLM baseline · fresh pages · avg / P50 / P95 / max",
    "OCR round trip  " + distribution(fresh.map(r => ({ ocr: r.aheadRoundTrip ?? r.ocr })), "ocr", seconds),
    "Translation  " + distribution(fresh, "translate", seconds),
    "Background pacing · ahead + behind  " + distribution(fresh.filter(r => ["ahead", "behind"].includes(r.role)), "pace", seconds),
    "", "LLM translation health · completed calls including failures",
    "Calls / timed in background / multiple HTTP attempts  " + [calls.length, measured.length, count(calls, r => r.requests?.length > 1)].join(" / "),
    "Input texts / characters / context pairs  " + [sum("texts"), sum("chars"), sum("context")].join(" / "),
    "Prompt characters including missing-text prompts  " + sum("promptChars"),
    "Transient retries / format retries / missing-text retries  " + [sum("retries"), sum("compat"), count(calls, r => r.llm?.missing > 0)].join(" / "),
    "Missing texts / still missing  " + sum("missing") + " / " + sum("unresolved"),
    "HTTP work / retry backoff  " + seconds(total(calls, httpTime)) + " / " + seconds(sum("backoff"))];
  if (measured.length) lines.push("Other background / content + bridge (estimated)  " +
    seconds(total(measured, r => r.llm.background - httpTime(r) - r.llm.backoff)) + " / " +
    seconds(total(measured, r => r.translate - r.llm.background)));
  lines.push("Slowest LLM calls · translation / HTTP / backoff / HTTP attempts / texts");
  for (const r of [...calls].sort((a, b) => b.translate - a.translate).slice(0, 5)) {
    lines.push("#" + r.id + " · " + r.outcome + "  " + [seconds(r.translate), seconds(httpTime(r)),
      seconds(r.llm?.backoff || 0), r.requests?.length ?? "—", r.texts ?? "—"].join(" / "));
  }
  return lines.concat(describeLlmLatency(calls, seconds), describePacing(rows, seconds),
    describeLlmDiagnostics(group, seconds, distribution), describePipeline(group, seconds));
}

function describePacing(rows, seconds) {
  const pages = rows.filter(r => r.llmPace && ["ahead", "behind"].includes(r.role));
  if (!pages.length) return [];
  const n = key => count(pages, r => r.llmPace[key]);
  const gaps = rows.map(r => r.llmPace?.gap).filter(Number.isFinite);
  return ["", "LLM adaptive pacing · automatic background pages",
    "Full delay · standard / retry or error / HTTP 429  " + [n("standard"), n("retry"), n("limited")].join(" / "),
    "Early selection · OCR ready / running  " + n("ready") + " / " + n("running"),
    "Early foreground · startup / after spike  " + n("startup") + " / " + n("spike"),
    "Early selection · OCR used / foreground fallback  " +
      count(pages, r => (r.llmPace.ready || r.llmPace.running) && r.aheadRoundTrip != null) + " / " + n("fallback"),
    "Page pacing / LLM queue + pacing  " + seconds(total(pages, r => r.pace)) + " / " + seconds(total(pages, r => r.gate)),
    "Minimum live LLM start gap including manual calls  " + (gaps.length ? Math.floor(Math.min(...gaps)) + " ms" : "—"),
    "Earlier selection may increase the measured lookahead wait."];
}

function describePipeline(group, seconds) {
  const candidates = group.filter(r => r.neighbour && r.outcome === "translated");
  if (!candidates.length) return [];
  const byReason = (...keys) => keys.map(key => count(candidates, r => r.neighbour.reason === key)).join(" / ");
  let changed = 0, cached = 0, unknown = 0, matched = 0, ready = 0, late = 0;
  let full = 0, afterLama = 0, images = 0, imageMs = 0, lamaBusy = 0;
  for (const [i, r] of group.entries()) {
    if (!r.neighbour?.token || r.outcome !== "translated") continue;
    const next = group[i + 1];
    if (!next?.outcome) { unknown++; continue; }
    if (next.id !== r.id + 1 || next.role === "manual" || next.selected < r.end ||
        next.view?.image?.token !== r.neighbour.token) { changed++; continue; }
    if (next.outcome === "cached") { cached++; continue; }
    const nextOcr = next.aheadRoundTrip ?? next.ocr;
    if (!next.deep.ocrPages || !Number.isFinite(nextOcr)) { unknown++; continue; }
    matched++;
    const end = r.translationStart + r.translate;
    const available = Math.max(r.translationStart, next.view.image.since ?? end);
    if (available >= end) continue;
    if (available === r.translationStart) ready++;
    else late++;
    // These are alternative ceilings using the NEXT measured round trip,
    // not observed speedups. Never sum image fetch and whole OCR overlap.
    full += Math.min(end - available, nextOcr);
    if (next.fetchFallback) {
      images++;
      imageMs += Math.min(end - available, next.network?.image || 0);
    }
    const free = r.refineStart == null ? available : Math.max(available, r.refineEnd ?? end);
    if (free > available) lamaBusy++;
    afterLama += Math.min(Math.max(0, end - free), nextOcr);
  }
  return ["", "LLM pipeline opportunities · passive, one forward neighbour within the existing window",
    "Successful automatic calls sampled  " + candidates.length,
    "Ready / unready at translation start  " + byReason("ready", "loading"),
    "Window covered / boundary / behind  " + byReason("window", "boundary", "behind"),
    "Busy or covered / unstable / non-image  " + byReason("covered", "unstable", "nonImage"),
    "Next attempt OCR match / cache / changed / unconfirmed  " + [matched, cached, changed, unknown].join(" / "),
    "Matched ready at start / became ready during LLM / LaMa busy  " + [ready, late, lamaBusy].join(" / "),
    "Potential OCR overlap / if waiting for LaMa  " + seconds(full) + " / " + seconds(afterLama),
    "Background image candidates / potential image overlap  " + images + " / " + seconds(imageMs),
    "Retrospective estimates only. Do not add to measured overlap."];
}
