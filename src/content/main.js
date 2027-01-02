// Content-script orchestrator: detect -> OCR -> translate -> overlay.
import {
  MESSAGE,
  PREFERENCE_KEY,
  STATUS,
  MIN_LENGTH_OF_IMAGE,
  MIN_LENGTH_OF_IMAGE_MOBILE,
  computeScaledDimensions,
} from "../shared/consts.js";
import { hostOf, getSettings, setSettings } from "../shared/storage.js";
import { resolveSiteFeatures } from "../shared/site-features.js";
import { isKnownComicHost, readerSourceLang } from "../shared/sites.js";
import { textDetectorKind } from "../shared/ocr-detectors.js";
import { recognitionKind } from "../shared/ocr-recognition.js";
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
import { normalizeChapterId, normalizeChapterMode } from "../shared/chapter-db.js";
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
import { translateTexts, translateTextsWithByok, isRtl, googleTranslationCoolingDown, liveGoogleCooldowns } from "./translate.js";
import { createLiveGoogleWindow, createLiveImageWindow, prefetchExclusion, proxyCandidate } from "./live-google-window.js";
import { createLiveLlmPipeline } from "./live-google-pipeline.js";
import { createLiveLlmPacing } from "./live-llm-pacing.js";
import { createChapterDownloader } from "./chapter-downloader.js";
import { createYomichiTracker } from "./yomichi-tracker.js";
import { createPositionTracker } from "./yomichi-position.js";
import { createBatchDrawer } from "./batch-drawer.js";
import { createLiveProfile } from "./live-profile.js";
import { createRecovery } from "./live-google-recovery.js";
import { createStartupPriority } from "./live-startup-priority.js";
import { hasScrapableSeriesChapters } from "./series-scanner.js";

const OWNER_ID = `mt-${Math.random().toString(36).slice(2, 10)}`;
const CACHE_PREFIX = "mt-cache-v40:";
const ANY_CACHE_PREFIX = /^mt-cache-v\d+:/;
const MAX_CACHE_ENTRIES = 30;
const LOOKAHEAD_PAGES = 2;
const LIVE_IMAGE_LOOKAHEAD = LOOKAHEAD_PAGES + 1;
const BACKGROUND_PACE_MS = 120;
const GOOGLE_COOLDOWN_START_GAP_MS = 1_000;
const BACKGROUND_PACE_LLM_MS = 350;

