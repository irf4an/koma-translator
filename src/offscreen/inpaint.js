import { addMetric, elapsedMetric } from "../shared/deep-profile.js";
// Polarity classification and border-safe transparent inpaint mask generation.
import { inspectNormalBackground, needsAiInpaint, runLamaInpaintCrops } from "./lama-inpaint.js";
import { shouldTileVertically } from "./vertical-tiling.js";


// Classify a light-on-dark cluster as solid dark banner ("inverted") vs outlined title over artwork ("outlined").
export function classifyLightOnDark(data, lums, width, height, cluster) {
  let darkCount = 0;
  let totalCount = 0;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  // Sample 16-20px outside the text bbox so wide blue/white outer glows around serif narration
  // never tint fillRgb dark-blue on a pitch-black background.
  const pad = Math.min(22, Math.max(14, Math.round((cluster.medH || 18) * 0.65)));
  const x0 = Math.max(0, cluster.x - pad);
  const x1 = Math.min(width - 1, cluster.x + cluster.w + pad);
  const y0 = Math.max(0, cluster.y - pad);
  const y1 = Math.min(height - 1, cluster.y + cluster.h + pad);

  const sample = (x, y) => {
    const p = y * width + x;
    totalCount += 1;
    if (lums[p] < 72) {
      darkCount += 1;
      const o = p * 4;
      rSum += data[o];
      gSum += data[o + 1];
      bSum += data[o + 2];
    }
  };
  for (let x = x0; x <= x1; x++) {
    sample(x, y0);
    sample(x, y1);
  }
  for (let y = y0; y <= y1; y++) {
    sample(x0, y);
    sample(x1, y);
  }

  const darkRatio = totalCount ? darkCount / totalCount : 0;
  if (darkRatio >= 0.72) {
    const surround = analyzeOuterSurround(data, lums, width, height, cluster);
    const fillRgb =
      surround.darkRatio >= 0.7 && surround.p90Lum <= 42
        ? surround.darkRgb
        : [
            Math.round(rSum / Math.max(1, darkCount)),
            Math.round(gSum / Math.max(1, darkCount)),
            Math.round(bSum / Math.max(1, darkCount)),
          ];
    return {
      style: "inverted",
      fillRgb,
    };
  }
  return { style: "outlined", fillRgb: null };
}

// Measure outer-ring background darkness/brightness around a cluster to distinguish
// solid dark panels (e.g. black narration strips), faint/subtle light backgrounds, and mid-tone screentone.
export function analyzeOuterSurround(data, lums, width, height, cluster) {
  if (cluster?._surroundRgb) return cluster._surroundRgb;
  if (!data && cluster?._surroundLum) return cluster._surroundLum;
  const pad = Math.min(18, Math.max(10, Math.round((cluster.medH || 16) * 0.65)));
  const x0 = Math.max(0, cluster.x - pad);
  const y0 = Math.max(0, cluster.y - pad);
  const x1 = Math.min(width - 1, cluster.x + cluster.w + pad);
  const y1 = Math.min(height - 1, cluster.y + cluster.h + pad);
  const ix0 = Math.max(0, cluster.x - 3);
  const iy0 = Math.max(0, cluster.y - 3);
  const ix1 = Math.min(width - 1, cluster.x + cluster.w + 3);
  const iy1 = Math.min(height - 1, cluster.y + cluster.h + 3);

  const outerLums = [];
  let darkCount = 0;
  let softDarkCount = 0;
  let whiteCount = 0;
  let brightSpeckCount = 0;
  let darkR = 0;
  let darkG = 0;
  let darkB = 0;

  const step = Math.max(1, Math.floor(Math.max(x1 - x0, y1 - y0) / 140));
  for (let y = y0; y <= y1; y += step) {
    const row = y * width;
    for (let x = x0; x <= x1; x += step) {
      if (x >= ix0 && x <= ix1 && y >= iy0 && y <= iy1) continue;
      const p = row + x;
      const lum = lums[p];
      outerLums.push(lum);
      if (lum < 48) {
        darkCount += 1;
        if (data) {
          const o = p * 4;
          darkR += data[o];
          darkG += data[o + 1];
          darkB += data[o + 2];
        }
      }
      if (lum < 72) softDarkCount += 1;
      if (lum >= 242) whiteCount += 1;
      if (lum >= 95) brightSpeckCount += 1;
    }
  }
  if (!outerLums.length) {
    return {
      darkRatio: 0,
      softDarkRatio: 0,
      whiteRatio: 1,
      medianLum: 255,
      p10Lum: 255,
      p90Lum: 255,
      isUniformDark: false,
      darkRgb: [0, 0, 0],
    };
  }
  outerLums.sort((a, b) => a - b);
  const medianLum = outerLums[outerLums.length >> 1];
  const p10Lum = outerLums[Math.floor(outerLums.length * 0.1)];
  const p90Lum = outerLums[Math.min(outerLums.length - 1, Math.floor(outerLums.length * 0.9))];
  const darkRatio = darkCount / outerLums.length;
  const softDarkRatio = softDarkCount / outerLums.length;
  const whiteRatio = whiteCount / outerLums.length;
  const brightSpeckRatio = brightSpeckCount / outerLums.length;
  const isUniformDark = softDarkRatio >= 0.84 && p90Lum - p10Lum <= 24 && brightSpeckRatio <= 0.04;
  const darkRgb =
    darkCount > 0 && data
      ? [Math.round(darkR / darkCount), Math.round(darkG / darkCount), Math.round(darkB / darkCount)]
      : [0, 0, 0];
  const result = {
    darkRatio,
    softDarkRatio,
    whiteRatio,
    medianLum,
    p10Lum,
    p90Lum,
    isUniformDark,
    darkRgb,
  };
  if (cluster) {
    if (data) cluster._surroundRgb = result;
    else cluster._surroundLum = result;
  }
  return result;
}

