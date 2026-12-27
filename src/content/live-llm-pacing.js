// One live BYOK lane per document. The provider owns HTTP retries within
// a translation. These deadlines only restore the old background page delay.
const LIMITED_WINDOW_MS = 30_000;
const RETRY_WINDOW_MS = 6_000;

function responseHealth(samples) {
  if (!Array.isArray(samples) || !samples.length) return "unknown";
  if (samples.some(s => s?.status === 429)) return "limited";
  const first = samples[0];
  if (samples.length !== 1 || !(first?.status >= 200 && first.status < 300) ||
      first.compat || Number.isFinite(first.backoff)) return "retry";
  return "clean";
}

export function createLiveLlmPacing({ interval, sleep, isRateLimitError, now = () => performance.now() }) {
  let lastStart = -Infinity;
  let limitedUntil = -Infinity;
  let retryUntil = -Infinity;
  let healthy = false;
  let queued = 0;
  let tail = Promise.resolve();

  function plan(candidate) {
    const t = now();
    if (t < limitedUntil) return { reason: "limited", delay: interval };
    if (t < retryUntil) return { reason: "retry", delay: interval };
    if (!healthy || queued || !candidate) return { reason: "standard", delay: interval };
    return { reason: candidate, delay: 0 };
  }

  function run(signal, current, send) {
    queued++;
    const work = tail.then(async () => {
      // Start-to-start spacing lets completed translation and OCR count
      // toward the minimum. Recheck after a timer or a manual request.
      while (true) {
        if (signal?.aborted) throw new DOMException("aborted", "AbortError");
        if (!current()) return null;
        const remaining = lastStart + interval - now();
        if (remaining <= 0) break;
        await sleep(Math.ceil(remaining), signal);
      }
      const start = now();
      const gap = start - lastStart;
      lastStart = start;
      let health = "unknown";
      try {
        return await send(samples => { health = responseHealth(samples); }, gap);
      } catch (error) {
        if (isRateLimitError(error)) health = "limited";
        else if (health !== "limited") health = error?.name === "AbortError" ? "unknown" : "retry";
        throw error;
      } finally {
        healthy = health === "clean";
        if (health === "limited") limitedUntil = now() + LIMITED_WINDOW_MS;
        if (health === "retry") retryUntil = now() + RETRY_WINDOW_MS;
      }
    });
    const release = () => { queued--; };
    tail = work.then(release, release);
    return work;
  }

  return { plan, run };
}
