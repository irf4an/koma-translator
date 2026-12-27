import { explainLlmMismatch, recordLlmDrop, recordLlmOcrTiming } from "./live-llm-pipeline-profile.js";

export function createLiveGooglePipeline(options) {
  return createLiveOcrPipeline(options);
}

// A progressive refinement may outlive the request that started it. Guard
// only speculative OCR, never foreground OCR, translation or overlay setup.
export function createLiveLlmPipeline(options) {
  const pending = new Set();
  const pipeline = createLiveOcrPipeline(options, () => pending.size > 0);
  function track(refinement) {
    if (!refinement || pending.has(refinement)) return;
    pending.add(refinement);
    const release = () => {
      pending.delete(refinement);
      if (!pending.size) pipeline.probe();
    };
    refinement.then(release, release);
  }
  return { ...pipeline, track };
}

function sameLlmImage(identity, selection) {
  if (!identity?.el || !Number.isInteger(identity.index) || identity.index < 0 || !identity.url ||
      !Number.isInteger(selection?.index) || selection.index < 0 || selection.ambiguous || selection.missing) return false;
  const { el, url, naturalWidth, naturalHeight } = identity;
  const target = selection.target;
  return target?.kind === "img" && target.el === el && target.url === url &&
    el.isConnected && el.complete && (el.currentSrc || el.src) === url &&
    naturalWidth > 0 && naturalHeight > 0 && el.naturalWidth === naturalWidth && el.naturalHeight === naturalHeight;
}

// A reader can unmount earlier pages during pacing or OCR. Verify the
// already-selected image against the current list without invoking the
// picker, moving the viewport or reconciling the next image slot.
function currentLlmSelection(identity, selection) {
  try {
    const targets = identity.readTargets();
    let index = -1;
    for (let i = 0; i < targets.length; i++) {
      if (targets[i].url !== identity.url) continue;
      if (index !== -1) return { ...selection, ambiguous: true };
      index = i;
    }
    if (index >= 0 && targets[index].kind === "img" && targets[index].el === identity.el) {
      return { ...selection, index };
    }
  } catch {
    // If the reader is between layouts, let normal foreground OCR handle it.
  }
  return { ...selection, missing: true };
}

function noteIndexChange(job, selection) {
  if (!job.identity || job.rebinding || !Number.isInteger(selection?.index) ||
      selection.index < 0 || selection.index === job.identity.index) return;
  job.rebinding = true;
  job.record("rebindAttempts");
}

