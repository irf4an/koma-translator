import { PREFERENCE_KEY } from "./consts.js";
import { ensureAllowed, getSettings, hostOf, setSettings } from "./storage.js";

export const SITE_CATEGORIES = ["manga", "manhwa", "manhua", "raw"];
export const SITE_FILTERS = ["all", "pinned", "manga", "manhwa", "manhua", "raw"];
export const RAW_SOURCE_LANGS = new Set(["ja", "ko", "zh-CN", "zh-TW"]);
export const SITE_LANG_OPTIONS = [
  ["auto", "Auto"],
  ["en", "English"],
  ["ja", "Japanese"],
  ["ko", "Korean"],
  ["zh-CN", "Chinese"],
];

const ALLOWED_SITE_LANGS = new Set(["auto", "en", "ja", "ko", "zh-CN", "zh-TW"]);

const MONOGRAM_PALETTE = [
  "#1d4ed8",
  "#b91c1c",
  "#0f766e",
  "#6d28d9",
  "#c2410c",
  "#15803d",
  "#be185d",
  "#334155",
  "#4338ca",
  "#9a3412",
];

export const BUILTIN_SITES = [
  {
    id: "mangaplus",
    name: "MANGA Plus",
    url: "https://mangaplus.shueisha.co.jp/",
    host: "mangaplus.shueisha.co.jp",
    category: "manga",
    lang: "auto",
    builtin: true,
  },
  {
    id: "mangadex",
    name: "MangaDex",
    url: "https://mangadex.org/",
    host: "mangadex.org",
    category: "manga",
    lang: "auto",
    builtin: true,
  },
  {
    id: "mangafire",
    name: "MangaFire",
    url: "https://mangafire.to/",
    host: "mangafire.to",
    category: "manga",
    lang: "auto",
    builtin: true,
  },
  {
    id: "weebcentral",
    name: "WeebCentral",
    url: "https://weebcentral.com/",
    host: "weebcentral.com",
    category: "manga",
    lang: "auto",
    builtin: true,
  },
  {
    id: "batoto",
    name: "Batoto",
    url: "https://bato.to/",
    host: "bato.to",
    category: "manga",
    lang: "auto",
    builtin: true,
  },
  {
    id: "webtoon",
    name: "WEBTOON",
    url: "https://www.webtoons.com/",
    host: "www.webtoons.com",
    category: "manhwa",
    lang: "auto",
    builtin: true,
  },
  {
    id: "tapas",
    name: "Tapas",
    url: "https://tapas.io/",
    host: "tapas.io",
    category: "manhwa",
    lang: "auto",
    builtin: true,
  },
  {
    id: "asura",
    name: "Asura Scans",
    url: "https://asuracomic.net/",
    host: "asuracomic.net",
    category: "manhwa",
    lang: "auto",
    builtin: true,
  },
  {
    id: "naver-webtoon",
    name: "Naver Webtoon",
    url: "https://comic.naver.com/",
    host: "comic.naver.com",
    category: "manhwa",
    lang: "ko",
    builtin: true,
  },
  {
    id: "kakaopage",
    name: "KakaoPage",
    url: "https://page.kakao.com/",
    host: "page.kakao.com",
    category: "manhwa",
    lang: "ko",
    builtin: true,
  },
  {
    id: "kuaikan",
    name: "Kuaikan Manhua",
    url: "https://www.kuaikanmanhua.com/",
    host: "www.kuaikanmanhua.com",
    category: "manhua",
    lang: "zh-CN",
    builtin: true,
  },
  {
    id: "manhuaplus",
    name: "ManhuaPlus",
    url: "https://manhuaplus.com/",
    host: "manhuaplus.com",
    category: "manhua",
    lang: "auto",
    builtin: true,
  },
  {
    id: "colamanga",
    name: "Colamanga",
    url: "https://www.colamanga.com/",
    host: "www.colamanga.com",
    category: "manhua",
    lang: "zh-CN",
    builtin: true,
  },
  {
    id: "pixiv-comic",
    name: "Pixiv Comic",
    url: "https://comic.pixiv.net/",
    host: "comic.pixiv.net",
    category: "raw",
    lang: "ja",
    builtin: true,
  },
  {
    id: "rawkuma",
    name: "Rawkuma",
    url: "https://rawkuma.com/",
    host: "rawkuma.com",
    aliases: ["rawkuma.net"],
    category: "raw",
    lang: "ja",
    builtin: true,
  },
  {
    id: "comic-walker",
    name: "Comic Walker",
    url: "https://comic-walker.com/",
    host: "comic-walker.com",
    category: "raw",
    lang: "ja",
    builtin: true,
  },
];

