// Content-script orchestrator: detect -> OCR -> translate -> overlay.
import {
  MESSAGE,
  PREFERENCE_KEY,
  STATUS,
  MIN_LENGTH_OF_IMAGE,
  MIN_LENGTH_OF_IMAGE_MOBILE,
} from "../shared/consts.js";
import { hostOf, isAllowed, getAllowList, getSettings, setSettings } from "../shared/storage.js";
import { isComicReaderHost } from "../shared/sites.js";
import { glossaryFingerprint } from "../shared/glossary.js";
import { setUiLang, t } from "../shared/i18n.js";
import {
  collectAllTargets,
  observeViewportChanges,
  markTarget,
  isTargetReady,
  targetSignature,
  shouldTranslatePage,
} from "./detect.js";
import { classifyPageUrl } from "./chapter-gate.js";
import { normalizeChapterId } from "../shared/chapter-db.js";
import { elementToCanvas, downscale, toDataUrl } from "./image.js";
import {
  injectStyles,
  ensureRoot,
  setTheme,
  applyFontSettings,
  ensureFontsLoaded,
  applyViewMode,
  resolveFontFamily,
  createImageLayer,
  createImageActions,
  createSideDrawer,
  buildBubbles,
  fitBubbleFonts,
  renderTranslatedImageBlob,
  attachTooltip,
  attachBubbleToggle,
  createBadge,
  statusText,
} from "./overlay.js";
import { translateTexts, translateTextsWithByok, isRtl } from "./translate.js";
import { createSitesDrawer } from "./sites-drawer.js";
import { createChapterDownloader } from "./chapter-downloader.js";
import { createBatchDrawer } from "./batch-drawer.js";
import { hasScrapableSeriesChapters } from "./series-scanner.js";

const OWNER_ID = `mt-${Math.random().toString(36).slice(2, 10)}`;
const CACHE_PREFIX = "mt-cache-v38:";
const ANY_CACHE_PREFIX = /^mt-cache-v\d+:/;
const MAX_CACHE_ENTRIES = 30;
const LOOKAHEAD_PAGES = 2;
const BACKGROUND_PACE_MS = 120;
const BACKGROUND_PACE_LLM_MS = 350;

const state = {
  active: false,
  settings: null,
  root: null,
  badge: null,
  drawer: null,
  batchDrawer: null,
  batchWorkerActive: false,
  batchCheckTimer: null,
  sitesDrawer: null,
  sitesDrawerManuallyShown: false,
  viewMode: "translated",
  overlays: new Map(),
  inFlight: new Set(),
  inFlightPromises: new Map(),
  downloader: null,
  abort: null,
  pumping: false,
  repumpRequested: false,
  retryTimer: null,
  pendingCount: 0,
  lastHref: location.href,
  chapterContext: [],
  stopObserver: null,
};

function log(...args) {
  if (globalThis.__MT_DEBUG__) console.debug("[manga-translator]", ...args);
}

function cacheKey(url, from, to, size, engineTag = "local") {
  return `${CACHE_PREFIX}${engineTag}|${from}|${to}|${size}|${url}`;
}

async function readCache(key) {
  try {
    const stored = await chrome.storage.local.get(key);
    return stored[key] || null;
  } catch (error) {
    console.warn("[manga-translator] cache read failed:", error);
    return null;
  }
}

async function pruneCache({ evictFraction = 0 } = {}) {
  try {
    const all = await chrome.storage.local.get(null);
    const staleKeys = [];
    const currentEntries = [];
    for (const [k, v] of Object.entries(all)) {
      if (!ANY_CACHE_PREFIX.test(k)) continue;
      if (!k.startsWith(CACHE_PREFIX)) {
        staleKeys.push(k);
      } else {
        currentEntries.push([k, Number(v?.ts) || 0]);
      }
    }
    const toRemove = [...staleKeys];
    if (currentEntries.length > MAX_CACHE_ENTRIES || evictFraction > 0) {
      currentEntries.sort((a, b) => a[1] - b[1]);
      const keepLimit = evictFraction > 0
        ? Math.floor(currentEntries.length * (1 - evictFraction))
        : MAX_CACHE_ENTRIES;
      const dropCount = Math.max(0, currentEntries.length - keepLimit);
      for (let i = 0; i < dropCount; i++) toRemove.push(currentEntries[i][0]);
    }
    if (toRemove.length) await chrome.storage.local.remove(toRemove);
  } catch (error) {
    console.warn("[manga-translator] cache prune failed:", error);
  }
}

async function writeCache(key, value) {
  const stamped = { ...value, ts: Date.now() };
  try {
    await chrome.storage.local.set({ [key]: stamped });
  } catch (error) {
    // Handle chrome.storage.local QUOTA_BYTES (10MB) exceeded without failing page translation.
    console.warn("[manga-translator] cache write failed, pruning old entries:", error?.message || error);
    await pruneCache({ evictFraction: 0.6 });
    try {
      await chrome.storage.local.set({ [key]: stamped });
    } catch {
      // Never write a degraded cache entry with stripped inpaintDataUrl; skip caching instead.
      if (!stamped.inpaintDataUrl) {
        try {
          await chrome.storage.local.set({ [key]: stamped });
        } catch (inner) {
          console.warn("[manga-translator] cache skipped:", inner?.message || inner);
        }
      }
    }
  }
}