// Classify a dark-on-light cluster as normal speech bubble ("normal") vs floating dark text with
// a white halo over gray/shaded/black artwork ("halo").
export function classifyDarkOnLight(lums, whiteBgId, bgArea, width, height, cluster) {
  const surround = analyzeOuterSurround(null, lums, width, height, cluster);
  // White-outlined black text on a solid black/dark panel (e.g. dramatic narration strip).
  if (surround.darkRatio >= 0.52) return "halo";

  const pad = Math.min(10, Math.max(5, Math.round(cluster.medH * 0.55)));
  const x0 = Math.max(0, cluster.x - pad);
  const y0 = Math.max(0, cluster.y - pad);
  const x1 = Math.min(width - 1, cluster.x + cluster.w + pad);
  const y1 = Math.min(height - 1, cluster.y + cluster.h + pad);
  const lw = x1 - x0 + 1;
  const lh = y1 - y0 + 1;
  const nearGlyph = new Uint8Array(lw * lh);

  for (const blob of cluster.blobs) {
    for (let k = 0; k < blob.pixels.length; k++) {
      const p = blob.pixels[k];
      const px = p % width;
      const py = (p - px) / width;
      for (let dy = -2; dy <= 2; dy++) {
        const ny = py + dy;
        if (ny < y0 || ny > y1) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const nx = px + dx;
          if (nx < x0 || nx > x1) continue;
          nearGlyph[(ny - y0) * lw + (nx - x0)] = 1;
        }
      }
    }
  }

  const bid = cluster.bgId;
  const ix0 = Math.max(x0, cluster.x - (cluster.isMargin ? 3 : 0));
  const iy0 = Math.max(y0, cluster.y - (cluster.isMargin ? 3 : 0));
  const ix1 = Math.min(x1, cluster.x + cluster.w + (cluster.isMargin ? 3 : 0));
  const iy1 = Math.min(y1, cluster.y + cluster.h + (cluster.isMargin ? 3 : 0));

  let sameBgTotal = 0;
  let sameBgGray = 0;
  let innerTotal = 0;
  let innerNonWhite = 0;
  let innerMidGray = 0;

  for (let y = y0; y <= y1; y++) {
    const row = y * width;
    const lrow = (y - y0) * lw;
    const inInnerY = y >= iy0 && y <= iy1;
    for (let x = x0; x <= x1; x++) {
      if (nearGlyph[lrow + (x - x0)]) continue;
      const p = row + x;
      const lum = lums[p];
      if (whiteBgId[p] === bid) {
        sameBgTotal += 1;
        if (lum < 238) sameBgGray += 1;
      }
      if (inInnerY && x >= ix0 && x <= ix1) {
        innerTotal += 1;
        if (lum < 236) {
          innerNonWhite += 1;
          if (lum >= 60) innerMidGray += 1;
        }
      }
    }
  }

  if (sameBgTotal >= 30 && sameBgGray / sameBgTotal >= 0.22) return "halo";
  if (cluster.isMargin && innerTotal >= 30 && innerNonWhite / innerTotal >= 0.16) return "halo";
  // Floating text over pure black hair (lum < 60), foliage, faint siding/clouds, or shaded screentone
  // has non-white artwork inside its tight bbox (unlike enclosed white speech bubbles).
  if (!cluster.isMargin && innerTotal >= 30) {
    const nonWhiteRatio = innerNonWhite / innerTotal;
    const area = Math.max(1, cluster.w * cluster.h);
    const isOpen = (bgArea?.[bid] || 0) > area * 8;
    if (isOpen && nonWhiteRatio >= 0.08) return "halo";
    if (bgArea?.[bid] < area * 2.4 && nonWhiteRatio >= 0.18) return "halo";
    if (nonWhiteRatio >= 0.26) return "halo";
  }
  return "normal";
}

