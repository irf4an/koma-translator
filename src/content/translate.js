// Contextual whole-page translation: Chrome built-in Translator API (if available locally)
// with fallback to contextual 1-page Google Translate POST packing + multi-query fallback.
import { MAX_BATCH_CHARS, MAX_CONTEXT_CHARS, LANG_CODE, MESSAGE } from "../shared/consts.js";
import { retryAfterMs } from "../shared/live-retry-after.js";

const ENDPOINT = "https://translate.googleapis.com/translate_a/t";
const SINGLE_ENDPOINT = "https://translate.googleapis.com/translate_a/single";
const ALT_SINGLE_ENDPOINT = "https://translate.google.com/translate_a/single";
const MYMEMORY_ENDPOINT = "https://api.mymemory.translated.net/get";
const GTX_COOLDOWN_MS = 3 * 60 * 1000;
const ALT_COOLDOWN_MS = 3 * 60 * 1000;
const MYMEMORY_COOLDOWN_MS = 10 * 60 * 1000;
let gtxCooldownUntil = 0;
let altCooldownUntil = 0;
let myMemoryCooldownUntil = 0;
// Live-only deadlines in reporting order: GTX, Google alt, MyMemory.
// The ordinary provider cooldowns are shared with other translation paths.
const liveUntil = [0, 0, 0];
function cooling(diagnostic, service, ordinaryUntil) {
  return Date.now() < (diagnostic?.liveLimit ? Math.max(ordinaryUntil, liveUntil[service]) : ordinaryUntil);
}
export function liveGoogleCooldowns() {
  const now = Date.now();
  return [gtxCooldownUntil, altCooldownUntil, myMemoryCooldownUntil]
    .map((end, i) => Math.max(0, Math.max(end, liveUntil[i]) - now));
}
export function googleTranslationCoolingDown() {
  return Date.now() < Math.max(gtxCooldownUntil, liveUntil[0]);
}
const LATIN_LETTER = /[A-Za-z\u00c0-\u024f]/g;
const UPPER_LATIN = /[A-Z\u00c0-\u00d6\u00d8-\u00de]/g;
const LATIN_TARGET = /^(en|id|ms|fr|de|es|pt|it|nl|tr|pl|vi|tl|sv)$/;

function toApiLang(code) {
  if (!code || code === LANG_CODE.AUTO) return "auto";
  if (code.startsWith("zh-CN")) return "zh-CN";
  if (code.startsWith("zh-TW")) return "zh-TW";
  return code.split("-")[0].toLowerCase();
}

function isMostlyUpperLatin(text) {
  const letters = text.match(LATIN_LETTER) || [];
  if (letters.length < 2) return false;
  const uppers = text.match(UPPER_LATIN) || [];
  if (letters.length <= 3) return uppers.length === letters.length;
  return uppers.length / letters.length >= 0.72;
}

function isClearlyMixedCaseLatin(text) {
  const letters = text.match(LATIN_LETTER) || [];
  if (letters.length < 3) return false;
  const uppers = text.match(UPPER_LATIN) || [];
  const lowers = letters.length - uppers.length;
  return lowers >= 2 && uppers.length / letters.length < 0.45;
}

