import { imageFailure, measureImageStep } from "../shared/google-network-profile.js";
import { retryAfterMs } from "../shared/live-retry-after.js";
import { classifyGoogleException } from "../shared/google-error-profile.js";
// Service worker: owns the offscreen OCR document, BYOK LLM text translation, context menu, per-site toggles, and offline chapter DB bridge.
import { MESSAGE, PREFERENCE_KEY } from "../shared/consts.js";
import { hostOf, getSettings } from "../shared/storage.js";
import { hasSiteAccess, resolveSiteFeatures } from "../shared/site-features.js";
import { setSiteFeature } from "./site-features.js";
import { clearArrival, handleArrival } from "./yomichi-arrival.js";
import { followChapter, recordReading } from "./yomichi.js";
import { handlePosition } from "./yomichi-position.js";
import { requestResumeScan } from "./yomichi-resume.js";
import "./yomichi-monitor.js";
import { connectDiscovery, dropDiscoveryHints } from "./yomichi-discovery.js";
import { setUiLang, t } from "../shared/i18n.js";
import {
  buildAllRegisteredMatchPatterns,
  buildCustomSiteMatchPatterns,
  hostToMatchPattern,
  isKnownComicHost,
} from "../shared/sites.js";
import {
  base64ToBlob,
  blobToBase64,
  buildChapterStorageId,
  deleteChapter,
  finalizeChapter,
  getChapter,
  getChapterPage,
  getSavedPageIndices,
  getStorageStats,
  listChapters,
  normalizeChapterId,
  normalizeChapterMode,
  saveChapterPage,
  saveChapterStart,
  saveSeriesMeta,
} from "../shared/chapter-db.js";
import { runByokTextTranslate, testByokConnection } from "./byok.js";
import { createBatchManager } from "./batch-downloader.js";
import { createHeadlessChapterRunner } from "./headless-downloader.js";
import { fetchBestSeriesMetadata, fetchOfficialMangaCoverBlob } from "../shared/cover-fetcher.js";

const OFFSCREEN_PATH = "src/offscreen/offscreen.html";
const SIDEPANEL_PATH = "src/sidepanel/sidepanel.html";
const READER_PATH = "src/reader/reader.html";
const MENU_ID = "mt-toggle-site";
const SITES_MENU_ID = "mt-open-sites-sidebar";
const CUSTOM_SITES_SCRIPT_ID = "mt-custom-sites-content";
const ACTIVE_ICON = {
  16: "img/icon16.png",
  32: "img/icon32.png",
  48: "img/icon48.png",
  128: "img/icon128.png",
};
const INACTIVE_ICON = {
  16: "img/icon16-gray.png",
  32: "img/icon32-gray.png",
  48: "img/icon48-gray.png",
  128: "img/icon128-gray.png",
};

let customSitesScriptQueue = Promise.resolve();
const missingPermissionOrigins = new Set();

function isExtensionOwnUrl(url) {
  return Boolean(url && chrome?.runtime?.id && url.startsWith(`chrome-extension://${chrome.runtime.id}/`));
}

async function syncActionStateForTab(tab, customSitesOverride) {
  if (tab?.id == null || typeof chrome.action?.setIcon !== "function") return;
  const url = tab.url || "";
  const customSites = Array.isArray(customSitesOverride)
    ? customSitesOverride
    : (await getSettings())[PREFERENCE_KEY.CUSTOM_SITES];
  const host = hostOf(url);
  const active = isExtensionOwnUrl(url) || Boolean(host && isKnownComicHost(host, customSites));
  await chrome.action.setIcon({ tabId: tab.id, path: active ? ACTIVE_ICON : INACTIVE_ICON }).catch(() => {});
  if (typeof chrome.action?.setTitle === "function") {
    await chrome.action
      .setTitle({
        tabId: tab.id,
        title: active ? "Koma Translator" : "Koma Translator (inactive on this site)",
      })
      .catch(() => {});
  }
}

async function syncAllTabsActionState(customSitesOverride) {
  if (typeof chrome.tabs?.query !== "function") return;
  const customSites = Array.isArray(customSitesOverride)
    ? customSitesOverride
    : (await getSettings())[PREFERENCE_KEY.CUSTOM_SITES];
  const tabs = await chrome.tabs.query({}).catch(() => []);
  await Promise.all(tabs.map((tab) => syncActionStateForTab(tab, customSites)));
}

async function recordMissingPermissionIfNeeded(url) {
  const host = hostOf(url);
  if (!host || typeof chrome.permissions?.contains !== "function") return null;
  const pattern = hostToMatchPattern(host);
  if (!pattern) return null;
  const allowed = await chrome.permissions.contains({ origins: [pattern] }).catch(() => true);
  if (!allowed) {
    missingPermissionOrigins.add(pattern);
    return pattern;
  }
  return null;
}

