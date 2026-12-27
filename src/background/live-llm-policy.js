import { retryAfterMs } from "../shared/live-retry-after.js";

// Only resolved provider codes and the fixed batch prefix enter these maps.
// History is deliberately local to this service worker.
const transient = new Map();
const fullUntil = new Map();

export function useCompactPrompt(promptKey, now = performance.now()) {
  return now >= (fullUntil.get(promptKey) || 0);
}

export function preferFullPrompt(promptKey, now = performance.now()) {
  fullUntil.set(promptKey, now + 300_000);
}

// One retry, as before. Count time already spent awaiting an isolated slow
// gateway failure toward the original 1.5s delay, with a 750ms floor.
// Repeated outages restore or extend the wait. A long provider deadline
// suppresses the inline retry rather than blocking the reader indefinitely.
export function liveRetryDelay(provider, sample, header, now = performance.now()) {
  const prev = transient.get(provider);
  const streak = prev && now - prev.time < 60_000 ? Math.min(prev.count + 1, 3) : 1;
  transient.set(provider, { time: now, count: streak });
  const requested = retryAfterMs(header);
  const credit = streak === 1 && sample.headers >= 250 ? Math.min(750, Math.floor(sample.headers)) : 0;
  const delay = streak >= 3 ? 3000 : 1500 - credit;
  if (requested > 0) sample.serverWait = requested;
  if (requested > 10000) {
    sample.suppressed = 1;
    return null;
  }
  sample.retryMs = Math.max(delay, requested);
  return sample.retryMs;
}