// Build a local flood-filled bubble-interior mask bounded by dark bubble outlines.
// Handles fully enclosed ovals/clouds/spiky bubbles, panel-clipped bubbles (touching 1-2 ROI sides),
// and connected multi-lobe bubbles, while returning { enclosed: false } for open panels / borderless text.
export function buildBubbleInteriorMask(lums, width, height, item, whiteBgId = null, data = null) {
  const cluster = item?.cluster;
  if (!cluster || !lums || width <= 0 || height <= 0) return { enclosed: false };

  let ux0 = Math.floor(cluster.x);
  let uy0 = Math.floor(cluster.y);
  let ux1 = Math.ceil(cluster.x + cluster.w);
  let uy1 = Math.ceil(cluster.y + cluster.h);
  const ab = cluster.aiBubbleBox;
  if (ab) {
    if (ab.x < ux0) ux0 = Math.floor(ab.x);
    if (ab.y < uy0) uy0 = Math.floor(ab.y);
    if (ab.x + ab.w > ux1) ux1 = Math.ceil(ab.x + ab.w);
    if (ab.y + ab.h > uy1) uy1 = Math.ceil(ab.y + ab.h);
  }
  const lineBoxes = Array.isArray(item.lineBoxes) && item.lineBoxes.length ? item.lineBoxes : null;
  if (lineBoxes) {
    for (const lb of lineBoxes) {
      if (lb.x < ux0) ux0 = Math.floor(lb.x);
      if (lb.y < uy0) uy0 = Math.floor(lb.y);
      if (lb.x + lb.w > ux1) ux1 = Math.ceil(lb.x + lb.w);
      if (lb.y + lb.h > uy1) uy1 = Math.ceil(lb.y + lb.h);
    }
  }

  const bw = Math.max(1, ux1 - ux0);
  const bh = Math.max(1, uy1 - uy0);
  const pad = Math.min(96, Math.max(52, Math.round(Math.max(bw, bh) * 0.55)));
  const rx0 = Math.max(0, ux0 - pad);
  const ry0 = Math.max(0, uy0 - pad);
  const rx1 = Math.min(width - 1, ux1 + pad);
  const ry1 = Math.min(height - 1, uy1 + pad);
  const rw = rx1 - rx0 + 1;
  const rh = ry1 - ry0 + 1;
  const roiArea = rw * rh;
  if (rw < 12 || rh < 12) return { enclosed: false };

  // Seed only from clean bright white pixels inside the inner oval core of the text cluster
  // (preferring a 5x5 dot-free white patch so overhanging bbox corners never seed halftone dots).
  const isCleanWhiteSeed = (gx, gy, minLum, radius = 2) => {
    if (lums[gy * width + gx] < minLum) return false;
    const minN = Math.max(222, minLum - 8);
    for (let dy = -radius; dy <= radius; dy++) {
      const ny = gy + dy;
      if (ny < 0 || ny >= height) continue;
      const row = ny * width;
      for (let dx = -radius; dx <= radius; dx++) {
        const nx = gx + dx;
        if (nx < 0 || nx >= width) continue;
        if (lums[row + nx] < minN) return false;
      }
    }
    return true;
  };

  const bid = cluster.bgId > 0 ? cluster.bgId : 0;
  const collectSeeds = (minLum, requireBid, seedRadius = 2) => {
    const seeds = [];
    const seenSeed = new Uint8Array(roiArea);
    const pushSeed = (gx, gy) => {
      if (gx < rx0 || gx > rx1 || gy < ry0 || gy > ry1) return;
      const li = (gy - ry0) * rw + (gx - rx0);
      if (seenSeed[li]) return;
      if (requireBid && bid > 0 && whiteBgId && whiteBgId[gy * width + gx] !== bid) return;
      if (!isCleanWhiteSeed(gx, gy, minLum, seedRadius)) return;
      seenSeed[li] = 1;
      seeds.push(li);
    };

    // 1) Inner oval core of cluster box (safely inside curved bubble corners).
    const cx = cluster.x + cluster.w * 0.5;
    const cy = cluster.y + cluster.h * 0.5;
    const radX = Math.max(4, cluster.w * 0.36);
    const radY = Math.max(4, cluster.h * 0.36);
    const sx0 = Math.max(rx0, Math.floor(cx - radX));
    const sy0 = Math.max(ry0, Math.floor(cy - radY));
    const sx1 = Math.min(rx1, Math.ceil(cx + radX));
    const sy1 = Math.min(ry1, Math.ceil(cy + radY));
    for (let gy = sy0; gy <= sy1; gy++) {
      const dyN = (gy - cy) / radY;
      const dySq = dyN * dyN;
      for (let gx = sx0; gx <= sx1; gx++) {
        const dxN = (gx - cx) / radX;
        if (dxN * dxN + dySq <= 1.0) pushSeed(gx, gy);
      }
    }

    // 2) Inner core of recognized lineBoxes only if center oval yielded few seeds.
    if (seeds.length < 12 && lineBoxes) {
      for (const lb of lineBoxes) {
        const shrinkX = lb.w >= 32 ? Math.min(10, Math.floor(lb.w * 0.16)) : 0;
        const shrinkY = lb.h >= 24 ? Math.min(4, Math.floor(lb.h * 0.15)) : 0;
        const lx0 = Math.max(rx0, Math.floor(lb.x + shrinkX));
        const ly0 = Math.max(ry0, Math.floor(lb.y + shrinkY));
        const lx1 = Math.min(rx1, Math.ceil(lb.x + lb.w - shrinkX));
        const ly1 = Math.min(ry1, Math.ceil(lb.y + lb.h - shrinkY));
        for (let gy = ly0; gy <= ly1; gy++) {
          for (let gx = lx0; gx <= lx1; gx++) pushSeed(gx, gy);
        }
      }
    }
    return seeds;
  };

  let seeds = bid > 0 && whiteBgId ? collectSeeds(232, true, 2) : [];
  if (seeds.length < 12) seeds = collectSeeds(232, false, 2);
  if (seeds.length < 12 && bid > 0 && whiteBgId) seeds = collectSeeds(232, true, 1);
  if (seeds.length < 8) seeds = collectSeeds(232, false, 1);
  if (seeds.length < 8) return { enclosed: false };

  const runFlood = (whiteThresh, sealThinCracks) => {
    const cavRaw = new Uint8Array(roiArea);
    const q = new Int32Array(roiArea);
    let hd = 0;
    let tl = 0;
    for (let i = 0; i < seeds.length; i++) {
      const li = seeds[i];
      const lx = li % rw;
      const ly = (li - lx) / rw;
      if (lums[(ry0 + ly) * width + (rx0 + lx)] < whiteThresh) continue;
      if (!cavRaw[li]) {
        cavRaw[li] = 1;
        q[tl++] = li;
      }
    }
    if (tl < 8) return null;

    // In strict pass, refuse stepping through a 1px crack sandwiched between dark outline strokes
    // (top+bottom dark or left+right dark) so thin anti-aliased/broken bubble outlines stay sealed.
    const canEnter = (gx, gy) => {
      const p = gy * width + gx;
      if (lums[p] < whiteThresh) return false;
      if (sealThinCracks) {
        const lDark = gx > 0 && lums[p - 1] < 175;
        const rDark = gx + 1 < width && lums[p + 1] < 175;
        if (lDark && rDark) return false;
        const tDark = gy > 0 && lums[p - width] < 175;
        const bDark = gy + 1 < height && lums[p + width] < 175;
        if (tDark && bDark) return false;
      }
      return true;
    };

    let topHits = 0;
    let botHits = 0;
    let leftHits = 0;
    let rightHits = 0;
    while (hd < tl) {
      const li = q[hd++];
      const lx = li % rw;
      const ly = (li - lx) / rw;
      const gx = rx0 + lx;
      const gy = ry0 + ly;
      if (ly === 0 && ry0 > 0) topHits += 1;
      if (ly === rh - 1 && ry1 < height - 1) botHits += 1;
      if (lx === 0 && rx0 > 0) leftHits += 1;
      if (lx === rw - 1 && rx1 < width - 1) rightHits += 1;

      if (lx > 0 && !cavRaw[li - 1] && canEnter(gx - 1, gy)) {
        cavRaw[li - 1] = 1;
        q[tl++] = li - 1;
      }
      if (lx + 1 < rw && !cavRaw[li + 1] && canEnter(gx + 1, gy)) {
        cavRaw[li + 1] = 1;
        q[tl++] = li + 1;
      }
      if (ly > 0 && !cavRaw[li - rw] && canEnter(gx, gy - 1)) {
        cavRaw[li - rw] = 1;
        q[tl++] = li - rw;
      }
      if (ly + 1 < rh && !cavRaw[li + rw] && canEnter(gx, gy + 1)) {
        cavRaw[li + rw] = 1;
        q[tl++] = li + rw;
      }
    }

    const perim = 2 * (rw + rh);
    const edgeHits = topHits + botHits + leftHits + rightHits;
    const edgeRatio = edgeHits / Math.max(1, perim);
    const fillRatio = tl / roiArea;
    const sideThresh = 6;
    const sidesHit =
      (topHits > sideThresh ? 1 : 0) +
      (botHits > sideThresh ? 1 : 0) +
      (leftHits > sideThresh ? 1 : 0) +
      (rightHits > sideThresh ? 1 : 0);

    return { cavRaw, cavCount: tl, edgeHits, edgeRatio, fillRatio, sidesHit };
  };

  let flood = runFlood(222, false);
  const isBounded = (f) => f && f.sidesHit <= 2 && f.edgeRatio <= 0.36 && f.fillRatio <= 0.84;
  if (!isBounded(flood)) {
    const strict = runFlood(234, true);
    if (isBounded(strict)) flood = strict;
    else return { enclosed: false };
  }

  // Fill interior holes (text strokes, closed letter counters, drop shadows) via exterior BFS
  // from a 1px-padded border around the ROI over !cavRaw pixels.
  // Curved bubble outlines and outside screentone remain connected to the ROI exterior (ext=1).
  const pw = rw + 2;
  const ph = rh + 2;
  const ext = new Uint8Array(pw * ph);
  const eq = new Int32Array(pw * ph);
  let ehd = 0;
  let etl = 0;
  ext[0] = 1;
  eq[etl++] = 0;
  const { cavRaw } = flood;
  while (ehd < etl) {
    const idx = eq[ehd++];
    const px = idx % pw;
    const py = (idx - px) / pw;
    const tryPush = (nx, ny) => {
      if (nx < 0 || nx >= pw || ny < 0 || ny >= ph) return;
      const ni = ny * pw + nx;
      if (ext[ni]) return;
      if (nx >= 1 && nx <= rw && ny >= 1 && ny <= rh) {
        if (cavRaw[(ny - 1) * rw + (nx - 1)]) return;
      }
      ext[ni] = 1;
      eq[etl++] = ni;
    };
    tryPush(px - 1, py);
    tryPush(px + 1, py);
    tryPush(px, py - 1);
    tryPush(px, py + 1);
  }

  const cavity = new Uint8Array(roiArea);
  let cavArea = 0;
  for (let ly = 0; ly < rh; ly++) {
    const row = ly * rw;
    const prow = (ly + 1) * pw + 1;
    for (let lx = 0; lx < rw; lx++) {
      if (!ext[prow + lx]) {
        cavity[row + lx] = 1;
        cavArea += 1;
      }
    }
  }

  // Sanity check: cavity must cover a meaningful share of the text cluster (not a tiny letter counter).
  const minCavArea = Math.max(120, Math.round(cluster.w * cluster.h * 0.4));
  if (cavArea < minCavArea) return { enclosed: false };

  // Safe inset: erode cavity by 1px away from any dark/gray wall pixel (!cavity with lum < 225)
  // so curved black outlines and their anti-aliased inner edges are never clipped or thinned.
  const safe = cavity.slice();
  for (let ly = 0; ly < rh; ly++) {
    const row = ly * rw;
    for (let lx = 0; lx < rw; lx++) {
      const li = row + lx;
      if (!cavity[li]) continue;
      let nearDarkWall = false;
      for (let dy = -1; dy <= 1 && !nearDarkWall; dy++) {
        const ny = ly + dy;
        if (ny < 0 || ny >= rh) continue;
        const nrow = ny * rw;
        const gRow = (ry0 + ny) * width;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = lx + dx;
          if (nx < 0 || nx >= rw) continue;
          if (!cavity[nrow + nx] && lums[gRow + rx0 + nx] < 225) {
            nearDarkWall = true;
            break;
          }
        }
      }
      if (nearDarkWall) safe[li] = 0;
    }
  }

  // Check whether the bubble interior itself (white cavity background) is clean white vs colored/textured.
  let cleanWhiteInterior = true;
  if (data) {
    let sampleTot = 0;
    let colored = 0;
    const step = Math.max(1, Math.floor(Math.max(rw, rh) / 64));
    for (let ly = 0; ly < rh; ly += step) {
      const gRow = (ry0 + ly) * width;
      const cRow = ly * rw;
      for (let lx = 0; lx < rw; lx += step) {
        if (!cavRaw[cRow + lx]) continue;
        const o = (gRow + rx0 + lx) * 4;
        const r = data[o];
        const g = data[o + 1];
        const b = data[o + 2];
        sampleTot += 1;
        if (Math.max(r, g, b) - Math.min(r, g, b) >= 24) colored += 1;
      }
    }
    if (sampleTot >= 20 && colored / sampleTot >= 0.12) cleanWhiteInterior = false;
  }

  return {
    enclosed: true,
    cleanWhiteInterior,
    rx0,
    ry0,
    rx1,
    ry1,
    rw,
    rh,
    cavity,
    safe,
  };
}

