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
    // Never paint pure white over busy artwork or colored manhwa/manhua panels even when AI inpainting is off.
    if (style === "normal") {
      const bg = item._bgInfo || (item._bgInfo = inspectNormalBackground(data, lums, width, height, cluster));
      if (bg.isBusyOrColored) style = "halo";
    }
    const glyphSet = new Set();
    for (const blob of cluster.blobs) {
      for (let k = 0; k < blob.pixels.length; k++) glyphSet.add(blob.pixels[k]);
    }

    if (style === "normal") {
      const bid = cluster.bgId;
      // Erase glyph strokes, enclosed letter holes (o/e/a/d/p), and +/-3px anti-aliased/JPEG
      // ringing fringes to pure white without touching solid black bubble borders.
      const rad = cluster.isMargin ? 2 : 3;
      for (const p of glyphSet) {
        const px = p % width;
        const py = (p - px) / width;
        for (let dy = -rad; dy <= rad; dy++) {
          const ny = py + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -rad; dx <= rad; dx++) {
            const nx = px + dx;
            if (nx < 0 || nx >= width) continue;
            const np = ny * width + nx;
            const npBg = whiteBgId[np];
            const isOwnGlyph = glyphSet.has(np);
            const isBubbleBg = npBg === bid;
            const isLetterHole = npBg > 0 && (whiteBgArea?.[npBg] || 0) < 1200;
            const isSoftFringe = !cluster.isMargin && lums[np] >= 120;
            if (!isOwnGlyph && !isBubbleBg && !isLetterHole && !isSoftFringe) continue;
            const o = np * 4;
            out[o] = 255;
            out[o + 1] = 255;
            out[o + 2] = 255;
            out[o + 3] = 255;
          }
        }
      }
      // Also wipe any tiny isolated interior counters/specks completely enclosed inside glyph bboxes.
      if (!cluster.isMargin) {
        for (const blob of cluster.blobs) {
          const bx0 = Math.max(0, blob.x - 1);
          const by0 = Math.max(0, blob.y - 1);
          const bx1 = Math.min(width - 1, blob.x + blob.w + 1);
          const by1 = Math.min(height - 1, blob.y + blob.h + 1);
          for (let y = by0; y <= by1; y++) {
            const row = y * width;
            for (let x = bx0; x <= bx1; x++) {
              const np = row + x;
              const npBg = whiteBgId[np];
              if (npBg === bid || (npBg > 0 && (whiteBgArea?.[npBg] || 0) < 1200) || lums[np] >= 135) {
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
      // text components that stay strictly inside the bubble interior without ever touching bubble borders.
      if (!cluster.isMargin && !item.isOpenPanel) {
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
                const np = ny * width + nx;
                const npBg = whiteBgId[np];
                const safeNeighbor =
                  (dx === 0 && dy === 0) ||
                  npBg === bid ||
                  (npBg > 0 && (whiteBgArea?.[npBg] || 0) < 1200) ||
                  lums[np] >= 130;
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
        const bx0 = Math.max(0, cluster.x - 4);
        const by0 = Math.max(0, cluster.y - 4);
        const bx1 = Math.min(width - 1, cluster.x + cluster.w + 4);
        const by1 = Math.min(height - 1, cluster.y + cluster.h + 4);
        for (let gy = by0; gy <= by1; gy++) {
          const row = gy * width;
          for (let gx = bx0; gx <= bx1; gx++) {
            const o = (row + gx) * 4;
            out[o] = 255;
            out[o + 1] = 255;
            out[o + 2] = 255;
            out[o + 3] = 255;
          }
        }
        for (let ly = 0; ly < lh; ly++) {
          const gy = y0 + ly;
          for (let lx = 0; lx < lw; lx++) {
            if (!closed[ly * lw + lx]) continue;
            const o = (gy * width + (x0 + lx)) * 4;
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
  { aiInpainting = true } = {},
) {
  if (!accepted.length) return { inpaintDataUrl: null, pendingAiJob: null };
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const maskImg = ctx.createImageData(width, height);
  fillFastInpaintItems(data, lums, width, height, whiteBgId, whiteBgArea, darkBgId, accepted, maskImg.data);
  ctx.putImageData(maskImg, 0, 0);
  const inpaintDataUrl = canvas.toDataURL("image/png");

  const aiItems = aiInpainting
    ? accepted.filter((item) => needsAiInpaint(data, lums, width, height, item))
    : [];
  const pendingAiJob = aiItems.length
    ? { data, lums, width, height, whiteBgId, whiteBgArea, darkBgId, accepted, aiItems }
    : null;
  return { inpaintDataUrl, pendingAiJob, inpaintRgba: maskImg.data };
}

// Phase 2 (background WebGPU): run LaMa-Manga ONNX strictly on queued complex regions and
// composite with instant fast-fill bubbles. Returns null if LaMa did not upgrade any item.
export async function runPendingAiInpaintJob(job) {
  if (!job?.aiItems?.length) return null;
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
    aiHandled = await runLamaInpaintCrops(data, lums, width, height, aiItems, out, { maxCrops });
  } catch (err) {
    console.warn("[manga-translator] Hybrid LaMa inpainting failed; keeping fast inpaint:", err);
    return null;
  }
  if (!aiHandled || aiHandled.size === 0) return null;

  fillFastInpaintItems(data, lums, width, height, whiteBgId, whiteBgArea, darkBgId, accepted, out, aiHandled);
  ctx.putImageData(maskImg, 0, 0);
  return canvas.toDataURL("image/png");
}

// Combined 1-shot helper used by non-progressive callers/tests.
export async function buildInpaintDataUrlAsync(
  data,
  lums,
  width,
  height,
  whiteBgId,
  whiteBgArea,
  darkBgId,
  accepted,
  { aiInpainting = true } = {},
) {
  const { inpaintDataUrl, pendingAiJob } = buildFastInpaintPass(
    data,
    lums,
    width,
    height,
    whiteBgId,
    whiteBgArea,
    darkBgId,
    accepted,
    { aiInpainting },
  );
  if (!pendingAiJob) return inpaintDataUrl;
  const refined = await runPendingAiInpaintJob(pendingAiJob);
  return refined || inpaintDataUrl;
}
