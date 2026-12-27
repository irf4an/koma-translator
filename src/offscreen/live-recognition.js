import { addMetric } from "../shared/deep-profile.js";
import { shadowThresholds } from "../shared/live-fallback.js";

// A fresh stats object belongs to one OCR pass. Only counters cross the
// worker bridge. Source geometry is compared locally, never OCR text/pixels.
const seen = new WeakMap();
const MAX_BOXES = 2048;

export function recordLineRun(stats, box, model, invert, glow, kind, width, elapsed) {
  const band = width <= 128 ? "small" : width <= 320 ? "medium" : "wide";
  addMetric(stats, band);
  addMetric(stats, band + "Ms", elapsed);
  const size = (model === "en" ? "english" : "multi") + band;
  addMetric(stats, size);
  addMetric(stats, size + "Ms", elapsed);
  addMetric(stats, model === "en" ? "english" : "multi");
  addMetric(stats, model === "en" ? "englishMs" : "multiMs", elapsed);
  if (kind === "vertical" || kind === "tight") {
    // Repacked strips have different source pixels even at the same size.
    addMetric(stats, "vertical");
    if (kind === "tight") addMetric(stats, "tight");
    return;
  }
  if (kind === "alternate") {
    addMetric(stats, "alternate");
    addMetric(stats, "alternateMs", elapsed);
  }
  let boxes = seen.get(stats);
  if (!boxes) seen.set(stats, boxes = new Set());
  const key = [box.x, box.y, box.w, box.h, model, +invert, +glow].join(",");
  if (boxes.has(key)) {
    addMetric(stats, "sameBox");
    addMetric(stats, "sameBoxMs", elapsed);
  } else if (boxes.size < MAX_BOXES) {
    boxes.add(key);
  } else {
    addMetric(stats, "unchecked");
  }
}

// Link the existing result objects by identity. Only fixed categories and
// flags survive the comparison. No words or tokens enter the profiler.
const selected = new WeakMap();
const byLine = new WeakMap();
const byBubble = new WeakMap();

export function compareFallback(stats, trigger, primary, alternate, winner, priorMs, flipped = false) {
  const c = primary.confidence;
  // Short-only implies a nonempty primary EN line. Observe the decisions
  // after the real model comparison, never short-circuit the recognizer.
  const shadow = trigger === "shortOnly" && primary.text
    ? shadowThresholds.filter(limit => c >= limit).map(limit => "shadow" + limit) : [];
  if (!alternate) {
    for (const key of shadow) addMetric(stats, key + "Failed");
    return addMetric(stats, "altFailed");
  }
  const band = c < 50 ? "c0" : c < 70 ? "c50" : c < 78 ? "c70" : c < 82 ? "c78" : c < 90 ? "c82" : "c90";
  const changed = primary.text !== alternate.text;
  const won = winner === alternate;
  addMetric(stats, !alternate.text ? "altEmpty" : changed ? "altChanged" : "altSame");
  const groups = [trigger, band, ...shadow];
  if (flipped) for (const key of shadow) addMetric(stats, key + "Flip");
  for (const group of groups) {
    addMetric(stats, group + "Calls");
    addMetric(stats, group + "Ms", (stats.alternateMs || 0) - priorMs);
    if (won) addMetric(stats, group + "Wins");
    if (won && changed) addMetric(stats, group + "Changes");
  }
  if (won && changed) addMetric(stats, "altWinChanged");
  if (won) selected.set(winner, { groups, changed });
}

export function linkFallbackLine(result, line) {
  const choice = selected.get(result);
  if (choice) selected.set(line, choice);
}

export function linkFallbackWords(lines, words) {
  const choices = lines.map(line => selected.get(line));
  if (choices.some(Boolean)) byLine.set(words, choices);
}

export function linkFallbackBubble(rawWords, keptWords, bubble) {
  const choices = byLine.get(rawWords);
  if (!choices) return;
  // Sanitization may copy individual words but preserves their line IDs.
  const kept = new Set(keptWords.map(w => w.line));
  const survivors = choices.filter((choice, i) => choice && kept.has("0:0:" + (i + 1)));
  if (survivors.length) byBubble.set(bubble, survivors);
}

export function countFinalFallbacks(stats, bubbles) {
  for (const bubble of bubbles) {
    const choices = byBubble.get(bubble);
    if (!choices) continue;
    addMetric(stats, "altFinalBubbles");
    for (const { groups, changed } of choices) {
      addMetric(stats, "altFinal");
      for (const group of groups) {
        if (group.startsWith("shadow")) addMetric(stats, group + "Final");
      }
      if (changed) {
        addMetric(stats, "altFinalChanged");
        for (const group of groups) addMetric(stats, group + "Kept");
      }
    }
  }
}
