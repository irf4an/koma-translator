import assert from "node:assert/strict";
import { computeScaledDimensions, MAX_STRIP_HEIGHT, MAX_STRIP_PIXELS } from "../src/shared/consts.js";
import {
  effectivePageArea,
  mapTileLineBox,
  mapTileRawDetection,
  mergeTiledLineBoxes,
  mergeTiledRawDetections,
  planVerticalTiles,
  shouldTileVertically,
} from "../src/offscreen/vertical-tiling.js";
import { groupAiDetections } from "../src/offscreen/bubble-detector.js";

// 1. Strip-aware downscale preserves crisp width on tall Manhwa/Webtoon strips without changing manga.
{
  const manga = computeScaledDimensions(1000, 1500);
  assert.deepEqual(manga, { width: 1000, height: 1500, scale: 1, isLongStrip: false });

  const strip8k = computeScaledDimensions(800, 8000);
  assert.equal(strip8k.isLongStrip, true);
  assert.equal(strip8k.width, 800, "800x8000 strip should stay full 800px wide");
  assert.equal(strip8k.height, 8000);

  const strip16k = computeScaledDimensions(1200, 16000);
  assert.equal(strip16k.isLongStrip, true);
  assert.ok(strip16k.width >= 800, `Expected readable width >= 800, got ${strip16k.width}`);
  assert.ok(strip16k.height <= MAX_STRIP_HEIGHT);
  assert.ok(strip16k.width * strip16k.height <= MAX_STRIP_PIXELS * 1.01);

  const strip20k = computeScaledDimensions(720, 20000);
  assert.equal(strip20k.isLongStrip, true);
  assert.equal(strip20k.height, MAX_STRIP_HEIGHT);
}

// 2. Vertical tiling trigger & effectivePageArea.
{
  assert.equal(shouldTileVertically(900, 1400), false);
  assert.equal(shouldTileVertically(800, 1600), false);
  assert.equal(shouldTileVertically(200, 600), false);
  assert.equal(shouldTileVertically(800, 1800), true);
  assert.equal(shouldTileVertically(800, 8000), true);

  assert.equal(effectivePageArea(900, 1400), 900 * 1400);
  assert.equal(effectivePageArea(800, 8000), 800 * Math.round(800 * 1.8));
}

// 3. Tile planner covers full height evenly with zero bottom sliver and guaranteed overlap.
{
  const single = planVerticalTiles(900, 1400);
  assert.equal(single.length, 1);
  assert.deepEqual(single[0], { y: 0, h: 1400, index: 0, isFirst: true, isLast: true });

  const tiles4k = planVerticalTiles(800, 4000);
  assert.ok(tiles4k.length >= 4 && tiles4k.length <= 6, `Expected 4-6 tiles, got ${tiles4k.length}`);
  assert.equal(tiles4k[0].y, 0);
  assert.equal(tiles4k[0].isFirst, true);
  const last = tiles4k[tiles4k.length - 1];
  assert.equal(last.y + last.h, 4000);
  assert.equal(last.isLast, true);
  for (let i = 0; i < tiles4k.length; i++) {
    assert.equal(tiles4k[i].h, tiles4k[0].h, "All tiles should share uniform height");
    if (i > 0) {
      const ov = tiles4k[i - 1].y + tiles4k[i - 1].h - tiles4k[i].y;
      assert.ok(ov >= 160, `Expected overlap >= 160px between tile ${i - 1} and ${i}, got ${ov}`);
    }
  }

  // Max tiles cap still guarantees full coverage and overlap.
  const tilesHuge = planVerticalTiles(600, 25000, { maxTiles: 16 });
  assert.equal(tilesHuge.length, 16);
  assert.equal(tilesHuge[0].y, 0);
  assert.equal(tilesHuge[15].y + tilesHuge[15].h, 25000);
  for (let i = 1; i < tilesHuge.length; i++) {
    const ov = tilesHuge[i - 1].y + tilesHuge[i - 1].h - tilesHuge[i].y;
    assert.ok(ov >= 150, `Expected overlap >= 150px under maxTiles cap, got ${ov}`);
  }
}