export function normalizeSiteUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return { ok: false, error: "empty" };

  if (trimmed.startsWith("//")) {
    return { ok: false, error: "invalid_scheme" };
  }

  const hasHttpScheme = /^https?:\/\//i.test(trimmed);
  if (!hasHttpScheme && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return { ok: false, error: "invalid_scheme" };
  }

  const candidate = hasHttpScheme ? trimmed : `https://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: "invalid_url" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "invalid_scheme" };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: "invalid_url" };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    /\s/.test(host) ||
    /^\.+$/.test(host) ||
    (host !== "localhost" && !host.includes("."))
  ) {
    return { ok: false, error: "invalid_url" };
  }

  return { ok: true, url: parsed.href, host };
}

function slugify(value) {
  return (
    String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "site"
  );
}

export function buildCustomSite(input, existingCustomSites = []) {
  const name = String(input?.name || "").trim().slice(0, 80).trim();
  if (!name) return { ok: false, error: "missing_name" };

  const normalized = normalizeSiteUrl(input?.url);
  if (!normalized.ok) return { ok: false, error: normalized.error };

  const existing = Array.isArray(existingCustomSites) ? existingCustomSites : [];
  const isDuplicate = existing.some((item) => {
    if (!item || typeof item.url !== "string") return false;
    if (item.url === normalized.url) return true;
    const other = normalizeSiteUrl(item.url);
    return other.ok && other.url === normalized.url;
  });
  if (isDuplicate) return { ok: false, error: "duplicate_url" };

  const category = SITE_CATEGORIES.includes(input?.category) ? input.category : "manga";
  const lang = ALLOWED_SITE_LANGS.has(input?.lang) ? input.lang : "auto";

  const existingIds = new Set(existing.map((item) => item?.id).filter(Boolean));
  const slug = slugify(name || normalized.host);
  const suffix = Math.random().toString(36).slice(2, 8) || "1";
  let id = `custom-${slug}-${suffix}`;
  let counter = 1;
  while (existingIds.has(id)) {
    id = `custom-${slug}-${suffix}-${counter++}`;
  }

  return {
    ok: true,
    site: {
      id,
      name,
      url: normalized.url,
      host: normalized.host,
      category,
      lang,
      builtin: false,
    },
  };
}

export function mergeSites({ customSites = [], pinnedIds = [], hiddenIds = [] } = {}) {
  const safeCustom = Array.isArray(customSites) ? customSites : [];
  const safePinned = Array.isArray(pinnedIds) ? pinnedIds : [];
  const safeHidden = Array.isArray(hiddenIds) ? hiddenIds : [];

  const pinnedSet = new Set(safePinned.map((id) => String(id)));
  const hiddenSet = new Set(safeHidden.map((id) => String(id)));

  let hiddenCount = 0;
  const visibleBuiltins = [];
  for (const site of BUILTIN_SITES) {
    if (hiddenSet.has(site.id)) {
      hiddenCount += 1;
      continue;
    }
    visibleBuiltins.push({
      ...site,
      pinned: pinnedSet.has(site.id),
    });
  }

  const validCustom = [];
  for (const raw of safeCustom) {
    if (!raw || typeof raw !== "object") continue;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 80).trim() : "";
    if (!id || !name) continue;
    const normalized = normalizeSiteUrl(raw.url);
    if (!normalized.ok) continue;

    const category = SITE_CATEGORIES.includes(raw.category) ? raw.category : "manga";
    const lang = ALLOWED_SITE_LANGS.has(raw.lang) ? raw.lang : "auto";
    validCustom.push({
      id,
      name,
      url: normalized.url,
      host: normalized.host,
      category,
      lang,
      builtin: false,
      pinned: pinnedSet.has(id),
    });
  }

  return {
    sites: [...visibleBuiltins, ...validCustom],
    hiddenCount,
  };
}

export function filterAndSortSites(sites, { category = "all", query = "" } = {}) {
  const list = Array.isArray(sites) ? sites : [];
  const q = String(query || "").trim().toLowerCase();

  const filtered = list.filter((site) => {
    if (!site) return false;
    if (category === "pinned") {
      if (!site.pinned) return false;
    } else if (category && category !== "all") {
      if (site.category !== category) return false;
    }

    if (q) {
      const nameMatch = String(site.name || "").toLowerCase().includes(q);
      const hostMatch = siteHosts(site).some(host => String(host).toLowerCase().includes(q));
      if (!nameMatch && !hostMatch) return false;
    }
    return true;
  });

  return filtered.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
}

export function siteMonogram(site) {
  const name = String(site?.name || "").trim();
  const match = name.match(/[A-Za-z0-9]/);
  const letter = match ? match[0].toUpperCase() : "K";

  const seed = String(site?.id || site?.host || site?.name || "koma");
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const background = MONOGRAM_PALETTE[(hash >>> 0) % MONOGRAM_PALETTE.length];

  return {
    letter,
    background,
    foreground: "#ffffff",
  };
}

const COMIC_HOST_RE =
  /(?:^|[.-])(?:manga|manhwa|manhua|webtoon|webtoons|komik|comik|comic|comics|scanlation|scans|toons?|bato|asuracomic|reaperscans|flamescans|flamecomics|rawkuma|klz\d*|senmanga|mangakakalot|manganato|mangareader|manganelo|mangabuddy|mangago|mangahere|mangafox|mangapark|mangasee|manga4life|mangakatana|mangadex|mangafire|mangaplus|weebcentral|kiryuu|shinigami|westmanga|softkomik|bacakomik|mgkomik|komiku|komikcast|komikindo|tappytoon|lezhin|tapas|shonenjump|bookwalker|kuaikanmanhua|colamanga|manhuaplus|manhuaus|manhuascan|novelcool|bilibilicomics|dongmanmanhua|dmzj)(?:[.-]|$)/i;

export function normalizeHostKey(host) {
  return String(host || "").trim().toLowerCase().replace(/^www\./, "");
}

function hostMatchesKey(hostKey, registeredKey) {
  if (!hostKey || !registeredKey) return false;
  return hostKey === registeredKey || hostKey.endsWith(`.${registeredKey}`);
}

function siteHosts(site) {
  return [site.host || hostOf(site.url || ""), ...(site.aliases || [])].filter(Boolean);
}

export function matchingSiteHost(site, key) {
  let best = "";
  for (const host of siteHosts(site)) {
    const domain = normalizeHostKey(host);
    if (domain.length > best.length && hostMatchesKey(key, domain)) best = domain;
  }
  return best;
}

export function hostToMatchPattern(host) {
  const key = normalizeHostKey(host);
  if (!key || /\s/.test(key) || /[*\/]/.test(key)) return null;
  if (key === "localhost" || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(key)) {
    return `*://${key}/*`;
  }
  return `*://*.${key}/*`;
}

