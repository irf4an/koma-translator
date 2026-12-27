import { computeScaledDimensions, MESSAGE } from "../shared/consts.js";
import { createLiveGooglePipeline } from "./live-google-pipeline.js";

// Regular prefetch requires a loaded cross-origin <img> without CORS. A readable
// canvas must still go through the reader's normal scaling and WebP encoder.
export function proxyCandidate(target, origin) {
  return !proxyExclusion(target, origin);
}

function proxyExclusion(target, origin, loading = false) {
  if (target?.kind !== "img") return "notImage";
  const { el, url } = target;
  if (!el.isConnected) return "detached";
  if (!loading && !el.complete) return "loading";
  if (el.crossOrigin != null) return "cors";
  if (!loading && (!el.naturalWidth || !el.naturalHeight)) return "dimensions";
  if ((el.currentSrc || el.src) !== url) return "changed";
  if (loading) {
    // currentSrc can still describe the previous resource during a swap.
    // For responsive images only the browser can choose the actual source.
    const responsive = el.srcset || el.closest?.("picture");
    if (responsive ? !el.currentSrc : el.src && el.src !== url) return "changed";
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "scheme";
    return parsed.origin === origin ? "sameOrigin" : null;
  } catch {
    return "scheme";
  }
}

// First blocking condition in the existing reader selection order. The
// detected list can stop at a virtualized boundary or the actual chapter end.
export function prefetchExclusion({ next, role, index, total, target }, state, isReady) {
  if (role === "behind") return "behind";
  if (index + 1 >= total) return "noNext";
  if (!next) return "outside";
  const reason = proxyExclusion(next, location.origin);
  if (reason) return reason;
  if (next.url === target.url) return "duplicate";
  if (next.ambiguous) return "ambiguous";
  if (state.inFlight.has(next.el)) return "inFlight";
  if (state.overlays.has(next.el)) return "overlay";
  return isReady(next) ? null : "notReady";
}

function fetchImage(url, warmLlm = false) {
  return chrome.runtime.sendMessage({
    target: "background",
    type: MESSAGE.FETCH_IMAGE,
    payload: { imageUrl: url, googleImageDiagnostics: true, ...(warmLlm && { warmLlm: true }) },
  });
}

// One image slot per live reader session. Only the foreground loop can
// translate. Never start a second speculative transfer
// while a discarded one is still being serviced by the background proxy.
export function createLiveGoogleWindow(options) {
  return createLiveImageWindow(options, createLiveGooglePipeline);
}

