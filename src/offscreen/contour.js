// Bubble cavity expansion and lobe-aware contour profiling.
import { overlapRatio } from "./text-filter.js";
import { effectivePageArea } from "./vertical-tiling.js";

export function expandInsideBg(bgId, width, height, cluster) {
  const bid = cluster.bgId;
  let left = cluster.x;
  let right = cluster.x + cluster.w;
  let top = cluster.y;
  let bottom = cluster.y + cluster.h;
  if (!bgId || cluster.isMargin) return { x: left, y: top, width: right - left, height: bottom - top };

  const isRowClear = (y, x0, x1) => {
    if (y < 0 || y >= height) return false;
    const row = y * width;
    for (let x = x0; x <= x1; x++) if (bgId[row + x] !== bid) return false;
    return true;
  };
  const isColClear = (x, y0, y1) => {
    if (x < 0 || x >= width) return false;
    for (let y = y0; y <= y1; y++) if (bgId[y * width + x] !== bid) return false;
    return true;
  };

  // Expand all 4 sides in alternating lockstep so oval, diamond, and rectangular bubbles
  // yield a balanced, well-centered inscribed rectangle without starving vertical room.
  const maxPadX = Math.min(60, Math.round(cluster.w * 0.55));
  const maxPadY = Math.min(44, Math.round(cluster.h * 0.5));
  let grewL = 0;
  let grewR = 0;
  let grewT = 0;
  let grewB = 0;
  let progressed = true;

  while (progressed) {
    progressed = false;
    if (grewL < maxPadX && isColClear(left - 1, top, bottom)) {
      left -= 1;
      grewL += 1;
      progressed = true;
    }
    if (grewR < maxPadX && isColClear(right + 1, top, bottom)) {
      right += 1;
      grewR += 1;
      progressed = true;
    }
    if (grewT < maxPadY && isRowClear(top - 1, left, right)) {
      top -= 1;
      grewT += 1;
      progressed = true;
    }
    if (grewB < maxPadY && isRowClear(bottom + 1, left, right)) {
      bottom += 1;
      grewB += 1;
      progressed = true;
    }
  }

  // Keep a small 2px inset from expanded walls so translated text never kisses borders.
  if (grewL >= 4) left += 2;
  if (grewR >= 4) right -= 2;
  if (grewT >= 4) top += 2;
  if (grewB >= 4) bottom -= 2;

  return { x: left, y: top, width: Math.max(cluster.w, right - left), height: Math.max(cluster.h, bottom - top) };
}

// Expand outward from the tight glyph box inside an optional bounding box (e.g. RT-DETR
// bubble box) only while every newly entered row/column remains clean white (stopping dead
// at dark bubble borders, jagged spike walls, speedlines, or adjacent SFX).
export function expandInscribedWhiteBox(lums, bgId, width, height, tight, bounds = null) {
  let left = Math.max(0, Math.min(width - 1, Math.round(tight.x)));
  let right = Math.max(left, Math.min(width - 1, Math.round(tight.x + tight.w)));
  let top = Math.max(0, Math.min(height - 1, Math.round(tight.y)));
  let bottom = Math.max(top, Math.min(height - 1, Math.round(tight.y + tight.h)));
  if (!lums) return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };

  const minX = bounds ? Math.max(0, Math.round(bounds.x) + 2) : 0;
  const maxX = bounds ? Math.min(width - 1, Math.round(bounds.x + bounds.w) - 2) : width - 1;
  const minY = bounds ? Math.max(0, Math.round(bounds.y) + 2) : 0;
  const maxY = bounds ? Math.min(height - 1, Math.round(bounds.y + bounds.h) - 2) : height - 1;

  const bid = !tight.isMargin && tight.bgId > 0 ? tight.bgId : 0;
  const maxPadX = Math.max(24, Math.min(120, Math.round(tight.w * 0.85)));
  const maxPadY = Math.max(20, Math.min(96, Math.round(tight.h * 0.8)));

  const isRowWhite = (y, x0, x1) => {
    if (y < minY || y > maxY) return false;
    const row = y * width;
    const len = x1 - x0 + 1;
    const maxSoftNoise = Math.max(1, Math.floor(len * 0.02));
    let softNoise = 0;
    for (let x = x0; x <= x1; x++) {
      const p = row + x;
      const lum = lums[p];
      if (lum < 190) return false;
      if (lum < 210) {
        softNoise += 1;
        if (softNoise > maxSoftNoise) return false;
      }
      if (bid && bgId && bgId[p] !== bid && lum < 224) return false;
    }
    return true;
  };

  const isColWhite = (x, y0, y1) => {
    if (x < minX || x > maxX) return false;
    const len = y1 - y0 + 1;
    const maxSoftNoise = Math.max(1, Math.floor(len * 0.02));
    let softNoise = 0;
    for (let y = y0; y <= y1; y++) {
      const p = y * width + x;
      const lum = lums[p];
      if (lum < 190) return false;
      if (lum < 210) {
        softNoise += 1;
        if (softNoise > maxSoftNoise) return false;
      }
      if (bid && bgId && bgId[p] !== bid && lum < 224) return false;
    }
    return true;
  };

  let grewL = 0;
  let grewR = 0;
  let grewT = 0;
  let grewB = 0;
  let progressed = true;

  while (progressed) {
    progressed = false;
    if (grewL < maxPadX && isColWhite(left - 1, top, bottom)) {
      left -= 1;
      grewL += 1;
      progressed = true;
    }
    if (grewR < maxPadX && isColWhite(right + 1, top, bottom)) {
      right += 1;
      grewR += 1;
      progressed = true;
    }
    if (grewT < maxPadY && isRowWhite(top - 1, left, right)) {
      top -= 1;
      grewT += 1;
      progressed = true;
    }
    if (grewB < maxPadY && isRowWhite(bottom + 1, left, right)) {
      bottom += 1;
      grewB += 1;
      progressed = true;
    }
  }

  // Keep a 3px breathing margin inside stopped dark walls so translated text never kisses spikes.
  if (grewL >= 5) left += 3;
  if (grewR >= 5) right -= 3;
  if (grewT >= 5) top += 3;
  if (grewB >= 5) bottom -= 3;

  return {
    x: left,
    y: top,
    width: Math.max(tight.w, right - left),
    height: Math.max(tight.h, bottom - top),
  };
}

