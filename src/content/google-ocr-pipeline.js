import { timed } from "../shared/batch-profile.js";

// Google requests are short. Keep preparing the next image through render
// and save, even on textless pages. Translation stays in the foreground.
export function createGoogleOcrPipeline({ profile, signal, peek, decode, recognize, refine }) {
  let slot = null;
  let barrier = null;
  let failures = 0;

  function recordMiss(current, result) {
    if (!current.candidate || result?.page.ocr.googleConcurrency?.overlap > 0 || signal.aborted) return;
    const reason = !result ? "gtPrepFailed" : current.job?.miss || "gtUnknown";
    profile[reason] = (profile[reason] || 0) + 1;
  }

  async function prepare(entry, currentRefinement, previousId) {
    const imageStart = performance.now();
    const image = await entry.result;
    profile.gnAheadWait = (profile.gnAheadWait || 0) + performance.now() - imageStart;
    if (signal.aborted || image.error || !(image.canvas || image.dataUrl) || entry.valid?.() === false) return null;
    const source = image.canvas || await decode(image.dataUrl);
    // Only a tagged Google job can gate OCR on its final WebGPU submission.
    // Untagged jobs and the rest of a failed run retain the old barrier.
    if (currentRefinement && !previousId) await currentRefinement;
    if (signal.aborted || entry.valid?.() === false) return null;
    const timings = {};
    const page = await recognize(source, entry.url, timings, previousId);
    const end = performance.now();
    if (signal.aborted) return null;
    if (!page?.ocr) throw new Error("Google lookahead OCR unavailable");
    const concurrent = page.ocr.googleConcurrency;
    if (concurrent) {
      profile.googleGateWait = (profile.googleGateWait || 0) + concurrent.wait;
      if (concurrent.overlap > 0) {
        profile.googleConcurrentPages = (profile.googleConcurrentPages || 0) + 1;
        profile.googleLamaOverlap = (profile.googleLamaOverlap || 0) + concurrent.overlap;
      }
    }
    page.refinePromise = refine(page.ocr);
    failures = 0;
    return { page, end, duration: timings.ocr || 0 };
  }

  return {
    start(refinement, googleLamaId, job) {
      if (signal.aborted || slot || failures >= 3) return;
      barrier = refinement?.then(() => undefined, () => undefined);
      const entry = peek();
      if (!entry) return;
      profile.googleStarted = (profile.googleStarted || 0) + 1;
      const previousId = refinement && !profile.googleSerial ? googleLamaId : undefined;
      if (previousId) profile.googleCandidates = (profile.googleCandidates || 0) + 1;
      const task = prepare(entry, barrier, previousId).catch(() => {
        if (!signal.aborted) {
          if (previousId) profile.googleSerial = 1;
          failures++;
          profile.googleFailures = (profile.googleFailures || 0) + 1;
        }
        return null; // Foreground path still owns the original prefetched bytes.
      });
      slot = { index: entry.index, url: entry.url, task, candidate: Boolean(previousId), job };
    },

    async take(index, url) {
      if (!slot || signal.aborted) return null;
      const current = slot;
      const waitStart = performance.now();
      const result = await timed(profile, "googleWait", () => current.task);
      slot = null;
      recordMiss(current, result);
      if (!result || signal.aborted) return null;
      const { page, end, duration } = result;
      profile.googleOcr = (profile.googleOcr || 0) + duration;
      const hidden = Math.max(0, duration - Math.max(0, end - waitStart));
      profile.googleOverlap = (profile.googleOverlap || 0) + hidden;
      if (index === current.index && url === current.url) return page;
      await page.refinePromise;
      return null;
    },

    async drain() {
      const current = slot;
      slot = null;
      if (signal.aborted) return;
      if (barrier) await barrier;
      barrier = null;
      if (current && !signal.aborted) {
        const result = await current.task;
        recordMiss(current, result);
        if (!signal.aborted) await result?.page.refinePromise;
      }
    },
  };
}
