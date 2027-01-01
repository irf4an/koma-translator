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

export const LOCAL_ONLY_KEYS = new Set([
  PREFERENCE_KEY.BYOK_GLOSSARY,
  PREFERENCE_KEY.CUSTOM_SITES,
  PREFERENCE_KEY.SITE_FEATURES,
]);

export async function getSettings(allKeys = Object.keys(DEFAULT_VALUE)) {
  const syncKeys = allKeys.filter((k) => !LOCAL_ONLY_KEYS.has(k));
  const localKeys = allKeys.filter((k) => LOCAL_ONLY_KEYS.has(k));
  const [syncStored, localStored] = await Promise.all([
    chrome.storage.sync.get(syncKeys),
    localKeys.length && chrome.storage?.local ? chrome.storage.local.get(localKeys) : Promise.resolve({}),
  ]);
  return {
    ...DEFAULT_VALUE,
    [PREFERENCE_KEY.TO_LANG]: syncStored[PREFERENCE_KEY.TO_LANG] ?? inferDefaultTargetLang(),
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

let allowListQueue = Promise.resolve();

function normalizeHost(host) {
  return String(host || "").trim().toLowerCase();
}

function enqueueAllowListWrite(task) {
  const next = allowListQueue.then(task, task);
  allowListQueue = next.catch(() => {});
  return next;
}

export async function getAllowList() {
  const stored = await chrome.storage.sync.get([PREFERENCE_KEY.ALLOW_LIST]);
  const list = stored[PREFERENCE_KEY.ALLOW_LIST] ?? DEFAULT_VALUE[PREFERENCE_KEY.ALLOW_LIST];
  return Array.isArray(list) ? list : [];
}

export async function isAllowed(host) {
  const normalized = normalizeHost(host);
  if (!normalized) return false;
  const list = await getAllowList();
  return list.some((item) => normalizeHost(item) === normalized);
}

export async function ensureAllowed(host) {
  const normalized = normalizeHost(host);
  if (!normalized) return false;
  return enqueueAllowListWrite(async () => {
    const list = await getAllowList();
    if (list.some((item) => normalizeHost(item) === normalized)) return true;
    await chrome.storage.sync.set({ [PREFERENCE_KEY.ALLOW_LIST]: [...list, normalized] });
    return true;
  });
}

export async function toggleAllowed(host) {
  const normalized = normalizeHost(host);
  if (!normalized) return false;
  return enqueueAllowListWrite(async () => {
    const list = await getAllowList();
    const exists = list.some((item) => normalizeHost(item) === normalized);
    const next = exists
      ? list.filter((item) => normalizeHost(item) !== normalized)
      : [...list, normalized];
    await chrome.storage.sync.set({ [PREFERENCE_KEY.ALLOW_LIST]: next });
    return !exists;
  });
}

export function hostOf(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.hostname ? parsed.hostname.toLowerCase() : null;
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