// Detect and trim outward spikes and jagged/serrated bubble walls (starburst / shouting / tailed
// bubbles) so extreme spike tips never stretch boxLeft/boxRight onto adjacent artwork or SFX.
function trimSpikySafeWalls(safeL, safeR, idxOfRow, innerTop, innerBottom, c, width) {
  const seqL = [];
  const seqR = [];
  const rowGy = [];
  for (let gy = innerTop; gy <= innerBottom; gy++) {
    const k = idxOfRow(gy);
    if (safeL[k] < 0 || safeR[k] < safeL[k]) continue;
    seqL.push(safeL[k]);
    seqR.push(safeR[k]);
    rowGy.push(gy);
  }
  const n = seqL.length;
  if (n < 6) {
    let boxLeft = width;
    let boxRight = 0;
    for (let i = 0; i < n; i++) {
      if (seqL[i] < boxLeft) boxLeft = seqL[i];
      if (seqR[i] > boxRight) boxRight = seqR[i];
    }
    return { boxLeft, boxRight, innerTop, innerBottom, wasSpiky: false };
  }

  const sortedL = seqL.slice().sort((a, b) => a - b);
  const sortedR = seqR.slice().sort((a, b) => a - b);
  const qVal = (arr, frac) => arr[Math.max(0, Math.min(arr.length - 1, Math.floor((arr.length - 1) * frac)))];

  const minL = sortedL[0];
  const p20L = qVal(sortedL, 0.2);
  const p25L = qVal(sortedL, 0.25);
  const p65L = qVal(sortedL, 0.65);

  const maxR = sortedR[n - 1];
  const p80R = qVal(sortedR, 0.8);
  const p75R = qVal(sortedR, 0.75);
  const p35R = qVal(sortedR, 0.35);

  const analyzeWallJaggedness = (seq) => {
    const start = Math.floor(seq.length * 0.1);
    const end = Math.ceil(seq.length * 0.9);
    if (end - start < 6) return { reversals: 0, sharpJumps: 0 };
    const sm = [];
    for (let i = start; i < end; i++) {
      const a = seq[Math.max(0, i - 1)];
      const b = seq[i];
      const d = seq[Math.min(seq.length - 1, i + 1)];
      // 3-point median suppresses 1px anti-aliasing noise while preserving teeth.
      const med = a <= b ? (b <= d ? b : a <= d ? d : a) : a <= d ? a : b <= d ? d : b;
      sm.push(med);
    }
    let sharpJumps = 0;
    const midStart = Math.floor(sm.length * 0.15);
    const midEnd = Math.ceil(sm.length * 0.85);
    const jumpThresh = Math.max(14, Math.round(c.w * 0.14));
    for (let i = Math.max(3, midStart); i < midEnd; i++) {
      if (Math.abs(sm[i] - sm[i - 3]) >= jumpThresh) sharpJumps += 1;
    }
    // Count significant turning points (extrema separated by >= 6px amplitude).
    let reversals = 0;
    let dir = 0;
    let extreme = sm[0];
    for (let i = 1; i < sm.length; i++) {
      const v = sm[i];
      if (dir === 0) {
        if (v - extreme >= 6) {
          dir = 1;
          extreme = v;
        } else if (extreme - v >= 6) {
          dir = -1;
          extreme = v;
        }
      } else if (dir === 1) {
        if (v > extreme) extreme = v;
        else if (extreme - v >= 6) {
          reversals += 1;
          dir = -1;
          extreme = v;
        }
      } else {
        if (v < extreme) extreme = v;
        else if (v - extreme >= 6) {
          reversals += 1;
          dir = 1;
          extreme = v;
        }
      }
    }
    return { reversals, sharpJumps };
  };

  const jagL = analyzeWallJaggedness(seqL);
  const jagR = analyzeWallJaggedness(seqR);
  // On any smooth ellipse, p20L - minL is only ~1% of width (2-3px), whereas a side spike or
  // tail creates a sharp >= 8px / 8% outlier gap between the tip and the main bubble wall.
  const spikeGap = Math.max(8, Math.round(c.w * 0.08));
  const hasOutlierL = p20L - minL > spikeGap;
  const hasOutlierR = maxR - p80R > spikeGap;
  const isJaggedL = jagL.reversals >= 2 || jagL.sharpJumps >= 2;
  const isJaggedR = jagR.reversals >= 2 || jagR.sharpJumps >= 2;
  const wasSpiky = hasOutlierL || hasOutlierR || isJaggedL || isJaggedR;

  let clampL = -1;
  if (isJaggedL) clampL = Math.min(c.x - 3, p65L);
  else if (hasOutlierL) clampL = Math.min(c.x - 2, p25L);

  let clampR = width + 1;
  if (isJaggedR) clampR = Math.max(c.x + c.w + 3, p35R);
  else if (hasOutlierR) clampR = Math.max(c.x + c.w + 2, p75R);

  let newTop = innerTop;
  let newBottom = innerBottom;
  if (wasSpiky) {
    // Also trim top/bottom vertical spike tails outside the original text vertical span.
    const coreW = Math.max(16, (clampR <= width ? clampR : p80R) - (clampL >= 0 ? clampL : p20L) + 1);
    const minSpikyRowW = Math.max(16, Math.round(coreW * 0.45));
    while (newTop < c.y - 3) {
      const k = idxOfRow(newTop);
      const lVal = clampL >= 0 ? Math.max(safeL[k], clampL) : safeL[k];
      const rVal = clampR <= width ? Math.min(safeR[k], clampR) : safeR[k];
      if (safeL[k] >= 0 && rVal - lVal + 1 >= minSpikyRowW) break;
      newTop += 1;
    }
    while (newBottom > c.y + c.h + 3) {
      const k = idxOfRow(newBottom);
      const lVal = clampL >= 0 ? Math.max(safeL[k], clampL) : safeL[k];
      const rVal = clampR <= width ? Math.min(safeR[k], clampR) : safeR[k];
      if (safeL[k] >= 0 && rVal - lVal + 1 >= minSpikyRowW) break;
      newBottom -= 1;
    }
  }

  let boxLeft = width;
  let boxRight = 0;
  for (let gy = newTop; gy <= newBottom; gy++) {
    const k = idxOfRow(gy);
    if (safeL[k] < 0 || safeR[k] < safeL[k]) continue;
    if (clampL >= 0 && safeL[k] < clampL) safeL[k] = clampL;
    if (clampR <= width && safeR[k] > clampR) safeR[k] = clampR;
    if (safeR[k] < safeL[k] + 4) {
      safeL[k] = Math.min(safeL[k], c.x);
      safeR[k] = Math.max(safeL[k] + 4, c.x + c.w);
    }
    if (safeL[k] < boxLeft) boxLeft = safeL[k];
    if (safeR[k] > boxRight) boxRight = safeR[k];
  }

  return { boxLeft, boxRight, innerTop: newTop, innerBottom: newBottom, wasSpiky };
}

