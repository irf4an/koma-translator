import assert from "node:assert/strict";
import { groupAiDetections } from "../src/offscreen/bubble-detector.js";
import { mergeHorizontalFragmentsInCluster, splitTallLineBoxesWithBlobs } from "../src/offscreen/paddle-ocr.js";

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

// Staggered double spiky bubble: a giant text_bubble spanning BOTH bubbles must NOT be stolen by one bubble.
const staggered = [
  { label: 0, score: 0.82, x1: 33, y1: 86, x2: 168, y2: 308 },  // lower-left bubble
  { label: 0, score: 0.80, x1: 83, y1: 27, x2: 242, y2: 224 },  // upper-right bubble
  { label: 1, score: 0.85, x1: 59, y1: 51, x2: 205, y2: 277 },  // giant merged text_bubble spanning both
];
const stagRegions = groupAiDetections(staggered, 246, 309, { bubblesOnly: false });
const lowerLeft = stagRegions.find((r) => r.bubbleBox.x === 33);
assert.ok(lowerLeft, "Lower-left bubble present");
assert.equal(lowerLeft.hasTextDet, false, "Lower-left bubble must not steal giant cross-bubble text_bubble");
assert.ok(lowerLeft.textBox.y >= lowerLeft.bubbleBox.y, "Lower-left textBox must stay inside its bubbleBox");

// Fused multi-line splitting regression tests (tightly spaced 4-line and 5-line English bubbles
// fused by page-scale DBNet on wide spreads, while preserving single tall headings).
const makeRowBlobs = (xStart, y, count, charW, charH, gapX) =>
  Array.from({ length: count }, (_, i) => ({
    x: xStart + i * (charW + gapX),
    y,
    w: charW,
    h: charH,
  }));

// 4-line fused box (99x77) with 9px letter blobs (e.g. "YOU'VE / NEVER SAID / THAT TO ME / BEFORE!").
const fourLineBox = [{ x: 822, y: 670, w: 99, h: 77, score: 0.9 }];
const fourLineBlobs = [
  ...makeRowBlobs(846, 682, 5, 7, 9, 2),
  ...makeRowBlobs(831, 696, 8, 7, 9, 2),
  ...makeRowBlobs(830, 710, 8, 7, 9, 2),
  ...makeRowBlobs(841, 724, 6, 7, 9, 2),
];
const fourSplit = splitTallLineBoxesWithBlobs(
  fourLineBox,
  { blobs: fourLineBlobs, capH: 9, medH: 9 },
  1467,
  930,
  "en",
);
assert.equal(fourSplit.length, 4, `Expected 4-line fused box to split into 4 lines, got ${fourSplit.length}`);

// 5-line fused box (128x80) with 9px letter blobs (e.g. "WAS THERE / A PARTICULAR / REASON YOU / HAD TO SHOUT, / THOUGH?").
const fiveLineBox = [{ x: 484, y: 757, w: 128, h: 80, score: 0.9 }];
const fiveLineBlobs = [
  ...makeRowBlobs(506, 760, 7, 8, 9, 2),
  ...makeRowBlobs(498, 775, 9, 8, 9, 2),
  ...makeRowBlobs(504, 790, 8, 8, 9, 2),
  ...makeRowBlobs(495, 805, 9, 8, 9, 2),
  ...makeRowBlobs(515, 820, 6, 8, 9, 2),
];
const fiveSplit = splitTallLineBoxesWithBlobs(
  fiveLineBox,
  { blobs: fiveLineBlobs, capH: 9, medH: 9 },
  1467,
  930,
  "en",
);
assert.equal(fiveSplit.length, 5, `Expected 5-line fused box to split into 5 lines, got ${fiveSplit.length}`);

// Single tall 50px heading box (140x56) must NOT be split.
const headingBox = [{ x: 100, y: 100, w: 140, h: 56, score: 0.95 }];
const headingBlobs = makeRowBlobs(106, 103, 5, 22, 50, 4);
const headingSplit = splitTallLineBoxesWithBlobs(
  headingBox,
  { blobs: headingBlobs, capH: 30, medH: 28 },
  1200,
  1600,
  "en",
);
assert.equal(headingSplit.length, 1, "Single tall heading must remain unsplit");

// A tall border artifact next to two stacked 9px dialogue lines must NOT bridge them into one row.
const bridgedTest = mergeHorizontalFragmentsInCluster([
  { x: 829, y: 709, w: 82, h: 9, score: 0.98 },
  { x: 840, y: 724, w: 60, h: 8, score: 0.99 },
  { x: 905, y: 717, w: 18, h: 33, score: 0.75 },
]);
assert.equal(bridgedTest.length, 3, `Expected 3 separate boxes, got ${bridgedTest.length}`);
assert.ok(bridgedTest.find((b) => b.y === 709)?.h <= 10, "Top line height must stay <= 10");
assert.ok(bridgedTest.find((b) => b.y === 724)?.h <= 10, "Bottom line height must stay <= 10");

// Same-row fragments with matching heights must still merge into one line.
const sameRowMerged = mergeHorizontalFragmentsInCluster([
  { x: 830, y: 696, w: 47, h: 9, score: 0.99 },
  { x: 876, y: 696, w: 35, h: 9, score: 0.99 },
]);
assert.equal(sameRowMerged.length, 1, "Same-row fragments must merge into 1 box");
assert.equal(sameRowMerged[0].x, 830);
assert.equal(sameRowMerged[0].w, 81);

console.log("PASS bubble-detector unit tests");
