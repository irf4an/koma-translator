// Return only a numeric delay across the extension message boundary.
export function retryAfterMs(value, now = Date.now()) {
  const text = value?.trim();
  if (!text) return 0;
  const delay = /^\d+$/.test(text) ? Number(text) * 1000
    : /^[A-Za-z]/.test(text) ? Date.parse(text) - now : 0;
  return Number.isSafeInteger(delay) && delay > 0 ? delay : 0;
}