function syncContextMenus(customSitesOverride) {
  return new Promise((resolve) => {
    const run = async () => {
      if (typeof chrome.contextMenus?.removeAll !== "function") {
        resolve();
        return;
      }
      const customSites = Array.isArray(customSitesOverride)
        ? customSitesOverride
        : (await getSettings())[PREFERENCE_KEY.CUSTOM_SITES];
      const documentUrlPatterns = buildAllRegisteredMatchPatterns(customSites);
      chrome.contextMenus.removeAll(() => {
        if (documentUrlPatterns.length) {
          chrome.contextMenus.create(
            {
              id: MENU_ID,
              title: "Toggle manga translation",
              contexts: ["all"],
              documentUrlPatterns,
            },
            () => void chrome.runtime.lastError,
          );
        }
        chrome.contextMenus.create(
          { id: SITES_MENU_ID, title: "Open Comic Sites Sidebar", contexts: ["action"] },
          () => {
            void chrome.runtime.lastError;
            resolve();
          },
        );
      });
    };
    void run();
  });
}

async function revokeRemovedCustomSitePermissions(prevCustomSites, nextCustomSites) {
  if (typeof chrome.permissions?.remove !== "function") return;
  const prevPatterns = new Set(buildCustomSiteMatchPatterns(prevCustomSites));
  const nextPatterns = new Set(buildCustomSiteMatchPatterns(nextCustomSites));
  const removed = [...prevPatterns].filter((p) => !nextPatterns.has(p));
  if (!removed.length) return;
  for (const p of removed) missingPermissionOrigins.delete(p);
  await chrome.permissions.remove({ origins: removed }).catch(() => {});
}

function syncCustomSiteContentScripts(customSitesOverride) {
  const task = async () => {
    const customSites = Array.isArray(customSitesOverride)
      ? customSitesOverride
      : (await getSettings())[PREFERENCE_KEY.CUSTOM_SITES];
    await syncContextMenus(customSites);
    if (typeof chrome.scripting?.registerContentScripts === "function") {
      const matches = buildCustomSiteMatchPatterns(customSites);
      const existing = await chrome.scripting
        .getRegisteredContentScripts({ ids: [CUSTOM_SITES_SCRIPT_ID] })
        .catch(() => []);
      const isRegistered = Array.isArray(existing) && existing.length > 0;
      if (!matches.length) {
        if (isRegistered) {
          await chrome.scripting.unregisterContentScripts({ ids: [CUSTOM_SITES_SCRIPT_ID] }).catch(() => {});
        }
      } else {
        const scriptSpec = {
          id: CUSTOM_SITES_SCRIPT_ID,
          matches,
          js: ["dist/content.bundle.js"],
          runAt: "document_idle",
          allFrames: false,
          persistAcrossSessions: true,
        };
        if (isRegistered) {
          await chrome.scripting.updateContentScripts([scriptSpec]).catch(async () => {
            await chrome.scripting.unregisterContentScripts({ ids: [CUSTOM_SITES_SCRIPT_ID] }).catch(() => {});
            await chrome.scripting.registerContentScripts([scriptSpec]).catch(() => {});
          });
        } else {
          await chrome.scripting.registerContentScripts([scriptSpec]).catch(() => {});
        }
      }
    }
    await syncAllTabsActionState(customSites);
  };
  customSitesScriptQueue = customSitesScriptQueue.then(task, task);
  return customSitesScriptQueue;
}

// Dynamic registration covers future navigations. On a new grant, also reach
// already-open documents. On revocation Chrome may no longer expose a tab URL.
async function refreshSiteAccess(grantedOrigins) {
  const { customSites } = await getSettings([PREFERENCE_KEY.CUSTOM_SITES]);
  const tabs = await chrome.tabs.query(grantedOrigins ? { url: grantedOrigins } : {}).catch(() => []);
  for (const tab of tabs) {
    if (tab.id == null) continue;
    const host = hostOf(tab.url);
    if (grantedOrigins && !isKnownComicHost(host, customSites)) continue;
    if (tab.active && tab.url) void updateMenu(tab);
    const reply = await chrome.tabs.sendMessage(tab.id, {
      target: "content", type: MESSAGE.SITE_ACCESS_CHANGED,
    }).catch(() => null);
    if (reply?.ok || !grantedOrigins || tab.status !== "complete" || !(await hasSiteAccess(host))) continue;
    await chrome.scripting.executeScript({
      target: { tabId: tab.id }, files: ["dist/content.bundle.js"],
    }).catch(() => {});
  }
}

chrome.permissions?.onAdded?.addListener(({ origins = [] }) => {
  for (const origin of origins) missingPermissionOrigins.delete(origin);
  if (origins.length) void refreshSiteAccess(origins);
});
chrome.permissions?.onRemoved?.addListener(({ origins = [] }) => {
  if (origins.length) {
    void refreshSiteAccess();
    const hosts = origins.map(pattern => pattern === "<all_urls>" ? "*" :
      pattern.split("/")[2]?.replace(/^\*\.|^www\./, "")).filter(Boolean);
    void dropDiscoveryHints(hosts).catch(() => {});
  }
});

let creatingOffscreen = null;

