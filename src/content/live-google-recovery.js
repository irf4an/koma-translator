const BACKOFF_MINUTES = [3, 6, 12, 24];

export function formatCooldown(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return parts.map(n => String(n).padStart(2, "0")).join(":");
}

// Only extend the live scheduling deadline. Never change provider cooldowns.
export function createRecovery({ signal, active, remaining, display, resume, stats }) {
  let deferred = new WeakMap();
  let timer, trial = false, closed = false;
  let streak = 0, saved, manualTrial = false;
  const manual = () => streak > BACKOFF_MINUTES.length;
  const delay = () => Math.max(remaining(), stats.until - Date.now(), 0);
  function stop() {
    if (closed) return;
    clearTimeout(timer);
    closed = true;
    saved = null;
    stats.until = 0;
    stats.manual = false;
    if (stats.since != null) {
      stats.elapsed += performance.now() - stats.since;
      stats.since = null;
    }
    signal.removeEventListener("abort", stop);
  }
  signal.addEventListener("abort", stop, { once: true });
  function tick() {
    if (!active() || closed) return stop();
    const ms = delay();
    if (ms > 0) {
      display(formatCooldown(ms), streak, manual());
      timer = setTimeout(tick, Math.min(ms, 1000));
      return;
    }
    if (manual()) {
      display(null, streak, true, retry);
      return;
    }
    wake();
  }
  function retry() {
    if (closed || !active() || !manual() || stats.since == null || delay()) return;
    stats.manualRetries++;
    stats.manual = false;
    manualTrial = true;
    wake();
  }
  function wake() {
    stats.elapsed += performance.now() - stats.since;
    stats.since = null;
    deferred = new WeakMap();
    trial = true;
    resume();
  }
  function defer(el, signature, prevented) {
    if (closed || !active() || (stats.since == null && !remaining())) return false;
    deferred.set(el, signature);
    if (prevented) stats.prevented++;
    if (stats.since == null) {
      stats.pauses++;
      if (!manual()) streak++;
      stats.peakStreak = Math.max(stats.peakStreak, streak);
      stats.manual = manual();
      stats.until = Date.now() + (BACKOFF_MINUTES[streak - 1] || 0) * 60000;
      stats.since = performance.now();
      trial = false;
      tick();
    }
    return true;
  }
  return {
    stop, defer,
    save(entry) {
      if (!closed && entry) saved = entry;
    },
    reuse(el, key) {
      if (!trial || !saved || !key || saved.key !== key || saved.el !== el ||
          !el.isConnected || !el.complete || el.naturalWidth !== saved.width ||
          el.naturalHeight !== saved.height || (el.currentSrc || el.src) !== saved.url) return null;
      stats.reused++;
      return saved;
    },
    waiting: () => stats.since != null,
    blocked: (el, signature) => deferred.get(el) === signature && deferred.has(el),
    trial: () => trial,
    result(success) {
      if (success && !closed) {
        streak = 0;
        saved = null;
      }
      if (!trial || closed) return;
      stats.attempts++;
      if (success && manualTrial) stats.manualRecovered++;
      else if (success) stats.recovered++;
      else stats.failed++;
      manualTrial = false;
      trial = false;
    },
  };
}
