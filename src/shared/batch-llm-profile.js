import { BATCH_GEMINI_RPM, BYOK_PROVIDERS, GROQ_MODELS } from "./consts.js";

// Model settings and API metadata may contain private deployment names or
// credentials. Only known public model IDs can appear in a copied report.
const models = new Set([
  ...BYOK_PROVIDERS.map(([, , model]) => model),
  ...GROQ_MODELS.map(([model]) => model),
  "gemini-3.6-flash", "gemini-3-flash-preview", "gemini-3.1-flash-lite",
  "gemini-2.5-flash-lite", "gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash",
  "gpt-4o", "gpt-4.1", "gpt-4.1-mini", "gpt-5", "gpt-5-mini", "gpt-5-nano",
]);
const providerNames = {
  gemini: "Gemini", groq: "Groq", openai: "OpenAI", openrouter: "OpenRouter",
  ollama: "Ollama", custom: "OpenAI-compatible",
};
const tokenFields = ["input", "output", "total", "cached", "reasoning"];
export const batchModel = model => models.has(model) ? model : "other";

function newGroup(provider, model) {
  const stats = {
    provider, model, calls: 0, failed: 0, requests: 0, ok: 0, rateLimited: 0, server: 0, other: 0,
    transient: 0, compat: 0, repairs: 0, backoff: 0, peakRpm: 0, compact: 0, full: 0, chars: 0,
    invalid: 0, missing: 0, unresolved: 0, pages: 0, reported: 0,
    ...(provider === "gemini" && { rpmLimit: BATCH_GEMINI_RPM, rpmWaits: 0, rpmWait: 0, rpmLongest: 0 }),
  };
  for (const key of tokenFields) {
    stats[key] = 0;
    stats[key + "Count"] = 0;
  }
  return { stats, starts: [], pages: new Set() };
}

// One collector per service-worker job. Both tab and headless calls finish
// here, before their progress snapshots. No request log crosses the bridge.
export function createBatchLlmProfile() {
  const groups = new Map();

  function record(chapterIndex, pageIndex, requests, metrics, success) {
    if (!requests.length || !Object.hasOwn(providerNames, metrics.provider)) return;
    const provider = metrics.provider;
    const model = batchModel(metrics.batchModel);
    const key = provider + ":" + model;
    if (!groups.has(key)) groups.set(key, newGroup(provider, model));
    const { stats: s, starts, pages } = groups.get(key);
    s.calls++;
    if (!success) s.failed++;
    if (metrics.prompts?.[0]?.compact) s.compact++;
    else s.full++;
    s.repairs += Math.max(0, (metrics.prompts?.length || 0) - 1);
    s.chars += metrics.promptChars || 0;
    s.missing += metrics.missing || 0;
    s.unresolved += metrics.unresolved || 0;
    if (metrics.invalid) s.invalid++;

    for (const q of requests) {
      s.requests++;
      // BYOK translation is sequential. Keep the half-open rolling minute
      // across pages and chapters, counting every HTTP attempt, even a 429.
      if (Number.isFinite(q.startedAt)) {
        while (starts.length && starts[0] <= q.startedAt - 60_000) starts.shift();
        starts.push(q.startedAt);
        s.peakRpm = Math.max(s.peakRpm, starts.length);
      }
      if (s.rpmLimit && q.rpmWait > 0) {
        s.rpmWaits++;
        s.rpmWait += q.rpmWait;
        s.rpmLongest = Math.max(s.rpmLongest, q.rpmWait);
      }
      if (Number.isFinite(q.backoff)) {
        s.transient++;
        s.backoff += q.backoff;
      }
      if (q.compat) s.compat++;
      if (q.status === 429) s.rateLimited++;
      else if (q.status >= 500 && q.status < 600) s.server++;
      else if (q.status >= 200 && q.status < 300) {
        s.ok++;
        pages.add(chapterIndex + ":" + pageIndex);
        s.pages = pages.size;
        if (q.reportedModel) {
          const reported = batchModel(q.reportedModel);
          s.reportedModel = s.reported && s.reportedModel !== reported ? "mixed" : reported;
          s.reported++;
        }
        for (const field of tokenFields) {
          if (!Number.isSafeInteger(q[field]) || q[field] < 0) continue;
          s[field] += q[field];
          s[field + "Count"]++;
        }
      } else s.other++;
    }
  }

  return { record, snapshot: () => Array.from(groups.values(), g => ({ ...g.stats })) };
}