async function fetchHtmlForHeadless(url, { referer = "", htmx = false, signal } = {}) {
  const headers = htmx
    ? { "HX-Request": "true", Accept: "text/html,application/xhtml+xml,*/*" }
    : { Accept: "text/html,application/xhtml+xml,*/*" };
  let res;
  try {
    res = await fetch(url, { credentials: "include", cache: "no-store", headers, signal });
  } catch (err) {
    const missing = await recordMissingPermissionIfNeeded(url);
    if (missing) throw new Error(`Permission required for ${missing}`);
    throw err;
  }
  if (!res.ok && referer && chrome.declarativeNetRequest) {
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {}
    if (host) {
      const ruleId = nextRuleId++;
      if (nextRuleId > 9999) nextRuleId = 1000;
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [
          {
            id: ruleId,
            priority: 1,
            action: {
              type: "modifyHeaders",
              requestHeaders: [{ header: "Referer", operation: "set", value: referer }],
            },
            condition: {
              requestDomains: [host],
              initiatorDomains: [chrome.runtime.id],
              resourceTypes: ["xmlhttprequest", "other"],
            },
          },
        ],
      });
      try {
        res = await fetch(url, { credentials: "include", cache: "no-store", headers, signal });
      } finally {
        await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
      }
    }
  }
  if (!res.ok) return "";
  return res.text();
}

async function fetchJsonForHeadless(url, signal) {
  const res = await fetch(url, {
    credentials: "omit",
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal,
  });
  if (!res.ok) return null;
  return res.json();
}

const headlessRunner = createHeadlessChapterRunner({
  fetchHtml: fetchHtmlForHeadless,
  fetchJson: fetchJsonForHeadless,
  fetchImageAsDataUrl: (imageUrl, referer, signal) => fetchImageAsDataUrl(imageUrl, referer, undefined, signal),
  parseChapterHtml: async (html, pageUrl) => {
    await ensureOffscreen();
    return chrome.runtime.sendMessage({
      target: "offscreen",
      type: MESSAGE.OFFSCREEN_PARSE_CHAPTER_HTML,
      payload: { html, pageUrl },
    });
  },
  // Speculation is only useful in the document processing the current page.
  // Never reopen a closed document just to prepare or discard a slot.
  prepareOffscreenPage: payload => chrome.runtime.sendMessage({
    target: "offscreen", type: MESSAGE.OFFSCREEN_PREPARE_PAGE, payload,
  }),
  dropOffscreenPage: ticket => chrome.runtime.sendMessage({
    target: "offscreen", type: MESSAGE.OFFSCREEN_DROP_PAGE, payload: { ticket },
  }),
  processOffscreenPage: async (payload, signal) => {
    await ensureOffscreen();
    signal?.throwIfAborted();
    return chrome.runtime.sendMessage({
      target: "offscreen",
      type: MESSAGE.OFFSCREEN_PROCESS_PAGE,
      payload,
    });
  },
  getSettings,
  getSavedPageIndices,
  saveChapterStart,
  saveChapterPage,
  finalizeChapter,
  deleteChapter,
  saveSeriesMeta,
  fetchOfficialMangaCoverBlob,
});

const batchManager = createBatchManager({
  getChapter,
  deleteChapter,
  getStorageStats,
  runHeadlessChapter: headlessRunner.runChapter,
});

if (chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    clearArrival(tabId);
    chrome.storage.session?.remove("yomichi.open." + tabId).catch(() => {});
    batchManager.handleTabRemoved(tabId);
  });
}