function toSentenceCaseInput(text) {
  return text
    .toLowerCase()
    .replace(/(^|[.!?…]\s+|["'(\[]\s*)([a-z\u00e0-\u00f6\u00f8-\u00fe])/g, (_, pre, ch) => pre + ch.toUpperCase())
    .replace(/\bi(?=('(?:m|ve|ll|d|re)\b|\b))/g, "I");
}

function normalizeSentenceCase(text) {
  const hasLower = /[a-z\u00e0-\u00f6\u00f8-\u00fe]/.test(text);
  const cleaned = hasLower
    ? text.replace(/\b[A-Z\u00c0-\u00d6\u00d8-\u00de]{4,}\b/g, (word) => word.toLowerCase())
    : text.toLowerCase();
  return cleaned.replace(
    /(^|[.!?…]\s+|["'(\[]\s*)([a-z\u00e0-\u00f6\u00f8-\u00fe])/g,
    (_, pre, ch) => pre + ch.toUpperCase(),
  );
}

// Disambiguate common manga/spoken English idioms that Google Translate renders too literally
// (e.g. "Are you mad?" -> "Apakah kamu gila?" instead of "Apa kamu marah?").
const MANGA_EN_DISAMBIGUATION_RULES = [
  // "mad" means "angry" in interpersonal/emotional dialogue (leaves "mad scientist", "go mad", "madman" untouched).
  [
    /\b(are|were|is|was|am)\s+(you|he|she|they|we|i)\s+(still\s+|so\s+|really\s+|super\s+|that\s+|even\s+|not\s+)?mad\b/gi,
    (_, v, p, mod = "") => `${v} ${p} ${mod}angry`,
  ],
  [
    /\b(you|he|she|they|we|i)(?:'re|'s|'m|\s+are|\s+is|\s+am|\s+were|\s+was)\s+(not\s+|still\s+|so\s+|really\s+|super\s+|pretty\s+|kinda\s+|kind of\s+|a bit\s+|a little\s+|that\s+|just\s+)?mad\b/gi,
    (m) => m.replace(/\bmad\b/i, "angry"),
  ],
  [
    /\b(don't|do not|please don't|stop|never)\s+(be|get|getting)\s+(so\s+|too\s+)?mad\b/gi,
    (m) => m.replace(/\bmad\b/i, "angry"),
  ],
  [
    /\b(get|gets|got|getting|stay|stayed|look|looks|looked|seem|seems|seemed|sound|sounds|sounded|make|makes|made|making)\s+((?:me|you|him|her|us|them)\s+)?(so\s+|really\s+|super\s+|even\s+)?mad\b/gi,
    (m) => m.replace(/\bmad\b/i, "angry"),
  ],
  [/\bmad\s+at\s+(me|you|him|her|us|them|[a-z]+)/gi, (m) => m.replace(/\bmad\b/i, "angry")],
  [/\b(so|really|super|still|not)\s+mad([?!.,…\s]|$)/gi, (m) => m.replace(/\bmad\b/i, "angry")],
  // Common spoken manga idioms that machine translation renders literally.
  [/\bmy bad\b/gi, "my fault, sorry"],
  [/\bcut it out\b/gi, "stop it"],
  [/\bknock it off\b/gi, "stop it"],
  [/\bgive me a break\b/gi, "please stop"],
  [/\bno big deal\b/gi, "not a big problem"],
  [/\bwhat(?:'s| is) the big deal\b/gi, "why is it a big problem"],
  [/\bfor real([?!…]+|$)/gi, "seriously$1"],
  [/\byou bet\b/gi, "of course"],
  [/\bget lost\b/gi, "go away"],
  [/\bnever\s*mind\b/gi, "forget it"],
  [/\bfreak(?:ing)?\s+out\b/gi, (m) => (/ing/i.test(m) ? "panicking" : "panic")],
  [/\btake it easy\b/gi, "relax"],
  [/\bim\b/gi, "I'm"],
  [/\bit(?:'s| is)\s+trash\s+day\b/gi, "today is trash day"],
  [/\bon them\s+([a-z]{3,})\b/gi, "on those $1"],
  [/\bi(?:'m| am)\s+afraid\s+(?:not|so)\b/gi, (m) => (/not/i.test(m) ? "I think not" : "unfortunately yes")],
  [/^\s*(?:hang|hold)\s+on([,!?.…]*)\s*$/i, "wait a second$1"],
  [/^\s*come\s+on([,!?.…]*)\s*$/i, "please, hurry$1"],
  [/^\s*(?:oh,?\s*)?i\s+see([.…?!]*)\s*$/i, "oh, is that so$1"],
  [/^\s*no\s+way([?!.…]*)\s*$/i, "impossible$1"],
  [/^\s*what(?:'s| is)\s+up([?!.…]*)\s*$/i, "what happened$1"],
  [/^\s*wonder(?:\s*[.…]+)?\s*$/i, "I wonder..."],
  [/^\s*wha+([.…?!]*)\s*$/i, "what$1"],
  [/^\s*the\s+princess([.…*?!\s]*)$/i, "the princess$1"],
];

// Natural Indonesian manga SFX lexicon (noun/onomatopoeia form instead of literal Google Translate verbs).
const ID_SFX_MAP = {
  murmur: "GUMAM",
  murmurs: "GUMAM",
  whisper: "BISIK",
  whispers: "BISIK",
  mumble: "GUMAM",
  mutter: "GERUTU",
  rumble: "GEMURUH",
  rustle: "GEMERISIK",
  clatter: "KLOTAK",
  rattle: "GEMERATAK",
  stare: "TATAP",
  glare: "PELOTOT",
  glance: "LIRIK",
  shiver: "GEMETAR",
  tremble: "GEMETAR",
  flinch: "TERSENTAK",
  jolt: "SENTAK",
  gasp: "TERSENTAK",
  sigh: "HELA",
  sob: "ISAK",
  groan: "ERANG",
  growl: "GERAM",
  gulp: "GLEG",
  blush: "MERONA",
  nod: "ANGGUK",
  shake: "GOYANG",
  crack: "KRAK",
  crash: "BRAK",
  slam: "BRAAK",
  thud: "BUK",
  thump: "BUK",
  bang: "DOR",
  boom: "DUAR",
  snap: "KLEK",
  click: "KLIK",
  creak: "DERIT",
  squeak: "DECIT",
  splash: "BYUR",
  drip: "TETES",
  smack: "PLAK",
  slap: "PLAK",
  whoosh: "WUSH",
  swoosh: "WUSH",
  zoom: "WUSH",
  dash: "SLES",
  step: "LANGKAH",
  stomp: "HENTAK",
  shuffle: "GESER",
  ring: "KRING",
  buzz: "DENGUNG",
  beep: "BIP",
  cough: "UHUK",
  sneeze: "HATCHI",
  sniff: "SRUP",
  sniffle: "ISAK",
};

function lookupSfxTranslation(text, to) {
  if (toApiLang(to) !== "id") return null;
  const cleaned = String(text || "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .trim();
  if (!cleaned) return null;
  const tokens = cleaned.split(/\s+/);
  if (tokens.length === 1 && ID_SFX_MAP[tokens[0]]) return ID_SFX_MAP[tokens[0]];
  if (tokens.length === 2 && tokens[0] === tokens[1] && ID_SFX_MAP[tokens[0]]) {
    return `${ID_SFX_MAP[tokens[0]]} ${ID_SFX_MAP[tokens[0]]}`;
  }
  return null;
}

const VALID_BEFORE_TRAILING_I = new Set([
  "am", "do", "did", "can", "will", "would", "could", "should", "shall", "may", "might", "must",
  "have", "had", "was", "were", "than", "as", "like", "not", "nor", "and", "or", "but", "so",
]);

function disambiguateMangaSource(text, { from, to }) {
  const apiFrom = toApiLang(from);
  const apiTo = toApiLang(to);
  if (apiTo === "en") return text;
  if (apiFrom !== "en" && apiFrom !== "auto") return text;
  if (!/[A-Za-z]{2,}/.test(text)) return text;
  // Fix common comic-font OCR glitches:
  // - "?!" read as "P!" ("MADP!", "YOouP!")
  // - contracted "'em" misread with curly/double quotes (`NEVER SEEN “eM.`)
  // - italic "I" merged into auxiliary verbs ("Dol look", "Do! look", "Canl go", "Aml")
  // - double exclamation "!!" read as "l!" ("Tsugul!", "coldl!") or trailing standalone "I" ("mountains I")
  // - trailing "r" cut as "!" ("wonde!" -> "wonder...")
  let out = text
    .replace(/\b([a-z]*[bcdfghjknqtvwxz])p!/gi, "$1?!")
    .replace(/\byoo+u*p!/gi, "you?!")
    .replace(/\byoup!/gi, "you?!")
    .replace(/(^|\s)["'“”‘’`]em\b/gi, "$1them")
    .replace(/\b(Do|Did|Am|Can|Was|Should|Would|Could|May|Have|Had)[l!|]\s+(?=[a-z])/g, "$1 I ")
    .replace(/\bwonde!/gi, "wonder...")
    .replace(/\b([A-Za-z]{2,}[bcdfghjkmnpqrstvwxyz])l!(\s|$)/g, "$1!!$2")
    .replace(/\b([A-Z][a-z]{2,}[aeiou])l!(\s|$)/g, "$1!!$2")
    .replace(/\bchoco[\-\s]?laves\b/gi, "chocolates")
    .replace(/\b([A-Za-z]{3,})\s+I$/, (m, prev) =>
      VALID_BEFORE_TRAILING_I.has(prev.toLowerCase()) ? m : `${prev}!!`,
    );
  for (const [pattern, replacement] of MANGA_EN_DISAMBIGUATION_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

const ID_CASUAL_RULES = [
  [/\bdiri saya sendiri\b/gi, "diriku sendiri"],
  [/\bdiri anda sendiri\b/gi, "dirimu sendiri"],
  [/\bdiri saya\b/gi, "diriku"],
  [/\bdiri anda\b/gi, "dirimu"],
  [/\bmilik saya\b/gi, "milikku"],
  [/\bmilik anda\b/gi, "milikmu"],
  [/\bmenurut saya\b/gi, "menurutku"],
  [/\bmenurut anda\b/gi, "menurutmu"],
  [/\bkepada saya\b/gi, "padaku"],
  [/\bkepada anda\b/gi, "padamu"],
  [/\buntuk saya\b/gi, "untukku"],
  [/\buntuk anda\b/gi, "untukmu"],
  [/\bdengan saya\b/gi, "denganku"],
  [/\bdengan anda\b/gi, "denganmu"],
  [/\btentang saya\b/gi, "tentangku"],
  [/\btentang anda\b/gi, "tentangmu"],
  [/\bbagi saya\b/gi, "bagiku"],
  [/\bbagi anda\b/gi, "bagimu"],
  [/\bapakah anda\b/gi, "apa kamu"],
  [/\bapakah kamu\b/gi, "apa kamu"],
  [/\bapakah kau\b/gi, "apa kamu"],
  [/\bapakah saya\b/gi, "apa aku"],
  [/\bapakah aku\b/gi, "apa aku"],
  [/\bapakah dia\b/gi, "apa dia"],
  [/\bapakah kita\b/gi, "apa kita"],
  [/\bapakah mereka\b/gi, "apa mereka"],
  [/\bapakah ini\b/gi, "apa ini"],
  [/\bapakah itu\b/gi, "apa itu"],
  [/\bsaya\b/gi, "aku"],
  [/\banda\b/gi, "kamu"],
  [/\bengkau\b/gi, "kamu"],
  [/\bmengapa\b/gi, "kenapa"],
  [/\btetapi\b/gi, "tapi"],
  [/\bnamun\b/gi, "tapi"],
  [/\btersebut\b/gi, "itu"],
  [/\bhendak\b/gi, "mau"],
  [/\blihatlah\b/gi, "lihat"],
  [/\boleh karena itu\b/gi, "karena itu"],
  [/\bmaka dari itu\b/gi, "makanya"],
  [/\bapakah\s+(?=(?:kamu|aku|dia|ini|itu|kita|mereka)\b)/gi, "apa "],
  [/^oh,\s*begitukah([.…?!]*)$/gi, (m, p1 = "") => `${matchWordCase(m.slice(0, 2), "begitu")} ya${p1}`],
  [/^aku bertanya-tanya([.…]*)$/gi, (m, p1 = "") => `${matchWordCase(m.slice(0, 3), "kira-kira")}${p1}`],
  // Natural Indonesian tag questions, contractions & completion exclamations:
  [/^itu adalah\s+(?=[a-z])/gi, (m) => matchWordCase(m.slice(0, 3), "ini") + " "],
  [/\bcoklat\b/gi, "cokelat"],
  [/\bperancis\b/gi, "Prancis"],
  [/^di sana([.!]+)(?=\s+(?:sekarang|akhirnya|sudah|aku|kita|itu|semua)\b|$)/gi, (m, p1 = "") => `${matchWordCase(m.slice(0, 7), "nah")}${p1}`],
  [/,\s*bukan begitu([?!…]*)$/gi, (m, p1 = "") => `, ${matchWordCase(m.replace(/^,\s*|[?!…]+$/g, ""), "kan")}${p1}`],
  [/,\s*bukan([?!…]*)$/gi, (m, p1 = "") => `, ${matchWordCase(m.replace(/^,\s*|[?!…]+$/g, ""), "kan")}${p1}`],
];

function matchWordCase(matched, replacement) {
  if (matched === matched.toUpperCase() && matched !== matched.toLowerCase()) {
    return replacement.toUpperCase();
  }
  if (matched[0] === matched[0].toUpperCase() && matched[0] !== matched[0].toLowerCase()) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

function casualizeIndonesian(text) {
  let out = text;
  for (const [pattern, replacement] of ID_CASUAL_RULES) {
    out =
      typeof replacement === "function"
        ? out.replace(pattern, replacement)
        : out.replace(pattern, (matched) => matchWordCase(matched, replacement));
  }
  return out;
}

function preserveInterrobang(source, translated) {
  const src = String(source || "").trim();
  if (/[?!]{2,}$/.test(src)) {
    const suffix = src.match(/[?!]+$/)?.[0] || "";
    if (suffix.includes("?") && suffix.includes("!") && /[?!]+$/.test(translated) && !/\?/.test(translated.slice(-3))) {
      return translated.replace(/[?!]+$/, suffix);
    }
  }
  return translated;
}

function normalizeOutputCase(translated, entry, { sourceAllCaps, sourceMixedCase, pageAllCaps, to, skipCasualize = false }) {
  let text = String(translated ?? "").trim();
  if (!text) return "";
  text = preserveInterrobang(entry.text, text);
  const apiTo = toApiLang(to);
  if (apiTo === "id" && !skipCasualize) text = casualizeIndonesian(text);
  if (!LATIN_TARGET.test(apiTo)) return text;
  const isDisplay = entry.style === "sfx" || entry.style === "inverted" || entry.style === "outlined" || entry.isLarge;
  if (sourceAllCaps || isDisplay) {
    return text.toUpperCase();
  }
  // Never flatten a clearly mixed-case bubble (e.g. calm thought) into ALL CAPS due to pageAllCaps.
  if (sourceMixedCase) {
    return normalizeSentenceCase(text);
  }
  if (pageAllCaps) {
    return text.toUpperCase();
  }
  return normalizeSentenceCase(text);
}

const SINGLE_CONTEXT_LIMIT = MAX_CONTEXT_CHARS || MAX_BATCH_CHARS * 3;

export function detectDominantSourceLang(entries, from) {
  const explicit = toApiLang(from);
  if (explicit && explicit !== "auto") return explicit;
  const combined = (entries || []).map((e) => e?.text || "").join(" ");
  if (/[\u3040-\u30ff]/.test(combined)) return "ja";
  if (/[\uac00-\ud7af]/.test(combined)) return "ko";
  if (/[\u4e00-\u9fff]/.test(combined)) return "zh-CN";
  if ((combined.match(/[A-Za-z]/g) || []).length >= 3) return "en";
  return "auto";
}

export function buildContextualDocument(texts) {
  return texts
    .map((text, idx) => `[[${idx}]] ${String(text ?? "").replace(/\s*\n+\s*/g, " ").trim()}`)
    .join("\n");
}

export function extractMarkedSegments(joinedOutput, expectedCount) {
  const src = String(joinedOutput || "");
  if (!src || expectedCount <= 0) return null;
  const matches = [...src.matchAll(/\[\[\s*(\d+)\s*\]\]/g)];
  if (matches.length !== expectedCount) return null;
  const out = new Array(expectedCount);
  for (let i = 0; i < matches.length; i += 1) {
    const idx = Number(matches[i][1]);
    if (idx !== i) return null;
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : src.length;
    const piece = src.slice(start, end).replace(/\s*\n+\s*/g, " ").trim();
    if (!piece) return null;
    out[i] = piece;
  }
  return out;
}

function fetchTranslateJson(url, options, diagnostic) {
  if (!diagnostic) return sendTranslateJson(url, options);
  const endpoint = String(url).split("?")[0];
  const route = endpoint === MYMEMORY_ENDPOINT ? "gtMemory"
    : endpoint === ALT_SINGLE_ENDPOINT ? "gtAlt"
    : endpoint === ENDPOINT ? "gtBatch"
    : options.method === "POST" ? "gtContext" : "gtSingle";
  // A one-text batch is the primary route. Multi-text batches follow a
  // contextual attempt, and single/alternate/MyMemory routes are fallbacks.
  if (route !== "gtContext" && (route !== "gtBatch" || url.searchParams.getAll("q").length > 1)) {
    diagnostic.add("gtFallback");
  }
  const onRetryAfter = diagnostic.liveLimit ? ms => {
    if (!Number.isSafeInteger(ms) || ms <= 0) return;
    const service = route === "gtMemory" ? 2 : route === "gtAlt" ? 1 : 0;
    liveUntil[service] = Math.max(liveUntil[service], Date.now() + ms);
  } : null;
  return diagnostic.request(route, trace => sendTranslateJson(url, options, trace, onRetryAfter),
    route === "gtBatch" ? url.searchParams.getAll("q").length : 0);
}

async function sendTranslateJson(url, { method = "GET", body = null, signal } = {}, trace, liveRetryAfter) {
  if (signal?.aborted) throw new DOMException("aborted", "AbortError");
  const canUseBackground =
    typeof chrome !== "undefined" &&
    typeof chrome?.runtime?.sendMessage === "function" &&
    Boolean(chrome?.runtime?.id);

  if (canUseBackground) {
    if (trace) trace.stage = "bridge";
    const res = await new Promise((resolve, reject) => {
      const onAbort = () => reject(new DOMException("aborted", "AbortError"));
      signal?.addEventListener("abort", onAbort, { once: true });
      chrome.runtime.sendMessage(
        {
          target: "background",
          type: MESSAGE.TRANSLATE_FETCH,
          payload: {
            ...(trace ? { googleDiagnostics: true } : {}),
            ...(liveRetryAfter ? { liveRecovery: true } : {}),
            url: String(url),
            method,
            body: body != null ? String(body) : null,
          },
        },
        (response) => {
          signal?.removeEventListener("abort", onAbort);
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve(response || { ok: false, error: "No response from background translate",
              ...(trace ? { googleError: "missing" } : {}) });
          }
        },
      );
    });
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    if (res?.status === 429 && res.retryAfterMs) liveRetryAfter?.(res.retryAfterMs);
    return res;
  }

  const init = { method, credentials: "omit", signal };
  if (method === "POST" && body != null) init.body = body;
  if (trace) trace.stage = "network";
  const start = trace && performance.now();
  const response = await fetch(url, init);
  if (!response.ok) {
    if (liveRetryAfter && response.status === 429) {
      const ms = retryAfterMs(response.headers?.get("Retry-After"));
      liveRetryAfter(ms);
      return { ok: false, status: 429, error: "Translate HTTP 429", retryAfterMs: ms };
    }
    return { ok: false, status: response.status, error: `Translate HTTP ${response.status}` };
  }
  if (trace) trace.stage = "body";
  const headersAt = trace && performance.now();
  const json = await response.json();
  return { ok: true, status: response.status, json,
    ...(trace && { googleTiming: { headers: headersAt - start, body: performance.now() - headersAt } }),
  };
}

function toMyMemoryLang(code, fallback = "en") {
  const api = toApiLang(code);
  if (!api || api === "auto") return fallback;
  return api;
}

async function translateWithMyMemory(texts, { from, to, signal, diagnostic }) {
  if (cooling(diagnostic, 2, myMemoryCooldownUntil)) {
    diagnostic?.liveLimit?.(2, "cooldown");
    diagnostic?.add("gtCooldown");
    throw new Error("Translate HTTP 429 (MyMemory cooldown)");
  }
  const sl = toMyMemoryLang(from, "en");
  const tl = toMyMemoryLang(to, "id");
  const langpair = `${sl}|${tl}`;
  const out = [];
  let chunk = [];
  let chunkChars = 0;

  const queryMyMemory = async (q) => {
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    const url = new URL(MYMEMORY_ENDPOINT);
    url.searchParams.set("q", q);
    url.searchParams.set("langpair", langpair);
    const res = await fetchTranslateJson(url, { signal }, diagnostic);
    if (!res.ok) {
      if (res.status === 429) myMemoryCooldownUntil = Date.now() + MYMEMORY_COOLDOWN_MS;
      throw new Error(res.error || `Translate HTTP ${res.status || 0}`);
    }
    const payload = res.json;
    const status = Number(payload?.responseStatus || 200);
    if (payload?.quotaFinished || status === 429) {
      diagnostic?.liveLimit?.(2, "quota");
      diagnostic?.add("gtQuota");
      myMemoryCooldownUntil = Date.now() + MYMEMORY_COOLDOWN_MS;
      throw new Error("Translate HTTP 429 (MyMemory quota)");
    }
    if (status >= 400) {
      throw new Error(`MyMemory HTTP ${status}`);
    }
    return String(payload?.responseData?.translatedText || "").trim();
  };

  const flushChunk = async () => {
    if (!chunk.length) return;
    if (chunk.length === 1) {
      const translated = await queryMyMemory(chunk[0]);
      out.push(translated || chunk[0]);
    } else {
      const packed = buildContextualDocument(chunk);
      const joined = await queryMyMemory(packed);
      const extracted = extractMarkedSegments(joined, chunk.length);
      if (!extracted) diagnostic?.add("gtMarkerMiss");
      if (extracted) {
        out.push(...extracted);
      } else {
        for (const text of chunk) {
          const single = await queryMyMemory(text);
          out.push(single || text);
        }
      }
    }
    chunk = [];
    chunkChars = 0;
  };

  for (const text of texts) {
    const clean = String(text || "").slice(0, 420);
    const len = clean.length + 8;
    if (chunk.length && chunkChars + len > 420) await flushChunk();
    chunk.push(clean);
    chunkChars += len;
  }
  await flushChunk();
  return out;
}

async function translateContextualAltGet(texts, { from, to, signal, diagnostic }) {
  if (cooling(diagnostic, 1, altCooldownUntil)) {
    diagnostic?.liveLimit?.(1, "cooldown");
    diagnostic?.add("gtCooldown");
    return translateWithMyMemory(texts, { from, to, signal, diagnostic });
  }
  const sl = toApiLang(from);
  const tl = toApiLang(to);
  // Keep GET URL length safe (~1200 raw chars -> <3.5KB encoded) by splitting into sub-batches if needed.
  const out = [];
  let chunk = [];
  let chunkChars = 0;
  const flushChunk = async () => {
    if (!chunk.length) return;
    if (chunk.length === 1) {
      const url = new URL(ALT_SINGLE_ENDPOINT);
      url.searchParams.set("client", "at");
      url.searchParams.set("dt", "t");
      url.searchParams.set("sl", sl);
      url.searchParams.set("tl", tl);
      url.searchParams.set("q", chunk[0]);
      const res = await fetchTranslateJson(url, { signal }, diagnostic);
      if (!res.ok) {
        if (res.status === 429) altCooldownUntil = Date.now() + ALT_COOLDOWN_MS;
        throw new Error(res.error || `Translate HTTP ${res.status || 0}`);
      }
      const joined = Array.isArray(res.json?.[0]) ? res.json[0].map((seg) => seg?.[0] || "").join("") : "";
      out.push(joined || chunk[0]);
    } else {
      const packed = buildContextualDocument(chunk);
      const url = new URL(ALT_SINGLE_ENDPOINT);
      url.searchParams.set("client", "at");
      url.searchParams.set("dt", "t");
      url.searchParams.set("sl", sl);
      url.searchParams.set("tl", tl);
      url.searchParams.set("q", packed);
      const res = await fetchTranslateJson(url, { signal }, diagnostic);
      if (!res.ok) {
        if (res.status === 429) altCooldownUntil = Date.now() + ALT_COOLDOWN_MS;
        throw new Error(res.error || `Translate HTTP ${res.status || 0}`);
      }
      const joined = Array.isArray(res.json?.[0]) ? res.json[0].map((seg) => seg?.[0] || "").join("") : "";
      const extracted = extractMarkedSegments(joined, chunk.length);
      if (!extracted) diagnostic?.add("gtMarkerMiss");
      if (extracted) {
        out.push(...extracted);
      } else {
        for (const text of chunk) {
          const singleUrl = new URL(ALT_SINGLE_ENDPOINT);
          singleUrl.searchParams.set("client", "at");
          singleUrl.searchParams.set("dt", "t");
          singleUrl.searchParams.set("sl", sl);
          singleUrl.searchParams.set("tl", tl);
          singleUrl.searchParams.set("q", text);
          const singleRes = await fetchTranslateJson(singleUrl, { signal }, diagnostic);
          if (!singleRes.ok) {
            if (singleRes.status === 429) altCooldownUntil = Date.now() + ALT_COOLDOWN_MS;
            throw new Error(singleRes.error || `Translate HTTP ${singleRes.status || 0}`);
          }
          const singleJoined = Array.isArray(singleRes.json?.[0])
            ? singleRes.json[0].map((seg) => seg?.[0] || "").join("")
            : "";
          out.push(singleJoined || text);
        }
      }
    }
    chunk = [];
    chunkChars = 0;
  };
  try {
    for (const text of texts) {
      const len = String(text || "").length + 8;
      if (chunk.length && chunkChars + len > 1100) await flushChunk();
      chunk.push(text);
      chunkChars += len;
    }
    await flushChunk();
    return out;
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    // Tier 3 non-Google fallback when both Google endpoints are rate-limited or unreachable.
    return translateWithMyMemory(texts, { from, to, signal, diagnostic });
  }
}

async function translateContextualGoogle(texts, { from, to, signal, diagnostic }) {
  if (texts.length <= 1) return null;
  const packed = buildContextualDocument(texts);
  const sl = toApiLang(from);
  const tl = toApiLang(to);
  if (!cooling(diagnostic, 0, gtxCooldownUntil)) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) {
        diagnostic?.retry();
        diagnostic?.mark("backoff");
        await sleep(700, signal);
        diagnostic?.mark("local");
      }
      try {
        const body = new URLSearchParams({ client: "gtx", sl, tl, dt: "t", q: packed });
        const res = await fetchTranslateJson(SINGLE_ENDPOINT, {
          method: "POST",
          body,
          signal,
        }, diagnostic);
        if (!res.ok) {
          if (res.status === 429) {
            gtxCooldownUntil = Date.now() + GTX_COOLDOWN_MS;
            break;
          }
          if (res.status && res.status < 500) return null;
          continue;
        }
        const payload = res.json;
        const joined = Array.isArray(payload?.[0]) ? payload[0].map((seg) => seg?.[0] || "").join("") : "";
        const extracted = extractMarkedSegments(joined, texts.length);
        if (extracted) return extracted;
        diagnostic?.add("gtMarkerMiss");
        return null;
      } catch (error) {
        if (error?.name === "AbortError") throw error;
      }
    }
  }
  // If googleapis gtx is rate-limited (HTTP 429), immediately use translate.google.com client=at GET.
  if (cooling(diagnostic, 0, gtxCooldownUntil)) {
    diagnostic?.liveLimit?.(0, "cooldown");
    diagnostic?.add("gtCooldown");
    try {
      return await translateContextualAltGet(texts, { from, to, signal, diagnostic });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
    }
  }
  return null;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

async function translateSingleFallback(texts, { from, to, signal, diagnostic }) {
  const sl = toApiLang(from);
  const tl = toApiLang(to);
  const useAlt = cooling(diagnostic, 0, gtxCooldownUntil);
  if (useAlt && diagnostic?.liveLimit && cooling(diagnostic, 1, altCooldownUntil)) {
    return translateContextualAltGet(texts, { from, to, signal, diagnostic });
  }
  const out = [];
  for (const text of texts) {
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    const url = new URL(useAlt ? ALT_SINGLE_ENDPOINT : SINGLE_ENDPOINT);
    url.searchParams.set("client", useAlt ? "at" : "gtx");
    url.searchParams.set("dt", "t");
    url.searchParams.set("sl", sl);
    url.searchParams.set("tl", tl);
    url.searchParams.set("q", text);
    const res = await fetchTranslateJson(url, { signal }, diagnostic);
    if (!res.ok) {
      if (res.status === 429 && !useAlt) {
        gtxCooldownUntil = Date.now() + GTX_COOLDOWN_MS;
        return translateContextualAltGet(texts, { from, to, signal, diagnostic });
      }
      throw new Error(res.error || `Translate HTTP ${res.status || 0}`);
    }
    const data = res.json;
    const joined = Array.isArray(data?.[0]) ? data[0].map((seg) => seg?.[0] || "").join("") : "";
    out.push(joined || text);
  }
  return out;
}

async function translateBatch(texts, { from, to, signal, diagnostic }) {
  if (cooling(diagnostic, 0, gtxCooldownUntil)) {
    diagnostic?.liveLimit?.(0, "cooldown");
    diagnostic?.add("gtCooldown");
    return translateContextualAltGet(texts, { from, to, signal, diagnostic });
  }
  const url = new URL(ENDPOINT);
  url.searchParams.set("client", "gtx");
  url.searchParams.set("sl", toApiLang(from));
  url.searchParams.set("tl", toApiLang(to));
  for (const text of texts) url.searchParams.append("q", text);

  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      diagnostic?.retry();
      diagnostic?.mark("backoff");
      await sleep(600 * attempt * attempt, signal);
      diagnostic?.mark("local");
    }
    try {
      const res = await fetchTranslateJson(url, { signal }, diagnostic);
      if (res.ok) {
        const payload = res.json;
        if (!Array.isArray(payload)) throw new Error("Unexpected translate payload");
        return payload.map((item) => (Array.isArray(item) ? item[0] : String(item ?? "")));
      }
      lastError = new Error(res.error || `Translate HTTP ${res.status || 0}`);
      if (res.status === 429) {
        gtxCooldownUntil = Date.now() + GTX_COOLDOWN_MS;
        return translateContextualAltGet(texts, { from, to, signal, diagnostic });
      }
      if (res.status && res.status < 500) break;
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      lastError = error;
    }
  }
  // Fallback to single endpoint if batched translate_a/t hits rate-limit or transient error.
  try {
    return await translateSingleFallback(texts, { from, to, signal, diagnostic });
  } catch (fallbackError) {
    throw lastError || fallbackError;
  }
}

export async function translateTexts(entries, { from, to, signal, diagnostic }) {
  diagnostic?.input(entries);
  const results = [];
  let batch = [];
  let chars = 0;

  let latinCount = 0;
  let upperCount = 0;
  const upperFlags = entries.map((entry) => {
    const letters = (entry.text || "").match(LATIN_LETTER) || [];
    const upper = isMostlyUpperLatin(entry.text || "");
    if (letters.length >= 2) {
      latinCount += 1;
      if (upper) upperCount += 1;
    }
    return upper;
  });
  const mixedFlags = entries.map((entry) => isClearlyMixedCaseLatin(entry.text || ""));
  const pageAllCaps = latinCount >= 2 && upperCount / latinCount >= 0.6;

  const detectedSrc = detectDominantSourceLang(entries, from);

  const flush = async () => {
    if (!batch.length) return;
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    const prepared = batch.map(({ item, sourceAllCaps }) => {
      if (item.style === "sfx") {
        const sfxHit = lookupSfxTranslation(item.text, to);
        if (sfxHit) return sfxHit;
      }
      const flat = String(item.text || "").replace(/\s*\n+\s*/g, " ").trim();
      const base = sourceAllCaps ? toSentenceCaseInput(flat) : flat;
      return disambiguateMangaSource(base, { from: detectedSrc, to });
    });
    const toFetchIdx = [];
    const toFetchTexts = [];
    batch.forEach(({ item }, index) => {
      if (item.style === "sfx" && lookupSfxTranslation(item.text, to)) return;
      toFetchIdx.push(index);
      toFetchTexts.push(prepared[index]);
    });
    let fetched = [];
    if (toFetchTexts.length) {
      fetched =
        (await translateContextualGoogle(toFetchTexts, { from: detectedSrc, to, signal, diagnostic })) ||
        (await translateBatch(toFetchTexts, { from: detectedSrc, to, signal, diagnostic }));
    }
    diagnostic?.add("gtSfx", batch.length - toFetchTexts.length);
    const translated = prepared.slice();
    toFetchIdx.forEach((origIdx, fIdx) => {
      translated[origIdx] = fetched[fIdx] ?? "";
    });
    batch.forEach(({ item, sourceAllCaps, sourceMixedCase }, index) => {
      const normalized =
        item.style === "sfx" && lookupSfxTranslation(item.text, to)
          ? prepared[index].toUpperCase()
          : normalizeOutputCase(
              translated[index] ?? "",
              { ...item, text: prepared[index] },
              { sourceAllCaps, sourceMixedCase, pageAllCaps, to },
            );
      const isDisplay = item.style === "sfx" || item.style === "inverted" || item.style === "outlined" || item.isLarge;
      const isUpper = Boolean(sourceAllCaps || isDisplay || (!sourceMixedCase && pageAllCaps));
      const emphasisUpper = Boolean(sourceAllCaps && !pageAllCaps && !isDisplay);
      results.push({ ...item, translated: normalized, isUpper, emphasisUpper });
    });
    batch = [];
    chars = 0;
  };

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.text.length + chars > SINGLE_CONTEXT_LIMIT && batch.length) await flush();
    batch.push({ item: entry, sourceAllCaps: upperFlags[i], sourceMixedCase: mixedFlags[i] });
    chars += entry.text.length;
  }
  await flush();
  return results;
}

// Hybrid "Local OCR + LLM Translate": sends 1-page compact bubble text JSON to the background
// BYOK LLM client with optional previous-page context. Strict error policy (never silently
// falls back to Google Translate on rate limits, auth errors, or network failure).
export async function translateTextsWithByok(entries, {
  from, to, previousContext = [], signal, liveReader = false, batchDownload = false, batchTrace, onLiveRequests,
} = {}) {
  if (!Array.isArray(entries) || !entries.length) return [];
  if (signal?.aborted) throw new DOMException("aborted", "AbortError");

  let latinCount = 0;
  let upperCount = 0;
  const upperFlags = entries.map((entry) => {
    const letters = (entry.text || "").match(LATIN_LETTER) || [];
    const upper = isMostlyUpperLatin(entry.text || "");
    if (letters.length >= 2) {
      latinCount += 1;
      if (upper) upperCount += 1;
    }
    return upper;
  });
  const mixedFlags = entries.map((entry) => isClearlyMixedCaseLatin(entry.text || ""));
  const pageAllCaps = latinCount >= 2 && upperCount / latinCount >= 0.6;
  const detectedSrc = detectDominantSourceLang(entries, from);

  const prepared = entries.map((item, idx) => {
    const flat = String(item.text || "").replace(/\s*\n+\s*/g, " ").trim();
    return upperFlags[idx] ? toSentenceCaseInput(flat) : flat;
  });

  const response = await new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("aborted", "AbortError"));
      return;
    }
    const onAbort = () => reject(new DOMException("aborted", "AbortError"));
    signal?.addEventListener("abort", onAbort, { once: true });
    const sent = onLiveRequests && performance.now();
    chrome.runtime.sendMessage(
      {
        target: "background",
        type: MESSAGE.BYOK_TRANSLATE,
        payload: {
          ...(liveReader && { liveReader: true }),
          ...(batchDownload && { batchDownload: true }),
          ...(batchDownload && batchTrace && { batchTrace }),
          ...(onLiveRequests && { liveDiagnostics: true }),
          texts: prepared,
          sourceLang: detectedSrc,
          targetLang: toApiLang(to),
          previousContext,
        },
      },
      (res) => {
        signal?.removeEventListener("abort", onAbort);
        if (res?.liveRequests && onLiveRequests) {
          onLiveRequests(res.liveRequests, { ...res.liveMetrics, rpc: performance.now() - sent });
        }
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else if (!res?.ok) reject(new Error(res?.error || "LLM translation failed"));
        else resolve(res.result);
      },
    );
  });

  if (signal?.aborted) throw new DOMException("aborted", "AbortError");
  const translations = Array.isArray(response?.translations) ? response.translations : [];

  return entries.map((item, index) => {
    const sourceAllCaps = upperFlags[index];
    const sourceMixedCase = mixedFlags[index];
    const rawOut = translations[index] || prepared[index] || "";
    const normalized = normalizeOutputCase(
      rawOut,
      { ...item, text: prepared[index] },
      { sourceAllCaps, sourceMixedCase, pageAllCaps, to, skipCasualize: true },
    );
    const isDisplay = item.style === "sfx" || item.style === "inverted" || item.style === "outlined" || item.isLarge;
    const isUpper = Boolean(sourceAllCaps || isDisplay || (!sourceMixedCase && pageAllCaps));
    const emphasisUpper = Boolean(sourceAllCaps && !pageAllCaps && !isDisplay);
    return { ...item, translated: normalized, isUpper, emphasisUpper };
  });
}

export function isRtl(code) {
  return /^(ar|he|fa|ur)$/.test(toApiLang(code));
}