export function buildBuiltinMatchPatterns() {
  const patterns = new Set();
  for (const site of BUILTIN_SITES) {
    for (const host of siteHosts(site)) {
      const pattern = hostToMatchPattern(host);
      if (pattern) patterns.add(pattern);
    }
  }
  return [...patterns];
}

export function buildCustomSiteMatchPatterns(customSites = []) {
  const safeCustom = Array.isArray(customSites) ? customSites : [];
  const patterns = new Set();
  for (const item of safeCustom) {
    if (!item || typeof item !== "object") continue;
    const itemHost = item.host || hostOf(item.url || "");
    const key = normalizeHostKey(itemHost);
    if (!key) continue;
    if (isKnownComicHost(key, [])) continue;
    const pattern = hostToMatchPattern(key);
    if (pattern) patterns.add(pattern);
  }
  return [...patterns];
}

export function buildAllRegisteredMatchPatterns(customSites = []) {
  return [...new Set([...buildBuiltinMatchPatterns(), ...buildCustomSiteMatchPatterns(customSites)])];
}

export function isKnownComicHost(host, customSites = []) {
  const key = normalizeHostKey(host);
  if (!key) return false;
  if (BUILTIN_SITES.some(site => matchingSiteHost(site, key))) return true;
  const safeCustom = Array.isArray(customSites) ? customSites : [];
  for (const item of safeCustom) {
    if (!item || typeof item !== "object") continue;
    const itemHost = item.host || hostOf(item.url || "");
    if (hostMatchesKey(key, normalizeHostKey(itemHost))) return true;
  }
  return false;
}

export function isComicReaderHost(host, customSites = []) {
  const key = normalizeHostKey(host);
  if (!key) return false;
  if (isKnownComicHost(key, customSites)) return true;
  return COMIC_HOST_RE.test(key);
}

export function resolveNextFromLang(siteLang) {
  return RAW_SOURCE_LANGS.has(siteLang) ? siteLang : null;
}

// Direct reader links bypass prepareSiteOpen. Resolve the site's raw language
// before detection, without changing the user's preference on other tabs.
export function readerSourceLang(from, host) {
  if (from && from !== "auto") return from;
  const key = normalizeHostKey(host);
  const site = BUILTIN_SITES.find(site => matchingSiteHost(site, key));
  return resolveNextFromLang(site?.lang) || "auto";
}

export async function prepareSiteOpen(site, deps = {}) {
  const hasCustomDeps = deps && Object.keys(deps).length > 0;
  const ensureAllowedFn = deps.ensureAllowedFn ?? ensureAllowed;
  const getSettingsFn =
    "getSettingsFn" in deps
      ? deps.getSettingsFn
      : hasCustomDeps && "setSettingsFn" in deps
        ? null
        : getSettings;
  const setSettingsFn = deps.setSettingsFn ?? setSettings;

  const host = site?.host || hostOf(site?.url || "");
  if (host) {
    await ensureAllowedFn(host);
  }

  const nextFrom = resolveNextFromLang(site?.lang);
  if (nextFrom && setSettingsFn) {
    if (typeof getSettingsFn === "function") {
      const settings = await getSettingsFn();
      const current = settings?.[PREFERENCE_KEY.FROM_LANG];
      if (current !== nextFrom) {
        await setSettingsFn({ [PREFERENCE_KEY.FROM_LANG]: nextFrom });
      }
    } else {
      await setSettingsFn({ [PREFERENCE_KEY.FROM_LANG]: nextFrom });
    }
  }

  return {
    url: site?.url || "",
    host: host || null,
    fromLang: nextFrom,
  };
}
