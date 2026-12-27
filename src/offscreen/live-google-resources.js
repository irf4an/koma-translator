// OCR is exclusive and LaMa submits one crop at a time. Both run in the
// same offscreen clock. Measure their intersection at each boundary, without
// delaying either worker or retaining a history of jobs.
export function createLiveResourceClock(now = () => performance.now()) {
  let ocr, inference;
  let last = 0, busy = 0;
  let blocker, behindTask = 0, idleGate = 0, waiting = 0;

  function tick() {
    const time = now();
    const elapsed = time - last;
    if (blocker === "task") behindTask += elapsed;
    if (blocker === "ocr") idleGate += elapsed;
    if (ocr) {
      busy += elapsed;
      if (inference) {
        ocr.overlap = (ocr.overlap || 0) + elapsed;
        inference.overlap = (inference.overlap || 0) + elapsed;
      }
    }
    last = time;
    return time;
  }

  return {
    setOcr(metrics) {
      tick();
      ocr = metrics;
    },
    setInference(metrics) {
      tick();
      inference = metrics;
    },
    // One drain loop owns the gate. Split task wait by its state, separately
    // from OCR overlap (which can also occur during another LaMa task).
    setBlocker(value) {
      if (waiting) tick();
      blocker = value;
    },
    queued(metrics, depth = 0) {
      const start = tick();
      const before = busy;
      const prior = behindTask, gate = idleGate;
      waiting++;
      metrics.depth = depth;
      return dropped => {
        metrics.taskWait = tick() - start;
        waiting--;
        metrics.queuedDuringOcr = busy - before;
        metrics.behindTask = behindTask - prior;
        metrics.idleGate = idleGate - gate;
        if (dropped) {
          metrics.dropped = 1;
          // Temporary cross-context timestamp, reduced to a visibility
          // category by the reader. No tab, page or job identifiers.
          metrics.dropTime = performance.timeOrigin + last;
        }
      };
    },
  };
}

export const liveResources = createLiveResourceClock();
