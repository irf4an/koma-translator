// One window belongs to one Google page. Both timestamps use the offscreen
// clock. This measures intersecting async work, not hardware utilization.
export function createGoogleLamaWindow() {
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  let start;
  let end;
  let ocrStart;
  return {
    ready,
    submitted() {
      start = performance.now();
      release();
    },
    settled() {
      end ??= performance.now();
      // Empty mask, dropped queue entry, unavailable WebGPU or failed init.
      release();
    },
    observeOcr(time) {
      if (start != null && end == null) ocrStart = time;
    },
    get hadOverlap() {
      return ocrStart != null && end > ocrStart;
    },
    overlap(from, to) {
      if (start == null) return 0;
      return Math.max(0, Math.min(to, end ?? to) - Math.max(from, start));
    },
  };
}
