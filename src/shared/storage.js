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

const LOCAL_ONLY_KEYS = new Set([PREFERENCE_KEY.BYOK_GLOSSARY]);

export async function getSettings() {
  const allKeys = Object.keys(DEFAULT_VALUE);
  const syncKeys = allKeys.filter((k) => !LOCAL_ONLY_KEYS.has(k));
  const localKeys = allKeys.filter((k) => LOCAL_ONLY_KEYS.has(k));
  const [syncStored, localStored] = await Promise.all([
    chrome.storage.sync.get(syncKeys),
    localKeys.length && chrome.storage?.local ? chrome.storage.local.get(localKeys) : Promise.resolve({}),
  ]);
  return {
    ...DEFAULT_VALUE,
    [PREFERENCE_KEY.TO_LANG]: inferDefaultTargetLang(),
    ...syncStored,
    ...localStored,
  };
}

export async function setSettings(patch) {
  const syncPatch = {};
  const localPatch = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (LOCAL_ONLY_KEYS.has(k)) localPatch[k] = v;
    else syncPatch[k] = v;
  }
  const tasks = [];
  if (Object.keys(syncPatch).length) tasks.push(chrome.storage.sync.set(syncPatch));
  if (Object.keys(localPatch).length && chrome.storage?.local) tasks.push(chrome.storage.local.set(localPatch));
  await Promise.all(tasks);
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