// 4. Seam-clipped RT-DETR bubble loses to intact interior detection even with higher score.
{
  const tiles = [
    { y: 0, h: 1200, index: 0, isFirst: true, isLast: false },
    { y: 900, h: 1200, index: 1, isFirst: false, isLast: true },
  ];
  const raw = [
    // Outer top edge of tile 0 must NOT be flagged as clipped.
    mapTileRawDetection({ label: 0, score: 0.90, x1: 60, y1: 2, x2: 300, y2: 180 }, tiles[0]),
    // Clipped bottom half in tile 0 (higher score 0.95) for a bubble actually spanning y=[1050..1280].
    mapTileRawDetection({ label: 0, score: 0.95, x1: 200, y1: 1050, x2: 520, y2: 1198 }, tiles[0]),
    // Intact full bubble in tile 1 (local y=[150..380] => page y=[1050..1280], lower score 0.88).
    mapTileRawDetection({ label: 0, score: 0.88, x1: 198, y1: 150, x2: 522, y2: 380 }, tiles[1]),
    // Corresponding nested text_bubble in tile 1.
    mapTileRawDetection({ label: 1, score: 0.87, x1: 230, y1: 190, x2: 490, y2: 340 }, tiles[1]),
    // Duplicate interior bubble in overlap zone (should dedupe).
    mapTileRawDetection({ label: 0, score: 0.82, x1: 40, y1: 940, x2: 190, y2: 1040 }, tiles[0]),
    mapTileRawDetection({ label: 0, score: 0.91, x1: 42, y1: 42, x2: 192, y2: 142 }, tiles[1]),
  ];
  assert.equal(raw[0].edgeClipped, false, "Top border of first tile is page edge, not internal cut");
  assert.equal(raw[1].edgeClipped, true, "Bottom border of tile 0 is internal cut");
  assert.equal(raw[2].edgeClipped, false, "Interior detection in tile 1 is intact");

  const merged = mergeTiledRawDetections(raw);
  const regions = groupAiDetections(merged, 800, 2100);
  assert.equal(regions.length, 3, "Expected 3 unique bubbles after cross-tile merge");

  const seamBubble = regions.find((r) => r.bubbleBox.x >= 190 && r.bubbleBox.x <= 210);
  assert.ok(seamBubble, "Seam-spanning bubble must survive");
  assert.ok(
    seamBubble.bubbleBox.y + seamBubble.bubbleBox.h >= 1270,
    `Intact bubble (y2=1280) must win over clipped fragment (y2=1198), got y2=${seamBubble.bubbleBox.y + seamBubble.bubbleBox.h}`,
  );
}

// 5. Giant vertical box clipped in BOTH tiles stitches cleanly into one full box.
{
  const tiles = [
    { y: 0, h: 1200, index: 0, isFirst: true, isLast: false },
    { y: 950, h: 1200, index: 1, isFirst: false, isLast: true },
  ];
  const raw = [
    // Monster 600px tall narration box spanning y=[800..1400]: clipped bottom in tile 0, clipped top in tile 1.
    mapTileRawDetection({ label: 0, score: 0.86, x1: 120, y1: 800, x2: 420, y2: 1199 }, tiles[0]),
    mapTileRawDetection({ label: 0, score: 0.89, x1: 122, y1: 1, x2: 418, y2: 450 }, tiles[1]),
  ];
  const merged = mergeTiledRawDetections(raw);
  assert.equal(merged.length, 1, "Complementary clipped halves should stitch into 1 box");
  assert.equal(merged[0].y1, 800);
  assert.equal(merged[0].y2, 1400);
}

// 6. PaddleOCR DBNet line deduplication across overlapping tiles keeps stacked rows separate.
{
  const tiles = [
    { y: 0, h: 1200, index: 0, isFirst: true, isLast: false },
    { y: 900, h: 1200, index: 1, isFirst: false, isLast: true },
  ];
  const lines = [
    // Clipped line at tile 0 bottom (score 0.96) vs intact line in tile 1 (score 0.88).
    mapTileLineBox({ x: 100, y: 1188, w: 220, h: 12, score: 0.96 }, tiles[0]),
    mapTileLineBox({ x: 98, y: 286, w: 224, h: 28, score: 0.88 }, tiles[1]),
    // Slightly jittered duplicate of a line inside the overlap zone.
    mapTileLineBox({ x: 100, y: 980, w: 200, h: 26, score: 0.91 }, tiles[0]),
    mapTileLineBox({ x: 104, y: 82, w: 196, h: 25, score: 0.89 }, tiles[1]),
    // Distinct stacked second line right below it (must NOT be suppressed).
    mapTileLineBox({ x: 100, y: 116, w: 210, h: 26, score: 0.90 }, tiles[1]),
  ];
  const merged = mergeTiledLineBoxes(lines);
  assert.equal(merged.length, 3, `Expected 3 unique lines, got ${merged.length}`);
  const seamLine = merged.find((l) => l.y >= 1180);
  assert.ok(seamLine && seamLine.h === 28, "Intact seam line (h=28) must win over clipped fragment (h=12)");
}

console.log("PASS vertical-tiling unit tests");