// One speculative OCR per live translation. This helper never owns
// a page, writes cache, translates a second page or installs an overlay.
function createLiveOcrPipeline({ signal, active, now = () => performance.now() }, hasRefinement) {
  let window;
  let slot;
  let running = false;
  let disabled = false;
  let cancelWait;

  function drop(job, reason) {
    job.record("discarded");
    if (job.rebinding) job.record("rebindRejected");
    if (hasRefinement) recordLlmDrop(job, reason);
    job.dropped = true;
    if (job.end != null) job.record("discardedMs", job.end - job.start);
  }
  function discard(reason) {
    if (!slot) return;
    drop(slot, reason);
    slot = null;
  }

  function fail(record) {
    disabled = true;
    record("failures");
  }

  function guarded(w) {
    if (!hasRefinement) return false;
    if (hasRefinement()) {
      if (w.guardStart == null) {
        w.record("guarded");
        w.guardStart = now();
      }
      return true;
    }
    if (w.guardStart != null) {
      w.record("guardMs", now() - w.guardStart);
      w.record("guardReleased");
      w.guardStart = null;
    }
    return false;
  }

  // Recheck on image arrival or a viewport change during a request. A cache
  // lookup that outlives that request must never launch speculative work.
  function probe() {
    const w = window;
    if (!w || w.started || disabled || running || slot || !active()) return;
    if (guarded(w)) return;
    if (w.checking) {
      w.again = true;
      return;
    }
    w.checking = true;
    Promise.resolve().then(async () => {
      if (window !== w || !active() || guarded(w)) return;
      const input = await w.prepare(() => window === w && active());
      if (window !== w || !active() || guarded(w)) return;
      if (!input?.run) {
        w.reason = input?.reason || "unavailable";
        w.detail = input?.detail;
        return;
      }
      const { key, dataUrl, run } = input;
      const job = { key, dataUrl, record: w.record, start: now() };
      if (hasRefinement) job.identity = input.identity;
      w.started = true;
      running = true;
      slot = job;
      w.record("started");
      job.result = (async () => {
        let result;
        try {
          result = await run();
          return result;
        } catch {
          fail(w.record);
          return null;
        } finally {
          running = false;
          job.end = now();
          if (hasRefinement) recordLlmOcrTiming(job, result);
          if (job.dropped) w.record("discardedMs", job.end - job.start);
          w.record("work", job.end - job.start);
          job.overlap = Math.max(0, Math.min(job.end, w.end ?? job.end) - job.start);
          w.record("overlap", job.overlap);
        }
      })();
    }).catch(() => {
      if (window === w && active()) fail(w.record);
    }).finally(() => {
      w.checking = false;
      if (window === w && w.again) {
        w.again = false;
        probe();
      }
    });
  }

  async function during(translation, prepare, record) {
    discard("superseded");
    const w = { prepare, record, reason: disabled ? "disabled" : running ? "busy" : "unavailable" };
    window = w;
    record("opportunities");
    probe();
    try {
      return await translation;
    } catch (error) {
      discard("translation");
      throw error;
    } finally {
      w.end = now();
      if (window === w) window = null;
      if (w.guardStart != null) {
        record("guardMs", w.end - w.guardStart);
        record("guardClosed");
        record("guardSince", w.guardStart);
        record("guardUntil", w.end);
      } else if (!w.started) {
        record(w.reason);
        if (w.reason === "outside" && w.detail) record(w.detail);
      }
    }
  }

  // The foreground picker owns selection. Only a live LLM job may follow
  // an index change, and only for the same element and exact OCR input.
  function take(key, dataUrl, record, selection) {
    const job = slot;
    if (!job) return null;
    const live = active();
    if (job.identity && live) noteIndexChange(job, selection);
    if (!live || !key || job.key !== key || job.dataUrl !== dataUrl ||
        (hasRefinement && (!dataUrl || !sameLlmImage(job.identity, selection)))) {
      if (hasRefinement && live) record("afterDiscard");
      discard(hasRefinement && live ? explainLlmMismatch(job, selection, key, dataUrl) : "inactive");
      return null;
    }
    slot = null;
    const ready = job.end != null;
    const shiftedAtTake = job.rebinding;
    return new Promise((resolve, reject) => {
      // The offscreen worker may finish after navigation. Release the reader
      // immediately while the bounded worker drains its own result.
      const abort = () => {
        if (hasRefinement) drop(job, signal.aborted ? "cancelled" : "inactive");
        reject(new DOMException("aborted", "AbortError"));
      };
      cancelWait = abort;
      job.result.then(result => {
        if (cancelWait !== abort) return;
        cancelWait = null;
        if (!active()) return abort();
        if (!result) {
          if (job.rebinding) job.record("rebindRejected");
          record("fallback");
          return resolve(null);
        }
        const current = job.identity ? currentLlmSelection(job.identity, selection) : selection;
        if (job.identity) noteIndexChange(job, current);
        if (hasRefinement && !sameLlmImage(job.identity, current)) {
          job.record("dropAfterTake");
          record("afterDiscard");
          drop(job, explainLlmMismatch(job, current, key, dataUrl));
          return resolve(null);
        }
        record(ready ? "ready" : "late");
        if (hasRefinement) {
          record("usedOcrStart", job.start);
          record("usedOverlap", job.overlap);
          job.record("consumed");
          if (job.rebinding) {
            job.record("rebound");
            record("reboundUsed");
            record(ready ? "reboundReady" : "reboundLate");
            // L5D rejected only differences known at take. A later shift
            // still needs validation but cannot count as recovered work.
            if (shiftedAtTake) record("recoveredOverlap", job.overlap);
            else record("shiftAfterTake");
          }
        }
        resolve({ ...result, roundTrip: job.end - job.start });
      });
    });
  }

  function stop() {
    window = null;
    discard(signal.aborted ? "cancelled" : "inactive");
    cancelWait?.();
    cancelWait = null;
    signal.removeEventListener("abort", stop);
  }
  signal.addEventListener("abort", stop, { once: true });
  const pipeline = { probe, during, take, discard, stop };
  if (hasRefinement) {
    pipeline.canAdvance = () => active() && !disabled && !slot && !running && !hasRefinement();
    // A hint for background pacing only. take() still owns validation of
    // the cache key, bytes, current index and target after the wait.
    pipeline.pacingCandidate = selection => {
      if (disabled || !slot || !active() || !sameLlmImage(slot.identity, selection)) return null;
      return slot.end == null ? "running" : "ready";
    };
  }
  return pipeline;
}