async function hasOffscreen() {
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)],
    });
    return contexts.length > 0;
  }
  return false;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (creatingOffscreen) return creatingOffscreen;
  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: ["WORKERS", "DOM_PARSER", "BLOBS"],
      justification: "Run local OCR (Tesseract WASM) on manga images without blocking the page.",
    })
    .catch((error) => {
      if (!String(error?.message || "").includes("single offscreen")) throw error;
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  return creatingOffscreen;
}

async function updateMenu(tab) {
  const settings = await getSettings();
  const customSites = settings[PREFERENCE_KEY.CUSTOM_SITES];
  await syncActionStateForTab(tab, customSites);
  const host = hostOf(tab?.url || "");
  if (!host || !isKnownComicHost(host, customSites)) return;
  const features = resolveSiteFeatures(host, settings, await hasSiteAccess(host));
  setUiLang(settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  chrome.contextMenus
    .update(MENU_ID, {
      enabled: features.available,
      title: t(features.translation ? "disableTranslationOn" : "enableTranslationOn").replace("{host}", host),
    })
    .catch(() => {});
}

function openSidePanelTabFallback() {
  return Promise.resolve(chrome.tabs.create({ url: chrome.runtime.getURL(SIDEPANEL_PATH) })).catch(() => {});
}

function openSidePanel(windowId) {
  if (windowId != null && typeof chrome.sidePanel?.open === "function") {
    try {
      Promise.resolve(chrome.sidePanel.open({ windowId })).catch(() => openSidePanelTabFallback());
      return;
    } catch {
      openSidePanelTabFallback();
      return;
    }
  }

  void (async () => {
    try {
      let targetWindowId = windowId ?? null;
      if (targetWindowId == null && chrome.tabs?.query) {
        const [activeTab] = await Promise.resolve(
          chrome.tabs.query({ active: true, lastFocusedWindow: true })
        ).catch(() => []);
        targetWindowId = activeTab?.windowId ?? null;
      }
      if (targetWindowId == null && chrome.windows?.getLastFocused) {
        const win = await Promise.resolve(chrome.windows.getLastFocused()).catch(() => null);
        targetWindowId = win?.id ?? null;
      }
      if (targetWindowId != null && typeof chrome.sidePanel?.open === "function") {
        await chrome.sidePanel.open({ windowId: targetWindowId });
        return;
      }
    } catch {
      // Fall back to opening the side panel page in a tab.
    }
    await openSidePanelTabFallback();
  })();
}

function toggleSitesDrawerOrFallback(tab) {
  const sendToTab = (targetTab) => {
    const windowId = targetTab?.windowId;
    if (targetTab?.id != null && hostOf(targetTab.url || "")) {
      try {
        chrome.tabs.sendMessage(
          targetTab.id,
          { target: "content", type: MESSAGE.TOGGLE_SITES_DRAWER },
          (res) => {
            if (chrome.runtime.lastError || !res?.ok) {
              openSidePanel(windowId);
            }
          }
        );
        return;
      } catch {
        openSidePanel(windowId);
        return;
      }
    }
    openSidePanel(windowId);
  };

  if (tab?.id != null) {
    sendToTab(tab);
    return;
  }

  void (async () => {
    const [activeTab] = await Promise.resolve(
      chrome.tabs.query({ active: true, lastFocusedWindow: true })
    ).catch(() => []);
    sendToTab(activeTab || null);
  })();
}

chrome.runtime.onInstalled.addListener(() => {
  void batchManager.cleanupOrphanWorkers();
  void syncCustomSiteContentScripts();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if ((areaName === "local" && PREFERENCE_KEY.SITE_FEATURES in changes) ||
      (areaName === "sync" && PREFERENCE_KEY.SYSTEM_LANGUAGE in changes)) {
    void chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => tab && updateMenu(tab));
  }
  if (areaName === "local" && PREFERENCE_KEY.SITE_FEATURES in changes) {
    const { oldValue, newValue } = changes[PREFERENCE_KEY.SITE_FEATURES];
    const removed = Object.keys(oldValue ?? {}).filter(host =>
      oldValue[host]?.yomichi && !newValue?.[host]?.yomichi);
    if (removed.length) void dropDiscoveryHints(removed).catch(() => {});
  }
  if (areaName === "local" && PREFERENCE_KEY.CUSTOM_SITES in changes) {
    const change = changes[PREFERENCE_KEY.CUSTOM_SITES];
    void revokeRemovedCustomSitePermissions(change.oldValue, change.newValue);
    const previous = new Set(buildCustomSiteMatchPatterns(change.oldValue));
    const removed = [...previous].filter(pattern => !buildCustomSiteMatchPatterns(change.newValue).includes(pattern));
    if (removed.length) void dropDiscoveryHints(removed.map(pattern => pattern.split("/")[2].replace(/^\*\./, ""))).catch(() => {});
    void syncCustomSiteContentScripts(change.newValue).then(() => {
      const added = buildCustomSiteMatchPatterns(change.newValue).filter(pattern => !previous.has(pattern));
      if (added.length) return refreshSiteAccess(added);
    });
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === SITES_MENU_ID) {
    toggleSitesDrawerOrFallback(tab);
    return;
  }
  if (info.menuItemId !== MENU_ID || !tab?.id) return;
  await handleToggleTranslationCommand(tab);
});

async function handleToggleTranslationCommand(tab) {
  const targetTab = tab?.id ? tab : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (!targetTab?.id) return;
  const host = hostOf(targetTab.url || "");
  if (!host) return;
  // Storage events reach every open reader without reloading or interrupting downloads.
  await setSiteFeature(host, "translation");
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "open-sites-sidebar") {
    toggleSitesDrawerOrFallback(tab);
    return;
  }
  if (command !== "toggle-translation") return;
  return handleToggleTranslationCommand(tab);
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab) updateMenu(tab);
});

chrome.tabs.onUpdated.addListener((_tabId, info, tab) => {
  if (info.url) clearArrival(_tabId, info.url);
  if (info.url || info.status === "complete") {
    if (tab?.active) void updateMenu(tab);
    else void syncActionStateForTab(tab);
  }
});

let nextRuleId = 1000;
const refererHosts = new Set();

async function fetchWithDnrHeaders(url, host, refererValue, trace, signal) {
  const ruleId = nextRuleId++;
  if (nextRuleId > 9999) nextRuleId = 1000;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: [
      {
        id: ruleId,
        priority: 1,
        action: {
          type: "modifyHeaders",
          requestHeaders: [
            { header: "Referer", operation: "set", value: refererValue },
            { header: "Accept", operation: "set", value: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8" },
          ],
        },
        condition: {
          requestDomains: [host],
          initiatorDomains: [chrome.runtime.id],
          resourceTypes: ["xmlhttprequest", "other"],
        },
      },
    ],
  });
  try {
    return await measureImageStep(trace, "headers", fetch(url, { credentials: "include", cache: "no-store", signal }));
  } finally {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
  }
}

