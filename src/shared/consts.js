export const LANG_CODE = {
  AUTO: "auto",
  AR_SA: "ar",
  ZH_CN: "zh-CN",
  ZH_TW: "zh-TW",
  EN_US: "en",
  FR_FR: "fr",
  DE_DE: "de",
  ID_ID: "id",
  IT_IT: "it",
  JA_JP: "ja",
  KO_KR: "ko",
  MS_MY: "ms",
  PL_PL: "pl",
  PT_BR: "pt",
  RU_RU: "ru",
  ES_ES: "es",
  TH_TH: "th",
  TR_TR: "tr",
  VI_VN: "vi",
  HI_IN: "hi",
  BN_BD: "bn",
  NL_NL: "nl",
  SV_SE: "sv",
  UK_UA: "uk",
  HE_IL: "he",
  FA_IR: "fa",
  UR_PK: "ur",
  FIL_PH: "tl",
};

export const TARGET_LANGS = [
  ["en", "English"],
  ["id", "Bahasa Indonesia"],
  ["ja", "日本語"],
  ["ko", "한국어"],
  ["zh-CN", "中文（简体）"],
  ["zh-TW", "中文（繁體）"],
  ["ar", "العربية"],
  ["fr", "Français"],
  ["de", "Deutsch"],
  ["es", "Español"],
  ["pt", "Português"],
  ["ru", "Русский"],
  ["it", "Italiano"],
  ["th", "ไทย"],
  ["vi", "Tiếng Việt"],
  ["ms", "Bahasa Melayu"],
  ["tr", "Türkçe"],
  ["pl", "Polski"],
  ["hi", "हिन्दी"],
  ["nl", "Nederlands"],
];

export const SOURCE_LANGS = [
  ["auto", "Auto detect"],
  ["ja", "日本語 (Japanese)"],
  ["ko", "한국어 (Korean)"],
  ["zh-CN", "中文（简体）"],
  ["zh-TW", "中文（繁體）"],
  ["en", "English"],
];

// Tesseract traineddata models bundled under vendor/tessdata.
export const OCR_LANG_BY_SOURCE = {
  auto: "jpn+eng",
  ja: "jpn",
  ko: "kor",
  "zh-CN": "chi_sim",
  "zh-TW": "chi_tra",
  en: "eng",
};

export const PREFERENCE_KEY = {
  FROM_LANG: "fromLang",
  TO_LANG: "toLang",
  FONT_SIZE: "fontSize",
  FONT_FAMILY: "fontFamily",
  ALLOW_LIST: "allowList",
  SHOULD_SHOW_TOOLTIPS: "shouldShowTooltips",
  SHOW_DOWNLOAD_BUTTON: "showDownloadButton",
  SHOW_RETRANSLATE_BUTTON: "showRetranslateButton",
  BUBBLES_ONLY: "bubblesOnly",
  AI_INPAINTING: "aiInpainting",
  SYSTEM_LANGUAGE: "systemLanguage",
  UI_THEME: "uiTheme",
  ENGINE_MODE: "engineMode",
  BYOK_PROVIDER: "byokProvider",
  BYOK_API_KEY: "byokApiKey",
  BYOK_MODEL: "byokModel",
  BYOK_BASE_URL: "byokBaseUrl",
  BYOK_TONE: "byokTone",
  BYOK_GLOSSARY: "byokGlossary",
  CUSTOM_SITES: "customSites",
  SITE_FEATURES: "siteFeatures",
  PINNED_SITES: "pinnedSites",
  HIDDEN_SITES: "hiddenSites",
  SHOW_SITES_SIDEBAR: "showSitesSidebar",
};

export const ENGINE_MODES = [
  ["local", "Google Translate"],
  ["byok", "LLM Translate"],
];

export const BATCH_GEMINI_RPM = 15;