// Each engine owns a bounded image slot and an independent OCR pipeline.
// Foreground LLM pacing remains in pumpWindow.
export function createLiveImageWindow({
  signal, interval, isActive, translationCoolingDown, hasCache, request = fetchImage,
  now = () => performance.now(), idleMs = 30_000,
  canPrefetch = () => true, warmOnAnchor = false,
}, createPipeline) {
  let lastStart = -Infinity;
  let imageUntil = 0;
  let translationUntil = 0;
  let pageUntil = 0;
  let slot;
  let fetching = false;
  let startupChecked = false;
  const active = () => !signal.aborted && isActive();
  const pipeline = createPipeline?.({ signal, active, now });
  const imageCooling = () => now() < imageUntil;
  const translationCooling = () => now() < translationUntil || translationCoolingDown();

  function clear(reason = "cleared") {
    if (!slot) return;
    clearTimeout(slot.timer);
    clearTimeout(slot.expiryTimer);
    if (slot.early && !slot.promise) slot.record("interrupted");
    else if (!slot.promise) slot.record(slot.checking ? "cacheInterrupted" : "timerInterrupted");
    else if (!slot.failed) {
      slot.record("discarded");
      slot.record("drop_" + (signal.aborted ? "cancelled" : reason));
    }
    slot = null;
  }
  // The pump can stop at anchor + 2 while the proxy is preparing anchor + 3.
  // Keep a single deadline across repeated viewport notifications. Check the
  // clock as well as the timer because timers can be throttled in hidden tabs.
  function idle() {
    pipeline?.discard("idle");
    if (!slot) return;
    if (!active()) return clear("cancelled");
    if (slot.expiresAt != null) return;
    const entry = slot;
    entry.expiresAt = now() + idleMs;
    entry.expiryTimer = setTimeout(() => {
      if (slot === entry) clear("expired");
    }, idleMs);
  }
  function reconcile(targets, first, last) {
    if (!slot) return;
    if (!active()) return clear("cancelled");
    if (slot.expiresAt != null && now() >= slot.expiresAt) return clear("expired");
    // Reader indices and DOM nodes can both change. Match only one exact URL
    // in the whole existing scan, including its query string and fragment.
    let index = -1;
    for (let i = 0; i < targets.length; i++) {
      if (targets[i]?.url !== slot.url) continue;
      if (index !== -1) return clear("ambiguous");
      index = i;
    }
    if (index === -1) {
      const changed = slot.el.isConnected && (slot.el.currentSrc || slot.el.src) !== slot.url;
      return clear(changed ? "url" : "missing");
    }
    if (index < first || index > last) return clear("window");
    const target = targets[index];
    // An incomplete image has no established dimensions for a safe rebind.
    // Even once loaded, require the original element and viewport anchor.
    if (slot.early && (index !== first || index !== slot.index || slot.el !== target.el)) return clear("selection");
    const reason = invalidImage(target);
    if (reason) return clear(reason);
    if (slot.index === index && slot.el === target.el) return;
    if (slot.index !== index) slot.record("indexChanged");
    if (slot.el !== target.el) slot.record("elementReplaced");
    slot.index = index;
    slot.el = target.el;
    slot.rebound = true;
    slot.record("rebound");
  }
  function sizeChanged(el) {
    return el.naturalWidth !== slot.width || el.naturalHeight !== slot.height;
  }
  function invalidImage(target) {
    if (target.url !== slot.url || (target.el.currentSrc || target.el.src) !== slot.url) return "url";
    if (slot.early) {
      if (proxyExclusion(target, location.origin, true)) return "identity";
      if (!slot.width && target.el.naturalWidth && target.el.naturalHeight) {
        bindSize(slot);
      }
      if (!slot.width) return target.el.complete ? "size" : null;
      return sizeChanged(target.el) ? "size" : null;
    }
    if (!proxyCandidate(target, location.origin)) return "identity";
    if (sizeChanged(target.el)) return "size";
    return null;
  }
  function pause(limited, source = "image") {
    const until = now() + (limited ? 30_000 : 6_000);
    if (source === "translation") translationUntil = Math.max(translationUntil, until);
    else if (source === "image") imageUntil = Math.max(imageUntil, until);
    else pageUntil = Math.max(pageUntil, until);
  }
  function delay() {
    // Keep conservative page pacing and the translator's own retry policy.
    // Only the image service can suppress a speculative image request.
    if (imageCooling() || translationCooling() || now() < pageUntil) return interval;
    return Math.max(0, Math.ceil(lastStart + interval - now()));
  }
  function bindSize(entry) {
    entry.width = entry.el.naturalWidth;
    entry.height = entry.el.naturalHeight;
    const scaled = computeScaledDimensions(entry.width, entry.height);
    entry.key = entry.keyForSize(entry.url, scaled.width, scaled.height);
  }

  // At most one startup attempt, using the same transfer slot as ordinary
  // prefetch. Never wait for this lookup in the reader or update lastStart.
  function earlyAnchor(targets, index, options) {
    if (startupChecked || !targets.length) return;
    startupChecked = true;
    const { eligible, keyForSize, cachedBeforeSize, record } = options;
    const target = targets[index];
    record("checks");
    if (!active() || fetching || slot || imageCooling() || !eligible()) return record("inactive");
    if (target?.kind !== "img" || target.el.complete) return record("notLoading");
    const { el, url } = target;
    if (proxyExclusion(target, location.origin, true) ||
        targets.some((other, i) => i !== index && other.url === url)) return record("ineligible");
    const entry = { kind: "img", el, url, index, early: true, keyForSize, record };
    slot = entry;
    if (el.naturalWidth && el.naturalHeight) bindSize(entry);
    const check = async () => {
      try {
        const exact = Boolean(entry.key);
        const cached = exact ? await hasCache(entry.key) : await cachedBeforeSize(url);
        if (slot !== entry) return;
        if (cached) return record("cacheSkip");
        if (cached == null && !exact) return record("cacheUnknown");
        if (!active() || !eligible() || imageCooling() || fetching) return record("inactive");
        if (el.complete) return record("tooLate");
        if (invalidImage(entry)) return record("ineligible");
        startTransfer(entry);
      } catch {
        if (slot === entry) record("cacheError");
      } finally {
        if (slot === entry && !entry.promise) {
          clearTimeout(entry.expiryTimer);
          slot = null;
        }
      }
    };
    check();
  }
  function startTransfer(entry) {
    const { record, url } = entry;
    if (!canPrefetch()) return record("inactive");
    const start = now();
    entry.started = true;
    record("started");
    if (translationCooling()) record("startedDuringTranslationCooldown");
    if (entry.beyondTranslation) record("extendedStarted");
    fetching = true;
    let transfer;
    try { transfer = request(url, warmOnAnchor && !!entry.early); } catch { transfer = null; }
    entry.promise = Promise.resolve(transfer).catch(() => null).then(response => {
      fetching = false;
      entry.done = true;
      const finished = now();
      record("elapsed", finished - start);
      for (const field of ["attempts", "headers", "body", "encode", "bytes"]) {
        const value = response?.imageTrace?.[field];
        if (Number.isFinite(value)) record(field, value);
      }
      if (response?.ok && response.dataUrl) {
        if (slot === entry && active()) {
          entry.dataUrl = response.dataUrl;
          if (pipeline?.track) entry.inputReadyAt = finished;
          if (!entry.early) pipeline?.probe();
          else if (!entry.el.complete) record("beforeLoad");
        }
        return response.dataUrl;
      }
      entry.failed = true;
      record("failed");
      const limited = response?.imageFailure === "gnHttp429";
      if (active()) pause(limited);
      entry.limited = limited;
      return null;
    });
  }
  function offer(candidate, index, keyForSize, record = () => {}, exclusion) {
    lastStart = now();
    record("checks");
    if (translationCooling()) record("translationCooling");
    if (imageCooling()) record("imageCooling");
    if (!candidate) return record(exclusion || "noNext");
    if (!canPrefetch()) return record("inactive");
    if (fetching || slot) return record("busy");
    if (!active()) return record("inactive");
    if (imageCooling()) return record("cooldown");
    const { el, url } = candidate;
    const { width, height } = computeScaledDimensions(el.naturalWidth, el.naturalHeight);
    const key = keyForSize(url, width, height);
    const entry = {
      kind: candidate.kind, el, url, index, key, record, beyondTranslation: candidate.beyondTranslation,
      width: el.naturalWidth, height: el.naturalHeight,
    };
    slot = entry;
    // Give the foreground proxy a head start. If selection catches up during
    // this timer or the cache lookup, take() cancels the offer immediately.
    entry.timer = setTimeout(async () => {
      try {
        if (slot !== entry) return;
        if (!active()) return record("inactive");
        if (imageCooling()) return record("cooldown");
        entry.checking = true;
        if (await hasCache(key)) {
          if (slot === entry) record("cacheSkip");
          return;
        }
        if (slot !== entry) return;
        if (!active()) return record("inactive");
        if (imageCooling()) return record("cooldown");
        const reason = proxyExclusion(entry, location.origin);
        if (reason) return record(reason);
        if (sizeChanged(entry.el)) return record("sizeChanged");
        startTransfer(entry);
      } catch {
        fetching = false;
        if (slot === entry) {
          if (entry.started) pause(false);
          record(entry.started ? "failed" : "cacheError");
        }
      } finally {
        if (slot === entry && !entry.promise) {
          clearTimeout(entry.expiryTimer);
          slot = null;
        }
      }
    }, interval);
  }
  // A foreground cache hit, readable canvas or higher-priority page may
  // bypass this slot. Only reconcile() can authorize a new node or index.
  function forSelection(target, index) {
    if (!slot) return false;
    if (!active()) {
      clear("cancelled");
      return false;
    }
    if (slot.expiresAt != null && now() >= slot.expiresAt) {
      clear("expired");
      return false;
    }
    if (slot.el === target.el || slot.index === index || slot.url === target.url) return true;
    const reason = invalidImage(slot);
    if (reason) clear(reason);
    else slot.record("differentSelected");
    return false;
  }
  function skip(target, index, reason) {
    if (forSelection(target, index)) clear(reason);
  }
  function mismatch(target, index, key) {
    if (!slot) return "cleared";
    if (slot.url !== target.url) return "url";
    if (slot.el !== target.el || slot.index !== index) return "selection";
    if (slot.early) {
      if (!target.el.complete) return "loading";
      const reason = invalidImage(target); // binds final dimensions before comparing keys
      if (reason) return reason;
    }
    if (slot.key !== key) return "key";
    if (!active()) return "cancelled";
    return slot.early ? null : invalidImage(target);
  }
  function take(target, index, key, record) {
    if (!forSelection(target, index)) return null;
    const reason = mismatch(target, index, key);
    if (reason || !slot.promise) {
      clear(reason);
      return null;
    }
    const entry = slot;
    // Once selected this is foreground work, including any remaining wait.
    clearTimeout(entry.expiryTimer);
    const ready = entry.done;
    const waitingSince = entry.early && now();
    return new Promise((resolve, reject) => {
      const abort = () => reject(new DOMException("aborted", "AbortError"));
      signal.addEventListener("abort", abort, { once: true });
      entry.promise.then(data => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) return;
        const changed = slot === entry ? mismatch(target, index, key) : "cleared";
        if (entry.early) entry.record("wait", now() - waitingSince);
        if (entry.limited && !changed) {
          slot = null;
          reject(new Error("Image fetch HTTP 429"));
          return;
        }
        if (!data || changed) {
          if (slot === entry) clear(changed);
          resolve(null);
          return;
        }
        slot = null;
        if (entry.inputReadyAt != null) record("inputReadyAt", entry.inputReadyAt);
        if (entry.early) {
          entry.record(ready ? "ready" : "late");
          resolve(data);
          return;
        }
        record(ready ? "ready" : "late");
        if (entry.rebound) record("reboundUsed");
        if (entry.beyondTranslation) record("extendedUsed");
        if (entry.expiresAt != null) record("idleUsed");
        resolve(data);
      });
    });
  }
  // Non-consuming access. Foreground take() still checks identity and
  // controls normal error handling, counters and image transfer pacing.
  function peek(target, index, key) {
    if (slot?.early || !slot?.dataUrl || mismatch(target, index, key)) return null;
    if (slot.expiresAt != null && now() >= slot.expiresAt) return null;
    return slot.dataUrl;
  }
  signal.addEventListener("abort", clear, { once: true });
  return {
    signal, delay, earlyAnchor, offer, take, peek, pipeline, skip, clear, pause, active, idle, reconcile,
    startupChecked: () => startupChecked,
    close() {
      this.priority?.cancel();
      this.recovery?.stop();
      pipeline?.stop();
      signal.removeEventListener("abort", clear);
      clear();
    },
  };
}
