// Token-efficient 1-shot BYOK Vision + Translate client (Gemini, OpenAI, OpenRouter, Custom).
// Reads speech bubbles and translates them in a single compact JSON API call, bypassing
// both local Tesseract OCR and Google Translate.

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

const STYLE_MAP = {
  n: "normal",
  s: "sfx",
  i: "inverted",
  o: "outlined",
  h: "halo",
};

// Pure onomatopoeia / sound effects skipped even if a model labels them as normal bubbles.
const BYOK_PURE_SFX_TOKENS = new Set([
  "sfx", "bam", "bang", "boom", "pow", "wham", "slam", "smack", "slap", "snap",
  "crack", "crash", "crunch", "click", "rattle", "rumble", "rustle", "clatter",
  "swish", "whoosh", "woosh", "swoosh", "fwoosh", "splash", "drip", "thud", "thump",
  "whump", "whumf", "creak", "clack", "clank", "clang", "clink", "ting", "kling", "klang",
  "krak", "krrk", "shing", "fwip", "fwish", "boing", "bonk", "doink", "thwack",
  "sizzle", "skid", "screech", "squeak", "squeal", "plop", "splosh", "splat", "squish",
  "squelch", "bloop", "glug", "whir", "honk", "chirp", "tweet", "bark", "woof", "meow",
  "vroom", "broom", "vrrm", "brm", "brmm", "brmmm", "brmmmm", "bwo", "vo", "voo", "vooo",
  "klik", "krek", "brak", "ktak", "ngung", "kruru", "kururu", "guk", "plak", "duar", "dor",
  "wush", "byur", "bip", "kring", "dengung", "klotak", "gemeratak", "gemuruh", "derit",
  "decit", "gleg", "srup", "uhuk", "klek", "krik", "srek", "duk", "dug", "deg", "dag",
  "bz", "bzz", "zzt", "zz", "zzz", "hum", "hiss", "fizz", "buzz", "beep", "boop",
  "ding", "dong", "tick", "tock", "badump", "doki", "chomp", "slurp", "munch", "gobble",
  "snore", "hic", "burp", "grr", "grrr", "shh", "shhh", "pfft", "tsk",
]);

function isPureSfxByokItem(source, translated, style, targetLang) {
  if (style === "sfx") return true;
  const checkText = (raw) => {
    const clean = String(raw || "").trim();
    if (!clean) return false;
    if (
      targetLang !== "ja" &&
      clean.length <= 12 &&
      /^[\u30A0-\u30FF\u30FC\u3000\s!！?？…・.]+$/.test(clean) &&
      /[\u30A1-\u30F6]/.test(clean)
    ) {
      return true;
    }
    const tokens = clean.toLowerCase().match(/[a-z]+/g);
    if (!tokens || tokens.length === 0 || tokens.length > 3) return false;
    // Do not filter prose that includes sentence commas/semicolons unless it is pure SFX tokens.
    return tokens.every((tok) => {
      if (BYOK_PURE_SFX_TOKENS.has(tok)) return true;
      const squashed2 = tok.replace(/(.)\1{2,}$/g, "$1$1");
      if (BYOK_PURE_SFX_TOKENS.has(squashed2)) return true;
      const squashed1 = tok.replace(/(.)\1+/g, "$1");
      if (BYOK_PURE_SFX_TOKENS.has(squashed1)) return true;
      return false;
    });
  };
  return checkText(translated) || checkText(source);
}

function buildCompactPrompt(sourceLang, targetLang, { includeSource = true } = {}) {
  const src = LANG_NAME[sourceLang] || sourceLang || "auto";
  const dst = LANG_NAME[targetLang] || targetLang || "Indonesian";
  const idStyle =
    targetLang === "id"
      ? " Natural casual Indonesian manga dialogue (aku/kamu, keep subjects)."
      : " Natural manga dialogue.";
  const schema = includeSource
    ? `{"items":[{"b":[y1,x1,y2,x2],"s":"orig","t":"trans","k":"n|i|o"}]}`
    : `{"items":[{"b":[y1,x1,y2,x2],"t":"trans","k":"n|i|o"}]}`;
  return (
    `OCR & translate ONLY spoken dialogue, thoughts, and narration boxes from ${src} to ${dst}.${idStyle} ` +
    `STRICTLY SKIP all sound effects / SFX / onomatopoeia (even inside sound bubbles, jagged bursts, or floating on artwork). ` +
    `Return ONLY JSON: ${schema}. ` +
    `b=0..1000 normalized box tightly around text inside bubble; k: n=normal,i=white-on-dark,o=outlined dialogue/title; ` +
    `add "it":1 if italic, "bd":1 if bold. Empty: {"items":[]}.`
  );
}

