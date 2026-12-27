// Token-efficient 1-page JSON LLM text translator for hybrid "LLM Translate" mode.
// Supports Groq (Free Tier), Gemini (Google AI), OpenRouter, Ollama (Local), OpenAI, and Custom
// OpenAI-compatible endpoints. Zero image/vision upload; strict errors (no silent Google fallback).
import { BATCH_GEMINI_RPM, BYOK_PROVIDERS } from "../shared/consts.js";
import { selectRelevantGlossary } from "../shared/glossary.js";
import { liveRetryDelay, preferFullPrompt, useCompactPrompt } from "./live-llm-policy.js";
import { batchModel } from "../shared/batch-llm-profile.js";

const LANG_NAME = {
  auto: "auto-detected source language",
  en: "English",
  id: "Indonesian",
  ja: "Japanese",
  ko: "Korean",
  "zh-CN": "Simplified Chinese",
  "zh-TW": "Traditional Chinese",
  ar: "Arabic",
  fr: "French",
  de: "German",
  es: "Spanish",
  pt: "Portuguese",
  ru: "Russian",
  it: "Italian",
  th: "Thai",
  vi: "Vietnamese",
  ms: "Malay",
  tr: "Turkish",
  pl: "Polish",
  hi: "Hindi",
  nl: "Dutch",
};

const GEMINI_TRANSLATE_SCHEMA = {
  type: "OBJECT",
  properties: {
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          i: { type: "INTEGER" },
          t: { type: "STRING" },
        },
        required: ["i", "t"],
      },
    },
  },
  required: ["items"],
};

