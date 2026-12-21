// Service worker: owns the offscreen OCR document, BYOK LLM text translation, context menu, per-site toggles, and offline chapter DB bridge.
import { MESSAGE } from "../shared/consts.js";
import { hostOf, toggleAllowed, isAllowed, getSettings } from "../shared/storage.js";
import {
  base64ToBlob,
  blobToBase64,
  deleteChapter,
  finalizeChapter,
  getChapter,
  getChapterPage,
  getSavedPageIndices,
  getStorageStats,
  listChapters,
  normalizeChapterId,
  saveChapterPage,
  saveChapterStart,
  saveSeriesMeta,
} from "../shared/chapter-db.js";
import { runByokTextTranslate, testByokConnection } from "./byok.js";
import { createBatchManager } from "./batch-downloader.js";
import { fetchBestSeriesMetadata, fetchOfficialMangaCoverBlob } from "../shared/cover-fetcher.js";

const OFFSCREEN_PATH = "src/offscreen/offscreen.html";
const SIDEPANEL_PATH = "src/sidepanel/sidepanel.html";
const READER_PATH = "src/reader/reader.html";
const MENU_ID = "mt-toggle-site";
const SITES_MENU_ID = "mt-open-sites-sidebar";

let creatingOffscreen = null;

const batchManager = createBatchManager({
  getChapter,
  getStorageStats,
});

if (chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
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
  const host = hostOf(tab?.url || "");
  if (!host) {
    chrome.contextMenus.update(MENU_ID, { title: chrome.i18n.getMessage("turnOn") || "Translate this site" }).catch(() => {});
    return;
  }
  const enabled = await isAllowed(host);
  chrome.contextMenus
    .update(MENU_ID, {
      title: enabled
        ? `Disable translation on ${host}`
        : `Enable translation on ${host}`,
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
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_ID, title: "Toggle manga translation", contexts: ["all"] }, () => void chrome.runtime.lastError);
    chrome.contextMenus.create(
      { id: SITES_MENU_ID, title: "Open Comic Sites Sidebar", contexts: ["action"] },
      () => void chrome.runtime.lastError
    );
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === SITES_MENU_ID) {
    toggleSitesDrawerOrFallback(tab);
    return;
  }
  if (info.menuItemId !== MENU_ID || !tab?.id) return;
  const host = hostOf(info.pageUrl || tab.url || "");
  if (!host) return;
  toggleAllowed(host).then(async (nowEnabled) => {
    await notifyTab(tab.id, nowEnabled);
    chrome.tabs.reload(tab.id);
  });
});

async function handleToggleTranslationCommand(tab) {
  const targetTab = tab?.id ? tab : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (!targetTab?.id) return;
  const host = hostOf(targetTab.url || "");
  if (!host) return;
  const enabled = await toggleAllowed(host);
  await notifyTab(targetTab.id, enabled);
  chrome.tabs.reload(targetTab.id);
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "open-sites-sidebar") {
    toggleSitesDrawerOrFallback(tab);
    return;
  }
  if (command !== "toggle-translation") return;
  void handleToggleTranslationCommand(tab);
});

async function notifyTab(tabId, enabled) {
  chrome.tabs
    .sendMessage(tabId, { target: "content", type: enabled ? MESSAGE.TOGGLE_SITE : MESSAGE.CANCEL_ALL }, () => void chrome.runtime.lastError);
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab) updateMenu(tab);
});

chrome.tabs.onUpdated.addListener((_tabId, info, tab) => {
  if (info.status === "complete" && tab.active) updateMenu(tab);
});

let nextRuleId = 1000;
const refererHosts = new Set();

async function fetchWithDnrHeaders(url, host, refererValue) {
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
    return await fetch(url, { credentials: "include", cache: "no-store" });
  } finally {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
  }
}

function isHtmlResponse(response) {
  const ct = (response.headers?.get("content-type") || "").toLowerCase();
  return ct.includes("text/html") || ct.includes("application/xhtml");
}

async function fetchWithReferer(url, referer) {
  let origin = "";
  let host = "";
  try {
    if (referer) origin = new URL(referer).origin + "/";
    host = new URL(url).hostname;
  } catch {}

  if (!host || !origin || !chrome.declarativeNetRequest || !refererHosts.has(host)) {
    const direct = await fetch(url, { credentials: "include", cache: "force-cache" });
    if ((direct.ok && !isHtmlResponse(direct)) || !origin || !host || !chrome.declarativeNetRequest) {
      return direct;
    }
  }

  let response = await fetchWithDnrHeaders(url, host, origin);
  if ((!response.ok || isHtmlResponse(response)) && referer && referer !== origin) {
    response = await fetchWithDnrHeaders(url, host, referer);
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

async function fetchImageAsDataUrl(url, referer, { compactJpeg = false } = {}) {
  const response = await fetchWithReferer(url, referer);
  if (!response.ok) throw new Error(`Image fetch HTTP ${response.status}`);
  if (isHtmlResponse(response)) throw new Error("Image blocked by site/CDN (HTML response)");
  const blob = await response.blob();
  if (compactJpeg && typeof createImageBitmap === "function" && typeof OffscreenCanvas === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      const scale = Math.min(1, 1024 / Math.max(1, bitmap.width), 1440 / Math.max(1, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bitmap, 0, 0, w, h);
      bitmap.close?.();
      const jpegBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.78 });
      return blobToDataUrl(jpegBlob, "image/jpeg");
    } catch {
      // Fallback to raw blob if decode fails.
    }
  }
  return blobToDataUrl(blob, "image/png");
}