function fillFastInpaintItems(
  data,
  lums,
  width,
  height,
  whiteBgId,
  whiteBgArea,
  darkBgId,
  accepted,
  out,
  skipSet = null,
) {
  for (const item of accepted) {
    if (skipSet?.has(item)) continue;
    const { cluster, fillRgb } = item;
    let { style } = item;
    const interior =
      cluster.mode !== "light-on-dark" && (style === "normal" || style === "halo")
        ? (item._interiorMask ??
          (item._interiorMask = buildBubbleInteriorMask(lums, width, height, item, whiteBgId, data)))
        : { enclosed: false };
    const inSafe = (gx, gy) =>
      interior.enclosed &&
      gx >= interior.rx0 &&
      gx <= interior.rx1 &&
      gy >= interior.ry0 &&
      gy <= interior.ry1 &&
      interior.safe[(gy - interior.ry0) * interior.rw + (gx - interior.rx0)] === 1;

    // Never paint pure white over busy artwork or colored manhwa/manhua panels even when AI inpainting is off.
    // However, when an enclosed clean-white speech bubble cavity is confirmed, do not let outside
    // corner screentone demote it from "normal" to "halo".
    if (style === "normal") {
      if (interior.enclosed && interior.cleanWhiteInterior) {
        // Confirmed clean white enclosed bubble interior; keep normal mode clipped to interior.safe.
      } else {
        const bg = item._bgInfo || (item._bgInfo = inspectNormalBackground(data, lums, width, height, cluster));
        if (bg.isBusyOrColored) style = "halo";
      }
    }
    const glyphBlobs = [];
    const glyphSet = new Set();
    for (const blob of cluster.blobs) {
      if (interior.enclosed && blob.pixels.length > 0) {
        let outsideSafe = 0;
        for (let k = 0; k < blob.pixels.length; k++) {
          const p = blob.pixels[k];
          const px = p % width;
          const py = (p - px) / width;
          if (!inSafe(px, py)) outsideSafe += 1;
        }
        // Skip curved bubble outline arcs / corner screentone blobs that cross outside interior.safe.
        if (outsideSafe >= 8 || outsideSafe / blob.pixels.length >= 0.25) continue;
      }
      if (blob.pixels.length > 0) glyphBlobs.push(blob);
      for (let k = 0; k < blob.pixels.length; k++) {
        const p = blob.pixels[k];
        if (interior.enclosed) {
          const px = p % width;
          const py = (p - px) / width;
          if (!inSafe(px, py)) continue;
        }
        glyphSet.add(p);
      }
    }

    if (style === "normal") {
      const bid = cluster.bgId;
      const touchesBubbleBg = (nx, ny) => {
        if (interior.enclosed) return inSafe(nx, ny);
        if (bid <= 0) return false;
        if (whiteBgId[ny * width + nx] === bid) return true;
        if (nx > 0 && whiteBgId[ny * width + nx - 1] === bid) return true;
        if (nx + 1 < width && whiteBgId[ny * width + nx + 1] === bid) return true;
        if (ny > 0 && whiteBgId[(ny - 1) * width + nx] === bid) return true;
        if (ny + 1 < height && whiteBgId[(ny + 1) * width + nx] === bid) return true;
        return false;
      };
      // Erase glyph strokes, enclosed letter holes (o/e/a/d/p), and +/-3px anti-aliased/JPEG
      // ringing fringes to pure white without touching solid black bubble borders or outside art.
      const rad = interior.enclosed ? 3 : 2;
      for (const p of glyphSet) {
        const px = p % width;
        const py = (p - px) / width;
        for (let dy = -rad; dy <= rad; dy++) {
          const ny = py + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -rad; dx <= rad; dx++) {
            const nx = px + dx;
            if (nx < 0 || nx >= width) continue;
            if (interior.enclosed && !inSafe(nx, ny)) continue;
            const np = ny * width + nx;
            const npBg = whiteBgId[np];
            const isOwnGlyph = glyphSet.has(np);
            const isBubbleBg = interior.enclosed ? true : bid > 0 && npBg === bid;
            const isLetterHole = interior.enclosed && npBg > 0 && (whiteBgArea?.[npBg] || 0) < 1200;
            const isSoftFringe = !cluster.isMargin && lums[np] >= 120 && touchesBubbleBg(nx, ny);
            if (!isOwnGlyph && !isBubbleBg && !isLetterHole && !isSoftFringe) continue;
            const o = np * 4;
            out[o] = 255;
            out[o + 1] = 255;
            out[o + 2] = 255;
            out[o + 3] = 255;
          }
        }
      }
      // Also wipe any tiny isolated interior counters/specks completely enclosed inside individual
      // glyph bboxes, skipping oversized blobs and strictly clipped to interior.safe when enclosed.
      if (!cluster.isMargin) {
        const maxGlyphW = Math.max(56, Math.round((cluster.medH || 18) * 3.8));
        const maxGlyphH = Math.max(56, Math.round((cluster.medH || 18) * 3.2));
        for (const blob of glyphBlobs) {
          if (blob.w > maxGlyphW || blob.h > maxGlyphH) continue;
          const bx0 = Math.max(0, blob.x - 1);
          const by0 = Math.max(0, blob.y - 1);
          const bx1 = Math.min(width - 1, blob.x + blob.w + 1);
          const by1 = Math.min(height - 1, blob.y + blob.h + 1);
          for (let y = by0; y <= by1; y++) {
            const row = y * width;
            for (let x = bx0; x <= bx1; x++) {
              if (interior.enclosed && !inSafe(x, y)) continue;
              const np = row + x;
              const npBg = whiteBgId[np];
              const isInsideBubble = interior.enclosed
                ? true
                : (bid > 0 && npBg === bid) ||
                  (lums[np] >= 135 && touchesBubbleBg(x, y));
              if (isInsideBubble) {
                const o = np * 4;
                out[o] = 255;
                out[o + 1] = 255;
                out[o + 2] = 255;
                out[o + 3] = 255;
              }
            }
          }
        }
      }
      // Interior line-box sweep for enclosed bubbles (cloud, spiky, starburst, irregular):
      // erases fused bold letters, gray drop shadows, symbols (e.g. hearts), and DBNet-recovered
      // text components that stay strictly inside interior.safe without ever touching bubble borders.
      if ((interior.enclosed || (!cluster.isMargin && !item.isOpenPanel)) && !item.isOpenPanel) {
        const sweepBoxes =
          Array.isArray(item.lineBoxes) && item.lineBoxes.length
            ? item.lineBoxes
            : [{ x: cluster.x, y: cluster.y, w: cluster.w, h: cluster.h }];
        let ux0 = cluster.x;
        let uy0 = cluster.y;
        let ux1 = cluster.x + cluster.w;
        let uy1 = cluster.y + cluster.h;
        for (const lb of sweepBoxes) {
          if (lb.x < ux0) ux0 = lb.x;
          if (lb.y < uy0) uy0 = lb.y;
          if (lb.x + lb.w > ux1) ux1 = lb.x + lb.w;
          if (lb.y + lb.h > uy1) uy1 = lb.y + lb.h;
        }
        const hullPad = Math.max(10, Math.round((cluster.medH || 18) * 0.45));
        const hx0 = Math.max(0, Math.floor(ux0 - hullPad));
        const hy0 = Math.max(0, Math.floor(uy0 - hullPad));
        const hx1 = Math.min(width - 1, Math.ceil(ux1 + hullPad));
        const hy1 = Math.min(height - 1, Math.ceil(uy1 + hullPad));
        const roiPad = Math.max(20, Math.round((cluster.medH || 18) * 1.15));
        const rx0 = Math.max(0, hx0 - roiPad);
        const ry0 = Math.max(0, hy0 - roiPad);
        const rx1 = Math.min(width - 1, hx1 + roiPad);
        const ry1 = Math.min(height - 1, hy1 + roiPad);
        const rw = rx1 - rx0 + 1;
        const rh = ry1 - ry0 + 1;
        const seen = new Uint8Array(rw * rh);
        const q = new Int32Array(rw * rh);

        const trySweepSeed = (sx, sy) => {
          if (interior.enclosed && !inSafe(sx, sy)) return;
          const sl = (sy - ry0) * rw + (sx - rx0);
          if (seen[sl] || lums[sy * width + sx] >= 244) return;
          let hd = 0;
          let tl = 0;
          seen[sl] = 1;
          q[tl++] = sl;
          let escaped = false;
          while (hd < tl) {
            const li = q[hd++];
            const lx = li % rw;
            const ly = (li - lx) / rw;
            const gx = rx0 + lx;
            const gy = ry0 + ly;
            if (interior.enclosed && !inSafe(gx, gy)) escaped = true;
            if (lx === 0 || ly === 0 || lx === rw - 1 || ly === rh - 1) escaped = true;
            if (gx < hx0 - 6 || gx > hx1 + 6 || gy < hy0 - 6 || gy > hy1 + 6) escaped = true;
            if (lx > 0 && !seen[li - 1] && lums[gy * width + gx - 1] < 244) {
              seen[li - 1] = 1;
              q[tl++] = li - 1;
            }
            if (lx + 1 < rw && !seen[li + 1] && lums[gy * width + gx + 1] < 244) {
              seen[li + 1] = 1;
              q[tl++] = li + 1;
            }
            if (ly > 0 && !seen[li - rw] && lums[(gy - 1) * width + gx] < 244) {
              seen[li - rw] = 1;
              q[tl++] = li - rw;
            }
            if (ly + 1 < rh && !seen[li + rw] && lums[(gy + 1) * width + gx] < 244) {
              seen[li + rw] = 1;
              q[tl++] = li + rw;
            }
          }
          if (escaped) return;
          for (let k = 0; k < tl; k++) {
            const li = q[k];
            const lx = li % rw;
            const ly = (li - lx) / rw;
            const gx = rx0 + lx;
            const gy = ry0 + ly;
            for (let dy = -2; dy <= 2; dy++) {
              const ny = gy + dy;
              if (ny < 0 || ny >= height) continue;
              for (let dx = -2; dx <= 2; dx++) {
                const nx = gx + dx;
                if (nx < 0 || nx >= width) continue;
                if (interior.enclosed && !inSafe(nx, ny)) continue;
                const np = ny * width + nx;
                const npBg = whiteBgId[np];
                const safeNeighbor =
                  (dx === 0 && dy === 0) ||
                  (interior.enclosed
                    ? true
                    : (bid > 0 && npBg === bid) || (lums[np] >= 130 && touchesBubbleBg(nx, ny)));
                if (!safeNeighbor) continue;
                const o = np * 4;
                out[o] = 255;
                out[o + 1] = 255;
                out[o + 2] = 255;
                out[o + 3] = 255;
              }
            }
          }
        };

        for (const lb of sweepBoxes) {
          const sx0 = Math.max(rx0, Math.floor(lb.x - 5));
          const sy0 = Math.max(ry0, Math.floor(lb.y - 4));
          const sx1 = Math.min(rx1, Math.ceil(lb.x + lb.w + 6));
          const sy1 = Math.min(ry1, Math.ceil(lb.y + lb.h + 6));
          for (let y = sy0; y <= sy1; y++) {
            for (let x = sx0; x <= sx1; x++) {
              trySweepSeed(x, y);
            }
          }
        }
      }
    } else if (style === "halo" || style === "sfx") {
      // Adaptive halo inpainting:
      // 1) Pure solid white surround (floating dark narration with soft drop shadow/glow on white):
      //    absorb the soft shadow/glow and fill directly with pure #ffffff (zero blurry ghosting).
      // 2) Uniform solid dark panel (black narration strip): expand haloPad generously to absorb thick
      //    white outlines and fill directly with the pure dark background RGB.
      // 3) Subtle/faint light background (clouds, sky, faint wall siding): keep haloPad tight (2-4px).
      // 4) Textured/dark/colored artwork: generous glow-aware haloPad + 8-way inverse-distance interpolation.
      const surround = analyzeOuterSurround(data, lums, width, height, cluster);
      const isPureWhiteSurround = surround.whiteRatio >= 0.88 && surround.medianLum >= 246 && surround.darkRatio <= 0.02;
      const isSolidDarkPanel = !isPureWhiteSurround && surround.darkRatio >= 0.52 && surround.isUniformDark;
      const isDarkTexturedBg = !isPureWhiteSurround && !isSolidDarkPanel && surround.medianLum < 165;
      const isLightSubtleBg = !isPureWhiteSurround && !isSolidDarkPanel && surround.medianLum >= 175 && surround.darkRatio < 0.18;
      const haloPad = isSolidDarkPanel
        ? Math.min(20, Math.max(10, Math.round(cluster.medH * 0.65)))
        : isPureWhiteSurround
          ? Math.min(14, Math.max(6, Math.round(cluster.medH * 0.45)))
          : isLightSubtleBg
            ? Math.min(4, Math.max(2, Math.round(cluster.medH * 0.18)))
            : isDarkTexturedBg
              ? Math.min(14, Math.max(7, Math.round(cluster.medH * 0.42)))
              : Math.min(10, Math.max(5, Math.round(cluster.medH * 0.38)));
      const x0 = Math.max(0, cluster.x - haloPad - 3);
      const y0 = Math.max(0, cluster.y - haloPad - 3);
      const x1 = Math.min(width - 1, cluster.x + cluster.w + haloPad + 3);
      const y1 = Math.min(height - 1, cluster.y + cluster.h + haloPad + 3);
      const lw = x1 - x0 + 1;
      const lh = y1 - y0 + 1;
      const dist = new Int16Array(lw * lh).fill(-1);
      const eraseMask = new Uint8Array(lw * lh);
      const qx = new Int32Array(lw * lh);
      const qy = new Int32Array(lw * lh);
      let head = 0;
      let tail = 0;

      const seedHalo = (px, py) => {
        for (let dy = -2; dy <= 2; dy++) {
          const ny = py + dy;
          if (ny < y0 || ny > y1) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = px + dx;
            if (nx < x0 || nx > x1) continue;
            if (interior.enclosed && !inSafe(nx, ny)) continue;
            const li = (ny - y0) * lw + (nx - x0);
            if (dist[li] !== -1) continue;
            dist[li] = Math.max(Math.abs(dx), Math.abs(dy));
            eraseMask[li] = 1;
            qx[tail] = nx;
            qy[tail] = ny;
            tail += 1;
          }
        }
      };

      for (const p of glyphSet) {
        const px = p % width;
        const py = (p - px) / width;
        seedHalo(px, py);
      }
      // Also seed dark ink pixels inside recognized lineBoxes (with modest horizontal reach inside
      // cluster/aiBubbleBox to catch thin outer brackets "[" / "]" or leading ellipsis dots).
      if (Array.isArray(item.lineBoxes)) {
        const inkThresh = isPureWhiteSurround ? 195 : 138;
        const punctPadX = Math.min(22, Math.max(8, Math.round((cluster.medH || 18) * 0.55)));
        const boundX0 = cluster.aiBubbleBox ? Math.max(x0, cluster.aiBubbleBox.x) : x0;
        const boundX1 = cluster.aiBubbleBox ? Math.min(x1, cluster.aiBubbleBox.x + cluster.aiBubbleBox.w) : x1;
        for (const lb of item.lineBoxes) {
          const lx0 = Math.max(boundX0, Math.floor(lb.x - punctPadX));
          const ly0 = Math.max(y0, Math.floor(lb.y - 2));
          const lx1 = Math.min(boundX1, Math.ceil(lb.x + lb.w + punctPadX));
          const ly1 = Math.min(y1, Math.ceil(lb.y + lb.h + 2));
          for (let gy = ly0; gy <= ly1; gy++) {
            const row = gy * width;
            for (let gx = lx0; gx <= lx1; gx++) {
              if (interior.enclosed && !inSafe(gx, gy)) continue;
              if (lums[row + gx] < inkThresh) seedHalo(gx, gy);
            }
          }
        }
      }

      while (head < tail) {
        const cx = qx[head];
        const cy = qy[head];
        head += 1;
        const cd = dist[(cy - y0) * lw + (cx - x0)];
        if (cd >= haloPad) continue;
        const minHaloLum = isSolidDarkPanel
          ? 85
          : isLightSubtleBg
            ? 232
            : isDarkTexturedBg
              ? cd >= haloPad - 3
                ? Math.max(142, surround.medianLum + 26)
                : Math.max(160, surround.medianLum + 34)
              : cd >= haloPad - 2
                ? 190
                : 214;
        const neighbors = [
          [cx - 1, cy],
          [cx + 1, cy],
          [cx, cy - 1],
          [cx, cy + 1],
        ];
        for (const [nx, ny] of neighbors) {
          if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue;
          if (interior.enclosed && !inSafe(nx, ny)) continue;
          const li = (ny - y0) * lw + (nx - x0);
          if (dist[li] !== -1) continue;
          const nLum = lums[ny * width + nx];
          // Within 2px of dark letter strokes, bridge across anti-aliased gray transition pixels
          // (lum >= 100) so the BFS reaches and absorbs the outer white glow halo cleanly.
          const matchesHalo = isPureWhiteSurround
            ? nLum < 245
            : nLum >= minHaloLum || (!isLightSubtleBg && cd <= 2 && nLum >= 100);
          if (!matchesHalo) continue;
          dist[li] = cd + 1;
          eraseMask[li] = 1;
          qx[tail] = nx;
          qy[tail] = ny;
          tail += 1;
        }
      }

      // Close isolated bright counters inside letters and absorb anti-aliased fringe.
      const closed = eraseMask.slice();
      for (let ly = 1; ly < lh - 1; ly++) {
        for (let lx = 1; lx < lw - 1; lx++) {
          const li = ly * lw + lx;
          if (eraseMask[li]) continue;
          if (interior.enclosed && !inSafe(x0 + lx, y0 + ly)) continue;
          const count =
            eraseMask[li - 1] + eraseMask[li + 1] + eraseMask[li - lw] + eraseMask[li + lw];
          const lum = lums[(y0 + ly) * width + (x0 + lx)];
          if (isPureWhiteSurround) {
            if (count >= 2 || (count >= 1 && lum < 248)) closed[li] = 1;
          } else if (isSolidDarkPanel) {
            if ((count >= 2 && lum >= 55) || (count >= 1 && lum >= 95)) closed[li] = 1;
          } else if (isLightSubtleBg) {
            if (count >= 3 && lum >= 160) closed[li] = 1;
          } else if ((count >= 3 && lum >= 130) || (count >= 1 && lum >= (isDarkTexturedBg ? 155 : 180))) {
            closed[li] = 1;
          }
        }
      }

      if (isPureWhiteSurround) {
        // Erase only the tight glyph + shadow mask pixels (and same-bubble white interior if any),
        // never painting an unguarded white rectangle over curved bubble borders or outside artwork.
        const bid = cluster.bgId || 0;
        for (let ly = 0; ly < lh; ly++) {
          const gy = y0 + ly;
          const row = gy * width;
          for (let lx = 0; lx < lw; lx++) {
            if (!closed[ly * lw + lx]) continue;
            const gx = x0 + lx;
            if (interior.enclosed && !inSafe(gx, gy)) continue;
            const p = row + gx;
            if (!interior.enclosed && bid > 0 && !glyphSet.has(p) && whiteBgId[p] !== bid && lums[p] < 135) continue;
            const o = p * 4;
            out[o] = 255;
            out[o + 1] = 255;
            out[o + 2] = 255;
            out[o + 3] = 255;
          }
        }
        continue;
      }

      if (isSolidDarkPanel) {
        const [dr, dg, db] = surround.darkRgb;
        // Erase the entire padded text bbox to the solid dark panel color so no un-claimed
        // short words (e.g. "to", "I'M", "A") or thick white outlines ever bleed through.
        const bx0 = Math.max(0, cluster.x - 6);
        const by0 = Math.max(0, cluster.y - 5);
        const bx1 = Math.min(width - 1, cluster.x + cluster.w + 6);
        const by1 = Math.min(height - 1, cluster.y + cluster.h + 5);
        for (let gy = by0; gy <= by1; gy++) {
          const row = gy * width;
          for (let gx = bx0; gx <= bx1; gx++) {
            const o = (row + gx) * 4;
            out[o] = dr;
            out[o + 1] = dg;
            out[o + 2] = db;
            out[o + 3] = 255;
          }
        }
        for (let ly = 0; ly < lh; ly++) {
          const gy = y0 + ly;
          for (let lx = 0; lx < lw; lx++) {
            if (!closed[ly * lw + lx]) continue;
            const o = (gy * width + (x0 + lx)) * 4;
            out[o] = dr;
            out[o + 1] = dg;
            out[o + 2] = db;
            out[o + 3] = 255;
          }
        }
        continue;
      }

      const isErased = (gx, gy) => {
        if (gx < x0 || gx > x1 || gy < y0 || gy > y1) return false;
        return closed[(gy - y0) * lw + (gx - x0)] === 1;
      };
      const maxRay = isLightSubtleBg ? 24 : 36;
      const dirs = [
        [0, -1, 1],
        [0, 1, 1],
        [-1, 0, 1],
        [1, 0, 1],
        [-1, -1, 1.414],
        [1, -1, 1.414],
        [-1, 1, 1.414],
        [1, 1, 1.414],
      ];

      // Store raw interpolated RGB locally first so we can apply a light smoothing pass over erased pixels only.
      const fillBuf = new Uint8ClampedArray(lw * lh * 3);
      for (let ly = 0; ly < lh; ly++) {
        const gy = y0 + ly;
        for (let lx = 0; lx < lw; lx++) {
          const li = ly * lw + lx;
          const gx = x0 + lx;
          if (!closed[li]) {
            const so = (gy * width + gx) * 4;
            fillBuf[li * 3] = data[so];
            fillBuf[li * 3 + 1] = data[so + 1];
            fillBuf[li * 3 + 2] = data[so + 2];
            continue;
          }
          const samples = [];
          for (const [dx, dy, stepLen] of dirs) {
            for (let step = 1; step <= maxRay; step++) {
              const sx = gx + dx * step;
              const sy = gy + dy * step;
              if (sx < 0 || sx >= width || sy < 0 || sy >= height) break;
              if (!isErased(sx, sy)) {
                const sp = sy * width + sx;
                const so = sp * 4;
                samples.push({
                  r: data[so],
                  g: data[so + 1],
                  b: data[so + 2],
                  lum: lums[sp],
                  dist: step * stepLen,
                });
                break;
              }
            }
          }
          if (!samples.length) continue;
          const lightCount = samples.filter((s) => s.lum >= 110).length;
          const mostlyLight = lightCount >= samples.length * 0.65;
          let wSum = 0;
          let rSum = 0;
          let gSum = 0;
          let bSum = 0;
          for (const s of samples) {
            const w = (1 / Math.pow(s.dist, 1.45)) * (mostlyLight && s.lum < 90 ? 0.25 : 1);
            wSum += w;
            rSum += s.r * w;
            gSum += s.g * w;
            bSum += s.b * w;
          }
          fillBuf[li * 3] = Math.round(rSum / wSum);
          fillBuf[li * 3 + 1] = Math.round(gSum / wSum);
          fillBuf[li * 3 + 2] = Math.round(bSum / wSum);
        }
      }

      // 3x3 smoothing pass strictly on erased pixels to eliminate directional ray streaks.
      for (let ly = 0; ly < lh; ly++) {
        const gy = y0 + ly;
        for (let lx = 0; lx < lw; lx++) {
          const li = ly * lw + lx;
          if (!closed[li]) continue;
          let rSum = 0;
          let gSum = 0;
          let bSum = 0;
          let cnt = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = ly + dy;
            if (ny < 0 || ny >= lh) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = lx + dx;
              if (nx < 0 || nx >= lw) continue;
              const ni = (ny * lw + nx) * 3;
              rSum += fillBuf[ni];
              gSum += fillBuf[ni + 1];
              bSum += fillBuf[ni + 2];
              cnt += 1;
            }
          }
          const o = (gy * width + (x0 + lx)) * 4;
          out[o] = Math.round(rSum / cnt);
          out[o + 1] = Math.round(gSum / cnt);
          out[o + 2] = Math.round(bSum / cnt);
          out[o + 3] = 255;
        }
      }
    } else if (style === "inverted" || style === "outlined") {
      // Glow-aware light-on-dark / outlined inpainting:
      // 1) Seed from both glyph blobs AND bright strokes inside recognized lineBoxes so no edge letter
      //    (e.g. "Y", ".", "U", "E.", "...THEN") is ever left behind.
      // 2) Expand via BFS to absorb outer blue/white text glows (or dark outlines on lighter art).
      // 3) On uniform solid dark panels, fill cleanly with dark RGB; on starry/snowy/textured artwork,
      //    reconstruct smoothly via 8-ray inverse-distance background interpolation + 3x3 smoothing.
      const surround = analyzeOuterSurround(data, lums, width, height, cluster);
      const medH = cluster.medH || 18;
      const isSolidDark = style === "inverted" && surround.isUniformDark;
      const glowPad = Math.min(18, Math.max(8, Math.round(medH * 0.48)));
      const ab = cluster.aiBubbleBox;
      const baseX0 = ab ? Math.min(cluster.x, ab.x) : cluster.x;
      const baseX1 = ab ? Math.max(cluster.x + cluster.w, ab.x + ab.w) : cluster.x + cluster.w;
      const x0 = Math.max(0, baseX0 - glowPad - 2);
      const y0 = Math.max(0, cluster.y - glowPad - 2);
      const x1 = Math.min(width - 1, baseX1 + glowPad + 2);
      const y1 = Math.min(height - 1, cluster.y + cluster.h + glowPad + 2);
      const lw = x1 - x0 + 1;
      const lh = y1 - y0 + 1;
      const dist = new Int16Array(lw * lh).fill(-1);
      const eraseMask = new Uint8Array(lw * lh);
      const qx = new Int32Array(lw * lh);
      const qy = new Int32Array(lw * lh);
      let head = 0;
      let tail = 0;

      const seedLight = (px, py) => {
        for (let dy = -2; dy <= 2; dy++) {
          const ny = py + dy;
          if (ny < y0 || ny > y1) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = px + dx;
            if (nx < x0 || nx > x1) continue;
            const li = (ny - y0) * lw + (nx - x0);
            if (dist[li] !== -1) continue;
            dist[li] = Math.max(Math.abs(dx), Math.abs(dy));
            eraseMask[li] = 1;
            qx[tail] = nx;
            qy[tail] = ny;
            tail += 1;
          }
        }
      };

      for (const p of glyphSet) {
        const px = p % width;
        const py = (p - px) / width;
        seedLight(px, py);
      }
      const brightSeedLum = Math.max(135, Math.min(205, surround.medianLum + 48));
      const punctPadX = Math.min(36, Math.max(14, Math.round(medH * 1.1)));
      const boundX0 = cluster.aiBubbleBox ? Math.max(x0, cluster.aiBubbleBox.x) : x0;
      const boundX1 = cluster.aiBubbleBox ? Math.min(x1, cluster.aiBubbleBox.x + cluster.aiBubbleBox.w) : x1;
      if (Array.isArray(item.lineBoxes)) {
        for (const lb of item.lineBoxes) {
          const lx0 = Math.max(boundX0, Math.floor(lb.x - punctPadX));
          const ly0 = Math.max(y0, Math.floor(lb.y - 2));
          const lx1 = Math.min(boundX1, Math.ceil(lb.x + lb.w + punctPadX));
          const ly1 = Math.min(y1, Math.ceil(lb.y + lb.h + 2));
          for (let gy = ly0; gy <= ly1; gy++) {
            const row = gy * width;
            for (let gx = lx0; gx <= lx1; gx++) {
              if (lums[row + gx] >= brightSeedLum) seedLight(gx, gy);
            }
          }
        }
      }

      const bgBaseLum = surround.medianLum;
      const isLightArt = bgBaseLum >= 120;
      const glowMinLum = isSolidDark ? Math.max(18, bgBaseLum + 12) : Math.min(185, bgBaseLum + 26);

      while (head < tail) {
        const cx = qx[head];
        const cy = qy[head];
        head += 1;
        const cd = dist[(cy - y0) * lw + (cx - x0)];
        if (cd >= glowPad) continue;
        const neighbors = [
          [cx - 1, cy],
          [cx + 1, cy],
          [cx, cy - 1],
          [cx, cy + 1],
        ];
        for (const [nx, ny] of neighbors) {
          if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue;
          if (interior.enclosed && !inSafe(nx, ny)) continue;
          const li = (ny - y0) * lw + (nx - x0);
          if (dist[li] !== -1) continue;
          const lum = lums[ny * width + nx];
          const match = isLightArt
            ? lum >= 195 || (cd <= 4 && lum < 95)
            : lum >= glowMinLum;
          if (!match) continue;
          dist[li] = cd + 1;
          eraseMask[li] = 1;
          qx[tail] = nx;
          qy[tail] = ny;
          tail += 1;
        }
      }

      // Dilate 2px to cleanly absorb anti-aliased/colored glow fringes.
      const closed = eraseMask.slice();
      for (let ly = 1; ly < lh - 1; ly++) {
        for (let lx = 1; lx < lw - 1; lx++) {
          const li = ly * lw + lx;
          if (!eraseMask[li]) continue;
          for (let dy = -1; dy <= 1; dy++) {
            const row = (ly + dy) * lw;
            for (let dx = -1; dx <= 1; dx++) {
              closed[row + (lx + dx)] = 1;
            }
          }
        }
      }

      if (isSolidDark) {
        const [fr, fg, fb] = fillRgb || surround.darkRgb || [0, 0, 0];
        if (surround.p90Lum <= 35 && Array.isArray(item.lineBoxes) && item.lineBoxes.length) {
          for (const lb of item.lineBoxes) {
            const lx0 = Math.max(boundX0, Math.floor(lb.x - punctPadX));
            const ly0 = Math.max(0, Math.floor(lb.y - 5));
            const lx1 = Math.min(boundX1, Math.ceil(lb.x + lb.w + punctPadX));
            const ly1 = Math.min(height - 1, Math.ceil(lb.y + lb.h + 5));
            for (let gy = ly0; gy <= ly1; gy++) {
              const row = gy * width;
              for (let gx = lx0; gx <= lx1; gx++) {
                const o = (row + gx) * 4;
                out[o] = fr;
                out[o + 1] = fg;
                out[o + 2] = fb;
                out[o + 3] = 255;
              }
            }
          }
        }
        for (let ly = 0; ly < lh; ly++) {
          const gy = y0 + ly;
          for (let lx = 0; lx < lw; lx++) {
            if (!closed[ly * lw + lx]) continue;
            const o = (gy * width + (x0 + lx)) * 4;
            out[o] = fr;
            out[o + 1] = fg;
            out[o + 2] = fb;
            out[o + 3] = 255;
          }
        }
        continue;
      }

      const isErased = (gx, gy) => {
        if (gx < x0 || gx > x1 || gy < y0 || gy > y1) return false;
        return closed[(gy - y0) * lw + (gx - x0)] === 1;
      };
      const maxRay = 40;
      const dirs = [
        [0, -1, 1],
        [0, 1, 1],
        [-1, 0, 1],
        [1, 0, 1],
        [-1, -1, 1.414],
        [1, -1, 1.414],
        [-1, 1, 1.414],
        [1, 1, 1.414],
      ];
      const fillBuf = new Uint8ClampedArray(lw * lh * 3);
      for (let ly = 0; ly < lh; ly++) {
        const gy = y0 + ly;
        for (let lx = 0; lx < lw; lx++) {
          const li = ly * lw + lx;
          const gx = x0 + lx;
          if (!closed[li]) {
            const so = (gy * width + gx) * 4;
            fillBuf[li * 3] = data[so];
            fillBuf[li * 3 + 1] = data[so + 1];
            fillBuf[li * 3 + 2] = data[so + 2];
            continue;
          }
          const samples = [];
          for (const [dx, dy, stepLen] of dirs) {
            for (let step = 1; step <= maxRay; step++) {
              const sx = gx + dx * step;
              const sy = gy + dy * step;
              if (sx < 0 || sx >= width || sy < 0 || sy >= height) break;
              if (!isErased(sx, sy)) {
                const sp = sy * width + sx;
                const so = sp * 4;
                samples.push({
                  r: data[so],
                  g: data[so + 1],
                  b: data[so + 2],
                  lum: lums[sp],
                  dist: step * stepLen,
                });
                break;
              }
            }
          }
          if (!samples.length) continue;
          const darkSamples = samples.filter((s) => s.lum <= bgBaseLum + 30).length;
          const mostlyDark = !isLightArt && darkSamples >= samples.length * 0.5;
          let wSum = 0;
          let rSum = 0;
          let gSum = 0;
          let bSum = 0;
          for (const s of samples) {
            // Downweight stray bright snow/star dots when interpolating dark starry/snowy skies.
            const w = (1 / Math.pow(s.dist, 1.45)) * (mostlyDark && s.lum > bgBaseLum + 45 ? 0.2 : 1);
            wSum += w;
            rSum += s.r * w;
            gSum += s.g * w;
            bSum += s.b * w;
          }
          fillBuf[li * 3] = Math.round(rSum / wSum);
          fillBuf[li * 3 + 1] = Math.round(gSum / wSum);
          fillBuf[li * 3 + 2] = Math.round(bSum / wSum);
        }
      }
      for (let ly = 0; ly < lh; ly++) {
        const gy = y0 + ly;
        for (let lx = 0; lx < lw; lx++) {
          const li = ly * lw + lx;
          if (!closed[li]) continue;
          let rSum = 0;
          let gSum = 0;
          let bSum = 0;
          let cnt = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = ly + dy;
            if (ny < 0 || ny >= lh) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = lx + dx;
              if (nx < 0 || nx >= lw) continue;
              const ni = (ny * lw + nx) * 3;
              rSum += fillBuf[ni];
              gSum += fillBuf[ni + 1];
              bSum += fillBuf[ni + 2];
              cnt += 1;
            }
          }
          const o = (gy * width + (x0 + lx)) * 4;
          out[o] = Math.round(rSum / cnt);
          out[o + 1] = Math.round(gSum / cnt);
          out[o + 2] = Math.round(bSum / cnt);
          out[o + 3] = 255;
        }
      }
    }
  }
}