const GEMINI_SAFETY_SETTINGS = [
  { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
  { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
  { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
  { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
];

export function resolveProviderConfig(provider, model, baseUrl) {
  const entry = BYOK_PROVIDERS.find(([code]) => code === provider) || BYOK_PROVIDERS[0];
  const [code, label, defaultModel, , defaultBaseUrl, requiresKey] = entry;
  let resolvedModel = String(model || "").trim() || defaultModel;
  // Auto-migrate retired Groq Llama 3.x IDs moved to Enterprise-only tier.
  if (code === "groq" && /^(?:llama-3\.3-70b-versatile|llama-3\.1-8b-instant)$/i.test(resolvedModel)) {
    resolvedModel = defaultModel;
  }
  const resolvedBaseUrl =
    code === "custom" || code === "ollama"
      ? String(baseUrl || "").trim() || defaultBaseUrl
      : defaultBaseUrl;
  return {
    code,
    label,
    model: resolvedModel,
    baseUrl: resolvedBaseUrl,
    requiresKey: Boolean(requiresKey),
  };
}

function toneInstruction(targetLang, tone) {
  if (targetLang === "id") {
    if (tone === "slang") {
      return (
        "Use natural, punchy Indonesian manga slang (gue/elo or gua/lu, natural particles like sih/kok/dong/nih where fitting). " +
        "Translate idioms, sports terms, and banter by real meaning, NEVER word-for-word (e.g. basketball 'two more baskets' -> 'dua poin lagi', not 'dua keranjang lagi')."
      );
    }
    if (tone === "neutral") {
      return (
        "Use clean, natural semi-formal Indonesian dialogue (neutral aku/kamu or saya/Anda matching speaker politeness). " +
        "Translate idioms and domain terms naturally by meaning, never stiffly literal."
      );
    }
    return (
      "Use natural, expressive casual Indonesian manga dialogue (aku/kamu, fansub quality, concise to fit speech bubbles). " +
      "Translate idioms, sports terms, and exclamations by real meaning, NEVER literally (e.g. basketball 'two more baskets' -> 'dua poin lagi', not 'dua keranjang lagi')."
    );
  }
  if (tone === "slang") {
    return "Use energetic, casual colloquial manga dialogue suitable for shonen/comedy. Keep lines concise to fit speech bubbles.";
  }
  if (tone === "neutral") {
    return "Use clean, natural semi-formal dialogue matching speaker tone. Keep lines concise to fit speech bubbles.";
  }
  return "Use natural, idiomatic manga dialogue (fansub quality). Keep lines concise to fit speech bubbles.";
}

export function buildTextTranslatePrompt({
  texts,
  sourceLang = "auto",
  targetLang = "id",
  tone = "casual",
  previousContext = [],
  glossary = "",
}, profile, compact = false) {
  const start = profile && performance.now();
  const src = LANG_NAME[sourceLang] || sourceLang || "auto-detected language";
  const dst = LANG_NAME[targetLang] || targetLang || "Indonesian";
  const payload = {
    items: texts.map((s, i) => ({ i, s: String(s || "") })),
  };
  const contextStart = profile && performance.now();
  const cleanPrev = Array.isArray(previousContext)
    ? previousContext
        .filter((p) => p && (p.s || p.t))
        .slice(-6)
        .map((p) => ({ s: String(p.s || "").slice(0, 120), t: String(p.t || "").slice(0, 120) }))
    : [];
  if (cleanPrev.length) payload.prev = cleanPrev;

  const glossaryStart = profile && performance.now();
  const relevantGlossary = selectRelevantGlossary(glossary, texts, cleanPrev);
  if (relevantGlossary.length) {
    payload.glossary = Object.fromEntries(relevantGlossary.map((g) => [g.source, g.target]));
  }

  const instructionStart = profile && performance.now();
  const prevNote = cleanPrev.length
    ? 'Use "prev" ONLY as read-only context from the previous page (consistent character names, gender, and tone). Do NOT include "prev" in your output. '
    : "";
  const glossaryNote = relevantGlossary.length
    ? 'Strictly use the exact translations in "glossary" for matching names/terms (even if slightly misspelled by OCR). Do NOT include "glossary" in your output. '
    : "";
  const ocrFixNote =
    "Silently fix clear comic OCR errors using surrounding context: visual lookalikes (l/I/1, O/0, rn/m, vv/w, cl/d, 5/S, 4/A), " +
    "line-break hyphens (HANA- MICHI -> Hanamichi), glued words (Afterthe -> After the), and stray edge digits/symbols from spiky bubbles. " +
    "Never invent new dialogue or merge separate bubble indices. ";

  const instructions = compact ? (
    `Translate manga dialogue from ${src} to ${dst}. ${toneInstruction(targetLang, tone)} ` +
    "Fix clear OCR mistakes in context (l/I/1, O/0, rn/m, vv/w, cl/d, 5/S, 4/A, broken hyphens, joined words, stray edge digits/symbols). " +
    (cleanPrev.length ? "Use prev only for consistent names, gender and tone. " : "") +
    (relevantGlossary.length ? "Use exact glossary translations even for slight OCR typos. " : "") +
    `items maps zero-based indices to source lines. Translate all ${texts.length} once each. ` +
    "Keep names natural and lines short. Never invent or merge dialogue. " +
    (cleanPrev.length || relevantGlossary.length ? "Never output prev or glossary. " : "") +
    'Return only JSON {"items":[{"i":0,"t":"translation"}]} with the original indices.\nINPUT:\n'
  ) : (
    `You are an expert comic/manga/manhwa translator translating speech bubbles from ${src} to ${dst}. ` +
    `${toneInstruction(targetLang, tone)} ` +
    `${ocrFixNote}` +
    `${prevNote}` +
    `${glossaryNote}` +
    `Translate EVERY item in "items" keeping the exact same index "i" and total count (${texts.length}). ` +
    `Keep character names natural and keep each line brief enough for a comic speech bubble. ` +
    `Return ONLY valid JSON with no markdown or explanation: {"items":[{"i":0,"t":"translation"},...]}.\n\n` +
    "INPUT:\n"
  );
  // Compact prompts omit repeated field names while preserving every source
  // string, index, context pair and the output schema.
  const input = compact ? { ...payload, items: Object.fromEntries(payload.items.map(({ i, s }) => [i, s])) } : payload;
  const prompt = instructions + JSON.stringify(input);
  if (profile) {
    profile.compact = Number(compact);
    profile.contextMs = glossaryStart - contextStart;
    profile.glossaryMs = instructionStart - glossaryStart;
    profile.promptMs = contextStart - start + (performance.now() - instructionStart);
    profile.texts = payload.items.length;
    profile.dialogue = payload.items.reduce((n, item) => n + item.s.length, 0);
    profile.previous = cleanPrev.reduce((n, pair) => n + pair.s.length + pair.t.length, 0);
    profile.glossary = Object.entries(payload.glossary || {}).reduce((n, [s, t]) => n + s.length + t.length, 0);
    profile.instructions = instructions.length;
    profile.length = prompt.length;
  }
  return prompt;
}

export function parseByokTextResponse(rawText, expectedCount) {
  let cleaned = String(rawText || "").trim();
  if (!cleaned) throw new Error("LLM returned an empty response");
  // Strip optional reasoning blocks (<think>...</think>) emitted by reasoning models.
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const startObj = cleaned.indexOf("{");
    const startArr = cleaned.indexOf("[");
    const start =
      startObj >= 0 && (startArr < 0 || startObj < startArr) ? startObj : startArr;
    if (start < 0) throw new Error("LLM returned invalid JSON");
    const end = cleaned[start] === "{" ? cleaned.lastIndexOf("}") : cleaned.lastIndexOf("]");
    if (end <= start) throw new Error("LLM returned truncated JSON");
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  }

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.items)
      ? parsed.items
      : Array.isArray(parsed?.translations)
        ? parsed.translations
        : Array.isArray(parsed?.bubbles)
          ? parsed.bubbles
          : null;

  if (!list || !list.length) {
    // Support plain index-keyed object maps like {"0":"Halo","1":"Dunia"} or {"items":{"0":"..."}}.
    const mapSource =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed.items && typeof parsed.items === "object" && !Array.isArray(parsed.items)
          ? parsed.items
          : parsed.translations && typeof parsed.translations === "object" && !Array.isArray(parsed.translations)
            ? parsed.translations
            : parsed
        : null;
    if (mapSource) {
      const mapped = new Array(expectedCount).fill("");
      let mapFilled = 0;
      for (const [k, v] of Object.entries(mapSource)) {
        const idx = Number(k);
        if (!Number.isInteger(idx) || idx < 0 || idx >= expectedCount) continue;
        const val = typeof v === "string" ? v.trim() : String(v?.t ?? v?.translated ?? v?.translation ?? v?.text ?? "").trim();
        if (val) {
          if (!mapped[idx]) mapFilled += 1;
          mapped[idx] = val;
        }
      }
      if (mapFilled > 0) return mapped;
    }
    throw new Error("LLM JSON missing translated items");
  }

  const out = new Array(expectedCount).fill("");
  let filled = 0;

  // Prefer explicit integer index "i" when present; fall back to positional order.
  for (let pos = 0; pos < list.length; pos += 1) {
    const entry = list[pos];
    if (typeof entry === "string") {
      if (pos < expectedCount && !out[pos]) {
        out[pos] = entry.trim();
        if (out[pos]) filled += 1;
      }
      continue;
    }
    const text = String(entry?.t ?? entry?.translated ?? entry?.translation ?? entry?.text ?? "").trim();
    const rawIdx = entry?.i ?? entry?.index ?? entry?.id;
    const idx = Number.isInteger(rawIdx) ? rawIdx : Number.isInteger(Number(rawIdx)) && rawIdx !== "" && rawIdx != null ? Number(rawIdx) : pos;
    if (idx >= 0 && idx < expectedCount && text) {
      if (!out[idx]) filled += 1;
      out[idx] = text;
    }
  }

  // Handle 1-based indexing if a model returned i = 1..N instead of 0..N-1.
  if (filled < expectedCount && list.every((e) => typeof e === "object" && e && Number(e.i) >= 1)) {
    const oneBased = new Array(expectedCount).fill("");
    let oneFilled = 0;
    for (const entry of list) {
      const idx = Number(entry.i) - 1;
      const text = String(entry?.t ?? entry?.translated ?? entry?.translation ?? entry?.text ?? "").trim();
      if (idx >= 0 && idx < expectedCount && text) {
        if (!oneBased[idx]) oneFilled += 1;
        oneBased[idx] = text;
      }
    }
    if (oneFilled > filled) return oneBased;
  }

  if (filled === 0) throw new Error("LLM returned empty translations");
  return out;
}

function extractApiError(errText, status, prefix) {
  let detail = String(errText || "").trim();
  try {
    const j = JSON.parse(detail);
    detail = String(j?.error?.message || j?.message || detail);
  } catch {
    // Keep raw text detail
  }
  detail = detail.slice(0, 180);
  if (status === 429) return `${prefix} HTTP 429 (Rate limit / quota): ${detail}`;
  if (status === 401 || status === 403) return `${prefix} HTTP ${status} (Invalid API key): ${detail}`;
  return `${prefix} HTTP ${status}: ${detail}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function serializeBody(value, metrics) {
  if (!metrics) return JSON.stringify(value);
  const start = performance.now();
  const body = JSON.stringify(value);
  metrics.serializeMs = (metrics.serializeMs || 0) + (performance.now() - start);
  return body;
}

// Keep absence distinct from a provider-reported zero. Never forward usage
// objects themselves, response text, model identifiers or cache identifiers.
function recordUsage(requests, input, output, cached, reasoning) {
  const sample = requests?.at(-1);
  if (!sample) return;
  for (const [key, value] of Object.entries({ input, output, cached, reasoning })) {
    if (Number.isSafeInteger(value) && value >= 0) sample[key] = value;
  }
}

// Read only fields already available from the parsed response. Provider
// totals may account for extra tokens, so never infer them from input/output.
function recordBatchUsage(sample, total, model) {
  if (!sample) return;
  if (Number.isSafeInteger(total) && total >= 0) sample.total = total;
  if (typeof model === "string" && model) sample.reportedModel = batchModel(model);
}

// Observe body reads without consuming the response a second time.
function observeBody(promise, liveRequests) {
  const sample = liveRequests?.at(-1);
  if (sample) {
    const start = performance.now();
    sample.bodyAt = performance.timeOrigin + start;
    const done = () => { sample.body = performance.now() - start; };
    promise.then(done, done);
  }
  return promise;
}

// One rolling minute across Gemini batch chapters, jobs and worker types.
// Reserve synchronously, right before fetch, so two wakeups cannot take the
// same slot. Failed HTTP attempts consume a slot too.
const geminiBatchStarts = [];
function tryStartGeminiBatch(now, signal) {
  signal?.throwIfAborted();
  while (geminiBatchStarts.length && geminiBatchStarts[0] <= now - 60_000) geminiBatchStarts.shift();
  if (geminiBatchStarts.length < BATCH_GEMINI_RPM) {
    geminiBatchStarts.push(now);
    return null;
  }
  const delay = Math.ceil(geminiBatchStarts[0] + 60_000 - now);
  if (!signal) return sleep(delay);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delay);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchWithRetry(url, options, { retries = 1, liveRequests, liveProvider, geminiBatch } = {}) {
  let response;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let start = (liveRequests || liveProvider || geminiBatch) && performance.now();
    const queuedAt = start;
    while (geminiBatch) {
      const wait = tryStartGeminiBatch(performance.timeOrigin + start, geminiBatch.signal);
      if (!wait) break;
      await wait;
      start = performance.now();
    }
    response = null;
    try {
      response = await fetch(url, options);
    } finally {
      if (liveRequests) liveRequests.push({ headers: performance.now() - start, status: response?.status || 0,
        startedAt: performance.timeOrigin + start, ...(geminiBatch && { rpmWait: start - queuedAt }) });
    }
    if (response.ok) return response;
    if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < retries) {
      const delay = liveProvider
        ? liveRetryDelay(liveProvider, liveRequests?.at(-1) ?? { headers: performance.now() - start },
          response.headers?.get?.("Retry-After"))
        : 1500;
      if (delay == null) return response;
      const wait = liveRequests && performance.now();
      await sleep(delay);
      if (liveRequests) {
        liveRequests.at(-1).backoff = performance.now() - wait;
        liveRequests.at(-1).backoffAt = performance.timeOrigin + wait;
      }
      continue;
    }
    return response;
  }
  return response;
}

export function resolveGeminiThinkingConfig(model) {
  const m = String(model || "");
  if (/gemini-3(?:\.\d+)?/i.test(m)) {
    return { thinkingLevel: "MINIMAL" };
  }
  if (/gemini-2\.5/i.test(m)) {
    return { thinkingBudget: 0 };
  }
  return null;
}

async function callGemini({ apiKey, model, prompt, isPing = false, liveRequests, liveMetrics, liveProvider, geminiBatch }) {
  const safeModel = encodeURIComponent(model || "gemini-3.5-flash-lite");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const thinkingConfig = resolveGeminiThinkingConfig(model || "gemini-3.5-flash-lite");
  const makeBody = ({ withThinking = true, withSchema = true } = {}) => {
    const generationConfig = {
      temperature: isPing ? 0 : 0.2,
      maxOutputTokens: isPing ? 64 : 8192,
    };
    if (!isPing) {
      generationConfig.responseMimeType = "application/json";
      if (withSchema) {
        generationConfig.responseSchema = GEMINI_TRANSLATE_SCHEMA;
      }
    }
    if (withThinking && thinkingConfig) {
      generationConfig.thinkingConfig = thinkingConfig;
    }
    return serializeBody({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig,
      safetySettings: GEMINI_SAFETY_SETTINGS,
    }, liveMetrics);
  };

  let response = await fetchWithRetry(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: makeBody({ withThinking: true, withSchema: true }),
    },
    { liveRequests, liveProvider, geminiBatch, retries: isPing ? 0 : 1 },
  );
  if (!response.ok && response.status === 400 && thinkingConfig) {
    if (liveRequests) liveRequests.at(-1).compat = 1;
    response = await fetchWithRetry(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: makeBody({ withThinking: false, withSchema: true }),
      },
      { liveRequests, liveProvider, geminiBatch, retries: isPing ? 0 : 1 },
    );
  }
  if (!response.ok && response.status === 400 && !isPing) {
    if (liveRequests) liveRequests.at(-1).compat = 1;
    response = await fetchWithRetry(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: makeBody({ withThinking: false, withSchema: false }),
      },
      { liveRequests, geminiBatch, retries: 0 },
    );
  }
  if (!response.ok) {
    const errText = await observeBody(response.text(), liveRequests).catch(() => "");
    throw new Error(extractApiError(errText, response.status, "Gemini"));
  }
  const json = await observeBody(response.json(), liveRequests);
  if (liveRequests) {
    const usage = json?.usageMetadata;
    recordUsage(liveRequests, usage?.promptTokenCount, usage?.candidatesTokenCount,
      usage?.cachedContentTokenCount, usage?.thoughtsTokenCount);
    if (liveMetrics?.batchModel) recordBatchUsage(liveRequests.at(-1), usage?.totalTokenCount, json?.modelVersion);
  }
  if (json?.promptFeedback?.blockReason) {
    throw new Error(`Gemini blocked: ${json.promptFeedback.blockReason}`);
  }
  const cand = json?.candidates?.[0];
  const respParts = cand?.content?.parts || [];
  const text = respParts
    .filter((p) => !p?.thought && typeof p?.text === "string")
    .map((p) => p.text)
    .join("\n");
  if (!text && cand?.finishReason && cand.finishReason !== "STOP") {
    throw new Error(`Gemini finishReason: ${cand.finishReason}`);
  }
  return text;
}

async function callOpenAiCompatible({
  liveProvider,
  liveRequests,
  liveMetrics,
  providerLabel = "LLM API",
  providerCode = "openai",
  apiKey = "",
  model,
  baseUrl,
  prompt,
  isOpenRouter = false,
  isPing = false,
}) {
  const cleanBase = String(baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const endpoint = cleanBase.endsWith("/chat/completions") ? cleanBase : `${cleanBase}/chat/completions`;
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (isOpenRouter) {
    headers["HTTP-Referer"] = "https://github.com/irf4an/koma-translator";
    headers["X-Title"] = "Koma Translator";
  }

  const makeBody = (withJsonMode) => {
    const body = {
      model: model || "gpt-4o-mini",
      temperature: isPing ? 0 : 0.2,
      max_tokens: isPing ? 64 : 4096,
      messages: [{ role: "user", content: prompt }],
    };
    if (withJsonMode && !isPing) body.response_format = { type: "json_object" };
    return serializeBody(body, liveMetrics);
  };

  let response;
  try {
    response = await fetchWithRetry(
      endpoint,
      { method: "POST", headers, body: makeBody(true) },
      { liveRequests, liveProvider, retries: isPing ? 0 : 1 },
    );
    if (!response.ok && response.status === 400 && !isPing) {
      // Some local/custom OpenAI-compatible models reject response_format=json_object.
      if (liveRequests) liveRequests.at(-1).compat = 1;
      response = await fetchWithRetry(
        endpoint,
        { method: "POST", headers, body: makeBody(false) },
        { liveRequests, retries: 0 },
      );
    }
  } catch (err) {
    if (providerCode === "ollama") {
      throw new Error(
        `Cannot reach Ollama at ${cleanBase}. Make sure Ollama is running with OLLAMA_ORIGINS=*`,
      );
    }
    throw err;
  }

  if (!response.ok) {
    const errText = await observeBody(response.text(), liveRequests).catch(() => "");
    throw new Error(extractApiError(errText, response.status, providerLabel));
  }
  const json = await observeBody(response.json(), liveRequests);
  if (liveRequests) {
    const usage = json?.usage;
    recordUsage(liveRequests, usage?.prompt_tokens, usage?.completion_tokens,
      usage?.prompt_tokens_details?.cached_tokens, usage?.completion_tokens_details?.reasoning_tokens);
    if (liveMetrics?.batchModel) recordBatchUsage(liveRequests.at(-1), usage?.total_tokens, json?.model);
  }
  return json?.choices?.[0]?.message?.content || "";
}

async function discoverOpenAiCompatibleModel({ baseUrl, apiKey = "" }) {
  const cleanBase = String(baseUrl || "").replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  if (!cleanBase) return null;
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetch(`${cleanBase}/models`, { method: "GET", headers });
  if (!res.ok) return null;
  const json = await res.json().catch(() => null);
  const ids = (Array.isArray(json?.data) ? json.data : [])
    .map((m) => String(m?.id || "").trim())
    .filter(
      (id) =>
        id &&
        !/whisper|tts|audio|speech|guard|safeguard|embed|moderation|orpheus|playai|vision-preview|compound-beta/i.test(id),
    );
  if (!ids.length) return null;
  const preferred = [
    /gpt-oss-20b/i,
    /gpt-oss-120b/i,
    /qwen3/i,
    /qwen/i,
    /llama-4/i,
    /llama-3\.3/i,
    /llama/i,
    /gemini.*flash-lite/i,
    /gpt-4o-mini/i,
  ];
  for (const rx of preferred) {
    const hit = ids.find((id) => rx.test(id));
    if (hit) return hit;
  }
  return ids[0];
}

export async function testByokConnection({ provider = "groq", apiKey, model, baseUrl }) {
  const cfg = resolveProviderConfig(provider, model, baseUrl);
  const key = String(apiKey || "").trim();
  if (cfg.requiresKey && !key) {
    throw new Error(`${cfg.label} API key is empty`);
  }
  const t0 = Date.now();
  const prompt = "Reply OK";
  let activeModel = cfg.model;
  if (cfg.code === "gemini") {
    await callGemini({ apiKey: key, model: activeModel, prompt, isPing: true });
  } else {
    try {
      await callOpenAiCompatible({
        providerLabel: cfg.label,
        providerCode: cfg.code,
        apiKey: key,
        model: activeModel,
        baseUrl: cfg.baseUrl,
        prompt,
        isOpenRouter: cfg.code === "openrouter",
        isPing: true,
      });
    } catch (err) {
      // If a provider retired/renamed a model ID (HTTP 404 / model_not_found), auto-discover
      // an active chat model from /models and verify it so users never get stuck on stale IDs.
      if (/HTTP 404|model_not_found|does not exist/i.test(String(err?.message || ""))) {
        const discovered = await discoverOpenAiCompatibleModel({ baseUrl: cfg.baseUrl, apiKey: key }).catch(() => null);
        if (discovered && discovered !== activeModel) {
          activeModel = discovered;
          await callOpenAiCompatible({
            providerLabel: cfg.label,
            providerCode: cfg.code,
            apiKey: key,
            model: activeModel,
            baseUrl: cfg.baseUrl,
            prompt,
            isOpenRouter: cfg.code === "openrouter",
            isPing: true,
          });
          return { ok: true, model: activeModel, latencyMs: Date.now() - t0, autoDetected: true };
        }
      }
      throw err;
    }
  }
  return { ok: true, model: activeModel, latencyMs: Date.now() - t0 };
}

export async function runByokTextTranslate({
  liveReader = false,
  batchDownload = false,
  batchSignal,
  liveRequests,
  liveMetrics,
  provider = "groq",
  apiKey,
  model,
  baseUrl,
  texts = [],
  sourceLang = "auto",
  targetLang = "id",
  tone = "casual",
  previousContext = [],
  glossary = "",
}) {
  if (!Array.isArray(texts) || !texts.length) return { translations: [] };
  if (liveMetrics) {
    liveMetrics.texts = texts.length;
    liveMetrics.chars = texts.reduce((n, text) => n + String(text || "").length, 0);
    liveMetrics.context = Array.isArray(previousContext) ? previousContext.length : 0;
    liveMetrics.promptChars = 0;
    liveMetrics.prompts = [];
  }
  const cfg = resolveProviderConfig(provider, model, baseUrl);
  const key = String(apiKey || "").trim();
  if (cfg.requiresKey && !key) {
    throw new Error(`${cfg.label} API key is not configured (Settings -> LLM Translate)`);
  }

  if (liveMetrics) liveMetrics.provider = cfg.code;
  if (liveMetrics && batchDownload && !liveReader) liveMetrics.batchModel = batchModel(cfg.model);
  // Share prompt formatting only. Keep format fallback independent per
  // mode and provider, and pass only liveProvider to the HTTP retry policy.
  const liveProvider = liveReader ? cfg.code : null;
  const promptKey = liveProvider ?? (batchDownload ? `batch:${cfg.code}` : null);
  const compact = promptKey !== null && useCompactPrompt(promptKey);
  const callProvider = (batchTexts, useCompact = false) => {
    const profile = liveMetrics && { first: liveRequests?.length || 0 };
    const prompt = buildTextTranslatePrompt({
      texts: batchTexts,
      sourceLang,
      targetLang,
      tone,
      previousContext,
      glossary,
    }, profile, useCompact);
    if (liveMetrics) {
      liveMetrics.promptChars += prompt.length;
      liveMetrics.prompts.push(profile);
    }
    if (cfg.code === "gemini") {
      return callGemini({
        apiKey: key, model: cfg.model, prompt, liveRequests, liveMetrics, liveProvider,
        geminiBatch: batchDownload && !liveReader ? { signal: batchSignal } : null,
      });
    }
    return callOpenAiCompatible({
      liveProvider,
      liveRequests,
      liveMetrics,
      providerLabel: cfg.label,
      providerCode: cfg.code,
      apiKey: key,
      model: cfg.model,
      baseUrl: cfg.baseUrl,
      prompt,
      isOpenRouter: cfg.code === "openrouter",
    });
  };

  const parse = (raw, count) => {
    const start = liveMetrics && performance.now();
    try {
      return parseByokTextResponse(raw, count);
    } catch (error) {
      if (liveMetrics) liveMetrics.invalid = 1;
      if (compact) preferFullPrompt(promptKey);
      throw error;
    } finally {
      if (liveMetrics) liveMetrics.parseMs = (liveMetrics.parseMs || 0) + (performance.now() - start);
    }
  };
  const rawText = await callProvider(texts, compact);
  const translations = parse(rawText, texts.length);
  const checkStart = liveMetrics && performance.now();

  // If the LLM dropped some bubble indices (e.g. partial JSON or skipped items),
  // retry once strictly for the missing indices instead of silently leaving original text.
  const nonEmptyIndices = [];
  const missingIndices = [];
  for (let i = 0; i < texts.length; i += 1) {
    if (!String(texts[i] || "").trim()) continue;
    nonEmptyIndices.push(i);
    if (!String(translations[i] || "").trim()) missingIndices.push(i);
  }

  if (liveMetrics) liveMetrics.checkMs = performance.now() - checkStart;
  if (missingIndices.length > 0) {
    if (compact) preferFullPrompt(promptKey);
    if (liveMetrics) liveMetrics.missing = missingIndices.length;
    try {
      const retryRaw = await callProvider(missingIndices.map((idx) => texts[idx]));
      const retryParsed = parse(retryRaw, missingIndices.length);
      for (let k = 0; k < missingIndices.length; k += 1) {
        if (retryParsed[k]) translations[missingIndices[k]] = retryParsed[k];
      }
    } catch {
      // Keep partial results to evaluate completeness threshold below.
    }
  }

  const finalCheck = liveMetrics && performance.now();
  const stillMissing = nonEmptyIndices.filter((i) => !String(translations[i] || "").trim());
  const filledCount = nonEmptyIndices.length - stillMissing.length;
  if (liveMetrics) {
    liveMetrics.unresolved = stillMissing.length;
    liveMetrics.checkMs += performance.now() - finalCheck;
  }
  if (nonEmptyIndices.length >= 2 && stillMissing.length > Math.floor(nonEmptyIndices.length * 0.25)) {
    throw new Error(
      `LLM returned incomplete translations (${filledCount}/${nonEmptyIndices.length} bubbles); try Retranslate or check model limits`,
    );
  }

  return { translations };
}