function parseDataUrl(dataUrl) {
  const m = String(dataUrl || "").match(/^data:([^;,]+)(?:;[^,]*)*;base64,(.+)$/);
  if (!m) throw new Error("Invalid image data URL");
  const rawMime = m[1].toLowerCase().trim();
  const mime =
    rawMime === "image/jpeg" || rawMime === "image/png" || rawMime === "image/webp"
      ? rawMime
      : "image/jpeg";
  return { mime, base64: m[2] };
}

function extractApiError(errText, status, prefix) {
  try {
    const j = JSON.parse(errText);
    const msg = j?.error?.message || j?.message || errText;
    return `${prefix} HTTP ${status}: ${String(msg).slice(0, 180)}`;
  } catch {
    return `${prefix} HTTP ${status}: ${String(errText || "").slice(0, 180)}`;
  }
}

const GEMINI_SAFETY_SETTINGS = [
  { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
  { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
  { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
  { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
];

export function parseByokResponse(rawText, width, height, targetLang = "id") {
  let cleaned = String(rawText || "").trim();
  if (!cleaned) return [];
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const startObj = cleaned.indexOf("{");
    const startArr = cleaned.indexOf("[");
    const start =
      startObj >= 0 && (startArr < 0 || startObj < startArr) ? startObj : startArr;
    if (start < 0) return [];
    const end = cleaned[start] === "{" ? cleaned.lastIndexOf("}") : cleaned.lastIndexOf("]");
    if (end <= start) return [];
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  }

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.items)
      ? parsed.items
      : Array.isArray(parsed?.bubbles)
        ? parsed.bubbles
        : [];

  const out = [];
  for (const item of list) {
    const box = Array.isArray(item?.b) ? item.b : Array.isArray(item?.box) ? item.box : null;
    const translated = String(item?.t ?? item?.translated ?? "").trim();
    const source = String(item?.s ?? item?.text ?? translated).trim();
    if (!box || box.length < 4 || !translated) continue;

    const y1 = Math.max(0, Math.min(1000, Number(box[0]) || 0));
    const x1 = Math.max(0, Math.min(1000, Number(box[1]) || 0));
    const y2 = Math.max(0, Math.min(1000, Number(box[2]) || 0));
    const x2 = Math.max(0, Math.min(1000, Number(box[3]) || 0));
    if (x2 <= x1 + 4 || y2 <= y1 + 4) continue;

    const x = Math.round((x1 / 1000) * width);
    const y = Math.round((y1 / 1000) * height);
    const bw = Math.max(20, Math.round(((x2 - x1) / 1000) * width));
    const bh = Math.max(16, Math.round(((y2 - y1) / 1000) * height));
    const style = STYLE_MAP[String(item?.k || "n").toLowerCase()] || "normal";
    if (isPureSfxByokItem(source, translated, style, targetLang)) continue;
    const isUpper = /[A-Z]{2,}/.test(source) && !/[a-z]{2,}/.test(source);
    const linesEst = Math.max(1, Math.min(6, Math.round(source.length / Math.max(6, bw / 9))));
    const glyphHeight = Math.max(10, Math.min(28, Math.round((bh / linesEst) * 0.56)));

    out.push({
      text: source,
      translated: isUpper && style !== "sfx" ? translated.toUpperCase() : style === "sfx" ? translated.toUpperCase() : translated,
      x,
      y,
      width: bw,
      height: bh,
      glyphHeight,
      weight: item?.bd ? "bold" : style === "sfx" ? "heavy" : "normal",
      italic: Boolean(item?.it),
      isUpper,
      emphasisUpper: Boolean(item?.bd),
      shape: style === "normal" && bh > bw * 0.85 ? "oval" : "rect",
      contour: null,
      angleDeg: 0,
      isLarge: style === "sfx" || style === "outlined",
      style,
      color: style === "inverted" || style === "outlined" ? "#ffffff" : null,
      confidence: 95,
    });
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchWithRetry(url, options, { retries = 2 } = {}) {
  let response;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    response = await fetch(url, options);
    if (response.ok) return response;
    if ((response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504) && attempt < retries) {
      await sleep(attempt === 0 ? 1800 : 3500);
      continue;
    }
    return response;
  }
  return response;
}

async function callGemini({ apiKey, model, dataUrl, prompt, textOnly = false }) {
  const safeModel = encodeURIComponent(model || "gemini-3.5-flash-lite");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const parts = [{ text: prompt }];
  if (!textOnly) {
    const { mime, base64 } = parseDataUrl(dataUrl);
    parts.push({ inlineData: { mimeType: mime, data: base64 } });
  }
  const supportsThinkingBudget = /gemini-2\.5/i.test(model || "");
  const makeBody = (withThinking) => {
    const generationConfig = {
      temperature: 0.1,
      maxOutputTokens: textOnly ? 16 : 2048,
    };
    if (!textOnly) generationConfig.responseMimeType = "application/json";
    if (withThinking && supportsThinkingBudget) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    return JSON.stringify({
      contents: [{ parts }],
      generationConfig,
      safetySettings: GEMINI_SAFETY_SETTINGS,
    });
  };

  let response = await fetchWithRetry(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: makeBody(true),
    },
    { retries: textOnly ? 0 : 2 },
  );
  if (!response.ok && response.status === 400 && supportsThinkingBudget) {
    response = await fetchWithRetry(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: makeBody(false),
      },
      { retries: textOnly ? 0 : 2 },
    );
  }
  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(extractApiError(errText, response.status, "Gemini"));
  }
  const json = await response.json();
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
  apiKey,
  model,
  baseUrl,
  dataUrl,
  prompt,
  isOpenRouter = false,
  textOnly = false,
}) {
  const endpoint = `${String(baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "")}/chat/completions`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
  };
  if (isOpenRouter) {
    headers["HTTP-Referer"] = "https://github.com/manga-translator-clone";
    headers["X-Title"] = "Manga Translator Clone";
  }
  const body = {
    model: model || "gpt-4o-mini",
    temperature: 0.1,
    max_tokens: textOnly ? 16 : 2048,
    messages: [
      {
        role: "user",
        content: textOnly
          ? prompt
          : [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: dataUrl, detail: "auto" } },
            ],
      },
    ],
  };
  if (!textOnly) body.response_format = { type: "json_object" };
  const response = await fetchWithRetry(
    endpoint,
    {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    },
    { retries: textOnly ? 0 : 2 },
  );
  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(extractApiError(errText, response.status, "AI API"));
  }
  const json = await response.json();
  return json?.choices?.[0]?.message?.content || "";
}

