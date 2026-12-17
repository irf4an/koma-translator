// Vertical tiling & cross-tile NMS merge for tall Manhwa / Webtoon strips (h > 2 * w).
// Keeps standard manga pages (h <= 2 * w) on the fast single-pass path with zero overhead.

const DEFAULT_EDGE_MARGIN = 6;

export function shouldTileVertically(width, height) {
  return width > 0 && height > width * 2 && height > 900;
}

// Cap reference page area to ~1 standard comic screen so white vertical gutters between
// Webtoon/Manhwa panels do not inflate compact-bubble area thresholds (e.g. 14% of page).
export function effectivePageArea(width, height) {
  if (!width || !height) return 0;
  return width * Math.min(height, Math.round(width * 1.8));
}

// Partition a tall vertical strip into evenly-spaced, overlapping tiles whose aspect ratio
// matches a standard manga page (~1:1.45), guaranteeing full coverage with zero skinny bottom sliver.
export function planVerticalTiles(
  width,
  height,
  { aspectRatio = 1.45, overlapRatio = 0.22, minOverlap = 160, maxTiles = 16 } = {},
) {
  if (!shouldTileVertically(width, height)) {
    return [{ y: 0, h: height, index: 0, isFirst: true, isLast: true }];
  }

  let tileH = Math.min(height, Math.max(640, Math.min(2200, Math.round(width * aspectRatio))));
  const overlap = Math.min(Math.floor(tileH * 0.4), Math.max(minOverlap, Math.round(tileH * overlapRatio)));
  const stride = Math.max(1, tileH - overlap);
  let count = Math.max(2, Math.ceil((height - overlap) / stride));

  if (count > maxTiles) {
    count = maxTiles;
    const neededTileH = Math.ceil((height + (count - 1) * minOverlap) / count);
    tileH = Math.min(height, Math.max(tileH, neededTileH));
  }

  const span = Math.max(0, height - tileH);
  const tiles = [];
  for (let i = 0; i < count; i += 1) {
    const y = i === count - 1 ? span : Math.round((span * i) / (count - 1));
    tiles.push({
      y,
      h: tileH,
      index: i,
      isFirst: i === 0,
      isLast: i === count - 1,
    });
  }
  return tiles;
}

// Map a tile-local xyxy detection into full-page coordinates and flag internal seam clipping.
export function mapTileRawDetection(det, tile, edgeMargin = DEFAULT_EDGE_MARGIN) {
  const touchesTopCut = !tile.isFirst && det.y1 <= edgeMargin;
  const touchesBotCut = !tile.isLast && det.y2 >= tile.h - edgeMargin;
  return {
    label: det.label,
    score: det.score,
    x1: det.x1,
    y1: det.y1 + tile.y,
    x2: det.x2,
    y2: det.y2 + tile.y,
    touchesTopCut,
    touchesBotCut,
    edgeClipped: touchesTopCut || touchesBotCut,
  };
}

// Map a tile-local xywh line box into full-page coordinates and flag internal seam clipping.
export function mapTileLineBox(box, tile, edgeMargin = DEFAULT_EDGE_MARGIN) {
  const touchesTopCut = !tile.isFirst && box.y <= edgeMargin;
  const touchesBotCut = !tile.isLast && box.y + box.h >= tile.h - edgeMargin;
  return {
    x: box.x,
    y: box.y + tile.y,
    w: box.w,
    h: box.h,
    score: box.score,
    touchesTopCut,
    touchesBotCut,
    edgeClipped: touchesTopCut || touchesBotCut,
  };
}

function xyxyArea(b) {
  return Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
}

function xyxyInter(a, b) {
  const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  return ix * iy;
}

function xyxyIoU(a, b) {
  const inter = xyxyInter(a, b);
  if (inter <= 0) return 0;
  const union = xyxyArea(a) + xyxyArea(b) - inter;
  return union > 0 ? inter / union : 0;
}