async function ensureSitesDrawer({ autoShow = true } = {}) {
  const [settings, allowList] = await Promise.all([
    state.settings ? Promise.resolve(state.settings) : getSettings(),
    getAllowList(),
  ]);
  setUiLang(settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  if (!state.sitesDrawer) {
    state.sitesDrawer = createSitesDrawer(settings, allowList);
  } else {
    state.sitesDrawer.sync({ settings, allowList });
  }
  if (autoShow) state.sitesDrawer.show();
}

function abortActiveChapterDownload() {
  state.downloader?.cancelDownload();
}

function ensureDownloader() {
  if (state.downloader) return state.downloader;
  state.downloader = createChapterDownloader({
    getSettings: () => state.settings || getSettings(),
    getOverlays: () => state.overlays,
    getInFlightPromises: () => state.inFlightPromises,
    getChapterContext: () => state.chapterContext,
    setChapterContext: (ctx) => {
      state.chapterContext = Array.isArray(ctx) ? ctx : [];
    },
    buildPunchedInpaintCanvas,
    fetchCleanBaseImage,
    loadImageElement,
    isRateLimitError,
    onStateChange: (offlineState) => {
      state.drawer?.setOfflineState?.(offlineState);
    },
  });
  return state.downloader;
}

async function ensureBatchDrawer() {
  if (state.batchWorkerActive) return;
  if (!state.settings) state.settings = await getSettings();
  setUiLang(state.settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  injectStyles();
  state.root = ensureRoot();
  setTheme(state.root);
  const downloader = ensureDownloader();
  if (!state.batchDrawer) {
    state.batchDrawer = createBatchDrawer(state.root, state.settings, {
      onOpenLibrary: () => downloader.openLibrary(),
    });
  } else {
    state.batchDrawer.setTheme(state.settings[PREFERENCE_KEY.UI_THEME]);
    state.batchDrawer.refreshSavedBadges();
  }
  state.batchDrawer.show();
  try {
    chrome.runtime.sendMessage(
      { target: "background", type: MESSAGE.BATCH_GET_STATE },
      (res) => {
        if (!chrome.runtime.lastError && res?.state) {
          state.batchDrawer?.syncBatchState(res.state);
        }
      },
    );
  } catch {}
}

function maybeShowBatchDrawerForCurrentPage() {
  if (!state.active || state.batchWorkerActive) {
    state.batchDrawer?.hide();
    return;
  }
  clearTimeout(state.batchCheckTimer);
  state.batchCheckTimer = null;

  if (hasScrapableSeriesChapters(document, location.href)) {
    void ensureBatchDrawer();
    return;
  }

  state.batchDrawer?.hide();
  // Re-check once after SPA hydration in case chapter links mount asynchronously.
  const checkHref = location.href;
  state.batchCheckTimer = setTimeout(() => {
    state.batchCheckTimer = null;
    if (!state.active || state.batchWorkerActive || location.href !== checkHref) return;
    if (classifyPageUrl(location.href) !== "reader" && hasScrapableSeriesChapters(document, location.href)) {
      void ensureBatchDrawer();
    }
  }, 850);
}

async function ensureReady() {
  if (state.batchWorkerActive) return;
  state.batchDrawer?.hide();
  if (state.settings && state.root && state.badge && state.drawer) {
    state.drawer?.show();
    state.drawer?.sync(state.settings, state.viewMode);
    state.downloader?.refreshStatus();
    if (state.sitesDrawer) {
      state.sitesDrawer.show();
      state.sitesDrawer.sync({ settings: state.settings });
    }
    return;
  }
  state.settings = await getSettings();
  pruneCache();
  setUiLang(state.settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  injectStyles();
  state.root = ensureRoot();
  setTheme(state.root);
  applyFontSettings(state.root, state.settings);
  if (!state.badge) {
    state.badge = createBadge(state.root);
    state.badge.show({
      status: STATUS.IDLE,
      text: t("translate"),
      action: { label: t("translate"), onClick: runAll },
    });
  }
  const downloader = ensureDownloader();
  if (!state.drawer) {
    state.drawer = createSideDrawer(state.root, state.settings, {
      onToChange: (value) => setSettings({ [PREFERENCE_KEY.TO_LANG]: value }),
      onViewChange: (mode) => {
        state.viewMode = mode === "original" ? "original" : "translated";
        applyViewMode(state.viewMode);
      },
      onFontSizeChange: (nextSize, { persist }) => {
        if (state.settings) state.settings[PREFERENCE_KEY.FONT_SIZE] = nextSize;
        if (state.root) applyFontSettings(state.root, state.settings);
        if (persist) setSettings({ [PREFERENCE_KEY.FONT_SIZE]: nextSize });
      },
      onOfflineDownload: () => downloader.startDownload({ resume: false }),
      onOfflineCancel: () => downloader.cancelDownload(),
      onOfflineResume: () => downloader.startDownload({ resume: true }),
      onOfflineRead: () => downloader.openReader(),
      onOfflineExportCbz: () => downloader.exportCbz(),
      onOfflineClear: () => downloader.clearChapter(),
      onOpenLibrary: () => downloader.openLibrary(),
    });
    downloader.refreshStatus();
  } else {
    state.drawer.show();
    state.drawer.sync(state.settings, state.viewMode);
    downloader.refreshStatus();
  }
}

function isRateLimitError(error) {
  const msg = String(error?.message || error || "");
  return /\b429\b|rate[\s-]*limit|quota/i.test(msg);
}

function showFailureStatus(error) {
  if (!state.badge) return;
  const msg = String(error?.message || error || "");
  const isLlmMode = state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "byok";
  if (isRateLimitError(error) && !isLlmMode) {
    state.badge.show({
      status: STATUS.FAILED,
      text: t("rateLimited"),
      detail: t("rateLimitedHint"),
      action: { label: t("retranslate"), onClick: runAll },
    });
    return;
  }
  setStatus(STATUS.FAILED, 0, msg);
}

function paceDelay(ms, signal) {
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

function setStatus(status, count = 0, detail = "") {
  if (!state.badge) return;
  state.badge.show({
    status,
    text: statusText(status, count),
    detail,
    action: status === STATUS.LOADING ? null : { label: t("retranslate"), onClick: runAll },
  });
}

async function removeCache(key) {
  try {
    await chrome.storage.local.remove(key);
  } catch (error) {
    console.warn("[manga-translator] cache remove failed:", error);
  }
}

function clearTargetOverlay(el) {
  const entry = state.overlays.get(el);
  if (!entry) return;
  entry.hideTooltip?.();
  entry.layerHandle?.destroy();
  el.removeAttribute("data-mt-owner");
  state.overlays.delete(el);
}

function liveTranslatedCount() {
  let count = 0;
  for (const [el, entry] of state.overlays) {
    if (el.isConnected && entry.hasBubbles !== false) count += 1;
  }
  return count;
}

function pruneDetachedOverlays() {
  for (const [el, entry] of state.overlays) {
    if (el.isConnected) continue;
    entry.hideTooltip?.();
    entry.layerHandle?.destroy();
    state.overlays.delete(el);
  }
}

function enterStandby() {
  abortActiveChapterDownload();
  state.abort?.abort();
  state.abort = null;
  clearTimeout(state.retryTimer);
  state.retryTimer = null;
  for (const [el, entry] of state.overlays) {
    entry.hideTooltip?.();
    entry.layerHandle?.destroy();
    el.removeAttribute("data-mt-owner");
  }
  state.overlays.clear();
  state.inFlight.clear();
  state.inFlightPromises.clear();
  state.pendingCount = 0;
  state.chapterContext = [];
  state.badge?.hide();
  state.drawer?.hide();
  if (state.active && !state.batchWorkerActive) {
    maybeShowBatchDrawerForCurrentPage();
  } else {
    state.batchDrawer?.hide();
  }
}

function handleRouteChangeIfNeeded() {
  if (state.batchWorkerActive) return false;
  if (normalizeChapterId(location.href) === normalizeChapterId(state.lastHref)) return false;
  state.lastHref = location.href;
  clearTimeout(state.batchCheckTimer);
  state.batchCheckTimer = null;
  state.batchDrawer?.resetForNewPage();
  abortActiveChapterDownload();
  state.abort?.abort();
  state.abort = new AbortController();
  clearTimeout(state.retryTimer);
  state.retryTimer = null;
  for (const [el, entry] of state.overlays) {
    entry.hideTooltip?.();
    entry.layerHandle?.destroy();
    el.removeAttribute("data-mt-owner");
  }
  state.overlays.clear();
  state.inFlight.clear();
  state.inFlightPromises.clear();
  state.pendingCount = 0;
  state.chapterContext = [];
  if (classifyPageUrl(location.href) === "non_reader") {
    state.badge?.hide();
    state.drawer?.hide();
    maybeShowBatchDrawerForCurrentPage();
  } else {
    state.batchDrawer?.hide();
    state.downloader?.refreshStatus();
  }
  return true;
}

async function retranslateTarget(target) {
  const existing = state.overlays.get(target.el);
  existing?.actions?.setLoading(true);
  try {
    await handleTarget(target, { force: true });
  } catch (error) {
    console.warn("[manga-translator] retranslate failed:", error);
    showFailureStatus(error);
    ensureActionOnlyOverlay(target, { failed: true, rateLimited: isRateLimitError(error) });
  }
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode image"));
    img.src = src;
  });
}

async function fetchCleanBaseImage(target) {
  try {
    const canvas = await elementToCanvas(target);
    // Probe whether canvas is clean (untainted) before returning.
    canvas.getContext("2d").getImageData(0, 0, 1, 1);
    return canvas;
  } catch {
    if (!target.url) throw new Error("Cannot export tainted canvas without URL");
    const response = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(
        { target: "background", type: MESSAGE.FETCH_IMAGE, payload: { imageUrl: target.url } },
        (res) => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else if (!res?.ok) reject(new Error(res?.error || "Image fetch failed"));
          else resolve(res);
        },
      );
    });
    return loadImageElement(response.dataUrl);
  }
}