// Extract lobe-aware interior contours for enclosed dark-on-light speech bubbles.
// Handles both single bubbles (oval, circular, rectangular, thought clouds) and connected
// multi-lobe bubbles (partitioned at the neck via simultaneous multi-source BFS) so text
// centers naturally inside the actual bubble shape and wraps along curved walls.
// Also uses a stricter local outline threshold (lum < 236) when bgId leaked through a
// thin anti-aliased / JPEG-compressed bubble border.
export function refineBubbleContours(lums, bgId, bgArea, width, height, accepted, bubbles) {
  if (!bgId || !accepted.length) return;

  const overlapsOtherBubble = (selfIdx, candBox) => {
    for (let j = 0; j < accepted.length; j++) {
      if (j === selfIdx) continue;
      const oc = accepted[j].cluster;
      const otherTight = { x: oc.x, y: oc.y, width: oc.w, height: oc.h };
      if (overlapRatio(candBox, otherTight) > 0.06) return true;
      const ob = bubbles[j];
      if (ob && overlapRatio(candBox, ob) > 0.16) return true;
    }
    return false;
  };

  // Build cavity mask + multi-lobe contour profiles for a group of cluster indices sharing a bubble.
  const processCavityGroup = (indices, inCavityRaw, roiMinX, roiMinY, lw, lh, clusterGlyphs) => {
    // 1. Fill interior holes inside the cavity (e.g. closed counters inside O/e/a/は/日 and
    //    anti-aliased letter pixels) via 4-connected BFS from the 1px padded ROI exterior.
    const pw = lw + 2;
    const ph = lh + 2;
    const ext = new Uint8Array(pw * ph);
    const eq = new Int32Array(pw * ph);
    let eHead = 0;
    let eTail = 0;
    ext[0] = 1;
    eq[eTail++] = 0;

    while (eHead < eTail) {
      const idx = eq[eHead++];
      const px = idx % pw;
      const py = (idx - px) / pw;
      const tryPush = (nx, ny) => {
        if (nx < 0 || nx >= pw || ny < 0 || ny >= ph) return;
        const ni = ny * pw + nx;
        if (ext[ni]) return;
        if (nx >= 1 && nx <= lw && ny >= 1 && ny <= lh) {
          if (inCavityRaw[(ny - 1) * lw + (nx - 1)]) return;
        }
        ext[ni] = 1;
        eq[eTail++] = ni;
      };
      tryPush(px - 1, py);
      tryPush(px + 1, py);
      tryPush(px, py - 1);
      tryPush(px, py + 1);
    }

    const inCavity = new Uint8Array(lw * lh);
    for (let ly = 0; ly < lh; ly++) {
      for (let lx = 0; lx < lw; lx++) {
        if (!ext[(ly + 1) * pw + (lx + 1)]) inCavity[ly * lw + lx] = 1;
      }
    }

    // 2. Partition cavity among sibling clusters via simultaneous multi-source BFS.
    const owner = new Int16Array(lw * lh).fill(-1);
    const q = new Int32Array(lw * lh);
    let qHead = 0;
    let qTail = 0;

    for (let m = 0; m < indices.length; m++) {
      const c = accepted[indices[m]].cluster;
      const gset = clusterGlyphs[m];
      for (const p of gset) {
        const x = p % width;
        const y = (p - x) / width;
        if (x < roiMinX || x >= roiMinX + lw || y < roiMinY || y >= roiMinY + lh) continue;
        const li = (y - roiMinY) * lw + (x - roiMinX);
        if (inCavity[li] && owner[li] === -1) {
          owner[li] = m;
          q[qTail++] = li;
        }
      }
      const bx0 = Math.max(roiMinX, c.x);
      const bx1 = Math.min(roiMinX + lw - 1, c.x + c.w);
      const by0 = Math.max(roiMinY, c.y);
      const by1 = Math.min(roiMinY + lh - 1, c.y + c.h);
      for (let y = by0; y <= by1; y++) {
        for (let x = bx0; x <= bx1; x++) {
          const li = (y - roiMinY) * lw + (x - roiMinX);
          if (inCavity[li] && owner[li] === -1) {
            owner[li] = m;
            q[qTail++] = li;
          }
        }
      }
    }

    while (qHead < qTail) {
      const li = q[qHead++];
      const own = owner[li];
      const lx = li % lw;
      const ly = (li - lx) / lw;
      if (lx > 0 && inCavity[li - 1] && owner[li - 1] === -1) {
        owner[li - 1] = own;
        q[qTail++] = li - 1;
      }
      if (lx + 1 < lw && inCavity[li + 1] && owner[li + 1] === -1) {
        owner[li + 1] = own;
        q[qTail++] = li + 1;
      }
      if (ly > 0 && inCavity[li - lw] && owner[li - lw] === -1) {
        owner[li - lw] = own;
        q[qTail++] = li - lw;
      }
      if (ly + 1 < lh && inCavity[li + lw] && owner[li + lw] === -1) {
        owner[li + lw] = own;
        q[qTail++] = li + lw;
      }
    }

    // 3. Extract clean contiguous per-row spans and 9-band shape profile for each lobe.
    const roiMaxX = roiMinX + lw - 1;
    const roiMaxY = roiMinY + lh - 1;
    for (let m = 0; m < indices.length; m++) {
      const idx = indices[m];
      const c = accepted[idx].cluster;
      const b = bubbles[idx];
      const maxReachX = Math.max(72, Math.round(c.w * 1.4));
      const maxReachY = Math.max(58, Math.round(c.h * 1.1));
      const minAllowedX = Math.max(roiMinX, c.x - maxReachX);
      const maxAllowedX = Math.min(roiMaxX, c.x + c.w + maxReachX);
      const minAllowedY = Math.max(roiMinY, c.y - maxReachY);
      const maxAllowedY = Math.min(roiMaxY, c.y + c.h + maxReachY);

      const midY = Math.max(minAllowedY, Math.min(maxAllowedY, Math.round(c.y + c.h * 0.5)));
      const rowLeft = new Int32Array(lh).fill(-1);
      const rowRight = new Int32Array(lh).fill(-1);

      const pickRunOnRow = (gy, refL, refR) => {
        const ly = gy - roiMinY;
        const rowBase = ly * lw;
        const lx0 = Math.max(0, minAllowedX - roiMinX);
        const lx1 = Math.min(lw - 1, maxAllowedX - roiMinX);
        let bestL = -1;
        let bestR = -1;
        let bestOverlap = -1;
        let x = lx0;
        while (x <= lx1) {
          if (owner[rowBase + x] !== m) {
            x += 1;
            continue;
          }
          const start = x;
          while (x <= lx1 && owner[rowBase + x] === m) x += 1;
          const end = x - 1;
          const gL = roiMinX + start;
          const gR = roiMinX + end;
          const overlap = Math.min(gR, refR) - Math.max(gL, refL);
          if (overlap >= 0 && (overlap > bestOverlap || (overlap === bestOverlap && gR - gL > bestR - bestL))) {
            bestOverlap = overlap;
            bestL = gL;
            bestR = gR;
          }
        }
        return bestL >= 0 ? [bestL, bestR] : null;
      };

      const coreRun = pickRunOnRow(midY, c.x, c.x + c.w);
      if (!coreRun) continue;
      rowLeft[midY - roiMinY] = coreRun[0];
      rowRight[midY - roiMinY] = coreRun[1];
      let maxSpanW = coreRun[1] - coreRun[0] + 1;

      let prevL = coreRun[0];
      let prevR = coreRun[1];
      let scanTop = midY;
      let minTopW = maxSpanW;
      let peakTopW = maxSpanW;
      for (let gy = midY - 1; gy >= minAllowedY; gy--) {
        const run = pickRunOnRow(gy, prevL, prevR);
        if (!run) break;
        const w = run[1] - run[0] + 1;
        // Stop at a neck pinch (narrows below 62% of peak then widens back out) outside original text.
        if (gy < c.y - 3 && minTopW < peakTopW * 0.62 && w > minTopW + 5) break;
        if (w > peakTopW) peakTopW = w;
        if (gy < c.y && w < minTopW) minTopW = w;
        if (w > maxSpanW) maxSpanW = w;
        rowLeft[gy - roiMinY] = run[0];
        rowRight[gy - roiMinY] = run[1];
        prevL = run[0];
        prevR = run[1];
        scanTop = gy;
      }

      prevL = coreRun[0];
      prevR = coreRun[1];
      let scanBottom = midY;
      let minBotW = maxSpanW;
      let peakBotW = maxSpanW;
      for (let gy = midY + 1; gy <= maxAllowedY; gy++) {
        const run = pickRunOnRow(gy, prevL, prevR);
        if (!run) break;
        const w = run[1] - run[0] + 1;
        if (gy > c.y + c.h + 3 && minBotW < peakBotW * 0.62 && w > minBotW + 5) break;
        if (w > peakBotW) peakBotW = w;
        if (gy > c.y + c.h && w < minBotW) minBotW = w;
        if (w > maxSpanW) maxSpanW = w;
        rowLeft[gy - roiMinY] = run[0];
        rowRight[gy - roiMinY] = run[1];
        prevL = run[0];
        prevR = run[1];
        scanBottom = gy;
      }

      // Trim narrow speech-bubble tails at top/bottom while always covering original text vertically.
      const minBodyW = Math.max(14, Math.round(maxSpanW * 0.28));
      let bodyTop = scanTop;
      while (bodyTop < Math.min(c.y, midY)) {
        const ly = bodyTop - roiMinY;
        if (rowRight[ly] - rowLeft[ly] + 1 >= minBodyW) break;
        bodyTop += 1;
      }
      let bodyBottom = scanBottom;
      while (bodyBottom > Math.max(c.y + c.h, midY)) {
        const ly = bodyBottom - roiMinY;
        if (rowRight[ly] - rowLeft[ly] + 1 >= minBodyW) break;
        bodyBottom -= 1;
      }

      const bodyH = bodyBottom - bodyTop + 1;
      if (bodyH < 14 || maxSpanW < 18) continue;

      // Guard against horizontal side-neck spills into an adjacent connected speech-bubble lobe:
      // if a few rows near a horizontal pinch suddenly shoot far outside the lobe's typical left/right
      // walls AND far outside the original text's horizontal span, clamp them back to the lobe wall.
      const leftSamples = [];
      const rightSamples = [];
      for (let gy = bodyTop; gy <= bodyBottom; gy++) {
        const ly = gy - roiMinY;
        if (rowLeft[ly] >= 0 && rowRight[ly] >= rowLeft[ly]) {
          leftSamples.push(rowLeft[ly]);
          rightSamples.push(rowRight[ly]);
        }
      }
      if (leftSamples.length >= 8) {
        leftSamples.sort((a, b) => a - b);
        rightSamples.sort((a, b) => a - b);
        const medL = leftSamples[leftSamples.length >> 1];
        const medR = rightSamples[rightSamples.length >> 1];
        const sideSlack = Math.max(18, Math.round(c.w * 0.34));
        const minLobeL = Math.min(medL - 14, c.x - sideSlack);
        const maxLobeR = Math.max(medR + 14, c.x + c.w + sideSlack);
        maxSpanW = 0;
        for (let gy = bodyTop; gy <= bodyBottom; gy++) {
          const ly = gy - roiMinY;
          if (rowLeft[ly] < 0 || rowRight[ly] < rowLeft[ly]) continue;
          if (rowLeft[ly] < minLobeL) rowLeft[ly] = minLobeL;
          if (rowRight[ly] > maxLobeR) rowRight[ly] = maxLobeR;
          const spanW = rowRight[ly] - rowLeft[ly] + 1;
          if (spanW > maxSpanW) maxSpanW = spanW;
        }
      }

      const padY = Math.min(9, Math.max(2, Math.round(bodyH * 0.055)));
      const padX = Math.min(8, Math.max(2, Math.round(maxSpanW * 0.045)));
      let innerTop = bodyTop + padY;
      let innerBottom = bodyBottom - padY;
      if (innerBottom - innerTop < Math.max(14, c.h)) {
        innerTop = Math.min(bodyTop + 2, c.y);
        innerBottom = Math.max(bodyBottom - 2, c.y + c.h);
      }

      const safeLeft = new Int32Array(lh).fill(-1);
      const safeRight = new Int32Array(lh).fill(-1);

      for (let gy = innerTop; gy <= innerBottom; gy++) {
        const ly = gy - roiMinY;
        const rL = rowLeft[ly];
        const rR = rowRight[ly];
        if (rL < 0 || rR < rL) continue;
        const rawW = rR - rL + 1;
        const inset = Math.min(padX, Math.max(2, Math.floor((rawW - 12) / 2)));
        const sL = rL + inset;
        const sR = rR - inset;
        safeLeft[ly] = sL;
        safeRight[ly] = Math.max(sL + 4, sR);
      }

      const trimmed = trimSpikySafeWalls(safeLeft, safeRight, (gy) => gy - roiMinY, innerTop, innerBottom, c, width);
      const boxLeft = trimmed.boxLeft;
      const boxRight = trimmed.boxRight;
      innerTop = trimmed.innerTop;
      innerBottom = trimmed.innerBottom;

      const boxW = boxRight - boxLeft + 1;
      const boxH = innerBottom - innerTop + 1;
      if (boxW < Math.max(16, Math.round(c.w * 0.85)) || boxH < Math.max(14, Math.round(c.h * 0.85))) continue;

      const bandHalf = Math.max(1, Math.round(boxH * 0.03));
      const contour = [];
      for (let bi = 0; bi < 9; bi++) {
        const t = (bi + 1) / 10;
        const cy = Math.round(innerTop + t * boxH);
        const y0 = Math.max(innerTop, cy - bandHalf);
        const y1 = Math.min(innerBottom, cy + bandHalf);
        let bL = boxLeft;
        let bR = boxRight;
        let any = false;
        for (let gy = y0; gy <= y1; gy++) {
          const ly = gy - roiMinY;
          if (safeLeft[ly] < 0) continue;
          if (!any) {
            bL = safeLeft[ly];
            bR = safeRight[ly];
            any = true;
          } else {
            if (safeLeft[ly] > bL) bL = safeLeft[ly];
            if (safeRight[ly] < bR) bR = safeRight[ly];
          }
        }
        if (!any || bR - bL < 10) {
          bL = boxLeft + Math.round(boxW * 0.15);
          bR = boxRight - Math.round(boxW * 0.15);
        }
        const lFrac = Math.max(0, Math.min(0.42, (bL - boxLeft) / boxW));
        const rFrac = Math.max(lFrac + 0.18, Math.min(1, (bR - boxLeft) / boxW));
        contour.push([+lFrac.toFixed(3), +rFrac.toFixed(3)]);
      }

      const midW =
        (contour[3][1] - contour[3][0] + (contour[4][1] - contour[4][0]) + (contour[5][1] - contour[5][0])) / 3;
      const edgeW = (contour[0][1] - contour[0][0] + (contour[8][1] - contour[8][0])) / 2;
      const shape = midW > 0 && edgeW / midW < 0.88 ? "oval" : "rect";

      const candBox = {
        x: Math.round(boxLeft),
        y: Math.round(innerTop),
        width: Math.round(boxW),
        height: Math.round(boxH),
      };
      const oldCenterX = c.x + c.w * 0.5;
      const newCenterX = candBox.x + candBox.width * 0.5;
      const oldCenterY = c.y + c.h * 0.5;
      const newCenterY = candBox.y + candBox.height * 0.5;
      const asymmetricBlowup =
        (candBox.width > c.w * 1.95 && Math.abs(newCenterX - oldCenterX) > Math.max(22, c.w * 0.42)) ||
        (candBox.height > c.h * 2.15 && Math.abs(newCenterY - oldCenterY) > Math.max(26, c.h * 0.48));
      if (asymmetricBlowup || overlapsOtherBubble(idx, candBox)) continue;

      b.x = candBox.x;
      b.y = candBox.y;
      b.width = candBox.width;
      b.height = candBox.height;
      b.contour = trimmed.wasSpiky ? null : contour;
      b.shape = trimmed.wasSpiky ? "rect" : shape;
    }
  };

  // Group normal dark-on-light clusters by bgId.
  const groupsByBg = new Map();
  const leakedIndices = [];
  for (let i = 0; i < accepted.length; i++) {
    const item = accepted[i];
    const c = item.cluster;
    if (c.mode !== "dark-on-light" || item.style !== "normal") continue;
    if (c.isMargin) {
      leakedIndices.push(i);
      continue;
    }
    // Floating non-bubble text on an open panel background must stay tight around its glyphs
    // and never expand into the panel white space or across adjacent bubbles.
    if (item.isOpenPanel) continue;
    const list = groupsByBg.get(c.bgId);
    if (list) list.push(i);
    else groupsByBg.set(c.bgId, [i]);
  }

  for (const [bid, indices] of groupsByBg) {
    const totalClusterArea = indices.reduce((sum, idx) => {
      const c = accepted[idx].cluster;
      return sum + Math.max(1, c.w * c.h);
    }, 0);
    const area = bgArea?.[bid] || 0;
    if (area <= 0 || area > effectivePageArea(width, height) * 0.16 || area > totalClusterArea * 12) {
      leakedIndices.push(...indices);
      continue;
    }

    const groupGlyphs = new Set();
    const clusterGlyphs = indices.map((idx) => {
      const s = new Set();
      for (const blob of accepted[idx].cluster.blobs) {
        for (let k = 0; k < blob.pixels.length; k++) {
          const p = blob.pixels[k];
          s.add(p);
          groupGlyphs.add(p);
        }
      }
      return s;
    });

    const first = accepted[indices[0]].cluster;
    let seed = -1;
    for (let y = first.y; y <= Math.min(height - 1, first.y + first.h); y++) {
      for (let x = first.x; x <= Math.min(width - 1, first.x + first.w); x++) {
        const p = y * width + x;
        if (bgId[p] === bid || groupGlyphs.has(p)) {
          seed = p;
          break;
        }
      }
      if (seed >= 0) break;
    }
    if (seed < 0) continue;

    const cavityVisited = new Set([seed]);
    const bfsQ = [seed];
    let roiMinX = width;
    let roiMaxX = 0;
    let roiMinY = height;
    let roiMaxY = 0;

    for (let h = 0; h < bfsQ.length; h++) {
      const p = bfsQ[h];
      const x = p % width;
      const y = (p - x) / width;
      if (x < roiMinX) roiMinX = x;
      if (x > roiMaxX) roiMaxX = x;
      if (y < roiMinY) roiMinY = y;
      if (y > roiMaxY) roiMaxY = y;
      if (x > 0 && !cavityVisited.has(p - 1) && (bgId[p - 1] === bid || groupGlyphs.has(p - 1))) {
        cavityVisited.add(p - 1);
        bfsQ.push(p - 1);
      }
      if (x + 1 < width && !cavityVisited.has(p + 1) && (bgId[p + 1] === bid || groupGlyphs.has(p + 1))) {
        cavityVisited.add(p + 1);
        bfsQ.push(p + 1);
      }
      if (y > 0 && !cavityVisited.has(p - width) && (bgId[p - width] === bid || groupGlyphs.has(p - width))) {
        cavityVisited.add(p - width);
        bfsQ.push(p - width);
      }
      if (y + 1 < height && !cavityVisited.has(p + width) && (bgId[p + width] === bid || groupGlyphs.has(p + width))) {
        cavityVisited.add(p + width);
        bfsQ.push(p + width);
      }
    }

    const lw = roiMaxX - roiMinX + 1;
    const lh = roiMaxY - roiMinY + 1;
    if (lw < 16 || lh < 14) continue;
    const inCavityRaw = new Uint8Array(lw * lh);
    for (const p of cavityVisited) {
      const x = p % width;
      const y = (p - x) / width;
      inCavityRaw[(y - roiMinY) * lw + (x - roiMinX)] = 1;
    }
    processCavityGroup(indices, inCavityRaw, roiMinX, roiMinY, lw, lh, clusterGlyphs);
  }

  // Fallback for bubbles whose thin anti-aliased/JPEG outline had a 1px lum 210..235 leak into the panel:
  // re-seal locally with lum < 236 (excluding dilated glyph pixels) and run multi-lobe extraction if enclosed.
  if (leakedIndices.length > 0 && lums) {
    const handled = new Set();
    for (const seedIdx of leakedIndices) {
      if (handled.has(seedIdx)) continue;
      const sc = accepted[seedIdx].cluster;
      // Group nearby leaked clusters (e.g. connected multi-lobe speech bubbles sharing a thin border).
      const group = [seedIdx];
      handled.add(seedIdx);
      for (let g = 0; g < group.length; g++) {
        const a = accepted[group[g]].cluster;
        for (const cand of leakedIndices) {
          if (handled.has(cand)) continue;
          const b = accepted[cand].cluster;
          const gapX = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
          const gapY = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
          if (gapX <= Math.max(60, Math.max(a.w, b.w) * 1.1) && gapY <= Math.max(60, Math.max(a.h, b.h) * 1.1)) {
            group.push(cand);
            handled.add(cand);
          }
        }
      }

      let gMinX = width;
      let gMinY = height;
      let gMaxX = 0;
      let gMaxY = 0;
      let totalClusterArea = 0;
      const clusterGlyphs = group.map((idx) => {
        const c = accepted[idx].cluster;
        if (c.x < gMinX) gMinX = c.x;
        if (c.y < gMinY) gMinY = c.y;
        if (c.x + c.w > gMaxX) gMaxX = c.x + c.w;
        if (c.y + c.h > gMaxY) gMaxY = c.y + c.h;
        totalClusterArea += Math.max(1, c.w * c.h);
        const s = new Set();
        for (const blob of c.blobs) {
          for (let k = 0; k < blob.pixels.length; k++) s.add(blob.pixels[k]);
        }
        return s;
      });

      const marginX = Math.min(140, Math.max(75, Math.round((gMaxX - gMinX) * 0.95)));
      const marginY = Math.min(140, Math.max(75, Math.round((gMaxY - gMinY) * 0.95)));
      const roiMinX = Math.max(0, gMinX - marginX);
      const roiMinY = Math.max(0, gMinY - marginY);
      const roiMaxX = Math.min(width - 1, gMaxX + marginX);
      const roiMaxY = Math.min(height - 1, gMaxY + marginY);
      const lw = roiMaxX - roiMinX + 1;
      const lh = roiMaxY - roiMinY + 1;

      const isGlyphLocal = new Uint8Array(lw * lh);
      for (const s of clusterGlyphs) {
        for (const p of s) {
          const px = p % width;
          const py = (p - px) / width;
          for (let dy = -2; dy <= 2; dy++) {
            const ny = py + dy;
            if (ny < roiMinY || ny > roiMaxY) continue;
            for (let dx = -2; dx <= 2; dx++) {
              const nx = px + dx;
              if (nx < roiMinX || nx > roiMaxX) continue;
              isGlyphLocal[(ny - roiMinY) * lw + (nx - roiMinX)] = 1;
            }
          }
        }
      }

      // Build strict local passable map (lum >= 236 OR dilated glyph pixels).
      const passable = new Uint8Array(lw * lh);
      for (let ly = 0; ly < lh; ly++) {
        const row = (roiMinY + ly) * width;
        for (let lx = 0; lx < lw; lx++) {
          const li = ly * lw + lx;
          if (isGlyphLocal[li] || lums[row + roiMinX + lx] >= 236) passable[li] = 1;
        }
      }

      // Flood-fill from group cluster centers; accept only if cleanly enclosed inside the local ROI.
      const inCavityRaw = new Uint8Array(lw * lh);
      const q = new Int32Array(lw * lh);
      let head = 0;
      let tail = 0;
      for (const idx of group) {
        const c = accepted[idx].cluster;
        const cx = Math.max(roiMinX, Math.min(roiMaxX, Math.round(c.x + c.w * 0.5)));
        const cy = Math.max(roiMinY, Math.min(roiMaxY, Math.round(c.y + c.h * 0.5)));
        const li = (cy - roiMinY) * lw + (cx - roiMinX);
        if (passable[li] && !inCavityRaw[li]) {
          inCavityRaw[li] = 1;
          q[tail++] = li;
        }
      }

      let hitLeft = false;
      let hitRight = false;
      let hitTop = false;
      let hitBottom = false;
      while (head < tail) {
        const li = q[head++];
        const lx = li % lw;
        const ly = (li - lx) / lw;
        if (lx === 0) hitLeft = true;
        if (lx === lw - 1) hitRight = true;
        if (ly === 0) hitTop = true;
        if (ly === lh - 1) hitBottom = true;
        if (lx > 0 && passable[li - 1] && !inCavityRaw[li - 1]) {
          inCavityRaw[li - 1] = 1;
          q[tail++] = li - 1;
        }
        if (lx + 1 < lw && passable[li + 1] && !inCavityRaw[li + 1]) {
          inCavityRaw[li + 1] = 1;
          q[tail++] = li + 1;
        }
        if (ly > 0 && passable[li - lw] && !inCavityRaw[li - lw]) {
          inCavityRaw[li - lw] = 1;
          q[tail++] = li - lw;
        }
        if (ly + 1 < lh && passable[li + lw] && !inCavityRaw[li + lw]) {
          inCavityRaw[li + lw] = 1;
          q[tail++] = li + lw;
        }
      }

      const sidesHit = (hitLeft ? 1 : 0) + (hitRight ? 1 : 0) + (hitTop ? 1 : 0) + (hitBottom ? 1 : 0);
      if (sidesHit <= 1 && tail <= Math.max(lw * lh * 0.72, totalClusterArea * 12)) {
        processCavityGroup(group, inCavityRaw, roiMinX, roiMinY, lw, lh, clusterGlyphs);
        continue;
      }

      // Open/pen-gap bubble fallback (e.g. hand-drawn outline with a small gap or border overlap):
      // cast horizontal/vertical scanlines against dark outline pixels (lum < 232) with sibling
      // Voronoi separation and 9-row median gap smoothing so isolated pen gaps never leak.
      const buildScanlineContour = (m) => {
        const idx = group[m];
        const c = accepted[idx].cluster;
        const b = bubbles[idx];
        const cx = Math.round(c.x + c.w * 0.5);
        const cy = Math.round(c.y + c.h * 0.5);
        const maxPadX = Math.max(60, Math.round(c.w * 1.15));
        const maxPadY = Math.max(52, Math.round(c.h * 0.95));
        const minXLim = Math.max(roiMinX, c.x - maxPadX);
        const maxXLim = Math.min(roiMaxX, c.x + c.w + maxPadX);
        const minYLim = Math.max(roiMinY, c.y - maxPadY);
        const maxYLim = Math.min(roiMaxY, c.y + c.h + maxPadY);

        const distToBoxSq = (x, y, box) => {
          const dx = x < box.x ? box.x - x : x > box.x + box.w ? x - (box.x + box.w) : 0;
          const dy = y < box.y ? box.y - y : y > box.y + box.h ? y - (box.y + box.h) : 0;
          return dx * dx + dy * dy;
        };

        const isBarrier = (gx, gy) => {
          if (gx < roiMinX || gx > roiMaxX || gy < roiMinY || gy > roiMaxY) return true;
          const li = (gy - roiMinY) * lw + (gx - roiMinX);
          if (!isGlyphLocal[li] && lums[gy * width + gx] < 232) return true;
          if (group.length > 1) {
            const dSelf = distToBoxSq(gx, gy, c);
            if (dSelf > 0) {
              for (let om = 0; om < group.length; om++) {
                if (om === m) continue;
                if (distToBoxSq(gx, gy, accepted[group[om]].cluster) < dSelf) return true;
              }
            }
          }
          return false;
        };

        // Probe top & bottom walls across 3 vertical rays through the cluster core.
        const probeXs = [
          Math.max(c.x, Math.round(c.x + c.w * 0.25)),
          cx,
          Math.min(c.x + c.w, Math.round(c.x + c.w * 0.75)),
        ];
        const tops = [];
        const bots = [];
        let hitT = 0;
        let hitB = 0;
        for (const px of probeXs) {
          let yT = cy;
          while (yT > minYLim && !isBarrier(px, yT - 1)) yT -= 1;
          if (yT > minYLim) hitT += 1;
          tops.push(yT);
          let yB = cy;
          while (yB < maxYLim && !isBarrier(px, yB + 1)) yB += 1;
          if (yB < maxYLim) hitB += 1;
          bots.push(yB);
        }
        tops.sort((a, b2) => a - b2);
        bots.sort((a, b2) => a - b2);
        const scanTop = Math.min(c.y, tops[1]);
        const scanBottom = Math.max(c.y + c.h, bots[1]);
        const spanH = scanBottom - scanTop + 1;
        if (spanH < 14) return;

        const rawL = new Int32Array(spanH);
        const rawR = new Int32Array(spanH);
        const hitRowL = new Uint8Array(spanH);
        const hitRowR = new Uint8Array(spanH);
        let hitLCount = 0;
        let hitRCount = 0;

        for (let r = 0; r < spanH; r++) {
          const gy = scanTop + r;
          let sx = cx;
          if (isBarrier(sx, gy)) {
            let found = false;
            for (let d = 1; d <= Math.max(12, c.w >> 1); d++) {
              if (cx - d >= minXLim && !isBarrier(cx - d, gy)) {
                sx = cx - d;
                found = true;
                break;
              }
              if (cx + d <= maxXLim && !isBarrier(cx + d, gy)) {
                sx = cx + d;
                found = true;
                break;
              }
            }
            if (!found) {
              rawL[r] = c.x;
              rawR[r] = c.x + c.w;
              continue;
            }
          }
          let lx = sx;
          while (lx > minXLim && !isBarrier(lx - 1, gy)) lx -= 1;
          let rx = sx;
          while (rx < maxXLim && !isBarrier(rx + 1, gy)) rx += 1;
          rawL[r] = lx;
          rawR[r] = rx;
          if (lx > minXLim) {
            hitRowL[r] = 1;
            hitLCount += 1;
          }
          if (rx < maxXLim) {
            hitRowR[r] = 1;
            hitRCount += 1;
          }
        }

        // Require at least 3 of 4 bubble sides enclosed so open-panel floating text stays compact.
        const enclosedSides =
          (hitT >= 2 ? 1 : 0) +
          (hitB >= 2 ? 1 : 0) +
          (hitLCount >= spanH * 0.55 ? 1 : 0) +
          (hitRCount >= spanH * 0.55 ? 1 : 0);
        if (enclosedSides < 3) return;

        // 9-row rolling median filter eliminates isolated pen-lift gaps while preserving smooth curves.
        const smL = new Int32Array(spanH);
        const smR = new Int32Array(spanH);
        for (let r = 0; r < spanH; r++) {
          const lWin = [];
          const rWin = [];
          for (let d = -4; d <= 4; d++) {
            const nr = Math.max(0, Math.min(spanH - 1, r + d));
            if (hitRowL[nr] || hitLCount < spanH * 0.4) lWin.push(rawL[nr]);
            if (hitRowR[nr] || hitRCount < spanH * 0.4) rWin.push(rawR[nr]);
          }
          lWin.sort((a, b2) => a - b2);
          rWin.sort((a, b2) => a - b2);
          smL[r] = lWin.length ? lWin[lWin.length >> 1] : rawL[r];
          smR[r] = rWin.length ? rWin[rWin.length >> 1] : rawR[r];
          if (smR[r] < smL[r] + 10) {
            smL[r] = c.x;
            smR[r] = c.x + c.w;
          }
        }

        let maxSpanW = 0;
        for (let r = 0; r < spanH; r++) {
          const w = smR[r] - smL[r] + 1;
          if (w > maxSpanW) maxSpanW = w;
        }
        const minBodyW = Math.max(14, Math.round(maxSpanW * 0.28));
        let bodyTop = scanTop;
        while (bodyTop < Math.min(c.y, cy) && smR[bodyTop - scanTop] - smL[bodyTop - scanTop] + 1 < minBodyW) {
          bodyTop += 1;
        }
        let bodyBottom = scanBottom;
        while (
          bodyBottom > Math.max(c.y + c.h, cy) &&
          smR[bodyBottom - scanTop] - smL[bodyBottom - scanTop] + 1 < minBodyW
        ) {
          bodyBottom -= 1;
        }

        const bodyH = bodyBottom - bodyTop + 1;
        if (bodyH < 14 || maxSpanW < 18) return;

        const padY = Math.min(9, Math.max(2, Math.round(bodyH * 0.055)));
        const padX = Math.min(8, Math.max(2, Math.round(maxSpanW * 0.045)));
        let innerTop = bodyTop + padY;
        let innerBottom = bodyBottom - padY;
        if (innerBottom - innerTop < Math.max(14, c.h)) {
          innerTop = Math.min(bodyTop + 2, c.y);
          innerBottom = Math.max(bodyBottom - 2, c.y + c.h);
        }

        const safeL = new Int32Array(spanH).fill(-1);
        const safeR = new Int32Array(spanH).fill(-1);
        for (let gy = innerTop; gy <= innerBottom; gy++) {
          const r = gy - scanTop;
          const rawW = smR[r] - smL[r] + 1;
          const inset = Math.min(padX, Math.max(2, Math.floor((rawW - 12) / 2)));
          safeL[r] = smL[r] + inset;
          safeR[r] = Math.max(safeL[r] + 4, smR[r] - inset);
        }

        const trimmed = trimSpikySafeWalls(safeL, safeR, (gy) => gy - scanTop, innerTop, innerBottom, c, width);
        const boxLeft = trimmed.boxLeft;
        const boxRight = trimmed.boxRight;
        innerTop = trimmed.innerTop;
        innerBottom = trimmed.innerBottom;

        const boxW = boxRight - boxLeft + 1;
        const boxH = innerBottom - innerTop + 1;
        if (boxW < Math.max(16, Math.round(c.w * 0.85)) || boxH < Math.max(14, Math.round(c.h * 0.85))) return;

        const bandHalf = Math.max(1, Math.round(boxH * 0.03));
        const contour = [];
        for (let bi = 0; bi < 9; bi++) {
          const t = (bi + 1) / 10;
          const bandY = Math.round(innerTop + t * boxH);
          const y0 = Math.max(innerTop, bandY - bandHalf);
          const y1 = Math.min(innerBottom, bandY + bandHalf);
          let bL = boxLeft;
          let bR = boxRight;
          let any = false;
          for (let gy = y0; gy <= y1; gy++) {
            const r = gy - scanTop;
            if (safeL[r] < 0) continue;
            if (!any) {
              bL = safeL[r];
              bR = safeR[r];
              any = true;
            } else {
              if (safeL[r] > bL) bL = safeL[r];
              if (safeR[r] < bR) bR = safeR[r];
            }
          }
          if (!any || bR - bL < 10) {
            bL = boxLeft + Math.round(boxW * 0.15);
            bR = boxRight - Math.round(boxW * 0.15);
          }
          const lFrac = Math.max(0, Math.min(0.42, (bL - boxLeft) / boxW));
          const rFrac = Math.max(lFrac + 0.18, Math.min(1, (bR - boxLeft) / boxW));
          contour.push([+lFrac.toFixed(3), +rFrac.toFixed(3)]);
        }

        const candBox = {
          x: Math.round(boxLeft),
          y: Math.round(innerTop),
          width: Math.round(boxW),
          height: Math.round(boxH),
        };
        const oldCenterX = c.x + c.w * 0.5;
        const newCenterX = candBox.x + candBox.width * 0.5;
        const oldCenterY = c.y + c.h * 0.5;
        const newCenterY = candBox.y + candBox.height * 0.5;
        const asymmetricBlowup =
          (candBox.width > c.w * 1.95 && Math.abs(newCenterX - oldCenterX) > Math.max(22, c.w * 0.42)) ||
          (candBox.height > c.h * 2.15 && Math.abs(newCenterY - oldCenterY) > Math.max(26, c.h * 0.48));
        if (asymmetricBlowup || overlapsOtherBubble(idx, candBox)) return;

        const midW =
          (contour[3][1] - contour[3][0] + (contour[4][1] - contour[4][0]) + (contour[5][1] - contour[5][0])) / 3;
        const edgeW = (contour[0][1] - contour[0][0] + (contour[8][1] - contour[8][0])) / 2;
        b.x = candBox.x;
        b.y = candBox.y;
        b.width = candBox.width;
        b.height = candBox.height;
        b.contour = trimmed.wasSpiky ? null : contour;
        b.shape = trimmed.wasSpiky ? "rect" : midW > 0 && edgeW / midW < 0.88 ? "oval" : "rect";
      };

      for (let m = 0; m < group.length; m++) {
        buildScanlineContour(m);
      }
    }
  }
}

