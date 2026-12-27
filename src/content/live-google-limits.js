const names = ["Google GTX", "Google alt", "MyMemory"];

// Observe the original promise. Never retain the response, request or text.
export function observeLimits(row, diagnostic) {
  const events = row.limitEvents = [];
  diagnostic.liveLimit = (service, kind) => events.push({ service, kind });
  const request = diagnostic.request;
  diagnostic.request = (route, send, expected) => {
    const service = route === "gtMemory" ? 2 : route === "gtAlt" ? 1 : 0;
    const promise = request(route, send, expected);
    const event = { service, kind: "pending" };
    events.push(event);
    promise.then(res => {
      event.kind = res?.status === 429 ? "429" : res?.ok ? "ok" : "error";
      if (event.kind === "429" && Number.isSafeInteger(res.retryAfterMs) && res.retryAfterMs > 0) {
        event.retryAfterMs = res.retryAfterMs;
      }
    }, () => { event.kind = "error"; });
    return promise;
  };
}

export function describeLimits(rows, remaining, seconds) {
  if (!rows.some(r => r.limitEvents)) return [];
  const stats = names.map(() => ({ requests: 0, ok: 0, "429": 0, cooldown: 0, quota: 0, hints: 0, last: 0 }));
  const failed = new Set();
  const history = [];
  let previous, limited = 0, repeated = 0, recovered = 0, work = 0, noRequest = 0;
  let blocked = 0, quota = 0, http = 0;
  let saw429 = 0, sawQuota = 0, sawCooldown = 0;
  for (const row of rows) {
    const events = row.limitEvents || [];
    let sent = false;
    for (const { service, kind, retryAfterMs } of events) {
      const s = stats[service];
      if (retryAfterMs) {
        s.hints++;
        s.last = retryAfterMs;
      }
      if (kind in s) s[kind]++;
      if (kind === "cooldown" || kind === "quota") continue;
      sent = true;
      s.requests++;
      if (previous !== service) history.push("#" + row.id + " " + names[service]);
      previous = service;
    }
    const id = row.elementId;
    if (row.outcome === "limited" && row.lastStage === "translate") {
      limited++;
      if (events.some(e => e.kind === "429")) saw429++;
      if (events.some(e => e.kind === "quota")) sawQuota++;
      if (events.some(e => e.kind === "cooldown")) sawCooldown++;
      if (!sent) noRequest++;
      work += row.deep.ocrWork || 0;
      if (id != null) {
        if (failed.has(id)) repeated++;
        failed.add(id);
      }
      const last = events.at(-1)?.kind;
      if (last === "cooldown") blocked++;
      if (last === "quota") quota++;
      if (last === "429") http++;
    } else if ((row.outcome === "translated" || row.outcome === "cached") && failed.delete(id)) {
      recovered++;
    }
  }
  const lines = ["", "Google translation rate limits",
    "Service · requests / HTTP OK / HTTP 429 / cooldown checks blocked / quota signals / remaining now"];
  stats.forEach((s, i) => lines.push(names[i] + "  " +
    [s.requests, s.ok, s[429], s.cooldown, s.quota, remaining ? seconds(remaining[i]) : "—"].join(" / ")));
  lines.push("Retry-After · signals / last requested delay");
  stats.forEach((s, i) => lines.push(names[i] + "  " + s.hints + " / " + (s.hints ? seconds(s.last) : "—")));
  lines.push("Translation limited / without HTTP request  " + limited + " / " + noRequest,
    "Limited attempts with HTTP 429 / cooldown / quota (can overlap)  " + [saw429, sawCooldown, sawQuota].join(" / "),
    "Last event · HTTP 429 / cooldown / quota / other  " + [http, blocked, quota, limited - http - blocked - quota].join(" / "),
    "Same element · repeated limits / recovered / unresolved  " + [repeated, recovered, failed.size].join(" / "),
    "OCR work on limited attempts (overlapping)  " + seconds(work),
    "HTTP OK can include quota responses. Replaced or recycled elements can affect retry counts.");
  if (history.length) lines.push("Request routes · last 10 transitions",
    history.slice(-10).join(" → "));
  return lines;
}
