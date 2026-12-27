// Only the first visible image can delay a ready neighbour. Start the
// budget when that neighbour first competes, not while all images load.
const GRACE_MS = 1200;

export function createStartupPriority({ signal, active, wake, record, wakeOnLoad = false }) {
  let first, started, timer, done = false;
  const cancel = () => finish("released");
  signal.addEventListener("abort", cancel, { once: true });

  function finish(reason) {
    if (done) return;
    done = true;
    signal.removeEventListener("abort", cancel);
    if (first && (wakeOnLoad || started != null)) {
      first.el.removeEventListener("load", resume);
      first.el.removeEventListener("error", resume);
    }
    if (started != null) {
      clearTimeout(timer);
      record(reason);
      record("priorityMs", performance.now() - started);
    }
    first = null;
  }

  function resume(event) {
    if (done) return;
    if (!active() || signal.aborted) return cancel();
    if (!event) finish("timeout");
    else if (event.type === "error") cancel();
    else if (wakeOnLoad && started == null) record("loadWake");
    // Re-run the normal picker so scroll, source and readiness are current.
    wake();
  }

  function scan(target, index, eligible) {
    if (done || (!first && !target)) return;
    if (!eligible || !target || target.kind !== "img" || !target.url) return cancel();
    if (first && (first.el !== target.el || first.url !== target.url || first.index !== index)) return cancel();
    if (!first) {
      first = { el: target.el, url: target.url, index };
      // The first LLM anchor can load before any neighbour competes.
      // Reuse the tentative priority listener and the ordinary picker.
      if (wakeOnLoad && !first.el.complete) {
        first.el.addEventListener("load", resume);
        first.el.addEventListener("error", resume);
      }
    }
    if (target.el.complete && !target.el.naturalWidth) cancel();
  }

  function hold() {
    if (done || !first || first.el.complete) return false;
    if (started == null) {
      started = performance.now();
      record("holds");
      first.el.addEventListener("load", resume);
      first.el.addEventListener("error", resume);
      timer = setTimeout(resume, GRACE_MS);
    }
    if (performance.now() - started >= GRACE_MS) {
      finish("timeout");
      return false;
    }
    return true;
  }

  return { scan, hold, cancel, picked: () => finish("priorityPicked"), done: () => done };
}