async function downloadTarget(target) {
  const overlay = state.overlays.get(target.el);
  if (!overlay?.renderMeta) return;
  overlay.actions?.setDownloading(true);
  try {
    const { entries, sourceWidth, sourceHeight, inpaintDataUrl, restoredIndices } = overlay.renderMeta;
    const activeEntries = restoredIndices?.size
      ? entries.filter((_, i) => !restoredIndices.has(i))
      : entries;
    const baseSource = await fetchCleanBaseImage(target);
    let inpaintSource = inpaintDataUrl ? await loadImageElement(inpaintDataUrl) : null;
    if (inpaintSource && restoredIndices?.size) {
      inpaintSource = buildPunchedInpaintCanvas(inpaintSource, sourceWidth, sourceHeight, entries, restoredIndices);
    }
    await document.fonts?.ready?.catch(() => {});
    const fontFamily = resolveFontFamily(state.settings?.[PREFERENCE_KEY.FONT_FAMILY]);
    const blob = await renderTranslatedImageBlob(baseSource, inpaintSource, activeEntries, {
      sourceWidth,
      sourceHeight,
      fontFamily,
      fontSizeOverride: state.settings?.[PREFERENCE_KEY.FONT_SIZE],
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const idx = [...state.overlays.keys()].indexOf(target.el) + 1;
    link.href = url;
    link.download = `manga-translated-${idx || 1}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (error) {
    console.warn("[manga-translator] download failed:", error);
  } finally {
    overlay.actions?.setDownloading(false);
  }
}

function ensureActionOnlyOverlay(target, { failed = false, rateLimited = false } = {}) {
  const prev = state.overlays.get(target.el);
  if (prev) {
    prev.actions?.setLoading(false);
    prev.failed = Boolean(failed);
    prev.failedAt = failed ? Date.now() : 0;
    prev.retryAfterMs = rateLimited ? 30_000 : 6_000;
    return;
  }
  const layerHandle = createImageLayer(target.el, state.settings);
  const { layer } = layerHandle;
  const container = document.createElement("div");
  container.style.cssText = `position:absolute;inset:0;pointer-events:none;`;
  container.dataset.mtOverlay = OWNER_ID;
  const actions = createImageActions(container, {
    onRetranslate: () => retranslateTarget(target),
    showDownload: false,
    showRetranslate: Boolean(state.settings?.[PREFERENCE_KEY.SHOW_RETRANSLATE_BUTTON] ?? true),
  });
  layer.appendChild(container);
  markTarget(target.el, OWNER_ID);
  state.overlays.set(target.el, {
    container,
    layerHandle,
    hideTooltip: null,
    actions,
    hasBubbles: false,
    failed: Boolean(failed),
    failedAt: failed ? Date.now() : 0,
    retryAfterMs: rateLimited ? 30_000 : 6_000,
    signature: targetSignature(target),
    renderMeta: null,
  });
}

async function handleTarget(target, { force = false, background = false } = {}) {
  const { settings } = state;
  const from = settings[PREFERENCE_KEY.FROM_LANG];
  const to = settings[PREFERENCE_KEY.TO_LANG];
  const minSide = MIN_LENGTH_OF_IMAGE_MOBILE;
  const sig = targetSignature(target);

  const existing = state.overlays.get(target.el);
  if (!force && existing && existing.signature === sig && !existing.failed) return;
  if (!force && existing?.failed && Date.now() - (existing.failedAt || 0) < (existing.retryAfterMs || 6000)) return;
  if (!force && !isTargetReady(target)) return;
  if (state.inFlight.has(target.el)) return;
  state.inFlight.add(target.el);

  const run = async () => {
    const canvas = await elementToCanvas(target);
    if (Math.max(canvas.width, canvas.height) < MIN_LENGTH_OF_IMAGE && canvas.width < minSide) {
      log("skip: too small", canvas.width, canvas.height);
      return;
    }
    const scaled = downscale(canvas);
    const engineMode = state.settings[PREFERENCE_KEY.ENGINE_MODE] || "local";
    const useLlm = engineMode === "byok";
    const bubblesOnly = Boolean(state.settings[PREFERENCE_KEY.BUBBLES_ONLY]);
    const aiInpainting = state.settings[PREFERENCE_KEY.AI_INPAINTING] !== false;
    const inpaintTag = aiInpainting ? "lama" : "fast";
    const tone = state.settings[PREFERENCE_KEY.BYOK_TONE] || "casual";
    const glossaryHash = useLlm ? glossaryFingerprint(state.settings[PREFERENCE_KEY.BYOK_GLOSSARY] || "") : "0";
    const engineTag = useLlm
      ? `llm:${state.settings[PREFERENCE_KEY.BYOK_PROVIDER] || "groq"}:${state.settings[PREFERENCE_KEY.BYOK_MODEL] || ""}:${tone}:g${glossaryHash}:${bubblesOnly ? "b" : "a"}:${inpaintTag}`
      : bubblesOnly
        ? `local:bubbles:${inpaintTag}`
        : `local:${inpaintTag}`;

    let dataUrl = null;
    try {
      dataUrl = toDataUrl(scaled);
    } catch (error) {
      // Cross-origin <img> taints canvas; background service worker will fetch it via host_permissions.
      if (!target.url) throw error;
      log("canvas tainted, falling back to background fetch", target.url, error?.message);
    }

    const key = target.url ? cacheKey(target.url, from, to, `${scaled.width}x${scaled.height}`, engineTag) : null;
    if (force && key) await removeCache(key);
    const cached = !force && key ? await readCache(key) : null;
    if (cached) {
      const entries = Array.isArray(cached) ? cached : cached.entries;
      drawOverlay(target, entries, {
        sourceWidth: cached.sourceWidth || scaled.width,
        sourceHeight: cached.sourceHeight || scaled.height,
        inpaintDataUrl: cached.inpaintDataUrl || null,
        signature: sig,
      });
      return;
    }

    state.pendingCount += 1;
    if (!background || liveTranslatedCount() === 0) {
      setStatus(STATUS.LOADING);
    }

    try {
      // Both engines share the same local ONNX Bubble AI + PaddleOCR + inpainting pipeline;
      // Engine 2 ("Local OCR + LLM Translate") sends only the extracted 1-page text JSON to the LLM.
      const ocr = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage(
          {
            target: "background",
            type: MESSAGE.OFFSCREEN_OCR,
            payload: {
              dataUrl,
              imageUrl: dataUrl ? undefined : target.url,
              width: scaled.width,
              height: scaled.height,
              sourceLang: from,
              bubblesOnly,
              aiInpainting,
              progressiveAiInpaint: true,
            },
          },
          (response) => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else if (!response?.ok) reject(new Error(response?.error || "OCR failed"));
            else resolve(response.result);
          },
        );
      });

      if (!ocr.bubbles.length) {
        if (force) clearTargetOverlay(target.el);
        ensureActionOnlyOverlay(target);
        return;
      }

      // Overlap background LaMa-Manga WebGPU refinement with Google/LLM network translation.
      const refinePromise = ocr.inpaintJobId
        ? new Promise((resolve) => {
            chrome.runtime.sendMessage(
              {
                target: "background",
                type: MESSAGE.OFFSCREEN_INPAINT_REFINE,
                payload: { inpaintJobId: ocr.inpaintJobId },
              },
              (response) => {
                if (chrome.runtime.lastError || !response?.ok) resolve(null);
                else resolve(response.inpaintDataUrl || null);
              },
            );
          })
        : null;

      const translated = useLlm
        ? await translateTextsWithByok(ocr.bubbles, {
            from,
            to,
            previousContext: state.chapterContext,
            signal: state.abort?.signal,
          })
        : await translateTexts(ocr.bubbles, { from, to, signal: state.abort?.signal });

      const sourceWidth = ocr.sourceWidth || scaled.width;
      const sourceHeight = ocr.sourceHeight || scaled.height;
      const inpaintDataUrl = ocr.inpaintDataUrl || null;

      if (useLlm && translated.length) {
        // Keep last 6 dialogue pairs from this page as lightweight cross-page chapter context.
        const pagePairs = translated
          .filter((b) => b.style !== "sfx" && b.text && b.translated)
          .map((b) => ({ s: b.text, t: b.translated }));
        if (pagePairs.length) {
          state.chapterContext = pagePairs.slice(-6);
        }
      }

      if (!target.el.isConnected || location.href !== state.lastHref) return;
      if (force) clearTargetOverlay(target.el);

      const expectedHref = state.lastHref;
      let refineTask = null;
      if (refinePromise) {
        refineTask = refinePromise
          .then(async (refinedUrl) => {
            const finalUrl = refinedUrl || inpaintDataUrl;
            if (refinedUrl && target.el.isConnected && location.href === expectedHref) {
              const cur = state.overlays.get(target.el);
              if (cur && cur.signature === sig) {
                await cur.upgradeInpaint?.(refinedUrl);
              }
            }
            if (key && (!finalUrl || finalUrl.length < 500_000)) {
              writeCache(key, { entries: translated, inpaintDataUrl: finalUrl, sourceWidth, sourceHeight });
            }
            return finalUrl;
          })
          .finally(() => {
            const cur = state.overlays.get(target.el);
            if (cur && cur.refinePromise === refineTask) {
              cur.refining = false;
              cur.refinePromise = null;
            }
          });
      } else if (key && (!inpaintDataUrl || inpaintDataUrl.length < 500_000)) {
        writeCache(key, { entries: translated, inpaintDataUrl, sourceWidth, sourceHeight });
      }

      drawOverlay(target, translated, {
        sourceWidth,
        sourceHeight,
        inpaintDataUrl,
        signature: sig,
        refinePromise: refineTask,
      });
    } finally {
      state.pendingCount = Math.max(0, state.pendingCount - 1);
      pruneDetachedOverlays();
      const translatedCount = liveTranslatedCount();
      if (!state.pendingCount) setStatus(STATUS.DONE, translatedCount);
    }
  };

  const task = run();
  state.inFlightPromises.set(target.el, task);
  try {
    return await task;
  } finally {
    state.inFlight.delete(target.el);
    state.inFlightPromises.delete(target.el);
  }
}

export function buildPunchedInpaintCanvas(inpaintImg, sourceWidth, sourceHeight, entries, restoredIndices) {
  const canvas = document.createElement("canvas");
  canvas.width = sourceWidth;
  canvas.height = sourceHeight;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(inpaintImg, 0, 0, sourceWidth, sourceHeight);
  for (const idx of restoredIndices) {
    const e = entries[idx];
    if (!e) continue;
    const pad = e.style === "halo" || e.style === "sfx" ? 12 : 6;
    const x = Math.max(0, Math.floor(e.x - pad));
    const y = Math.max(0, Math.floor(e.y - pad));
    const w = Math.min(sourceWidth - x, Math.ceil(e.width + pad * 2));
    const h = Math.min(sourceHeight - y, Math.ceil(e.height + pad * 2));
    ctx.clearRect(x, y, w, h);
  }
  return canvas;
}

function drawOverlay(
  target,
  entries,
  { sourceWidth, sourceHeight, inpaintDataUrl = null, signature = "", refinePromise = null },
) {
  clearTargetOverlay(target.el);
  const settings = state.settings;
  const layerHandle = createImageLayer(target.el, state.settings);
  const { layer } = layerHandle;
  const scaleX = layer.clientWidth / sourceWidth;
  const scaleY = layer.clientHeight / sourceHeight;
  const container = document.createElement("div");
  container.style.cssText = `position:absolute;inset:0;pointer-events:none;`;
  container.dataset.mtOverlay = OWNER_ID;

  let maskNode = null;
  let loadedInpaintImg = null;
  let activeInpaintUrl = inpaintDataUrl;
  if (activeInpaintUrl) {
    const maskImg = document.createElement("img");
    maskImg.className = "mt-inpaint";
    maskImg.dataset.mtOwner = OWNER_ID;
    maskImg.src = activeInpaintUrl;
    maskImg.alt = "";
    container.appendChild(maskImg);
    maskNode = maskImg;
  }

  const restoredIndices = new Set();
  const syncInpaintMask = async () => {
    if (!activeInpaintUrl || !maskNode) return;
    if (!loadedInpaintImg) {
      try {
        loadedInpaintImg = await loadImageElement(activeInpaintUrl);
      } catch {
        return;
      }
    }
    const punched = buildPunchedInpaintCanvas(loadedInpaintImg, sourceWidth, sourceHeight, entries, restoredIndices);
    punched.className = "mt-inpaint";
    punched.dataset.mtOwner = OWNER_ID;
    maskNode.replaceWith(punched);
    maskNode = punched;
  };

  const items = entries.map((entry) => ({
    text: entry.translated || entry.text,
    source: entry.text,
    srcX: entry.x,
    srcY: entry.y,
    srcWidth: entry.width,
    srcHeight: entry.height,
    srcGlyphHeight: entry.glyphHeight || 0,
    x: inpaintDataUrl ? entry.x * scaleX : Math.max(0, entry.x * scaleX - 2),
    y: inpaintDataUrl ? entry.y * scaleY : Math.max(0, entry.y * scaleY - 2),
    width: inpaintDataUrl ? Math.max(entry.width * scaleX, 20) : Math.max(entry.width * scaleX + 4, 24),
    height: inpaintDataUrl ? Math.max(entry.height * scaleY, 16) : Math.max(entry.height * scaleY + 4, 18),
    glyphHeight: (entry.glyphHeight || 0) * scaleY,
    weight: entry.weight || "normal",
    italic: Boolean(entry.italic),
    isUpper: Boolean(entry.isUpper),
    emphasisUpper: Boolean(entry.emphasisUpper),
    contour: Array.isArray(entry.contour) ? entry.contour : null,
    shape: entry.shape || "rect",
    angleDeg: Number(entry.angleDeg) || 0,
    isLarge: Boolean(entry.isLarge),
    style: entry.style || "normal",
    color: entry.color || null,
    rtl: isRtl(settings[PREFERENCE_KEY.TO_LANG]),
    toLang: settings[PREFERENCE_KEY.TO_LANG],
  }));

  buildBubbles(container, items, settings, {
    inpaint: Boolean(inpaintDataUrl),
    sourceWidth,
    sourceHeight,
    layerWidth: layer.clientWidth,
    layerHeight: layer.clientHeight,
  });
  const actions = createImageActions(container, {
    onRetranslate: () => retranslateTarget(target),
    onDownload: () => downloadTarget(target),
    showDownload: Boolean(settings[PREFERENCE_KEY.SHOW_DOWNLOAD_BUTTON] ?? true),
    showRetranslate: Boolean(settings[PREFERENCE_KEY.SHOW_RETRANSLATE_BUTTON] ?? true),
  });

  layer.dataset.view = state.viewMode;
  layer.appendChild(container);
  const refitOverlayFonts = () => {
    if (!container.isConnected) return;
    const curSettings = state.settings || settings;
    const curFamily = resolveFontFamily(curSettings[PREFERENCE_KEY.FONT_FAMILY]);
    fitBubbleFonts(container, {
      fontSizeOverride: curSettings[PREFERENCE_KEY.FONT_SIZE],
      fontFamily: curFamily,
    });
  };
  let resizeFitFrame = 0;
  layerHandle.setOnResize(() => {
    if (resizeFitFrame) return;
    resizeFitFrame = requestAnimationFrame(() => {
      resizeFitFrame = 0;
      refitOverlayFonts();
    });
  });
  const fontKey = settings[PREFERENCE_KEY.FONT_FAMILY];
  const resolvedFamily = resolveFontFamily(fontKey);
  refitOverlayFonts();
  const primary = resolvedFamily.split(",")[0]?.trim();
  const loaders = [ensureFontsLoaded(fontKey), document.fonts?.ready];
  if (primary && document.fonts?.load) {
    loaders.push(
      document.fonts.load(`400 16px ${primary}`).catch(() => {}),
      document.fonts.load(`italic 400 16px ${primary}`).catch(() => {}),
      document.fonts.load(`700 16px ${primary}`).catch(() => {}),
    );
  }
  Promise.all(loaders).then(refitOverlayFonts).catch(() => {});
  markTarget(target.el, OWNER_ID);

  const hideTooltip = attachTooltip(container);
  attachBubbleToggle(container, (idx, isOriginal) => {
    if (isOriginal) restoredIndices.add(idx);
    else restoredIndices.delete(idx);
    hideTooltip();
    syncInpaintMask();
  });
  const overlayRecord = {
    container,
    layerHandle,
    hideTooltip,
    actions,
    hasBubbles: true,
    refining: Boolean(refinePromise),
    refinePromise: refinePromise || null,
    signature: signature || targetSignature(target),
    renderMeta: { entries, sourceWidth, sourceHeight, inpaintDataUrl: activeInpaintUrl, restoredIndices },
    upgradeInpaint: async (nextDataUrl) => {
      if (!nextDataUrl || !container.isConnected) return;
      try {
        const preloaded = await loadImageElement(nextDataUrl);
        if (!container.isConnected) return;
        activeInpaintUrl = nextDataUrl;
        loadedInpaintImg = preloaded;
        overlayRecord.renderMeta.inpaintDataUrl = nextDataUrl;
        if (restoredIndices.size > 0) {
          await syncInpaintMask();
        } else if (maskNode && maskNode.tagName === "IMG") {
          maskNode.src = nextDataUrl;
        } else if (maskNode) {
          const freshImg = document.createElement("img");
          freshImg.className = "mt-inpaint";
          freshImg.dataset.mtOwner = OWNER_ID;
          freshImg.src = nextDataUrl;
          freshImg.alt = "";
          maskNode.replaceWith(freshImg);
          maskNode = freshImg;
        }
      } catch {
        // Keep fast inpaint if upgraded mask fails to decode.
      }
    },
  };
  state.overlays.set(target.el, overlayRecord);
}

function findViewportAnchorIndex(targets) {
  if (!targets.length) return -1;
  const vh = window.innerHeight || 800;
  let bestIdx = 0;
  let bestVisible = -1;
  let nearestIdx = 0;
  let nearestDist = Infinity;

  for (let i = 0; i < targets.length; i++) {
    const rect = targets[i].el.getBoundingClientRect();
    const visibleH = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
    if (visibleH > bestVisible) {
      bestVisible = visibleH;
      bestIdx = i;
    }
    const centerDist = Math.abs((rect.top + rect.bottom) / 2 - vh * 0.38);
    if (centerDist < nearestDist) {
      nearestDist = centerDist;
      nearestIdx = i;
    }
  }
  return bestVisible > 0 ? bestIdx : nearestIdx;
}

// Pick the highest-priority untranslated target in the active viewport window:
// current page first, then next LOOKAHEAD_PAGES (3) pages ahead, then 1 page behind.
function pickNextWindowTarget() {
  const all = collectAllTargets();
  if (!all.length) return { target: null, hasUnready: false, total: 0 };

  const anchor = findViewportAnchorIndex(all);
  const order = [];
  for (let d = 0; d <= LOOKAHEAD_PAGES; d++) {
    if (anchor + d < all.length) order.push(anchor + d);
  }
  if (anchor - 1 >= 0) order.push(anchor - 1);

  let hasUnready = false;
  for (const idx of order) {
    const candidate = all[idx];
    if (state.inFlight.has(candidate.el)) continue;
    const existing = state.overlays.get(candidate.el);
    const sig = targetSignature(candidate);
    if (existing && existing.signature === sig) {
      const canRetryFailed = existing.failed && Date.now() - (existing.failedAt || 0) >= (existing.retryAfterMs || 6000);
      if (!canRetryFailed) continue;
    }
    if (!isTargetReady(candidate)) {
      hasUnready = true;
      continue;
    }
    return { target: candidate, isAnchor: idx === anchor, hasUnready, total: all.length };
  }
  return { target: null, isAnchor: false, hasUnready, total: all.length };
}

function scheduleRetryIfUnready() {
  if (state.retryTimer || !state.active) return;
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null;
    pumpWindow();
  }, 600);
}

async function pumpWindow() {
  if (!state.active || state.batchWorkerActive) return;
  handleRouteChangeIfNeeded();
  pruneDetachedOverlays();

  const urlKind = classifyPageUrl(location.href);
  if (urlKind === "non_reader") {
    enterStandby();
    return;
  }
  if (urlKind === "unknown") {
    const probe = collectAllTargets();
    if (!shouldTranslatePage(location.href, probe)) {
      enterStandby();
      return;
    }
  }

  if (state.pumping) {
    state.repumpRequested = true;
    return;
  }
  await ensureReady();
  if (!state.abort || state.abort.signal.aborted) {
    state.abort = new AbortController();
  }
  state.pumping = true;
  state.repumpRequested = false;
  let hadFailure = false;

  try {
    while (state.active && !state.abort.signal.aborted) {
      if (handleRouteChangeIfNeeded()) {
        if (classifyPageUrl(location.href) === "non_reader") {
          enterStandby();
          break;
        }
        continue;
      }
      pruneDetachedOverlays();
      const { target, isAnchor, hasUnready, total } = pickNextWindowTarget();
      if (!target) {
        if (hasUnready) scheduleRetryIfUnready();
        const translatedCount = liveTranslatedCount();
        if (total === 0 && !translatedCount && !hadFailure) {
          state.badge?.show({ status: STATUS.IDLE, text: t("noImages"), action: { label: t("retranslate"), onClick: runAll } });
        } else if (translatedCount > 0 && !state.pendingCount) {
          setStatus(STATUS.DONE, translatedCount);
        }
        break;
      }

      try {
        if (!isAnchor) {
          const paceMs = state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "byok"
            ? BACKGROUND_PACE_LLM_MS
            : BACKGROUND_PACE_MS;
          await paceDelay(paceMs, state.abort?.signal);
        }
        await handleTarget(target, { background: !isAnchor });
      } catch (error) {
        if (error?.name === "AbortError") break;
        hadFailure = true;
        console.warn("[manga-translator] target failed:", error);
        ensureActionOnlyOverlay(target, { failed: true, rateLimited: isRateLimitError(error) });
        showFailureStatus(error);
      }
    }
  } finally {
    state.pumping = false;
    if (state.repumpRequested && state.active) {
      state.repumpRequested = false;
      pumpWindow();
    }
  }
}

async function isSiteTranslationEnabled(host, settings) {
  if (!host) return false;
  const activeSettings = settings || state.settings || (await getSettings());
  if (isComicReaderHost(host, activeSettings?.[PREFERENCE_KEY.CUSTOM_SITES])) return true;
  return isAllowed(host);
}

async function runAll() {
  await startObserving();
  if (!state.active) {
    const host = hostOf(location.href);
    const allowed = host ? await isSiteTranslationEnabled(host) : false;
    if (!allowed) {
      log("site not enabled:", host);
      return;
    }
    state.active = true;
  }
  if (classifyPageUrl(location.href) === "non_reader") {
    enterStandby();
    return;
  }
  if (state.abort) state.abort.abort();
  state.abort = new AbortController();
  clearTimeout(state.retryTimer);
  state.retryTimer = null;

  // Clear overlays on manual Re-translate so the visible window + lookahead re-runs fresh.
  for (const [el, entry] of state.overlays) {
    entry.hideTooltip?.();
    entry.layerHandle?.destroy();
    el.removeAttribute("data-mt-owner");
  }
  state.overlays.clear();
  state.chapterContext = [];
  await pumpWindow();
}

async function stopAll() {
  state.active = false;
  state.batchWorkerActive = false;
  clearTimeout(state.batchCheckTimer);
  state.batchCheckTimer = null;
  abortActiveChapterDownload();
  state.abort?.abort();
  state.abort = null;
  clearTimeout(state.retryTimer);
  state.retryTimer = null;
  for (const [el, entry] of state.overlays) {
    entry.hideTooltip?.();
    entry.layerHandle?.destroy();
    el.removeAttribute("data-mt-owner");
  }
  state.overlays.clear();
  state.inFlight.clear();
  state.inFlightPromises.clear();
  state.pendingCount = 0;
  state.chapterContext = [];
  state.badge?.hide();
  state.drawer?.hide();
  state.batchDrawer?.hide();
}

async function startObserving() {
  if (state.stopObserver) return;
  const onNavOrViewport = () => {
    if (!state.active || state.batchWorkerActive) return;
    handleRouteChangeIfNeeded();
    pruneDetachedOverlays();
    pumpWindow();
  };
  const stopViewport = observeViewportChanges(onNavOrViewport);
  // Catch SPA history.pushState / replaceState navigations even if DOM settled before URL changed.
  const hrefPoll = setInterval(() => {
    if (
      state.active &&
      !state.batchWorkerActive &&
      normalizeChapterId(location.href) !== normalizeChapterId(state.lastHref)
    ) {
      onNavOrViewport();
    }
  }, 500);
  window.addEventListener("popstate", onNavOrViewport);
  window.addEventListener("hashchange", onNavOrViewport);
  state.stopObserver = () => {
    stopViewport();
    clearInterval(hrefPoll);
    window.removeEventListener("popstate", onNavOrViewport);
    window.removeEventListener("hashchange", onNavOrViewport);
  };
}

async function boot() {
  const host = hostOf(location.href);
  if (!host) return;
  const settings = await getSettings();
  if (settings[PREFERENCE_KEY.SHOW_SITES_SIDEBAR] !== false) {
    await ensureSitesDrawer({ autoShow: true });
  }
  if (!(await isSiteTranslationEnabled(host, settings))) return;
  state.active = true;
  await startObserving();
  await pumpWindow();
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "content") return false;
  if (message.type === MESSAGE.TOGGLE_SITE) {
    stopAll().then(() => sendResponse({ ok: true, active: false }));
    return true;
  }
  if (message.type === MESSAGE.GET_STATE) {
    sendResponse({ ok: true, active: state.active, overlays: state.overlays.size });
    return false;
  }
  if (message.type === MESSAGE.CANCEL_ALL) {
    stopAll().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === MESSAGE.TOGGLE_SITES_DRAWER) {
    ensureSitesDrawer({ autoShow: true })
      .then(() => {
        state.sitesDrawerManuallyShown = true;
        state.sitesDrawer.toggle();
        sendResponse({ ok: true, open: state.sitesDrawer.isOpen() });
      })
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message.type === MESSAGE.BATCH_STATE_UPDATE) {
    state.batchDrawer?.syncBatchState(message.payload);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === MESSAGE.BATCH_RUN_CHAPTER) {
    const payload = message.payload || {};
    const jobId = String(payload.jobId || "");
    const chapterId = String(payload.chapterId || "");
    const overrideMeta = payload.overrideMeta || null;
    sendResponse({ ok: true, accepted: true });

    state.batchWorkerActive = true;
    state.abort?.abort();
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
    state.badge?.hide();
    state.drawer?.hide();
    state.batchDrawer?.hide();

    const sendBatchProgress = (progressPayload) => {
      try {
        chrome.runtime.sendMessage({
          target: "background",
          type: MESSAGE.BATCH_CHAPTER_PROGRESS,
          payload: { jobId, chapterId, ...progressPayload },
        });
      } catch {}
    };

    (async () => {
      try {
        state.settings = await getSettings();
        setUiLang(state.settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
        injectStyles();
        state.root = ensureRoot();
        setTheme(state.root);
        applyFontSettings(state.root, state.settings);
        const downloader = ensureDownloader();
        const result = await downloader.startDownload({
          resume: true,
          silentUnload: true,
          retryEmptyDiscovery: true,
          overrideChapterId: chapterId,
          overrideMeta,
          onProgress: (p) => {
            sendBatchProgress({
              phase: p?.phase || "",
              completedPages: Number(p?.completedPages) || 0,
              pageCount: Number(p?.pageCount) || 0,
              error: p?.error || "",
            });
          },
        });
        sendBatchProgress({ final: true, ...result });
      } catch (err) {
        sendBatchProgress({
          final: true,
          ok: false,
          status: "failed",
          error: String(err?.message || err || "Worker download failed"),
        });
      } finally {
        state.batchWorkerActive = false;
      }
    })();
    return false;
  }
  return false;
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === "local") {
    if (changes[PREFERENCE_KEY.BYOK_GLOSSARY] || changes[PREFERENCE_KEY.CUSTOM_SITES]) {
      const fresh = await getSettings();
      if (state.settings || changes[PREFERENCE_KEY.BYOK_GLOSSARY]) state.settings = fresh;
      if (changes[PREFERENCE_KEY.CUSTOM_SITES]) {
        state.sitesDrawer?.sync({ settings: fresh });
        if (!state.active) {
          const host = hostOf(location.href);
          if (host && (await isSiteTranslationEnabled(host, fresh))) {
            state.active = true;
            await startObserving();
            await pumpWindow();
          }
        }
      }
    }
    return;
  }
  if (area !== "sync") return;
  if (changes[PREFERENCE_KEY.SHOW_SITES_SIDEBAR]) {
    const showSidebar = changes[PREFERENCE_KEY.SHOW_SITES_SIDEBAR].newValue !== false;
    if (state.settings) state.settings[PREFERENCE_KEY.SHOW_SITES_SIDEBAR] = showSidebar;
    if (showSidebar) {
      await ensureSitesDrawer({ autoShow: true });
    } else {
      state.sitesDrawerManuallyShown = false;
      state.sitesDrawer?.hide();
    }
  }
  if (changes[PREFERENCE_KEY.UI_THEME]) {
    const theme = changes[PREFERENCE_KEY.UI_THEME].newValue;
    if (state.settings) state.settings[PREFERENCE_KEY.UI_THEME] = theme;
    state.drawer?.setTheme(theme);
    state.batchDrawer?.setTheme(theme);
    state.sitesDrawer?.setTheme(theme);
  }
  if (changes[PREFERENCE_KEY.ALLOW_LIST] || changes[PREFERENCE_KEY.PINNED_SITES] || changes[PREFERENCE_KEY.HIDDEN_SITES]) {
    if (state.sitesDrawer) {
      const [fresh, allowList] = await Promise.all([getSettings(), getAllowList()]);
      if (state.settings) state.settings = fresh;
      state.sitesDrawer.sync({ settings: fresh, allowList });
    }
  }
  if (changes[PREFERENCE_KEY.ALLOW_LIST]) {
    const host = hostOf(location.href);
    const allowed = host ? await isSiteTranslationEnabled(host) : false;
    if (!allowed && state.active) {
      await stopAll();
      return;
    }
  }
  if (
    changes[PREFERENCE_KEY.TO_LANG] ||
    changes[PREFERENCE_KEY.FROM_LANG] ||
    changes[PREFERENCE_KEY.ENGINE_MODE] ||
    changes[PREFERENCE_KEY.BYOK_PROVIDER] ||
    changes[PREFERENCE_KEY.BYOK_MODEL] ||
    changes[PREFERENCE_KEY.BYOK_TONE] ||
    changes[PREFERENCE_KEY.BUBBLES_ONLY]
  ) {
    const host = hostOf(location.href);
    const allowed = host ? await isSiteTranslationEnabled(host) : false;
    state.settings = null;
    if (!state.active || !allowed) return;
    await stopAll();
    state.active = true;
    await runAll();
    return;
  }
  if (changes[PREFERENCE_KEY.BYOK_API_KEY] || changes[PREFERENCE_KEY.BYOK_BASE_URL]) {
    state.settings = await getSettings();
  }
  if (changes[PREFERENCE_KEY.FONT_SIZE] || changes[PREFERENCE_KEY.FONT_FAMILY]) {
    state.settings = await getSettings();
    if (state.root) applyFontSettings(state.root, state.settings);
    state.drawer?.sync(state.settings, state.viewMode);
  }
  if (changes[PREFERENCE_KEY.SHOW_DOWNLOAD_BUTTON] || changes[PREFERENCE_KEY.SHOW_RETRANSLATE_BUTTON]) {
    state.settings = await getSettings();
    const showDownload = Boolean(state.settings[PREFERENCE_KEY.SHOW_DOWNLOAD_BUTTON]);
    const showRetranslate = Boolean(state.settings[PREFERENCE_KEY.SHOW_RETRANSLATE_BUTTON]);
    for (const entry of state.overlays.values()) {
      entry.actions?.updateVisibility({
        showDownload: entry.hasBubbles ? showDownload : false,
        showRetranslate,
      });
    }
  }
  if (changes[PREFERENCE_KEY.SYSTEM_LANGUAGE]) {
    state.settings = await getSettings();
    setUiLang(state.settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
    for (const entry of state.overlays.values()) entry.actions?.refreshLabels();
    state.drawer?.refreshLabels();
    state.batchDrawer?.refreshLabels();
    state.sitesDrawer?.refreshLabels();
    pruneDetachedOverlays();
    const translatedCount = liveTranslatedCount();
    if (state.pendingCount > 0) setStatus(STATUS.LOADING);
    else if (translatedCount > 0) setStatus(STATUS.DONE, translatedCount);
  }
  if (changes[PREFERENCE_KEY.SHOULD_SHOW_TOOLTIPS]) {
    const enabled = Boolean(changes[PREFERENCE_KEY.SHOULD_SHOW_TOOLTIPS].newValue);
    if (state.settings) state.settings[PREFERENCE_KEY.SHOULD_SHOW_TOOLTIPS] = enabled;
    for (const entry of state.overlays.values()) {
      entry.hideTooltip?.();
      for (const bubble of entry.container.querySelectorAll(".mt-bubble")) {
        if (!enabled) {
          if (bubble.dataset.original) bubble.dataset.originalSaved = bubble.dataset.original;
          delete bubble.dataset.original;
        } else if (bubble.dataset.originalSaved) {
          bubble.dataset.original = bubble.dataset.originalSaved;
        }
      }
    }
  }
});

boot().catch((error) => log("boot failed", error));
