// Service worker: owns the offscreen OCR document, BYOK Vision API calls, context menu, and per-site toggles.
import { MESSAGE } from "../shared/consts.js";
import { hostOf, toggleAllowed, isAllowed, getSettings } from "../shared/storage.js";
import { runByokVisionTranslate, testByokConnection } from "./byok.js";

const OFFSCREEN_PATH = "src/offscreen/offscreen.html";
const MENU_ID = "mt-toggle-site";

let creatingOffscreen = null;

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

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_ID, title: "Toggle manga translation", contexts: ["all"] }, () => void chrome.runtime.lastError);
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab?.id) return;
  const host = hostOf(info.pageUrl || tab.url || "");
  if (!host) return;
  toggleAllowed(host).then(async (nowEnabled) => {
    await notifyTab(tab.id, nowEnabled);
    chrome.tabs.reload(tab.id);
  });
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-translation") return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) return;
  const host = hostOf(tab.url || "");
  if (!host) return;
  const enabled = await toggleAllowed(host);
  await notifyTab(tab.id, enabled);
  chrome.tabs.reload(tab.id);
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

async function fetchWithReferer(url, referer) {
  let origin = "";
  let host = "";
  try {
    if (referer) origin = new URL(referer).origin + "/";
    host = new URL(url).hostname;
  } catch {}

  if (!host || !origin || !chrome.declarativeNetRequest || !refererHosts.has(host)) {
    const direct = await fetch(url);
    if (direct.ok || !origin || !host || !chrome.declarativeNetRequest) return direct;
  }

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
          requestHeaders: [{ header: "Referer", operation: "set", value: origin }],
        },
        condition: {
          requestDomains: [host],
          initiatorDomains: [chrome.runtime.id],
          resourceTypes: ["xmlhttprequest", "other"],
        },
      },
    ],
  });
  let response;
  try {
    response = await fetch(url, { cache: "no-store" });
    if (response.ok) refererHosts.add(host);
  } finally {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
  }
  return response;
}

async function blobToDataUrl(blob, fallbackMime = "image/jpeg") {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const rawMime = (blob.type || "").split(";")[0].trim().toLowerCase();
  const mime =
    rawMime === "image/jpeg" || rawMime === "image/png" || rawMime === "image/webp"
      ? rawMime
      : fallbackMime;
  return `data:${mime};base64,${btoa(binary)}`;
}

async function fetchImageAsDataUrl(url, referer, { compactJpeg = false } = {}) {
  const response = await fetchWithReferer(url, referer);
  if (!response.ok) throw new Error(`Image fetch HTTP ${response.status}`);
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

async function handleByokRequest(message, sender) {
  let payload = message.payload || {};
  if (!payload.dataUrl && payload.imageUrl) {
    const referer = sender?.tab?.url || sender?.url || "";
    const dataUrl = await fetchImageAsDataUrl(payload.imageUrl, referer, { compactJpeg: true });
    payload = { ...payload, dataUrl };
  }
  const settings = await getSettings();
  const result = await runByokVisionTranslate({
    provider: settings.byokProvider,
    apiKey: settings.byokApiKey,
    model: settings.byokModel,
    baseUrl: settings.byokBaseUrl,
    dataUrl: payload.dataUrl,
    width: payload.width,
    height: payload.height,
    sourceLang: payload.sourceLang,
    targetLang: payload.targetLang,
    includeSource: Boolean(settings.shouldShowTooltips),
  });
  return { ok: true, result };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === "background" && message.type === MESSAGE.OFFSCREEN_OCR) {
    handleOcrRequest(message, sender)
      .then((response) => sendResponse(response))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.target === "background" && message.type === MESSAGE.BYOK_VISION) {
    handleByokRequest(message, sender)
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
  return false;
});

chrome.runtime.onStartup.addListener(() => {
  chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => tab && updateMenu(tab));
});