function isHtmlResponse(response) {
  const ct = (response.headers?.get("content-type") || "").toLowerCase();
  return ct.includes("text/html") || ct.includes("application/xhtml");
}

async function fetchWithReferer(url, referer, trace, signal) {
  let origin = "";
  let host = "";
  try {
    if (referer) origin = new URL(referer).origin + "/";
    host = new URL(url).hostname;
  } catch {}

  if (!host || !origin || !chrome.declarativeNetRequest || !refererHosts.has(host)) {
    const direct = await measureImageStep(trace, "headers", fetch(url, { credentials: "include", cache: "force-cache", signal }));
    if (direct.status === 429 || (direct.ok && !isHtmlResponse(direct)) || !origin || !host || !chrome.declarativeNetRequest) {
      return direct;
    }
  }

  let response = await fetchWithDnrHeaders(url, host, origin, trace, signal);
  if (response.status !== 429 && (!response.ok || isHtmlResponse(response)) && referer && referer !== origin) {
    response = await fetchWithDnrHeaders(url, host, referer, trace, signal);
  }
  if (response.ok && !isHtmlResponse(response)) {
    refererHosts.add(host);
  }
  return response;
}

function sniffImageMime(bytes, rawMime = "") {
  if (bytes.length >= 4) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return "image/webp";
    }
    if (
      bytes.length >= 12 &&
      bytes[4] === 0x66 &&
      bytes[5] === 0x74 &&
      bytes[6] === 0x79 &&
      bytes[7] === 0x70
    ) {
      const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
      if (brand === "avif" || brand === "avis" || brand === "mif1" || brand === "msf1") return "image/avif";
    }
  }
  const clean = String(rawMime || "").split(";")[0].trim().toLowerCase();
  if (clean === "image/jpg") return "image/jpeg";
  if (clean.startsWith("image/")) return clean;
  return "";
}

