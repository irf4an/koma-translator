import { PREFERENCE_KEY } from "./consts.js";
import { hostToMatchPattern, isKnownComicHost, normalizeHostKey } from "./sites.js";
import { readerRoute, seriesRoute } from "./yomichi-routes.js";

// Only a candidate for inspecting the mounted list. Callers still require
// registration, site access and Yomichi. Never turn a candidate into a fetch.
export function customListCandidate(raw) {
  if (!URL.canParse(raw)) return false;
  const page = new URL(raw);
  if (!/^https?:$/.test(page.protocol) || page.username || page.password || page.hash ||
      isKnownComicHost(page.hostname) || readerRoute(page)) return false;
  if (page.hostname === "w1.fireforcemanga.org" && page.pathname === "/" && !page.search) return true;
  const path = page.pathname.slice(1).replace(/\/$/, "");
  return /^[\p{L}\p{N}_.~%-]+(?:\/[\p{L}\p{N}_.~%-]+){0,4}$/u.test(path) &&
    !/%(?:2f|5c|00|3f|23)/i.test(path) &&
    !/(?:^|\/)(?:search|browse|latest|popular|genre|genres|tag|tags|category|categories|ranking|updates|library|profile|account|login|register|settings|bookmarks?|favorites?|history|admin|api|auth)(?:\/|$)/i.test(path) &&
    !/(?:^|[-_/])(?:bab|ch|chap|chapter|ep|eps|episode)[._-]?\d/i.test(path) &&
    [...page.searchParams.keys()].every(key => /^(?:page|lang|language|utm_\w+)$/.test(key));
}

export function isResumePage(url) {
  if (!URL.canParse(url)) return false;
  const page = new URL(url);
  if (!/^https?:$/.test(page.protocol) || page.username || page.password) return false;
  if (/^(www\.)?mangafire\.to$/.test(page.host)) return /^\/(title|manga)\/[\w.-]+\/?$/.test(page.pathname);
  if (/^(www\.)?webtoons\.com$/.test(page.host))
    return /\/list\/?$/.test(page.pathname) && page.searchParams.has("title_no");
  return !!seriesRoute(page);
}

// Registration and host access always take precedence over a saved choice.
// Legacy allowList entries are also written by the Sites launcher, not just by users.
export function resolveSiteFeatures(host, settings, hasAccess) {
  const available = hasAccess === true && isKnownComicHost(host, settings[PREFERENCE_KEY.CUSTOM_SITES]);
  const saved = settings[PREFERENCE_KEY.SITE_FEATURES]?.[normalizeHostKey(host)];
  return {
    available,
    translation: available && saved?.translation !== false,
    yomichi: available && saved?.yomichi === true,
  };
}

// Content scripts ask the service worker because chrome.permissions isn't exposed there.
export async function hasSiteAccess(host) {
  const pattern = hostToMatchPattern(host);
  if (!pattern) return false;
  return chrome.permissions.contains({ origins: [pattern] }).catch(() => false);
}
