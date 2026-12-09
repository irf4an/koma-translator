import { DEFAULT_VALUE, LANG_CODE, PREFERENCE_KEY } from "./consts.js";

export function inferDefaultTargetLang() {
  try {
    const lang = (chrome?.i18n?.getUILanguage?.() || navigator?.language || "").toLowerCase();
    if (lang.startsWith("id")) return LANG_CODE.ID_ID;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    if (/^Asia\/(Jakarta|Pontianak|Makassar|Jayapura)$/i.test(tz)) return LANG_CODE.ID_ID;
  } catch {}
  return DEFAULT_VALUE[PREFERENCE_KEY.TO_LANG];
}

export async function getSettings() {
  const stored = await chrome.storage.sync.get(Object.keys(DEFAULT_VALUE));
  return {
    ...DEFAULT_VALUE,
    [PREFERENCE_KEY.TO_LANG]: inferDefaultTargetLang(),
    ...stored,
  };
}

export async function setSettings(patch) {
  await chrome.storage.sync.set(patch);
}

export async function getAllowList() {
  const stored = await chrome.storage.sync.get([PREFERENCE_KEY.ALLOW_LIST]);
  return stored[PREFERENCE_KEY.ALLOW_LIST] ?? DEFAULT_VALUE[PREFERENCE_KEY.ALLOW_LIST];
}

export async function isAllowed(host) {
  const list = await getAllowList();
  return list.includes(host);
}

export async function toggleAllowed(host) {
  const list = await getAllowList();
  const next = list.includes(host)
    ? list.filter((item) => item !== host)
    : [...list, host];
  await chrome.storage.sync.set({ [PREFERENCE_KEY.ALLOW_LIST]: next });
  return next.includes(host);
}

export function hostOf(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.hostname;
  } catch {
    return null;
  }
}

export function originPatternOf(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.origin}/*`;
  } catch {
    return null;
  }
}