// Final post-check safety net for normal dark-on-light bubbles:
// If any side of a bubble's usable text region (outside its own tight glyph box) still overlaps
// non-glyph dark ink (jagged spike borders, panel frames, or adjacent SFX like "DASH"), shrink
// that side inward until it sits cleanly 4px inside the white cavity.
// Smooth oval/circle bubbles with accurate contours remain untouched because their curved border
// pixels stay strictly outside the sampled contour bands.
export function shrinkBoxInsideBubbleWalls(lums, width, height, accepted, bubbles) {
  if (!lums || !accepted.length) return;

  const sampleContourBandPx = (contour, boxX, boxY, boxW, boxH, gy) => {
    const n = contour.length;
    const t = Math.max(0, Math.min(1, (gy - boxY) / Math.max(1, boxH)));
    const pos = Math.max(0, Math.min(n - 1, t * (n + 1) - 1));
    const i0 = Math.floor(pos);
    const i1 = Math.min(n - 1, i0 + 1);
    const frac = pos - i0;
    const lFrac = contour[i0][0] * (1 - frac) + contour[i1][0] * frac;
    const rFrac = contour[i0][1] * (1 - frac) + contour[i1][1] * frac;
    let sL = boxX + lFrac * boxW;
    let sR = boxX + rFrac * boxW;
    // Contour bands cover t in [0.1, 0.9]; taper gently near extreme top/bottom caps so
    // curved oval borders outside band 0 / band 8 are never mistaken for interior intrusions.
    const edgeBand = 1 / (n + 1);
    if (t < edgeBand || t > 1 - edgeBand) {
      const dist = t < edgeBand ? t / edgeBand : (1 - t) / edgeBand;
      const scale = Math.sqrt(Math.max(0.04, dist));
      const mid = (sL + sR) * 0.5;
      const half = (sR - sL) * 0.5 * scale;
      sL = mid - half;
      sR = mid + half;
    }
    return [sL, sR];
  };

  for (let i = 0; i < accepted.length; i++) {
    const item = accepted[i];
    const c = item.cluster;
    const b = bubbles[i];
    if (!b || !c) continue;
    if (c.mode !== "dark-on-light" || item.isOpenPanel) continue;
    if (b.style !== "normal" && !(b.style === "halo" && (b.width > c.w + 8 || b.height > c.h + 8))) continue;

    const oldLeft = Math.max(0, Math.round(b.x));
    const oldTop = Math.max(0, Math.round(b.y));
    const oldRight = Math.min(width - 1, Math.round(b.x + b.width));
    const oldBottom = Math.min(height - 1, Math.round(b.y + b.height));
    const bw = oldRight - oldLeft + 1;
    const bh = oldBottom - oldTop + 1;
    if (bw < 16 || bh < 14) continue;

    // Never shrink past the original glyph tight box.
    const limL = Math.max(oldLeft, Math.min(oldRight, Math.round(c.x) - 2));
    const limR = Math.min(oldRight, Math.max(oldLeft, Math.round(c.x + c.w) + 2));
    const limT = Math.max(oldTop, Math.min(oldBottom, Math.round(c.y) - 2));
    const limB = Math.min(oldBottom, Math.max(oldTop, Math.round(c.y + c.h) + 2));
    if (limL <= oldLeft && limR >= oldRight && limT <= oldTop && limB >= oldBottom) continue;

    // Local dilated glyph mask (2px radius around tight glyphBlobs only) so adjacent artwork,
    // faces, hands, or SFX outside tight are never mistaken for protected dialogue ink.
    const glyphMask = new Uint8Array(bw * bh);
    const gBlobs = Array.isArray(item.glyphBlobs) ? item.glyphBlobs : c.blobs;
    if (Array.isArray(gBlobs)) {
      for (const blob of gBlobs) {
        const px = blob.pixels;
        if (!px) continue;
        for (let k = 0; k < px.length; k++) {
          const p = px[k];
          const gx = p % width;
          const gy = (p - gx) / width;
          for (let dy = -2; dy <= 2; dy++) {
            const ny = gy + dy;
            if (ny < oldTop || ny > oldBottom) continue;
            const rowOff = (ny - oldTop) * bw;
            for (let dx = -2; dx <= 2; dx++) {
              const nx = gx + dx;
              if (nx < oldLeft || nx > oldRight) continue;
              glyphMask[rowOff + (nx - oldLeft)] = 1;
            }
          }
        }
      }
    }

    const hasContour = Array.isArray(b.contour) && b.contour.length >= 3;
    const padCornerY = hasContour ? Math.max(2, Math.ceil(bh * 0.1)) : Math.min(6, Math.max(2, Math.round(bh * 0.06)));
    const padCornerX = hasContour ? 2 : Math.min(6, Math.max(2, Math.round(bw * 0.06)));

    // Precompute horizontal usable spans per row inside the box.
    const rowSpanL = new Int32Array(bh);
    const rowSpanR = new Int32Array(bh);
    for (let r = 0; r < bh; r++) {
      if (hasContour) {
        const [sL, sR] = sampleContourBandPx(b.contour, oldLeft, oldTop, bw, bh, oldTop + r);
        rowSpanL[r] = Math.max(oldLeft, Math.ceil(sL) + 2);
        rowSpanR[r] = Math.min(oldRight, Math.floor(sR) - 2);
      } else {
        rowSpanL[r] = oldLeft;
        rowSpanR[r] = oldRight;
      }
    }

    const isNonGlyphDark = (gx, gy) =>
      lums[gy * width + gx] < 175 && !glyphMask[(gy - oldTop) * bw + (gx - oldLeft)];

    let newLeft = oldLeft;
    if (limL > oldLeft) {
      let rightmostDark = -1;
      for (let gx = limL; gx >= oldLeft; gx--) {
        let darkCnt = 0;
        for (let gy = oldTop + padCornerY; gy <= oldBottom - padCornerY; gy++) {
          const r = gy - oldTop;
          if (gx < rowSpanL[r] || gx > rowSpanR[r]) continue;
          if (isNonGlyphDark(gx, gy)) {
            darkCnt += 1;
            if (darkCnt >= 2) break;
          }
        }
        if (darkCnt >= 2) {
          rightmostDark = gx;
          break;
        }
      }
      if (rightmostDark >= oldLeft) {
        newLeft = Math.min(limL, rightmostDark + 4);
      }
    }

    let newRight = oldRight;
    if (limR < oldRight) {
      let leftmostDark = width;
      for (let gx = limR; gx <= oldRight; gx++) {
        let darkCnt = 0;
        for (let gy = oldTop + padCornerY; gy <= oldBottom - padCornerY; gy++) {
          const r = gy - oldTop;
          if (gx < rowSpanL[r] || gx > rowSpanR[r]) continue;
          if (isNonGlyphDark(gx, gy)) {
            darkCnt += 1;
            if (darkCnt >= 2) break;
          }
        }
        if (darkCnt >= 2) {
          leftmostDark = gx;
          break;
        }
      }
      if (leftmostDark <= oldRight) {
        newRight = Math.max(limR, leftmostDark - 4);
      }
    }

    let newTop = oldTop;
    if (limT > oldTop) {
      let bottommostDark = -1;
      for (let gy = limT; gy >= oldTop; gy--) {
        const r = gy - oldTop;
        const x0 = Math.max(newLeft + padCornerX, rowSpanL[r]);
        const x1 = Math.min(newRight - padCornerX, rowSpanR[r]);
        let darkCnt = 0;
        for (let gx = x0; gx <= x1; gx++) {
          if (isNonGlyphDark(gx, gy)) {
            darkCnt += 1;
            if (darkCnt >= 2) break;
          }
        }
        if (darkCnt >= 2) {
          bottommostDark = gy;
          break;
        }
      }
      if (bottommostDark >= oldTop) {
        newTop = Math.min(limT, bottommostDark + 4);
      }
    }

    let newBottom = oldBottom;
    if (limB < oldBottom) {
      let topmostDark = height;
      for (let gy = limB; gy <= oldBottom; gy++) {
        const r = gy - oldTop;
        const x0 = Math.max(newLeft + padCornerX, rowSpanL[r]);
        const x1 = Math.min(newRight - padCornerX, rowSpanR[r]);
        let darkCnt = 0;
        for (let gx = x0; gx <= x1; gx++) {
          if (isNonGlyphDark(gx, gy)) {
            darkCnt += 1;
            if (darkCnt >= 2) break;
          }
        }
        if (darkCnt >= 2) {
          topmostDark = gy;
          break;
        }
      }
      if (topmostDark <= oldBottom) {
        newBottom = Math.max(limB, topmostDark - 4);
      }
    }

    // Also keep expanded bubble boxes strictly clear of any sibling bubble's tight glyph box
    // (critical for staggered double spiky bubbles sharing one open white cavity).
    for (let j = 0; j < accepted.length; j++) {
      if (j === i) continue;
      const oc = accepted[j]?.cluster;
      if (!oc) continue;
      const oL = Math.round(oc.x);
      const oT = Math.round(oc.y);
      const oR = Math.round(oc.x + oc.w);
      const oB = Math.round(oc.y + oc.h);
      if (newRight <= oL || newLeft >= oR || newBottom <= oT || newTop >= oB) continue;
      // Pick the smallest valid trim on one side (never shrinking past this bubble's own tight glyphs).
      const candidates = [];
      if (oR + 4 <= limL && oR + 4 > newLeft) candidates.push({ side: "L", val: oR + 4, cost: oR + 4 - newLeft });
      if (oL - 4 >= limR && oL - 4 < newRight) candidates.push({ side: "R", val: oL - 4, cost: newRight - (oL - 4) });
      if (oB + 4 <= limT && oB + 4 > newTop) candidates.push({ side: "T", val: oB + 4, cost: oB + 4 - newTop });
      if (oT - 4 >= limB && oT - 4 < newBottom) candidates.push({ side: "B", val: oT - 4, cost: newBottom - (oT - 4) });
      if (!candidates.length) continue;
      candidates.sort((a, b2) => a.cost - b2.cost);
      const best = candidates[0];
      if (best.side === "L") newLeft = best.val;
      else if (best.side === "R") newRight = best.val;
      else if (best.side === "T") newTop = best.val;
      else if (best.side === "B") newBottom = best.val;
    }

    if (newLeft === oldLeft && newRight === oldRight && newTop === oldTop && newBottom === oldBottom) continue;
    const newW = newRight - newLeft + 1;
    const newH = newBottom - newTop + 1;
    if (newW < Math.max(14, Math.round(c.w * 0.85)) || newH < Math.max(12, Math.round(c.h * 0.85))) continue;

    b.x = newLeft;
    b.y = newTop;
    b.width = newW;
    b.height = newH;

    if (hasContour) {
      const shrinkRatioW = (bw - newW) / bw;
      const shrinkRatioH = (bh - newH) / bh;
      if (shrinkRatioW >= 0.08 || shrinkRatioH >= 0.08) {
        b.contour = null;
        b.shape = "rect";
      } else {
        b.contour = b.contour.map(([lf, rf]) => {
          const absL = oldLeft + lf * bw;
          const absR = oldLeft + rf * bw;
          const nL = Math.max(0, Math.min(0.42, (absL - newLeft) / newW));
          const nR = Math.max(nL + 0.18, Math.min(1, (absR - newLeft) / newW));
          return [+nL.toFixed(3), +nR.toFixed(3)];
        });
      }
    }
  }
}