async function blobToDataUrl(blob, fallbackMime = "image/jpeg") {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (!bytes.length) throw new Error("Empty image response (0 bytes)");
  const mime = sniffImageMime(bytes, blob.type);
  if (!mime) {
    const preview = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 48)).replace(/\s+/g, " ").trim();
    throw new Error(`Non-image response (${blob.type || "unknown"}, ${bytes.length}B: ${preview.slice(0, 32)})`);
  }
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime || fallbackMime};base64,${btoa(binary)}`;
}

async function fetchImageAsDataUrl(url, referer, trace, signal) {
  let response;
  try {
    response = await fetchWithReferer(url, referer, trace, signal);
  } catch (err) {
    if (signal?.aborted) throw err;
    const missing = await recordMissingPermissionIfNeeded(url);
    if (missing) throw new Error(`Permission required for ${missing}`);
    throw err;
  }
  if (!response.ok) {
    if (response.status === 0 || response.status === 403) {
      await recordMissingPermissionIfNeeded(url);
    }
    throw new Error(`Image fetch HTTP ${response.status}`);
  }
  if (isHtmlResponse(response)) throw new Error("Image blocked by site/CDN (HTML response)");
  const blob = await measureImageStep(trace, "body", response.blob());
  if (trace) trace.bytes = blob.size;
  return measureImageStep(trace, "encode", blobToDataUrl(blob, "image/png"));
}

async function handleOcrRequest(message, sender, timing) {
  let payload = message.payload;
  if (!payload?.dataUrl && payload?.imageUrl) {
    // Let existing model initialization overlap the proxy download. The
    // authoritative setup check below still runs after image verification.
    if (payload.liveLlmRecognition) ensureOffscreen().catch(() => {});
    const referer = sender?.tab?.url || sender?.url || "";
    const start = timing && performance.now();
    try {
      const dataUrl = await fetchImageAsDataUrl(payload.imageUrl, referer, timing);
      payload = { ...payload, dataUrl };
    } catch (error) {
      if (timing) timing.failed = 1;
      throw error;
    } finally {
      if (timing) timing.image = performance.now() - start;
    }
  }
  const setupStart = timing && performance.now();
  await ensureOffscreen();
  const sendStart = timing && performance.now();
  if (timing) timing.setup = sendStart - setupStart;
  const response = await chrome.runtime.sendMessage({ ...message, payload, target: "offscreen" });
  if (timing) timing.rpc = performance.now() - sendStart;
  if (!response) throw new Error("Offscreen OCR did not respond");
  return response;
}

async function handleByokTranslate(message, liveRequests, liveMetrics, batchSignal) {
  const payload = message.payload || {};
  const start = liveMetrics && performance.now();
  const settings = await getSettings();
  if (liveMetrics) liveMetrics.settingsMs = performance.now() - start;
  const result = await runByokTextTranslate({
    liveReader: payload.liveReader === true,
    batchDownload: payload.batchDownload === true,
    batchSignal,
    liveRequests,
    liveMetrics,
    provider: settings.byokProvider,
    apiKey: settings.byokApiKey,
    model: settings.byokModel,
    baseUrl: settings.byokBaseUrl,
    texts: payload.texts || [],
    sourceLang: payload.sourceLang,
    targetLang: payload.targetLang,
    tone: settings.byokTone || "casual",
    previousContext: payload.previousContext || [],
    glossary: settings.byokGlossary || "",
  });
  return { ok: true, result };
}

const ALLOWED_TRANSLATE_ORIGINS = new Set([
  "https://translate.googleapis.com",
  "https://translate.google.com",
  "https://clients5.google.com",
  "https://api.mymemory.translated.net",
]);

async function handleTranslateFetch(payload, trace) {
  const url = String(payload?.url || "");
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid translate URL");
  }
  if (!ALLOWED_TRANSLATE_ORIGINS.has(parsed.origin)) {
    throw new Error("Disallowed translate origin");
  }
  const method = payload?.method === "POST" ? "POST" : "GET";
  const init = { method, credentials: "omit" };
  if (method === "POST" && typeof payload?.body === "string") {
    init.body = payload.body;
    init.headers = { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" };
  }
  if (trace) trace.stage = "network";
  const start = trace && performance.now();
  const response = await fetch(url, init);
  if (!response.ok) {
    if (payload.liveRecovery && response.status === 429) {
      return { ok: false, status: 429, error: "Translate HTTP 429",
        retryAfterMs: retryAfterMs(response.headers.get("Retry-After")) };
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

function stripBlobFields(chapter) {
  if (!chapter) return null;
  const { coverBlob, resumeManifest, ...rest } = chapter;
  return {
    ...rest,
    hasCover: Boolean(coverBlob),
  };
}

async function handleChapterDbSaveStart(payload) {
  const chapter = await saveChapterStart(payload || {});
  return { ok: true, chapter: stripBlobFields(chapter) };
}

async function handleChapterDbSavePage(payload = {}) {
  if (!payload.blobBase64) {
    throw new Error("Missing blobBase64");
  }
  const chapterId = payload.mode
    ? buildChapterStorageId(payload.chapterId, payload.mode)
    : payload.chapterId;
  const blob = base64ToBlob(payload.blobBase64, payload.mimeType || "image/webp");
  const coverBlob = payload.coverBase64
    ? base64ToBlob(payload.coverBase64, payload.coverMimeType || "image/webp")
    : null;
  const chapter = await saveChapterPage({
    chapterId,
    pageIndex: payload.pageIndex,
    sourceUrl: payload.sourceUrl,
    width: payload.width,
    height: payload.height,
    blob,
    coverBlob,
  });
  const stats = await getStorageStats();
  return { ok: true, chapter: stripBlobFields(chapter), stats };
}

async function handleChapterDbFinalize(payload = {}) {
  const chapterId = payload.mode
    ? buildChapterStorageId(payload.chapterId, payload.mode)
    : payload.chapterId;
  const chapter = await finalizeChapter(chapterId, {
    status: payload.status,
    pageCount: payload.pageCount,
  });
  const stats = await getStorageStats();
  return { ok: true, chapter: stripBlobFields(chapter), stats };
}

async function handleChapterDbGetStatus(payload = {}) {
  const chapterId = payload.mode
    ? buildChapterStorageId(payload.chapterId, payload.mode)
    : payload.chapterId;
  const [chapter, savedIndices, stats] = await Promise.all([
    getChapter(chapterId),
    getSavedPageIndices(chapterId),
    getStorageStats(),
  ]);
  return {
    ok: true,
    chapter: stripBlobFields(chapter),
    savedIndices,
    resumeManifest: payload.resume ? chapter?.resumeManifest : undefined,
    stats,
  };
}

async function handleChapterDbGetPage(payload = {}) {
  const chapterId = payload.mode
    ? buildChapterStorageId(payload.chapterId, payload.mode)
    : payload.chapterId;
  const page = await getChapterPage(chapterId, payload.pageIndex);
  if (!page) {
    return { ok: true, page: null };
  }
  const { base64, mimeType } = await blobToBase64(page.blob);
  return {
    ok: true,
    page: {
      pageIndex: page.pageIndex,
      sourceUrl: page.sourceUrl,
      width: page.width,
      height: page.height,
      bytes: page.bytes,
      blobBase64: base64,
      mimeType,
    },
  };
}

async function handleChapterDbDelete(payload = {}) {
  const chapterId = payload.mode
    ? buildChapterStorageId(payload.chapterId, payload.mode)
    : payload.chapterId;
  await deleteChapter(chapterId, { incompleteOnly: payload.incompleteOnly === true });
  const stats = await getStorageStats();
  return { ok: true, stats };
}

async function handleChapterDbStats() {
  const stats = await getStorageStats();
  return { ok: true, stats };
}

async function handleChapterDbCheckSaved(payload = {}) {
  const toLang = payload.mode === "translated" ? (await getSettings()).toLang : "";
  const ids = Array.isArray(payload.chapterIds) ? payload.chapterIds : [];
  const hasMode = payload.mode !== undefined && payload.mode !== null && payload.mode !== "";
  const [chapters, stats] = await Promise.all([listChapters().catch(() => []), getStorageStats()]);
  const byId = new Map();
  for (const ch of chapters) {
    if (ch?.id) byId.set(ch.id, ch);
  }
  const savedIds = [];
  const partialIds = [];
  for (const rawId of ids) {
    const id = normalizeChapterId(rawId);
    const lookupId = hasMode ? buildChapterStorageId(rawId, payload.mode, toLang) : id;
    const ch = byId.get(lookupId);
    if (!ch) continue;
    const total = Number(ch.pageCount) || 0;
    const done = Number(ch.completedPages) || 0;
    if (ch.status === "complete" && total > 0 && done >= total) {
      savedIds.push(id);
    } else if (done > 0) {
      partialIds.push(id);
    }
  }
  return { ok: true, savedIds, partialIds, stats, toLang };
}

async function handleOpenReader(payload = {}) {
  const chapterId = String(payload.chapterId || "").trim();
  const target = payload.mode === "translated" ? "&toLang=" + encodeURIComponent((await getSettings()).toLang) : "";
  const suffix = chapterId
    ? `#chapter=${encodeURIComponent(chapterId)}`
    : payload.mode ? `?downloadMode=${normalizeChapterMode(payload.mode)}${target}` : "";
  const url = chrome.runtime.getURL(`${READER_PATH}${suffix}`);
  await chrome.tabs.create({ url });
  return { ok: true };
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name === MESSAGE.YOMICHI_DISCOVERY) connectDiscovery(port, batchManager);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === "background" && message.type === MESSAGE.YOMICHI_ARRIVAL) {
    handleArrival(message.payload, sender, batchManager).then(sendResponse, () => sendResponse(null));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.YOMICHI_POSITION) {
    handlePosition(message.payload, sender, batchManager).then(sendResponse, () => sendResponse(null));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.YOMICHI_SCAN_LIST) {
    requestResumeScan(message.payload, sender, batchManager).then(sendResponse);
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.YOMICHI_FOLLOW) {
    followChapter(message.payload, sender);
    return false;
  }
  if (message?.target === "background" && message.type === MESSAGE.YOMICHI_RECORD_READING) {
    recordReading(message.payload, sender, batchManager).then(sendResponse, () => sendResponse(false));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.CHECK_SITE_ACCESS) {
    hasSiteAccess(hostOf(sender.url)).then(sendResponse, () => sendResponse(false));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.SET_SITE_FEATURE) {
    if (!isExtensionOwnUrl(sender.url)) return false;
    const { host, feature, value } = message.payload || {};
    setSiteFeature(host, feature, value).then(ok => sendResponse({ ok }), () => sendResponse({ ok: false }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.TRANSLATE_FETCH) {
    const trace = message.payload?.googleDiagnostics ? { stage: "validation" } : null;
    handleTranslateFetch(message.payload, trace)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({
        ok: false, error: String(error?.message || error),
        ...(trace ? { googleError: classifyGoogleException(error, trace.stage) } : {}),
      }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.OFFSCREEN_OCR) {
    batchManager.touchWorkerActivity(sender?.tab?.id ?? null);
    const timing = message.payload?.liveDiagnostics ? {} : null;
    const start = timing && performance.now();
    const reply = response => {
      if (timing) {
        timing.background = performance.now() - start;
        response.liveTiming = timing;
      }
      sendResponse(response);
    };
    handleOcrRequest(message, sender, timing)
      .then(reply)
      .catch((error) => reply({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.OFFSCREEN_INPAINT_REFINE) {
    ensureOffscreen()
      .then(() => chrome.runtime.sendMessage({ ...message, target: "offscreen" }))
      .then((response) => sendResponse(response || { ok: true, inpaintDataUrl: null }))
      .catch(() => sendResponse({ ok: true, inpaintDataUrl: null }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.BYOK_TRANSLATE) {
    const payload = message.payload;
    const batchCall = payload?.batchDownload === true && !payload.liveReader
      ? batchManager.beginLlmCall(sender?.tab?.id, payload.batchTrace) : null;
    // A cancelled headless OCR pass can finish after the worker has moved on.
    if (payload?.batchDownload && payload.batchTrace && !payload.liveReader && !sender?.tab &&
        (!batchCall || batchCall.signal?.aborted)) {
      sendResponse({ ok: false, error: "Headless batch no longer active" });
      return false;
    }
    // Reuse the BYOK timing hooks without enabling the live request policy.
    // Only the live reader gets per-request data in its response.
    const requests = payload?.liveDiagnostics || batchCall ? [] : null;
    const metrics = requests ? {} : null;
    const start = payload?.liveDiagnostics && performance.now();
    const reply = response => {
      if (batchCall) {
        // A profiler failure must never turn a completed call into a retry.
        try { batchCall.record(requests, metrics, response.ok); } catch {}
      } else if (payload?.liveDiagnostics) {
        response.liveRequests = requests;
        metrics.background = performance.now() - start;
        response.liveMetrics = metrics;
      }
      sendResponse(response);
    };
    handleByokTranslate(message, requests, metrics, batchCall?.signal)
      .then(reply)
      .catch((error) => reply({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.BYOK_TEST) {
    testByokConnection(message.payload || {})
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.FETCH_IMAGE) {
    // Only the cache-checked first live LLM image carries this hint.
    if (message.payload?.warmLlm === true) ensureOffscreen().catch(() => {});
    const referer = sender?.tab?.url || sender?.url || "";
    const trace = message.payload?.googleImageDiagnostics ? {} : null;
    fetchImageAsDataUrl(message.payload?.imageUrl, referer, trace)
      .then((dataUrl) => sendResponse({ ok: true, dataUrl, ...(trace && { imageTrace: trace }) }))
      .catch((error) => sendResponse({
        ok: false, error: String(error?.message || error),
        ...(trace && { imageTrace: trace, imageFailure: imageFailure(error, trace) }),
      }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.CHAPTER_DB_SAVE_START) {
    handleChapterDbSaveStart(message.payload)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.CHAPTER_DB_SAVE_PAGE) {
    batchManager.touchWorkerActivity(sender?.tab?.id ?? null);
    handleChapterDbSavePage(message.payload)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.CHAPTER_DB_FINALIZE) {
    handleChapterDbFinalize(message.payload)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.CHAPTER_DB_GET_STATUS) {
    handleChapterDbGetStatus(message.payload)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.CHAPTER_DB_GET_PAGE) {
    handleChapterDbGetPage(message.payload)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.CHAPTER_DB_DELETE) {
    handleChapterDbDelete(message.payload)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.CHAPTER_DB_STATS) {
    handleChapterDbStats()
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.CHAPTER_DB_CHECK_SAVED) {
    handleChapterDbCheckSaved(message.payload)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.BATCH_START) {
    const payload = message.payload || {};
    (payload.mode === "original" ? Promise.resolve({}) : getSettings())
      .then(({ toLang }) => batchManager.startBatch({
        toLang,
        startedAt: payload.startedAt,
        seriesTitle: payload.seriesTitle,
        seriesUrl: payload.seriesUrl,
        seriesCoverUrl: payload.seriesCoverUrl,
        siteHost: payload.siteHost,
        chapters: payload.chapters,
        mode: normalizeChapterMode(payload.mode),
        sourceTabId: sender?.tab?.id ?? null,
      }))
      .then((state) => sendResponse({ ok: true, state }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.BATCH_CANCEL) {
    batchManager
      .cancelBatch()
      .then((state) => sendResponse({ ok: true, state }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.GET_MISSING_PERMISSIONS) {
    sendResponse({ ok: true, origins: [...missingPermissionOrigins] });
    return false;
  }
  if (message?.target === "background" && message.type === MESSAGE.CLEAR_MISSING_PERMISSION) {
    const origins = Array.isArray(message.payload?.origins) ? message.payload.origins : [];
    for (const origin of origins) missingPermissionOrigins.delete(origin);
    sendResponse({ ok: true });
    return false;
  }
  if (message?.target === "background" && message.type === MESSAGE.BATCH_GET_STATE) {
    sendResponse({ ok: true, state: batchManager.getState() });
    return false;
  }
  if (message?.target === "background" && message.type === MESSAGE.BATCH_CHAPTER_PROGRESS) {
    if (message.payload?.final) {
      batchManager.finishWorker(sender?.tab?.id, message.payload)
        .then(() => sendResponse({ ok: true }))
        .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
      return true;
    }
    batchManager.handleWorkerProgress(sender?.tab?.id ?? null, message.payload || {});
    sendResponse({ ok: true });
    return false;
  }
  if (message?.target === "background" && message.type === MESSAGE.OPEN_READER) {
    handleOpenReader(message.payload)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.FETCH_MANGA_COVER) {
    const title = message.payload?.title || "";
    const pageCoverUrl = message.payload?.pageCoverUrl || "";
    const seriesKey = message.payload?.seriesKey || "";
    const sourceUrl = message.payload?.sourceUrl || "";
    fetchOfficialMangaCoverBlob(title, { pageCoverUrl, sourceUrl })
      .then(async (hit) => {
        if (seriesKey) {
          const meta =
            hit?.meta || (await fetchBestSeriesMetadata(title, { sourceUrl }).catch(() => null));
          if (meta) {
            await saveSeriesMeta(seriesKey, meta).catch(() => {});
          }
        }
        if (!hit?.blob) return { ok: true, found: false };
        const { base64, mimeType } = await blobToBase64(hit.blob);
        return { ok: true, found: true, coverBase64: base64, coverMimeType: mimeType, source: hit.source };
      })
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  return false;
});

chrome.runtime.onStartup.addListener(() => {
  void batchManager.cleanupOrphanWorkers();
  void syncCustomSiteContentScripts();
});