const state = {
  available: false,
  yomichi: false,
  active: false,
  settings: null,
  root: null,
  badge: null,
  drawer: null,
  batchDrawer: null,
  batchWorkerActive: false,
  batchCheckTimer: null,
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

function cachePrefix(from, to, engineTag) {
  // Keep the previous cache keys for sources whose models haven't changed.
  const source = recognitionKind(from) === "zh" ? `${from}-rec-v6-small`
    : textDetectorKind(from) === "tiny" ? `${from}-v6-tiny` : from;
  return `${CACHE_PREFIX}${engineTag}|${source}|${to}|`;
}

function cacheKey(url, from, to, size, engineTag = "local") {
  return `${cachePrefix(from, to, engineTag)}${size}|${url}`;
}

function googleCacheTag(bubblesOnly, inpaintTag) {
  return bubblesOnly ? `local:bubbles:${inpaintTag}` : `local:${inpaintTag}`;
}

function liveCacheTag(settings, useLlm, bubblesOnly, inpaintTag) {
  if (!useLlm) return googleCacheTag(bubblesOnly, inpaintTag);
  const tone = settings[PREFERENCE_KEY.BYOK_TONE] || "casual";
  const glossaryHash = glossaryFingerprint(settings[PREFERENCE_KEY.BYOK_GLOSSARY] || "");
  return `llm:${settings[PREFERENCE_KEY.BYOK_PROVIDER] || "groq"}:${settings[PREFERENCE_KEY.BYOK_MODEL] || ""}:${tone}:g${glossaryHash}:${bubblesOnly ? "b" : "a"}:${inpaintTag}`;
}

function offerStartupImage(images, all, anchor, visible, byok) {
  const { el } = all[anchor];
  const settings = state.settings;
  const from = readerSourceLang(settings[PREFERENCE_KEY.FROM_LANG], location.hostname);
  const to = settings[PREFERENCE_KEY.TO_LANG];
  const tag = liveCacheTag(settings, byok, settings[PREFERENCE_KEY.BUBBLES_ONLY],
    settings[PREFERENCE_KEY.AI_INPAINTING] === false ? "fast" : "lama");
  images.earlyAnchor(all, anchor, {
    eligible: () => visible && !document.hidden && state.viewMode === "translated" &&
      !state.batchDrawer?.isScanning?.() && !state.inFlight.has(el) && !state.overlays.has(el),
    keyForSize: (url, w, h) => cacheKey(url, from, to, `${w}x${h}`, tag),
    async cachedBeforeSize(url) {
      // Do not load the contents of the cache for a speculative lookup.
      // Any cached size suppresses startup transfer until the normal exact check.
      if (!chrome.storage.local.getKeys) return null;
      const prefix = cachePrefix(from, to, tag);
      return (await chrome.storage.local.getKeys()).some(k =>
        k.startsWith(prefix) && k.slice(k.indexOf("|", prefix.length) + 1) === url);
    },
    record: liveProfile.anchorRecorder(byok),
  });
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

const positionTracker = createPositionTracker(() => state.batchWorkerActive || state.downloader?.isDownloading() ||
  state.batchDrawer?.isScanning?.());
const yomichi = createYomichiTracker({
  position: positionTracker,
  theme: () => state.settings?.[PREFERENCE_KEY.UI_THEME],
  isDownloading: () => state.batchWorkerActive || state.downloader?.isDownloading() || state.batchDrawer?.isScanning?.(),
});

function abortActiveChapterDownload() {
  state.downloader?.cancelDownload({ discard: false });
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
    getViewMode: () => state.viewMode,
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
  if (!state.available || state.batchWorkerActive) return;
  if (!state.settings) state.settings = await getSettings();
  if (!state.available || state.batchWorkerActive) return;
  setUiLang(state.settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  injectStyles();
  state.root = ensureRoot();
  setTheme(state.root);
  const downloader = ensureDownloader();
  if (!state.batchDrawer) {
    state.batchDrawer = createBatchDrawer(state.root, state.settings, {
      onOpenLibrary: (mode) => downloader.openLibrary(mode),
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
  if (!state.available || state.batchWorkerActive) {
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
    if (!state.available || state.batchWorkerActive || location.href !== checkHref) return;
    if (classifyPageUrl(location.href) !== "reader" && hasScrapableSeriesChapters(document, location.href)) {
      void ensureBatchDrawer();
    }
  }, 850);
}

// Download controls remain available even when the live translator is off.
function ensureReaderTools() {
  if (state.batchWorkerActive) return;
  state.batchDrawer?.hide();
  if (!state.root || !state.drawer) {
    setUiLang(state.settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
    injectStyles();
    state.root = ensureRoot();
    setTheme(state.root);
    applyFontSettings(state.root, state.settings);
  }
  if (state.active && !state.badge) {
    pruneCache();
    state.badge = createBadge(state.root);
    state.badge.show({
      status: STATUS.IDLE,
      text: t("translate"),
      action: { label: t("translate"), onClick: runAll },
    });
  }
  if (!state.drawer) {
    const downloader = ensureDownloader();
    const download = resume => {
      yomichi.skipDownload();
      return downloader.startDownload({ resume });
    };
    state.drawer = createSideDrawer(state.root, state.settings, {
      liveProfile,
      onToChange: (value) => setSettings({ [PREFERENCE_KEY.TO_LANG]: value }),
      onViewChange: (mode) => {
        state.viewMode = normalizeChapterMode(mode);
        if (state.active) {
          liveProfile.viewport.setEnabled(state.viewMode === "translated");
          applyViewMode(state.viewMode);
        }
        state.drawer?.sync(state.settings, state.viewMode);
        state.downloader?.refreshStatus();
      },
      onFontSizeChange: (nextSize, { persist }) => {
        if (persist) return setSettings({ [PREFERENCE_KEY.FONT_SIZE]: nextSize });
        if (state.settings) state.settings[PREFERENCE_KEY.FONT_SIZE] = nextSize;
        if (state.root) applyFontSettings(state.root, state.settings);
      },
      onOfflineDownload: () => download(false),
      onOfflineCancel: () => downloader.cancelDownload(),
      onOfflineResume: () => download(true),
      onOfflineRead: () => downloader.openReader(),
      onOfflineExportCbz: () => downloader.exportCbz(),
      onOfflineClear: () => downloader.clearChapter(),
      onOpenLibrary: () => downloader.openLibrary(state.viewMode),
    });
  }
  state.drawer.show();
  state.drawer.sync(state.settings, state.viewMode, state.active);
  state.downloader?.refreshStatus();
}

function isRateLimitError(error) {
  const msg = String(error?.message || error || "");
  return /\b429\b|rate[\s-]*limit|quota/i.test(msg);
}

function showFailureStatus(error) {
  if (!state.active || !state.badge) return;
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
  if (!state.active || !state.badge) return;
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

function resetLiveTranslation() {
  liveProfile.viewport.disconnect();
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
}

function enterStandby() {
  abortActiveChapterDownload();
  resetLiveTranslation();
  state.drawer?.hide();
  if (state.available && !state.batchWorkerActive) {
    maybeShowBatchDrawerForCurrentPage();
  } else {
    state.batchDrawer?.hide();
  }
}

const liveProfile = createLiveProfile(undefined, liveGoogleCooldowns);
const liveLlmPacing = createLiveLlmPacing({
  interval: BACKGROUND_PACE_LLM_MS, sleep: paceDelay, isRateLimitError,
});
let googleWindow;
let llmWindow;
function liveLlmWindow(signal) {
  if (llmWindow?.signal === signal && llmWindow.active()) return llmWindow;
  llmWindow?.close();
  const href = location.href;
  llmWindow = createLiveImageWindow({
    warmOnAnchor: true,
    signal, interval: BACKGROUND_PACE_MS, hasCache: readCache,
    isActive: () => state.active && !state.batchWorkerActive && location.href === href &&
      state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "byok",
    canPrefetch: () => !document.hidden && state.viewMode === "translated" && !state.batchDrawer?.isScanning?.(),
    translationCoolingDown: () => false,
  }, createLiveLlmPipeline);
  llmWindow.selections = 0;
  llmWindow.spikeUntil = 0;
  llmWindow.priority = createStartupPriority({
    signal, active: llmWindow.active, wake: pumpWindow, record: liveProfile.anchorRecorder(true), wakeOnLoad: true,
  });
  return llmWindow;
}
const googleWait = () => Math.min(...liveGoogleCooldowns());

function liveGoogleWindow(signal) {
  if (googleWindow?.signal === signal && googleWindow.active()) return googleWindow;
  googleWindow?.close();
  const href = location.href;
  let recovery;
  googleWindow = createLiveGoogleWindow({
    canPrefetch: () => !googleWait() && !recovery.trial() && !recovery.waiting(),
    signal,
    interval: BACKGROUND_PACE_MS,
    isActive: () => state.active && !state.batchWorkerActive && location.href === href &&
      state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "local",
    translationCoolingDown: googleTranslationCoolingDown,
    hasCache: readCache,
  });
  recovery = createRecovery({
    signal, active: googleWindow.active, remaining: googleWait, stats: liveProfile.recovery(),
    display(time, streak, manual, retry) {
      const label = manual ? t("recoveryManual") : streak > 1
        ? t("recoveryFailed").replace("{n}", streak - 1) : t("translationPaused");
      state.badge?.show({ status: STATUS.IDLE,
        text: time ? label + " · " + time : label,
        detail: manual ? (time ? t("retryAvailable") + " " + time : t("retryTranslation")) : t("automaticRetry"),
        action: retry ? { label: t("retryTranslation"), onClick: retry } : null });
    },
    resume() {
      state.badge?.hide?.();
      pumpWindow();
    },
  });
  googleWindow.recovery = recovery;
  googleWindow.priority = createStartupPriority({
    signal, active: googleWindow.active, wake: pumpWindow, record: liveProfile.anchorRecorder(),
  });
  return googleWindow;
}

function handleRouteChangeIfNeeded() {
  if (state.batchWorkerActive || state.batchDrawer?.isScanning?.()) return false;
  if (normalizeChapterId(location.href) === normalizeChapterId(state.lastHref)) return false;
  state.lastHref = location.href;
  yomichi.navigate();
  liveProfile.reset();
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
  if (!state.active || state.batchWorkerActive) return;
  const previous = state.abort;
  if (state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "local" && state.active &&
      (googleWait() || googleWindow?.recovery.waiting())) {
    if (!state.abort || state.abort.signal.aborted) state.abort = new AbortController();
    liveGoogleWindow(state.abort.signal).recovery.defer(target.el, targetSignature(target), true);
    return;
  }
  const existing = state.overlays.get(target.el);
  existing?.actions?.setLoading(true);
  try {
    await handleTarget(target, { force: true });
  } catch (error) {
    if (!state.active || previous?.signal.aborted) return;
    console.warn("[manga-translator] retranslate failed:", error);
    if (state.active && state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "local" &&
        isRateLimitError(error) && googleWait() && state.abort && !state.abort.signal.aborted) {
      existing?.actions?.setLoading(false);
      liveGoogleWindow(state.abort.signal).recovery.defer(target.el, targetSignature(target), false);
      return;
    }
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

function requestLiveOcr(input, options, observe) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({
      target: "background",
      type: MESSAGE.OFFSCREEN_OCR,
      payload: { ...input, ...options, progressiveAiInpaint: true, deepProfile: true, liveDiagnostics: true },
    }, response => {
      observe?.(response);
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else if (!response?.ok) reject(new Error(response?.error || "OCR failed"));
      else resolve(response.result);
    });
  });
}

function requestLiveRefinement(inpaintJobId) {
  return new Promise(resolve => {
    chrome.runtime.sendMessage({
      target: "background",
      type: MESSAGE.OFFSCREEN_INPAINT_REFINE,
      payload: { inpaintJobId },
    }, response => resolve(chrome.runtime.lastError || !response?.ok ? null : response));
  });
}

// Use the regular viewport picker, never the wider image window. Recheck
// after the async cache read because users can scroll during translation.
async function prepareLiveOcr(images, keyForSize, options, isOpen, byok = false) {
  if (byok ? state.viewMode !== "translated" : googleWait() || images.recovery.trial()) return { reason: "inactive" };
  if (document.hidden || state.batchDrawer?.isScanning?.()) return { reason: "inactive" };
  const choice = pickNextWindowTarget(true, byok ? images : null);
  const { target, index, role, ambiguous } = choice;
  if (!target || role === "behind") {
    return { reason: "outside", detail: role === "behind" ? "behindOnly" : choice.miss };
  }
  if (ambiguous || target.kind !== "img" || !target.url) return { reason: "unstable" };
  const { el, url } = target;
  const { naturalWidth, naturalHeight } = el;
  const { width, height } = computeScaledDimensions(el.naturalWidth, el.naturalHeight);
  const key = keyForSize(url, width, height);
  const proxy = proxyCandidate(target, location.origin);
  if (proxy && !images.peek(target, index, key)) return { reason: "image" };
  if (await readCache(key)) return { reason: "cached" };
  if (!isOpen() || (byok ? state.viewMode !== "translated" : googleWait()) ||
      document.hidden || state.batchDrawer?.isScanning?.()) return { reason: "inactive" };
  const current = pickNextWindowTarget(true, byok ? images : null);
  if (current.target?.el !== el || current.target.url !== url || current.ambiguous ||
      current.role === "behind" || current.index !== index) return { reason: "unstable" };
  const size = computeScaledDimensions(el.naturalWidth, el.naturalHeight);
  if (size.width !== width || size.height !== height || targetSignature(target) !== url) return { reason: "unstable" };

  let dataUrl;
  if (proxy) {
    dataUrl = images.peek(target, index, key);
  } else {
    // Readable images must use exactly the ordinary canvas encoder.
    try {
      dataUrl = toDataUrl(downscale(elementToCanvas(target)));
    } catch {
      return { reason: "image" };
    }
  }
  if (!dataUrl) return { reason: "image" };
  return {
    key, dataUrl,
    identity: byok ? { el, index, url, naturalWidth, naturalHeight, readTargets: collectAllTargets } : undefined,
    async run() {
      let trace;
      const ocr = await requestLiveOcr({ dataUrl, width, height }, options, res => { trace = res?.liveTiming; });
      if (!Array.isArray(ocr?.bubbles)) throw new Error("Invalid lookahead result");
      // Claim the progressive job once, even if this page is later discarded.
      const refinement = ocr.inpaintJobId && images.active() ? requestLiveRefinement(ocr.inpaintJobId).catch(() => null) : null;
      if (byok) images.pipeline.track(refinement);
      return { ocr, refinement, trace };
    },
  };
}

// Manual Google retranslations share the same translation lane. The OCR
// worker never issues a translation request on behalf of a speculative page.
let liveGoogleTail = Promise.resolve();
let lastGoogleStart = -Infinity;
function serialLiveGoogle(signal, translate) {
  const work = liveGoogleTail.then(async () => {
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    const gap = googleTranslationCoolingDown() ? GOOGLE_COOLDOWN_START_GAP_MS : BACKGROUND_PACE_MS;
    const wait = lastGoogleStart + gap - performance.now();
    if (wait > 0) await paceDelay(Math.ceil(wait), signal);
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    lastGoogleStart = performance.now();
    return translate();
  });
  liveGoogleTail = work.catch(() => {});
  return work;
}

async function handleTarget(target, { force = false, background = false, role = "manual", selected, google, llm, llmPace, index, next, exclusion, ambiguous, llmNeighbour } = {}) {
  const images = google || llm;
  const signal = state.abort?.signal;
  const cancelled = () => !state.active || state.batchWorkerActive || signal?.aborted;
  if (cancelled()) return;
  const { settings } = state;
  const from = readerSourceLang(settings[PREFERENCE_KEY.FROM_LANG], location.hostname);
  const to = settings[PREFERENCE_KEY.TO_LANG];
  const minSide = MIN_LENGTH_OF_IMAGE_MOBILE;
  const sig = targetSignature(target);

  const existing = state.overlays.get(target.el);
  if (!force && existing && existing.signature === sig && !existing.failed) return;
  if (!force && existing?.failed && Date.now() - (existing.failedAt || 0) < (existing.retryAfterMs || 6000)) return;
  if (!force && !isTargetReady(target)) return;
  if (state.inFlight.has(target.el)) return;
  state.inFlight.add(target.el);
  const page = liveProfile.begin(settings[PREFERENCE_KEY.ENGINE_MODE] === "byok" ? "LLM" : "Google Translate", role, selected, target.el);
  if (llmPace) {
    page.llmPacing(llmPace.reason);
    if (!llmPace.delay) page.llmPacing("nominal", BACKGROUND_PACE_LLM_MS);
  }
  let failureSource = "image";
  let retryInput;

  const run = async () => {
    const canvas = await elementToCanvas(target);
    if (cancelled()) return page.finish("cancelled");
    failureSource = "page";
    if (Math.max(canvas.width, canvas.height) < MIN_LENGTH_OF_IMAGE && canvas.width < minSide) {
      page.finish("small");
      log("skip: too small", canvas.width, canvas.height);
      return;
    }
    page.mark("encode");
    const scaled = downscale(canvas);
    const engineMode = state.settings[PREFERENCE_KEY.ENGINE_MODE] || "local";
    const useLlm = engineMode === "byok";
    page.setEngine(useLlm ? "LLM" : "Google Translate");
    const bubblesOnly = Boolean(state.settings[PREFERENCE_KEY.BUBBLES_ONLY]);
    const aiInpainting = state.settings[PREFERENCE_KEY.AI_INPAINTING] !== false;
    const inpaintTag = aiInpainting ? "lama" : "fast";
    const engineTag = liveCacheTag(state.settings, useLlm, bubblesOnly, inpaintTag);

    let dataUrl = null;
    try {
      dataUrl = toDataUrl(scaled);
    } catch (error) {
      // Cross-origin <img> taints canvas; background service worker will fetch it via host_permissions.
      if (!target.url) throw error;
      log("canvas tainted, falling back to background fetch", target.url, error?.message);
    }

    const key = target.url ? cacheKey(target.url, from, to, `${scaled.width}x${scaled.height}`, engineTag) : null;
    page.mark("cache");
    if (force && key) await removeCache(key);
    const cached = !force && key ? await readCache(key) : null;
    if (cancelled()) return page.finish("cancelled");
    if (images && (!images.active() || !target.el.isConnected || targetSignature(target) !== sig)) {
      images.skip(target, index, "cleared");
      page.finish("stale");
      return;
    }
    if (cached) {
      llm?.pipeline.discard("cached");
      images?.skip(target, index, "cache");
      page.mark("overlay");
      const entries = Array.isArray(cached) ? cached : cached.entries;
      drawOverlay(target, entries, {
        sourceWidth: cached.sourceWidth || scaled.width,
        sourceHeight: cached.sourceHeight || scaled.height,
        inpaintDataUrl: cached.inpaintDataUrl || null,
        signature: sig,
      });
      page.finish("cached");
      return;
    }

    if (images) {
      if (google?.recovery.defer(target.el, sig, true)) {
        google.skip(target, index, "cleared");
        page.finish("deferred");
        return;
      }
      const valid = () => images.active() && target.el.isConnected &&
        (target.kind !== "img" || (targetSignature(target) === sig && sig === target.url));
      if (google && background) {
        const wait = google.delay();
        if (wait > 0) {
          page.mark("pace");
          await paceDelay(wait, google.signal);
        }
      }
      if (!dataUrl) {
        const pending = images.take(target, index, key, page.prefetch);
        if (pending) {
          page.mark("prefetch");
          failureSource = "image";
          dataUrl = await pending;
          failureSource = "page";
        }
      } else images.skip(target, index, "canvas");
      if (!valid()) {
        images.skip(target, index, "cleared");
        page.finish("stale");
        return;
      }
    }

    state.pendingCount += 1;
    if (!background || liveTranslatedCount() === 0) {
      setStatus(STATUS.LOADING);
    }

    try {
      const options = { sourceLang: from, bubblesOnly, aiInpainting };
      if (!useLlm) {
        options.liveGoogleResources = true;
        options.liveGoogleRegionReadback = true;
      } else {
        options.liveLlmRecognition = true;
      }
      const keyForSize = (url, w, h) => cacheKey(url, from, to, `${w}x${h}`, engineTag);
      if (google && !useLlm && google.recovery.defer(target.el, sig, true)) {
        page.finish("deferred");
        return;
      }
      const pipeline = useLlm ? llm?.pipeline : google && !google.recovery.trial() ? google.pipeline : null;
      const prepared = pipeline?.take(ambiguous ? null : key, dataUrl, page.pipeline, { target, index, ambiguous });
      const offerNext = () => images.offer(next, index + 1, keyForSize, page.prefetch, exclusion);
      let ahead;
      if (prepared) {
        page.mark("lookahead");
        offerNext();
        ahead = await prepared;
        if (!images.active() || !target.el.isConnected || targetSignature(target) !== sig) {
          page.finish("stale");
          return;
        }
      }
      const reused = google && !useLlm && !ambiguous && target.kind === "img"
        ? google.recovery.reuse(target.el, key) : null;
      let ocr;
      if (reused) {
        ocr = reused.ocr;
      } else if (ahead) {
        page.network(ahead.trace, ahead.roundTrip);
        ocr = ahead.ocr;
      } else {
        // The hint can go stale during cache or image access. Restore only
        // the unspent part of the old delay before issuing foreground OCR.
        if (llm && llmPace?.delay === 0 && (llmPace.reason === "ready" || llmPace.reason === "running")) {
          page.llmPacing("fallback");
          const remaining = selected + BACKGROUND_PACE_LLM_MS - performance.now();
          if (remaining > 0) {
            page.mark("pace");
            await paceDelay(Math.ceil(remaining), llm.signal);
            if (!llm.active() || !target.el.isConnected || targetSignature(target) !== sig) {
              page.finish("stale");
              return;
            }
          }
        }
        page.mark("ocr");
        if (!dataUrl) page.fallback();
        const request = requestLiveOcr({
          dataUrl, imageUrl: dataUrl ? undefined : target.url, width: scaled.width, height: scaled.height,
        }, options, response => {
          page.network(response?.liveTiming);
          if (images && !dataUrl && /^(?:Image fetch HTTP|Image blocked|Permission required|Non-image|Empty image|Failed to fetch)/i.test(response?.error)) {
            failureSource = "image";
          }
        });
        if (pipeline && !prepared) offerNext();
        ocr = await request;
      }
      if (cancelled()) return page.finish("cancelled");
      if (!reused) page.recognized(ocr);

      if (!ocr.bubbles.length) {
        page.mark("overlay");
        if (force) clearTargetOverlay(target.el);
        ensureActionOnlyOverlay(target);
        page.finish("empty");
        return;
      }

      // Overlap background LaMa-Manga WebGPU refinement with Google/LLM network translation.
      if (google?.recovery.defer(target.el, sig, false)) {
        page.finish("deferred");
        return;
      }
      const refinePromise = reused ? reused.refinePromise : ocr.inpaintJobId
        ? (ahead?.refinement || requestLiveRefinement(ocr.inpaintJobId)).then(response => {
            page.refined(response);
            return response?.inpaintDataUrl || null;
          })
        : null;

      if (google && !useLlm && !ambiguous && key && target.kind === "img" && targetSignature(target) === sig) {
        retryInput = { el: target.el, key, url: sig, width: target.el.naturalWidth,
          height: target.el.naturalHeight, ocr, refinePromise };
      }
      failureSource = "translation";
      let translated;
      if (useLlm) {
        // Speculative jobs were claimed and tracked as soon as OCR completed.
        if (!ahead?.refinement) (llm || llmWindow)?.pipeline.track(refinePromise);
        const stale = () => cancelled() || (llm && !llm.active()) || !target.el.isConnected || targetSignature(target) !== sig;
        if (stale()) {
          page.finish("stale");
          return;
        }
        page.mark("gate");
        translated = await liveLlmPacing.run(signal, () => !stale(), (observe, gap) => {
          if (Number.isFinite(gap)) page.llmPacing("gap", gap);
          if (llmNeighbour) page.llmOpportunity(llmNeighbour, state);
          page.translation();
          const translation = translateTextsWithByok(ocr.bubbles, {
            liveReader: true,
            from, to, previousContext: state.chapterContext, signal,
            onLiveRequests(samples, metrics) {
              observe(samples);
              if (llm) {
                const q = samples?.[0];
                llm.spikeUntil = samples?.length === 1 && q?.status >= 200 && q.status < 300 &&
                  q.headers + (q.body || 0) >= 3000 ? performance.now() + 3000 : 0;
              }
              page.llmRequests(samples, metrics);
            },
          });
          return pipeline
            ? pipeline.during(translation, isOpen => prepareLiveOcr(llm, keyForSize, options, isOpen, true), page.pipeline)
            : translation;
        });
        if (!translated || stale()) {
          pipeline?.discard("stale");
          page.finish("stale");
          return;
        }
      } else {
        page.mark("gate");
        translated = await serialLiveGoogle(signal, () => {
          if (cancelled()) return null;
          if (google && (!google.active() || !target.el.isConnected || targetSignature(target) !== sig)) return null;
          if (google?.recovery.defer(target.el, sig, false)) {
            page.finish("deferred");
            return null;
          }
          const diagnostic = page.translation();
          const translation = translateTexts(ocr.bubbles, { from, to, signal, diagnostic });
          return pipeline
            ? pipeline.during(translation, isOpen => prepareLiveOcr(google, keyForSize, options, isOpen), page.pipeline)
            : translation;
        });
        if (!translated || cancelled()) {
          page.finish("stale");
          return;
        }
        google?.recovery.result(true);
      }
      failureSource = "page";
      page.mark("overlay");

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

      if (!target.el.isConnected || location.href !== state.lastHref ||
          (google && (!google.active() || targetSignature(target) !== sig))) {
        page.finish("stale");
        return;
      }
      if (force) clearTargetOverlay(target.el);

      const expectedHref = state.lastHref;
      let refineTask = null;
      if (refinePromise) {
        refineTask = refinePromise
          .then(async (refinedUrl) => {
            if (cancelled()) return null;
            const finalUrl = refinedUrl || inpaintDataUrl;
            if (refinedUrl && target.el.isConnected && location.href === expectedHref) {
              const cur = state.overlays.get(target.el);
              if (cur && cur.signature === sig) {
                if (await cur.upgradeInpaint?.(refinedUrl)) page.upgraded();
              }
            }
            if (!cancelled() && key && (!finalUrl || finalUrl.length < 500_000)) {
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
      page.finish("translated");
    } finally {
      if (!cancelled()) {
        state.pendingCount = Math.max(0, state.pendingCount - 1);
        pruneDetachedOverlays();
        if (!state.pendingCount) setStatus(STATUS.DONE, liveTranslatedCount());
      }
    }
  };

  const task = run();
  state.inFlightPromises.set(target.el, task);
  try {
    return await task;
  } catch (error) {
    if (cancelled()) return page.finish("cancelled");
    if (error?.name !== "AbortError") images?.pause(isRateLimitError(error), failureSource);
    page.finish(error?.name === "AbortError" ? "cancelled" : isRateLimitError(error) ? "limited" : "failed");
    if (google && failureSource === "translation" && error?.name !== "AbortError") {
      google.recovery.result(false);
      if (google.recovery.defer(target.el, sig, false)) {
        google.recovery.save(retryInput);
        google.clear();
        google.pipeline.discard();
        return;
      }
    }
    throw error;
  } finally {
    if (state.inFlightPromises.get(target.el) === task) {
      state.inFlight.delete(target.el);
      state.inFlightPromises.delete(target.el);
    }
  }
}

export function buildPunchedInpaintCanvas(inpaintImg, sourceWidth, sourceHeight, entries, restoredIndices) {
  const canvas = document.createElement("canvas");
  canvas.width = sourceWidth;
  canvas.height = sourceHeight;
  const ctx = canvas.getContext("2d");
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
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
    toLang: settings[PREFERENCE_KEY.TO_LANG],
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
        } else return false;
        return true;
      } catch {
        // Keep fast inpaint if upgraded mask fails to decode.
      }
    },
  };
  state.overlays.set(target.el, overlayRecord);
}

function findViewportAnchor(targets) {
  if (!targets.length) return { index: -1, visible: false };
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
  return { index: bestVisible > 0 ? bestIdx : nearestIdx, visible: bestVisible > 0 };
}

// Pick the highest-priority untranslated target in the active viewport window:
// current page first, then LOOKAHEAD_PAGES ahead, then one page behind.
function pickNextWindowTarget(probe = false, llm = null) {
  const all = collectAllTargets();
  const byok = state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "byok";
  const local = state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "local";
  if (!probe) liveProfile.viewport.watch(all, local || byok);
  const { index: anchor, visible } = findViewportAnchor(all);
  const images = local ? googleWindow : llm;
  images?.reconcile(all, anchor, anchor + LIVE_IMAGE_LOOKAHEAD);
  const priority = images && !probe && !images.priority.done() ? images.priority : null;
  if (priority) {
    const current = all[anchor];
    priority.scan(current, anchor, current && visible && !document.hidden && state.viewMode === "translated" &&
      (byok || (!googleWait() && !googleWindow.recovery.waiting() && !googleWindow.recovery.trial())) &&
      !state.batchDrawer?.isScanning?.() && !state.inFlight.has(current.el) && !state.overlays.has(current.el) &&
      !all.some((item, i) => i !== anchor && item.url === current.url));
  }
  if (!all.length) return { target: null, hasUnready: false, total: 0, miss: "emptyList" };
  if (images && !probe && !images.startupChecked() && (byok || (!googleWait() && !googleWindow.recovery.trial()))) {
    offerStartupImage(images, all, anchor, visible, byok);
  }

  const order = [];
  for (let d = 0; d <= LOOKAHEAD_PAGES; d++) {
    if (anchor + d < all.length) order.push(anchor + d);
  }
  if (anchor - 1 >= 0) order.push(anchor - 1);

  let hasUnready = false;
  let forwardUnready = false;
  let coveredForward = 0;
  const trace = (local || byok) && !probe ? liveProfile.viewport.candidate : null;
  for (const idx of order) {
    const candidate = all[idx];
    if (state.inFlight.has(candidate.el)) {
      trace?.(candidate.el, "busy");
      continue;
    }
    const existing = state.overlays.get(candidate.el);
    const sig = targetSignature(candidate);
    if (local && googleWindow?.recovery.blocked(candidate.el, sig)) continue;
    if (existing && existing.signature === sig) {
      const canRetryFailed = existing.failed && Date.now() - (existing.failedAt || 0) >= (existing.retryAfterMs || 6000);
      if (!canRetryFailed) {
        if (byok && !probe && idx >= anchor && !existing.failed) coveredForward++;
        trace?.(candidate.el, "covered");
        continue;
      }
    }
    if (!isTargetReady(candidate)) {
      trace?.(candidate.el, "unready");
      hasUnready = true;
      if (probe && idx >= anchor) forwardUnready = true;
      continue;
    }
    const role = idx === anchor ? "anchor" : idx > anchor ? "ahead" : "behind";
    const ambiguous = (local || byok) && all.some((item, i) => i !== idx && item.url === candidate.url);
    if (probe) return { target: candidate, index: idx, role, ambiguous };
    if (priority) {
      if (idx === anchor) priority.picked();
      else if (priority.hold()) return { target: null, hasUnready: false, total: all.length };
      else priority.cancel();
    }
    trace?.(candidate.el, "picked", idx - anchor);
    // The extra image is only a proxy candidate. Never add it to OCR order.
    const image = images && idx >= anchor && idx < anchor + LIVE_IMAGE_LOOKAHEAD ? all[idx + 1] : null;
    const next = image && {
      ...image,
      ambiguous: all.some((other, i) => i !== idx + 1 && other.url === image.url),
      beyondTranslation: idx + 1 > anchor + LOOKAHEAD_PAGES,
    };
    // L5A samples the existing scan only. Never feed this neighbour to the
    // image slot, OCR picker or translation queue.
    let llmNeighbour;
    if (byok) {
      if (idx < anchor) llmNeighbour = { reason: "behind" };
      else if (idx + 1 >= all.length) llmNeighbour = { reason: "boundary" };
      else if (idx >= anchor + LOOKAHEAD_PAGES) llmNeighbour = { reason: "window" };
      else {
        const item = all[idx + 1];
        llmNeighbour = item.kind !== "img" ? { reason: "nonImage" }
          : all.some((other, i) => i !== idx + 1 && other.url === item.url)
            ? { reason: "unstable" } : { item };
      }
    }
    return { target: candidate, index: idx, next, ambiguous, llmNeighbour, isAnchor: idx === anchor, role, hasUnready, total: all.length };
  }
  if (probe) {
    // Describe the last unsuccessful check using the existing scan. The
    // reader may have more pages that have not mounted yet.
    const beyond = anchor + LOOKAHEAD_PAGES + 1 < all.length;
    return { target: null, miss: forwardUnready ? "unready" : beyond ? "windowFull" : "boundary" };
  }
  // Count only a filled forward window with a further mounted page.
  // End of chapter, missing images and failed overlays are not idle time.
  const beyond = all[anchor + LOOKAHEAD_PAGES + 1];
  const windowFull = byok && visible && !hasUnready && coveredForward === LOOKAHEAD_PAGES + 1 &&
    beyond && !state.overlays.has(beyond.el) && !state.inFlight.size &&
    !document.hidden && state.viewMode === "translated" && !state.batchDrawer?.isScanning?.();
  return { target: null, isAnchor: false, hasUnready, total: all.length, windowFull };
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
    if (state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "local") googleWindow?.pipeline.probe();
    else if (state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "byok") llmWindow?.pipeline.probe();
    return;
  }
  ensureReaderTools();
  if (!state.abort || state.abort.signal.aborted) {
    state.abort = new AbortController();
  }
  state.pumping = true;
  state.repumpRequested = false;
  let hadFailure = false;
  let google;
  let llm;

  try {
    while (state.active && state.abort && !state.abort.signal.aborted) {
      if (handleRouteChangeIfNeeded()) {
        if (classifyPageUrl(location.href) === "non_reader") {
          enterStandby();
          break;
        }
        continue;
      }
      pruneDetachedOverlays();
      if (state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "local") google = liveGoogleWindow(state.abort.signal);
      llm = state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "byok" ? liveLlmWindow(state.abort.signal) : null;
      const { target, index, next, ambiguous, isAnchor, role, hasUnready, total, llmNeighbour, windowFull } = pickNextWindowTarget(false, llm);
      if (llm) liveProfile.llmWindowIdle(Boolean(windowFull));
      if (!target) {
        if (hasUnready) scheduleRetryIfUnready();
        const translatedCount = liveTranslatedCount();
        if (total === 0 && !translatedCount && !hadFailure) {
          state.badge?.show({ status: STATUS.IDLE, text: t("noImages"), action: { label: t("retranslate"), onClick: runAll } });
        } else if (translatedCount > 0 && !state.pendingCount && !google?.recovery.waiting()) {
          setStatus(STATUS.DONE, translatedCount);
        }
        break;
      }

      try {
        const selected = performance.now();
        liveProfile.viewport.select(target.el, selected);
        const local = state.settings?.[PREFERENCE_KEY.ENGINE_MODE] === "local";
        let llmPace;
        if (llm) llm.selections++;
        if (!local && !isAnchor) {
          if (llm) {
            const forward = role === "ahead" && !document.hidden && state.viewMode === "translated" &&
              !state.batchDrawer?.isScanning?.();
            let candidate = forward && llm.pipeline.pacingCandidate({ target, index, ambiguous });
            // Bring the selected foreground OCR forward only when no speculative
            // job or LaMa work competes. LLM starts still pass through the lane.
            if (!candidate && forward && !ambiguous && llm.selections > 1 && llm.pipeline.canAdvance()) {
              if (selected < llm.spikeUntil) candidate = "spike";
              else if (llm.selections <= 3) candidate = "startup";
            }
            llm.spikeUntil = 0;
            llmPace = liveLlmPacing.plan(candidate);
            if (llmPace.delay) await paceDelay(llmPace.delay, llm.signal);
          } else await paceDelay(BACKGROUND_PACE_MS, state.abort?.signal);
        }
        if (llm && !llm.active()) break;
        const exclusion = (local || llm) && prefetchExclusion({ next, role, index, total, target }, state, isTargetReady);
        await handleTarget(target, {
          background: !isAnchor, role, selected, index, google: local ? google : null,
          next: !exclusion ? next : null, exclusion, ambiguous, llmNeighbour, llm, llmPace,
        });
      } catch (error) {
        if (error?.name === "AbortError") break;
        hadFailure = true;
        console.warn("[manga-translator] target failed:", error);
        ensureActionOnlyOverlay(target, { failed: true, rateLimited: isRateLimitError(error) });
        showFailureStatus(error);
      }
    }
  } finally {
    google?.idle();
    llm?.idle();
    state.pumping = false;
    if (state.repumpRequested && state.active) {
      state.repumpRequested = false;
      pumpWindow();
    }
  }
}

async function runAll() {
  if (!state.active || state.batchWorkerActive) return;
  if (classifyPageUrl(location.href) === "non_reader") {
    enterStandby();
    return;
  }
  resetLiveTranslation();
  await pumpWindow();
}

let siteRevision = 0;

async function stopAll() {
  siteRevision++;
  yomichi.stop();
  state.available = false;
  state.yomichi = false;
  state.active = false;
  state.stopObserver?.();
  state.stopObserver = null;
  state.batchWorkerActive = false;
  clearTimeout(state.batchCheckTimer);
  state.batchCheckTimer = null;
  abortActiveChapterDownload();
  resetLiveTranslation();
  state.drawer?.hide();
  state.batchDrawer?.hide();
}

function updateReaderPage() {
  if (state.active) return pumpWindow();
  if (!state.available || state.batchWorkerActive) return;
  handleRouteChangeIfNeeded();
  if (shouldTranslatePage(location.href)) {
    ensureReaderTools();
  } else {
    state.drawer?.hide();
    maybeShowBatchDrawerForCurrentPage();
  }
}

function startObserving() {
  if (state.stopObserver) return;
  const onNavOrViewport = () => {
    if (!state.available || state.batchWorkerActive || state.batchDrawer?.isScanning?.()) return;
    if (state.active || normalizeChapterId(location.href) !== normalizeChapterId(state.lastHref)) updateReaderPage();
  };
  const stopViewport = state.active ? observeViewportChanges(onNavOrViewport) : null;
  // Catch SPA history.pushState / replaceState navigations even if DOM settled before URL changed.
  const hrefPoll = setInterval(() => {
    if (
      state.available &&
      !state.batchWorkerActive &&
      !state.batchDrawer?.isScanning?.() &&
      normalizeChapterId(location.href) !== normalizeChapterId(state.lastHref)
    ) {
      onNavOrViewport();
    }
  }, 500);
  window.addEventListener("popstate", onNavOrViewport);
  window.addEventListener("hashchange", onNavOrViewport);
  state.stopObserver = () => {
    stopViewport?.();
    clearInterval(hrefPoll);
    window.removeEventListener("popstate", onNavOrViewport);
    window.removeEventListener("hashchange", onNavOrViewport);
  };
}

function applySiteFeatures(host, settings, access) {
  const features = resolveSiteFeatures(host, settings, access);
  if (!features.available) return stopAll();
  if (state.batchWorkerActive) return;
  state.settings = settings;
  setUiLang(settings[PREFERENCE_KEY.SYSTEM_LANGUAGE]);
  state.yomichi = features.yomichi;
  if (state.yomichi) yomichi.start();
  else yomichi.stop();
  if (state.available && state.active === features.translation) return;
  state.available = true;
  state.active = features.translation;
  state.stopObserver?.();
  state.stopObserver = null;
  if (!state.active) resetLiveTranslation();
  state.viewMode = state.active ? "translated" : "original";
  liveProfile.viewport.setEnabled(state.active);
  startObserving();
  return updateReaderPage();
}

async function refreshSiteFeatures() {
  const revision = ++siteRevision;
  const host = hostOf(location.href);
  if (!host) return;
  const access = await chrome.runtime.sendMessage({ target: "background", type: MESSAGE.CHECK_SITE_ACCESS }).catch(() => false);
  if (revision !== siteRevision) return;
  if (!access) return stopAll();
  const settings = await getSettings();
  if (revision !== siteRevision) return;
  if (!isKnownComicHost(host, settings[PREFERENCE_KEY.CUSTOM_SITES])) return stopAll();
  return applySiteFeatures(host, settings, access);
}

function handleContentMessage(message, _sender, sendResponse) {
  if (message?.target !== "content") return false;
  if (message.type === MESSAGE.YOMICHI_SCAN_LIST || message.type === MESSAGE.YOMICHI_TEACH) {
    const { url, version } = message.payload ?? {};
    const teach = message.type === MESSAGE.YOMICHI_TEACH;
    if (_sender.id !== chrome.runtime.id || _sender.tab || window !== window.top ||
        chrome.extension.inIncognitoContext || !state.available || !state.yomichi ||
        state.batchWorkerActive || state.downloader?.isDownloading() || state.batchDrawer?.isScanning?.() ||
        url !== location.href || (teach ? _sender.url !== chrome.runtime.getURL("src/popup/popup.html") :
          !Number.isSafeInteger(version))) {
      sendResponse({ status: "unavailable", version });
      return false;
    }
    if (teach) yomichi.teach(url, message.payload.forget).then(ok => sendResponse({ ok }), () => sendResponse({ ok: false }));
    else yomichi.scan(url).then(scan => sendResponse({ ...scan, version }),
      () => sendResponse({ status: "unavailable", version }));
    return true;
  }
  if (message.type === MESSAGE.YOMICHI_CONFIRM_READING) {
    sendResponse(yomichi.confirm(message.payload));
    return false;
  }
  if (message.type === MESSAGE.YOMICHI_POSITION) {
    sendResponse(positionTracker.verify(message.payload));
    return false;
  }
  if (message.type === MESSAGE.SITE_ACCESS_CHANGED) {
    void refreshSiteFeatures();
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === MESSAGE.GET_STATE) {
    const reading = yomichi.current();
    sendResponse({ ok: true, active: state.active, yomichi: state.yomichi, overlays: state.overlays.size,
      ...(reading && { reading }) });
    return false;
  }
  if (message.type === MESSAGE.CANCEL_ALL) {
    stopAll().then(() => sendResponse({ ok: true }));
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
    const mode = normalizeChapterMode(payload.mode);
    const overrideMeta = payload.overrideMeta || null;
    sendResponse({ ok: true, accepted: true });

    state.batchWorkerActive = true;
    state.yomichi = false;
    yomichi.stop();
    liveProfile.viewport.disconnect();
    state.abort?.abort();
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
    state.badge?.hide();
    state.drawer?.hide();
    state.batchDrawer?.hide();

    const chapterHint = String(overrideMeta?.chapterLabel || "").trim();
    const titlePrefix = chapterHint ? `[Koma Downloading · ${chapterHint}] ` : "[Koma Downloading] ";
    const applyWorkerTitle = () => {
      if (!state.batchWorkerActive) return;
      const raw = String(document.title || "");
      if (raw.startsWith(titlePrefix)) return;
      const cleanTitle = raw.replace(/^\[Koma Downloading[^\]]*\]\s*/, "").trim();
      const nextTitle = `${titlePrefix}${cleanTitle || overrideMeta?.title || "Chapter"}`;
      if (document.title !== nextTitle) document.title = nextTitle;
    };
    applyWorkerTitle();
    let titleObserver = null;
    try {
      const observeTarget = document.head || document.documentElement;
      if (observeTarget && typeof MutationObserver === "function") {
        titleObserver = new MutationObserver(() => applyWorkerTitle());
        titleObserver.observe(observeTarget, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      }
    } catch {
      titleObserver = null;
    }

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
          batchJobId: jobId,
          retryEmptyDiscovery: true,
          overrideChapterId: chapterId,
          targetLanguage: payload.toLang,
          overrideMeta,
          mode,
          onProgress: (p) => {
            sendBatchProgress({
              phase: p?.phase || "",
              profile: p?.profile,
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
        titleObserver?.disconnect();
      }
    })();
    return false;
  }
  return false;
}

async function handleSettingsChange(changes, area) {
  if (changes[PREFERENCE_KEY.TO_LANG]) {
    if (state.batchWorkerActive) return;
    const code = changes[PREFERENCE_KEY.TO_LANG].newValue || (await getSettings())[PREFERENCE_KEY.TO_LANG];
    state.batchDrawer?.setTargetLanguage(code);
    if (state.batchDrawer?.isVisible() && Object.keys(changes).length === 1) {
      if (state.settings) state.settings[PREFERENCE_KEY.TO_LANG] = code;
      return;
    }
  }
  if (area === "local") {
    yomichi.changed(changes);
    if (changes[PREFERENCE_KEY.CUSTOM_SITES]) {
      const sites = changes[PREFERENCE_KEY.CUSTOM_SITES].newValue;
      if (!isKnownComicHost(hostOf(location.href), sites)) return stopAll();
      return refreshSiteFeatures();
    }
    if (changes[PREFERENCE_KEY.SITE_FEATURES] && !state.batchWorkerActive) {
      if (!state.available) return refreshSiteFeatures();
      state.settings[PREFERENCE_KEY.SITE_FEATURES] = changes[PREFERENCE_KEY.SITE_FEATURES].newValue;
      void applySiteFeatures(hostOf(location.href), state.settings, true);
    }
    if (changes[PREFERENCE_KEY.BYOK_GLOSSARY]) state.settings = await getSettings();
    return;
  }
  if (area !== "sync") return;
  if (changes[PREFERENCE_KEY.UI_THEME]) {
    const theme = changes[PREFERENCE_KEY.UI_THEME].newValue;
    if (state.settings) state.settings[PREFERENCE_KEY.UI_THEME] = theme;
    state.drawer?.setTheme(theme);
    state.batchDrawer?.setTheme(theme);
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
    if (state.batchWorkerActive) return;
    state.settings = await getSettings();
    if (state.active) await runAll();
    else state.drawer?.sync(state.settings, state.viewMode);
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
}

async function boot() {
  // A site grant can coincide with Chrome injecting the registered content script.
  if (globalThis.__komaReaderInstalled) return;
  globalThis.__komaReaderInstalled = true;
  chrome.runtime.onMessage.addListener(handleContentMessage);
  chrome.storage.onChanged.addListener(handleSettingsChange);
  await refreshSiteFeatures();
}

boot().catch((error) => log("boot failed", error));