// Phase 1 (instant ~2ms): build fast inpaint mask for immediate display and collect any
// complex artwork/colored items that qualify for background LaMa-Manga refinement.
export function buildFastInpaintPass(
  data,
  lums,
  width,
  height,
  whiteBgId,
  whiteBgArea,
  darkBgId,
  accepted,
  { aiInpainting = true, skipDataUrl = false } = {},
) {
  if (!accepted.length) return { inpaintDataUrl: null, inpaintCanvas: null, pendingAiJob: null };
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const maskImg = ctx.createImageData(width, height);
  fillFastInpaintItems(data, lums, width, height, whiteBgId, whiteBgArea, darkBgId, accepted, maskImg.data);
  ctx.putImageData(maskImg, 0, 0);
  const inpaintDataUrl = skipDataUrl ? null : canvas.toDataURL("image/png");

  const aiItems = aiInpainting
    ? accepted.filter((item) => needsAiInpaint(data, lums, width, height, item))
    : [];
  const pendingAiJob = aiItems.length
    ? { data, lums, width, height, whiteBgId, whiteBgArea, darkBgId, accepted, aiItems }
    : null;
  return { inpaintDataUrl, inpaintCanvas: canvas, pendingAiJob, inpaintRgba: maskImg.data };
}

// Phase 2 (background WebGPU): run LaMa-Manga ONNX strictly on queued complex regions and
// composite with instant fast-fill bubbles. Returns null if LaMa did not upgrade any item.
export async function runPendingAiInpaintJob(job, { returnCanvas = false, deep, googleWindow } = {}) {
  if (!job?.aiItems?.length) return null;
  const start = deep && performance.now();
  const finish = output => {
    if (deep) {
      const duration = performance.now() - start;
      addMetric(deep, "lamaJobs");
      if (output) addMetric(deep, "lamaDone");
      addMetric(deep, "lamaTime", duration);
      deep.peakLama = duration;
    }
    return output;
  };
  const { data, lums, width, height, whiteBgId, whiteBgArea, darkBgId, accepted, aiItems } = job;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const maskImg = ctx.createImageData(width, height);
  const out = maskImg.data;

  let aiHandled = null;
  try {
    const maxCrops = shouldTileVertically(width, height) ? 2 : 1;
    aiHandled = await runLamaInpaintCrops(data, lums, width, height, aiItems, out, { maxCrops, deep, googleWindow });
  } catch (err) {
    if (googleWindow) googleWindow.failed = true;
    if (deep?.liveGoogle) deep.liveGoogle.error = 1;
    console.warn("[manga-translator] Hybrid LaMa inpainting failed; keeping fast inpaint:", err);
    return finish(null);
  }
  if (!aiHandled || aiHandled.size === 0) return finish(null);

  const postStart = deep && performance.now();
  fillFastInpaintItems(data, lums, width, height, whiteBgId, whiteBgArea, darkBgId, accepted, out, aiHandled);
  ctx.putImageData(maskImg, 0, 0);
  elapsedMetric(deep, "lamaPost", postStart);
  if (returnCanvas) return finish(canvas);
  const encodeStart = deep && performance.now();
  const output = canvas.toDataURL("image/png");
  elapsedMetric(deep, "lamaEncode", encodeStart);
  return finish(output);
}