// [code, label, defaultModel, apiKeyUrl, defaultBaseUrl, requiresKey]
export const BYOK_PROVIDERS = [
  ["groq", "Groq (Free Tier)", "openai/gpt-oss-20b", "https://console.groq.com/keys", "https://api.groq.com/openai/v1", true],
  ["gemini", "Gemini (Google AI)", "gemini-3.5-flash-lite", "https://aistudio.google.com/app/apikey", "", true],
  ["openrouter", "OpenRouter", "google/gemini-3.5-flash-lite", "https://openrouter.ai/keys", "https://openrouter.ai/api/v1", true],
  ["ollama", "Ollama (Local)", "qwen2.5:7b", "https://ollama.com/download", "http://localhost:11434/v1", false],
  ["openai", "OpenAI", "gpt-4o-mini", "https://platform.openai.com/api-keys", "https://api.openai.com/v1", true],
  ["custom", "Custom (OpenAI API)", "gpt-4o-mini", "https://platform.openai.com/docs/api-reference", "https://api.openai.com/v1", false],
];

export const GROQ_MODELS = [
  ["openai/gpt-oss-20b", "GPT-OSS 20B (Fast)"],
  ["openai/gpt-oss-120b", "GPT-OSS 120B (Smart)"],
];

export const TRANSLATION_TONES = [
  ["casual", "Casual (aku/kamu)"],
  ["slang", "Slang (gue/elo)"],
  ["neutral", "Neutral / Semi-formal"],
];

export const DEFAULT_VALUE = {
  [PREFERENCE_KEY.FROM_LANG]: LANG_CODE.AUTO,
  [PREFERENCE_KEY.TO_LANG]: LANG_CODE.EN_US,
  [PREFERENCE_KEY.FONT_SIZE]: "auto",
  [PREFERENCE_KEY.FONT_FAMILY]: "wild-words",
  [PREFERENCE_KEY.ALLOW_LIST]: [],
  [PREFERENCE_KEY.SHOULD_SHOW_TOOLTIPS]: true,
  [PREFERENCE_KEY.SHOW_DOWNLOAD_BUTTON]: true,
  [PREFERENCE_KEY.SHOW_RETRANSLATE_BUTTON]: true,
  [PREFERENCE_KEY.BUBBLES_ONLY]: false,
  [PREFERENCE_KEY.AI_INPAINTING]: true,
  [PREFERENCE_KEY.SYSTEM_LANGUAGE]: "auto",
  [PREFERENCE_KEY.UI_THEME]: "koma-pop",
  [PREFERENCE_KEY.ENGINE_MODE]: "local",
  [PREFERENCE_KEY.BYOK_PROVIDER]: "groq",
  [PREFERENCE_KEY.BYOK_API_KEY]: "",
  [PREFERENCE_KEY.BYOK_MODEL]: "openai/gpt-oss-20b",
  [PREFERENCE_KEY.BYOK_BASE_URL]: "",
  [PREFERENCE_KEY.BYOK_TONE]: "casual",
  [PREFERENCE_KEY.BYOK_GLOSSARY]: "",
  [PREFERENCE_KEY.CUSTOM_SITES]: [],
  [PREFERENCE_KEY.SITE_FEATURES]: {},
  [PREFERENCE_KEY.PINNED_SITES]: [],
  [PREFERENCE_KEY.HIDDEN_SITES]: [],
  [PREFERENCE_KEY.SHOW_SITES_SIDEBAR]: true,
};

export const FONT_FAMILIES = [
  ["bangers", "Bangers"],
  ["wild-words", "CC Wild Words"],
  ["comic-neue", "Comic Neue"],
  ["komika-axis", "Komika Axis"],
  ["noto-sans", "Noto Sans"],
];

export const SYSTEM_LANGS = [
  ["auto", "Auto"],
  ["en", "English"],
  ["id", "Bahasa Indonesia"],
];

// Mirrors the upstream processing limits observed in the shipped bundle.
export const MIN_LENGTH_OF_IMAGE = 275;
export const MIN_LENGTH_OF_IMAGE_MOBILE = 120;
export const MIN_OCR_CONFIDENCE = 35;
export const MAX_IMAGE_WIDTH = 1920;
export const MAX_IMAGE_HEIGHT = 3840;
export const MAX_STRIP_WIDTH = 1280;
export const MAX_STRIP_HEIGHT = 12800;
export const MAX_STRIP_PIXELS = 10_240_000;

