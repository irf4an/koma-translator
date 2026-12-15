import assert from "node:assert/strict";
import { groupAiDetections } from "../src/offscreen/bubble-detector.js";

const raw = [
  // Two speech bubbles (label 0) with nested text_bubble (label 1)
  { label: 0, score: 0.97, x1: 50, y1: 60, x2: 360, y2: 290 },
  { label: 1, score: 0.94, x1: 85, y1: 135, x2: 330, y2: 220 },
  // Duplicate overlapping bubble detection (should be suppressed by NMS)
  { label: 0, score: 0.72, x1: 54, y1: 63, x2: 358, y2: 288 },
  // Second bubble right next to it (double bubble — must stay separate!)
  { label: 0, score: 0.96, x1: 365, y1: 70, x2: 660, y2: 300 },
  { label: 1, score: 0.91, x1: 400, y1: 140, x2: 625, y2: 230 },
  // Free text outside bubbles (label 2)
  { label: 2, score: 0.85, x1: 100, y1: 500, x2: 320, y2: 580 },
  // Free text overlapping a bubble (should be skipped)
  { label: 2, score: 0.80, x1: 90, y1: 140, x2: 310, y2: 210 },
  // Low-confidence noise (should be dropped)
  { label: 2, score: 0.28, x1: 700, y1: 700, x2: 800, y2: 750 },
];

const allRegions = groupAiDetections(raw, 900, 1250, { bubblesOnly: false });
assert.equal(allRegions.length, 3, "Expected 2 separate bubbles + 1 free text");
assert.equal(allRegions.filter((r) => r.kind === "bubble").length, 2);
assert.equal(allRegions.filter((r) => r.kind === "text_free").length, 1);

const b0 = allRegions.find((r) => r.bubbleBox.x === 50);
assert.ok(b0, "First bubble present");
assert.deepEqual(b0.textBox, { x: 85, y: 135, w: 245, h: 85 });

const onlyBubbles = groupAiDetections(raw, 900, 1250, { bubblesOnly: true });
assert.equal(onlyBubbles.length, 2, "bubblesOnly should exclude text_free");
assert.ok(onlyBubbles.every((r) => r.kind === "bubble"));

console.log("PASS bubble-detector unit tests");