// Deduplicate RT-DETR raw detections across overlapping vertical tiles:
// 1) Stitch complementary seam-clipped halves of an unusually tall box spanning the full overlap band.
// 2) Prioritize non-clipped (interior) detections over boundary-clipped fragments in class-wise NMS.
export function mergeTiledRawDetections(rawDets, { iouThresh = 0.5, containThresh = 0.72 } = {}) {
  if (!rawDets?.length) return [];

  const interior = rawDets.filter((d) => !d.edgeClipped);
  const stitched = [];
  const consumed = new Set();

  for (let i = 0; i < rawDets.length; i += 1) {
    if (consumed.has(i)) continue;
    const a = rawDets[i];
    if (!a.touchesBotCut || a.touchesTopCut) continue;

    // Skip stitching if an interior detection already covers this fragment.
    const aArea = Math.max(1, xyxyArea(a));
    if (interior.some((c) => c.label === a.label && xyxyInter(c, a) / aArea >= 0.55)) continue;

    let bestJ = -1;
    let bestAlign = 0;
    const aW = Math.max(1, a.x2 - a.x1);
    for (let j = 0; j < rawDets.length; j += 1) {
      if (i === j || consumed.has(j)) continue;
      const b = rawDets[j];
      if (b.label !== a.label || !b.touchesTopCut || b.touchesBotCut) continue;
      // Complementary seam fragments must overlap vertically or meet within 16px, with A above B.
      if (b.y1 > a.y2 + 16 || b.y2 <= a.y2) continue;
      if (b.y1 < a.y1) continue;
      const bW = Math.max(1, b.x2 - b.x1);
      const minW = Math.min(aW, bW);
      const ovX = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
      const align = ovX / minW;
      if (align < 0.65) continue;
      const tolX = Math.max(24, minW * 0.28);
      if (Math.abs(a.x1 - b.x1) > tolX || Math.abs(a.x2 - b.x2) > tolX) continue;
      if (align > bestAlign) {
        bestAlign = align;
        bestJ = j;
      }
    }

    if (bestJ >= 0) {
      const b = rawDets[bestJ];
      consumed.add(i);
      consumed.add(bestJ);
      stitched.push({
        label: a.label,
        score: Math.max(a.score, b.score),
        x1: Math.min(a.x1, b.x1),
        y1: Math.min(a.y1, b.y1),
        x2: Math.max(a.x2, b.x2),
        y2: Math.max(a.y2, b.y2),
        edgeClipped: false,
      });
    }
  }

  const pool = [...stitched];
  for (let i = 0; i < rawDets.length; i += 1) {
    if (!consumed.has(i)) pool.push(rawDets[i]);
  }

  // Non-clipped detections always beat boundary-clipped fragments of the same class.
  pool.sort((a, b) => {
    const ca = a.edgeClipped ? 1 : 0;
    const cb = b.edgeClipped ? 1 : 0;
    if (ca !== cb) return ca - cb;
    return b.score - a.score;
  });

  const kept = [];
  for (const cand of pool) {
    const candArea = xyxyArea(cand);
    const dup = kept.some((k) => {
      if (k.label !== cand.label) return false;
      if (xyxyIoU(k, cand) >= iouThresh) return true;
      const inter = xyxyInter(k, cand);
      if (inter <= 0) return false;
      const minA = Math.min(xyxyArea(k), candArea);
      const thresh = cand.edgeClipped && !k.edgeClipped ? 0.55 : containThresh;
      return minA > 0 && inter / minA >= thresh;
    });
    if (!dup) kept.push(cand);
  }

  return kept.map(({ label, score, x1, y1, x2, y2 }) => ({ label, score, x1, y1, x2, y2 }));
}

// Deduplicate PaddleOCR DBNet line boxes across overlapping vertical tiles.
export function mergeTiledLineBoxes(lines, { iouThresh = 0.45, containThresh = 0.65 } = {}) {
  if (!lines?.length) return [];

  const pool = [...lines].sort((a, b) => {
    const ca = a.edgeClipped ? 1 : 0;
    const cb = b.edgeClipped ? 1 : 0;
    if (ca !== cb) return ca - cb;
    if (b.score !== a.score) return b.score - a.score;
    return b.w * b.h - a.w * a.h;
  });

  const kept = [];
  for (const cand of pool) {
    const cArea = Math.max(1, cand.w * cand.h);
    const dup = kept.some((k) => {
      const ix = Math.max(0, Math.min(k.x + k.w, cand.x + cand.w) - Math.max(k.x, cand.x));
      const iy = Math.max(0, Math.min(k.y + k.h, cand.y + cand.h) - Math.max(k.y, cand.y));
      if (ix <= 0 || iy <= 0) return false;
      const inter = ix * iy;
      const kArea = Math.max(1, k.w * k.h);
      const union = kArea + cArea - inter;
      if (union > 0 && inter / union >= iouThresh) return true;
      const minA = Math.min(kArea, cArea);
      const thresh = cand.edgeClipped && !k.edgeClipped ? 0.5 : containThresh;
      if (inter / minA >= thresh) return true;
      const minH = Math.max(1, Math.min(k.h, cand.h));
      const minW = Math.max(1, Math.min(k.w, cand.w));
      return iy / minH >= 0.65 && ix / minW >= 0.6;
    });
    if (!dup) kept.push(cand);
  }

  return kept.map(({ x, y, w, h, score }) => ({ x, y, w, h, score }));
}