export async function testByokConnection({ provider = "gemini", apiKey, model, baseUrl }) {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("API key is empty");
  const t0 = Date.now();
  const prompt = "Reply OK";
  let resolvedModel = model;
  if (provider === "gemini") {
    resolvedModel = model || "gemini-3.5-flash-lite";
    await callGemini({ apiKey: key, model: resolvedModel, prompt, textOnly: true });
  } else if (provider === "openrouter") {
    resolvedModel = model || "google/gemini-3.5-flash-lite";
    await callOpenAiCompatible({
      apiKey: key,
      model: resolvedModel,
      baseUrl: "https://openrouter.ai/api/v1",
      prompt,
      isOpenRouter: true,
      textOnly: true,
    });
  } else if (provider === "custom") {
    resolvedModel = model || "gpt-4o-mini";
    await callOpenAiCompatible({
      apiKey: key,
      model: resolvedModel,
      baseUrl: baseUrl || "https://api.openai.com/v1",
      prompt,
      textOnly: true,
    });
  } else {
    resolvedModel = model || "gpt-4o-mini";
    await callOpenAiCompatible({
      apiKey: key,
      model: resolvedModel,
      baseUrl: "https://api.openai.com/v1",
      prompt,
      textOnly: true,
    });
  }
  return { ok: true, model: resolvedModel, latencyMs: Date.now() - t0 };
}

export async function runByokVisionTranslate({
  provider = "gemini",
  apiKey,
  model,
  baseUrl,
  dataUrl,
  width,
  height,
  sourceLang = "auto",
  targetLang = "id",
  includeSource = true,
}) {
  if (!apiKey?.trim()) throw new Error("BYOK API key is not configured");
  const prompt = buildCompactPrompt(sourceLang, targetLang, { includeSource });
  let rawText = "";
  if (provider === "gemini") {
    rawText = await callGemini({ apiKey: apiKey.trim(), model: model || "gemini-3.5-flash-lite", dataUrl, prompt });
  } else if (provider === "openrouter") {
    rawText = await callOpenAiCompatible({
      apiKey: apiKey.trim(),
      model: model || "google/gemini-3.5-flash-lite",
      baseUrl: "https://openrouter.ai/api/v1",
      dataUrl,
      prompt,
      isOpenRouter: true,
    });
  } else if (provider === "custom") {
    rawText = await callOpenAiCompatible({
      apiKey: apiKey.trim(),
      model,
      baseUrl: baseUrl || "https://api.openai.com/v1",
      dataUrl,
      prompt,
    });
  } else {
    rawText = await callOpenAiCompatible({
      apiKey: apiKey.trim(),
      model: model || "gpt-4o-mini",
      baseUrl: "https://api.openai.com/v1",
      dataUrl,
      prompt,
    });
  }

  const bubbles = parseByokResponse(rawText, width, height, targetLang);
  return {
    bubbles,
    sourceWidth: width,
    sourceHeight: height,
  };
}