export function formatBatchLlm(profile, id, seconds) {
  if (!profile.llmProviders?.length) return [];
  const label = (en, ind) => id ? ind : en;
  const lines = [label("Batch LLM provider & token diagnostics", "Diagnostik penyedia dan token LLM batch")];
  const modelName = name => models.has(name) ? name : name === "mixed" ? label("multiple", "beberapa")
    : label("other / private", "lainnya / privat");
  for (const s of profile.llmProviders) {
    const token = field => {
      const n = s[field + "Count"];
      if (!n) return "—";
      return s[field] + (n === s.ok ? "" : " (" + n + "/" + s.ok + ")");
    };
    const avg = field => s.pages && s[field + "Count"] === s.ok ? (s[field] / s.pages).toFixed(1) : "—";
    lines.push(
      label("Provider", "Penyedia") + "  " + providerNames[s.provider],
      label("Requested model", "Model yang diminta") + "  " + modelName(s.model),
      label("Reported model", "Model dari respons") + "  " +
        (s.reported ? modelName(s.reportedModel) + " (" + s.reported + "/" + s.ok + ")" : "—"),
      label("Translation calls / failed", "Panggilan terjemahan / gagal") + "  " + s.calls + " / " + s.failed,
      label("HTTP requests / successful", "Permintaan HTTP / berhasil") + "  " + s.requests + " / " + s.ok,
      label("HTTP 429 / 5xx / other errors", "HTTP 429 / 5xx / kesalahan lain") + "  " +
        [s.rateLimited, s.server, s.other].join(" / "),
      label("Peak RPM · rolling 60 s", "RPM puncak · 60 dtk bergulir") + "  " + s.peakRpm,
      ...(s.rpmLimit ? [
        label("Gemini RPM guard · limit / waits", "Pembatas RPM Gemini · batas / jumlah jeda") +
          "  " + s.rpmLimit + " / " + s.rpmWaits,
        label("Guard wait · total / longest", "Jeda pembatas · total / terlama") +
          "  " + seconds(s.rpmWait) + " / " + seconds(s.rpmLongest),
        label("Guard time is included in LLM translation.", "Jeda pembatas sudah termasuk dalam waktu terjemahan LLM."),
      ] : []),
      label("API retries · transient / format / missing items", "Percobaan ulang API · sementara / format / teks hilang") +
        "  " + [s.transient, s.compat, s.repairs].join(" / "),
      label("Transient backoff", "Jeda percobaan ulang sementara") + "  " + seconds(s.backoff),
      label("Primary prompts · compact / full fallback", "Prompt utama · ringkas / cadangan lengkap") +
        "  " + s.compact + " / " + s.full,
      label("Prompt characters incl. repairs", "Karakter prompt termasuk perbaikan") + "  " + s.chars,
      label("Invalid calls / missing texts / unresolved", "Panggilan tidak valid / teks hilang / tersisa") +
        "  " + [s.invalid, s.missing, s.unresolved].join(" / "),
      label("Tokens · input / output / total", "Token · masukan / keluaran / total") +
        "  " + ["input", "output", "total"].map(token).join(" / "),
      label("Cached input / reasoning", "Masukan dari cache / penalaran") +
        "  " + token("cached") + " / " + token("reasoning"),
      label("Avg input / output / total per page", "Rata-rata masukan / keluaran / total per halaman") +
        " (" + s.pages + ")  " + ["input", "output", "total"].map(avg).join(" / "),
      "",
    );
  }
  lines.push(label("Peak RPM covers this batch only. Pages count distinct pages with HTTP 2xx.",
    "RPM puncak hanya untuk batch ini. Halaman dihitung sekali jika menerima HTTP 2xx."),
    label("Token counts use reported values. Partial coverage shows replies / 2xx. — means unavailable.",
      "Token sesuai laporan API. Cakupan parsial menampilkan respons / 2xx. — berarti tidak tersedia."), "");
  return lines;
}
