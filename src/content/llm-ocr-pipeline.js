import { timed } from "../shared/batch-profile.js";

// Only observe the reader while an LLM request is outstanding. The existing
// prefetch probe owns page selection, URL validation and request pacing.
function watchReader(signal, probe) {
  const observer = new MutationObserver(check);
  let stopped = false;
  function stop() {
    stopped = true;
    observer.disconnect();
    signal.removeEventListener("abort", stop);
  }
  function check() {
    if (!stopped && (signal.aborted || probe())) stop();
  }
  observer.observe(document.documentElement, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ["alt", "class", "src", "srcset", "data-src", "data-srcset",
      "data-original", "data-lazy-src", "data-image", "data-page-src", "data-full-src"],
  });
  signal.addEventListener("abort", stop, { once: true });
  check(); // Cover a mount between the last probe and translation start.
  return stop;
}

// Only the current page may translate. The single lookahead slot borrows
// already requested image bytes and never navigates or touches dialogue state.
export function createLlmOcrPipeline({ profile, signal, peek, prepare }) {
  let slot = null;
  let disabled = false;
  let suspended = false;
  let consecutiveFailures = 0;
  let activeRefinement = null;
  let stopWatching = null;

  function stopReaderWatch() {
    stopWatching?.();
    stopWatching = null;
  }

  async function drain() {
    stopReaderWatch();
    const current = slot;
    slot = null;
    if (activeRefinement && !signal.aborted) await activeRefinement;
    activeRefinement = null;
    if (!current || signal.aborted) return;
    const page = await current.task;
    if (!signal.aborted) await page?.refinePromise;
  }

  async function run(entry, refinement, window) {
    const [image] = await Promise.all([entry.result, refinement]);
    if (signal.aborted) return null;
    if (entry.valid?.() === false) {
      window.transition.reason = "missStale";
      return null;
    }
    if (image.error || !(image.canvas || image.dataUrl)) {
      window.transition.reason = "missFetch";
      return null;
    }
    if (window.end !== Infinity) {
      window.transition.reason = window.blocker;
      return null;
    }
    const timings = {};
    const page = await prepare(image.canvas || image.dataUrl, entry.url, timings, () =>
      entry.valid?.() !== false && (!window.transition.late || window.end === Infinity));
    if (!page) {
      window.transition.reason = entry.valid?.() === false ? "missStale" : "missEarly";
      return null;
    }
    consecutiveFailures = 0;
    const end = performance.now();
    // Only the OCR round trip counts here, excluding decode and the LaMa barrier.
    const duration = timings.ocr;
    profile.aheadOcr = (profile.aheadOcr || 0) + duration;
    const overlap = Math.max(0, duration - Math.max(0, end - window.end));
    profile.ocrOverlap = (profile.ocrOverlap || 0) + overlap;
    return page;
  }

  return {
    stopReaderWatch,

    async translate(refinement, translate, transition = {}, probe) {
      // Retain a completion barrier, not the previous page's inpainted image.
      activeRefinement = refinement?.then(() => undefined, () => undefined);
      const entry = !disabled && !suspended && !slot && peek();
      const watch = !entry && !disabled && !suspended && !slot && !signal.aborted && probe &&
        (transition.prefetch === "missUnmounted" || transition.prefetch === "missUrl") &&
        typeof MutationObserver !== "undefined";
      if (!entry && !watch) {
        transition.reason ??= disabled ? "missDisabled" : suspended ? "missRetry" : slot ? "missBusy" : transition.prefetch;
        return translate();
      }
      const window = { end: Infinity, transition };
      // Observe the existing promises without delaying translation or OCR.
      let imagePending = true;
      let lamaPending = Boolean(refinement);
      const imageDone = () => { imagePending = false; };
      const lamaDone = () => { lamaPending = false; };
      refinement?.then(lamaDone, lamaDone);
      function begin(candidate) {
        candidate.result.then(imageDone, imageDone);
        const task = run(candidate, refinement, window).catch(() => {
          transition.reason = "missFailure";
          // Keep the bytes for foreground OCR. Only repeated preparation failures
          // open the circuit, never a transient page save or translation error.
          if (!signal.aborted) {
            profile.pipelineFailures = (profile.pipelineFailures || 0) + 1;
            if (++consecutiveFailures >= 3) {
              disabled = true;
              profile.pipelineTrips = (profile.pipelineTrips || 0) + 1;
            }
          }
          return null;
        });
        slot = { index: candidate.index, url: candidate.url, task, transition };
      }
      try {
        if (entry) begin(entry);
        else {
          transition.watched = true;
          stopWatching = watchReader(signal, () => {
            probe();
            const candidate = peek();
            if (!candidate) return false;
            transition.late = true;
            begin(candidate);
            return true;
          });
        }
        return await translate();
      } finally {
        stopReaderWatch();
        if (watch && !transition.late) transition.reason ??= transition.prefetch;
        window.end = performance.now();
        window.blocker = imagePending ? (lamaPending ? "missBoth" : "missImage")
          : lamaPending ? "missLama" : "missEarly";
      }
    },

    async take(index, url) {
      if (!slot) return null;
      const current = slot;
      slot = null;
      const page = await timed(profile, "pipelineWait", () => current.task);
      if (signal.aborted || !page) return null;
      if (index !== current.index || url !== current.url) {
        current.transition.reason = "missStale";
        await page.refinePromise;
        return null;
      }
      return page;
    },

    async suspend() {
      if (signal.aborted) return;
      if (!disabled && !suspended) {
        suspended = true;
        profile.suspensions = (profile.suspensions || 0) + 1;
      }
      await timed(profile, "drain", drain);
    },

    resume() {
      if (signal.aborted || disabled || !suspended) return;
      suspended = false;
      profile.recoveries = (profile.recoveries || 0) + 1;
    },

    async disable() {
      disabled = true;
      await drain();
    },
  };
}