// Compute OCR/canvas dimensions while keeping tall Manhwa/Webtoon strips readable instead of
// crushing an 800x10000 strip down to 307x3840 under the standard manga height cap.
export function computeScaledDimensions(
  width,
  height,
  { maxWidth = MAX_IMAGE_WIDTH, maxHeight = MAX_IMAGE_HEIGHT } = {},
) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w <= 0 || h <= 0) return { width: 0, height: 0, scale: 1, isLongStrip: false };

  const isLongStrip = h > w * 2 && h > 1200 && maxHeight === MAX_IMAGE_HEIGHT;
  let scale;
  if (isLongStrip) {
    const effMaxW = Math.min(maxWidth, MAX_STRIP_WIDTH);
    const effMaxH = Math.max(maxHeight, MAX_STRIP_HEIGHT);
    const areaScale = Math.sqrt(MAX_STRIP_PIXELS / (w * h));
    scale = Math.min(effMaxW / w, effMaxH / h, areaScale, 1);
  } else {
    scale = Math.min(maxWidth / w, maxHeight / h, 1);
  }
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    scale,
    isLongStrip,
  };
}
export const TRANSLATION_TIMEOUT_MS = 60000;
export const MAX_BATCH_CHARS = 900;
export const MAX_CONTEXT_CHARS = 3200;
export const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 7;
export const YOMICHI_SAVE_FAILURE = "yomichiSaveFailure";
export const YOMICHI_HISTORY_CHANGED = "koma.yomichi.historyChanged";

export const MESSAGE = {
  SET_SITE_FEATURE: "set_site_feature",
  CHECK_SITE_ACCESS: "check_site_access",
  YOMICHI_ARRIVAL: "yomichi_arrival",
  YOMICHI_FOLLOW: "yomichi_follow",
  YOMICHI_RECORD_READING: "yomichi_record_reading",
  YOMICHI_POSITION: "yomichi_position",
  YOMICHI_CONFIRM_READING: "yomichi_confirm_reading",
  YOMICHI_SCAN_LIST: "yomichi_scan_list",
  YOMICHI_TEACH: "yomichi_teach",
  YOMICHI_DISCOVERY: "yomichi_discovery",
  SITE_ACCESS_CHANGED: "site_access_changed",
  TOGGLE_SITES_DRAWER: "toggle_sites_drawer",
  GET_STATE: "get_state",
  TRANSLATE_FETCH: "translate_fetch",
  FETCH_IMAGE: "fetch_image",
  CANCEL_ALL: "cancel_all",
  OFFSCREEN_OCR: "offscreen_ocr",
  OFFSCREEN_INPAINT_REFINE: "offscreen_inpaint_refine",
  OFFSCREEN_PARSE_CHAPTER_HTML: "offscreen_parse_chapter_html",
  OFFSCREEN_PROCESS_PAGE: "offscreen_process_page",
  OFFSCREEN_PREPARE_PAGE: "offscreen_prepare_page",
  OFFSCREEN_DROP_PAGE: "offscreen_drop_page",
  BYOK_TRANSLATE: "byok_translate",
  BYOK_TEST: "byok_test",
  CHAPTER_DB_SAVE_START: "chapter_db_save_start",
  CHAPTER_DB_SAVE_PAGE: "chapter_db_save_page",
  CHAPTER_DB_FINALIZE: "chapter_db_finalize",
  CHAPTER_DB_GET_STATUS: "chapter_db_get_status",
  CHAPTER_DB_GET_PAGE: "chapter_db_get_page",
  CHAPTER_DB_DELETE: "chapter_db_delete",
  CHAPTER_DB_STATS: "chapter_db_stats",
  CHAPTER_DB_CHECK_SAVED: "chapter_db_check_saved",
  OPEN_READER: "open_reader",
  FETCH_MANGA_COVER: "fetch_manga_cover",
  BATCH_START: "batch_start",
  BATCH_CANCEL: "batch_cancel",
  BATCH_GET_STATE: "batch_get_state",
  BATCH_STATE_UPDATE: "batch_state_update",
  BATCH_RUN_CHAPTER: "batch_run_chapter",
  BATCH_CHAPTER_PROGRESS: "batch_chapter_progress",
  GET_MISSING_PERMISSIONS: "get_missing_permissions",
  CLEAR_MISSING_PERMISSION: "clear_missing_permission",
};

export const BATCH_ERROR_CODE = {
  TAB_CLOSED: "worker_tab_closed",
  IMAGE_FORBIDDEN: "image_forbidden",
};

export const STATUS = {
  IDLE: "idle",
  LOADING: "loading",
  DONE: "done",
  FAILED: "failed",
};