async function handleOcrRequest(message, sender) {
  let payload = message.payload;
  if (!payload?.dataUrl && payload?.imageUrl) {
    const referer = sender?.tab?.url || sender?.url || "";
    const dataUrl = await fetchImageAsDataUrl(payload.imageUrl, referer);
    payload = { ...payload, dataUrl };
  }
  await ensureOffscreen();
  const response = await chrome.runtime.sendMessage({ ...message, payload, target: "offscreen" });
  if (!response) throw new Error("Offscreen OCR did not respond");
  return response;
}

async function handleByokTranslate(message) {
  const payload = message.payload || {};
  const settings = await getSettings();
  const result = await runByokTextTranslate({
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

async function handleTranslateFetch(payload) {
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
  const response = await fetch(url, init);
  if (!response.ok) {
    return { ok: false, status: response.status, error: `Translate HTTP ${response.status}` };
  }
  const json = await response.json();
  return { ok: true, status: response.status, json };
}

function stripBlobFields(chapter) {
  if (!chapter) return null;
  const { coverBlob, ...rest } = chapter;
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
  const blob = base64ToBlob(payload.blobBase64, payload.mimeType || "image/webp");
  const coverBlob = payload.coverBase64
    ? base64ToBlob(payload.coverBase64, payload.coverMimeType || "image/webp")
    : null;
  const chapter = await saveChapterPage({
    chapterId: payload.chapterId,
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
  const chapter = await finalizeChapter(payload.chapterId, {
    status: payload.status,
    pageCount: payload.pageCount,
  });
  const stats = await getStorageStats();
  return { ok: true, chapter: stripBlobFields(chapter), stats };
}

async function handleChapterDbGetStatus(payload = {}) {
  const chapterId = payload.chapterId;
  const [chapter, savedIndices, stats] = await Promise.all([
    getChapter(chapterId),
    getSavedPageIndices(chapterId),
    getStorageStats(),
  ]);
  return {
    ok: true,
    chapter: stripBlobFields(chapter),
    savedIndices,
    stats,
  };
}

async function handleChapterDbGetPage(payload = {}) {
  const page = await getChapterPage(payload.chapterId, payload.pageIndex);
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
  await deleteChapter(payload.chapterId);
  const stats = await getStorageStats();
  return { ok: true, stats };
}

async function handleChapterDbStats() {
  const stats = await getStorageStats();
  return { ok: true, stats };
}

async function handleChapterDbCheckSaved(payload = {}) {
  const ids = Array.isArray(payload.chapterIds) ? payload.chapterIds : [];
  const [chapters, stats] = await Promise.all([listChapters().catch(() => []), getStorageStats()]);
  const byId = new Map();
  for (const ch of chapters) {
    if (ch?.id) byId.set(ch.id, ch);
  }
  const savedIds = [];
  const partialIds = [];
  for (const rawId of ids) {
    const id = normalizeChapterId(rawId);
    const ch = byId.get(id);
    if (!ch) continue;
    const total = Number(ch.pageCount) || 0;
    const done = Number(ch.completedPages) || 0;
    if (ch.status === "complete" && total > 0 && done >= total) {
      savedIds.push(id);
    } else if (done > 0) {
      partialIds.push(id);
    }
  }
  return { ok: true, savedIds, partialIds, stats };
}

async function handleOpenReader(payload = {}) {
  const chapterId = String(payload.chapterId || "").trim();
  const suffix = chapterId ? `#chapter=${encodeURIComponent(chapterId)}` : "";
  const url = chrome.runtime.getURL(`${READER_PATH}${suffix}`);
  await chrome.tabs.create({ url });
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === "background" && message.type === MESSAGE.TRANSLATE_FETCH) {
    handleTranslateFetch(message.payload)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.OFFSCREEN_OCR) {
    batchManager.touchWorkerActivity(sender?.tab?.id ?? null);
    handleOcrRequest(message, sender)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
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
    handleByokTranslate(message)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.BYOK_TEST) {
    testByokConnection(message.payload || {})
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.FETCH_IMAGE) {
    const referer = sender?.tab?.url || sender?.url || "";
    fetchImageAsDataUrl(message.payload?.imageUrl, referer)
      .then((dataUrl) => sendResponse({ ok: true, dataUrl }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.OFFSCREEN_READY) {
    sendResponse({ ok: true });
    return false;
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
    batchManager
      .startBatch({
        seriesTitle: payload.seriesTitle,
        seriesUrl: payload.seriesUrl,
        seriesCoverUrl: payload.seriesCoverUrl,
        siteHost: payload.siteHost,
        chapters: payload.chapters,
        sourceTabId: sender?.tab?.id ?? null,
      })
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
  if (message?.target === "background" && message.type === MESSAGE.BATCH_GET_STATE) {
    sendResponse({ ok: true, state: batchManager.getState() });
    return false;
  }
  if (message?.target === "background" && message.type === MESSAGE.BATCH_CHAPTER_PROGRESS) {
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
  chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => tab && updateMenu(tab));
});
