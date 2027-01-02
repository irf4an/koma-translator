import { groupGoogleOcr } from "../shared/google-resource-profile.js";
import { liveResources } from "./live-google-resources.js";
import { linkFallbackBubble, countFinalFallbacks } from "./live-recognition.js";
import { createGoogleLamaWindow } from "./google-lama-window.js";
import { createHeadlessLookahead } from "./headless-lookahead.js";
import { addMetric, elapsedMetric, recordOcrWork, recordRender } from "../shared/deep-profile.js";
import { timed, splitOcr } from "../shared/batch-profile.js";
// Offscreen document: local OCR (ONNX RT-DETR bubble detector + PaddleOCR primary,
// heuristic polarity clustering & Tesseract WASM fallback).
import { computeScaledDimensions, MESSAGE, OCR_LANG_BY_SOURCE, PREFERENCE_KEY } from "../shared/consts.js";
import { blobToBase64 } from "../shared/chapter-db.js";
import { extractChapterImagesFromDocument } from "../shared/headless-chapter-parser.js";
import { ensureFontsLoaded, renderTranslatedImageBlob, resolveFontFamily } from "../content/overlay.js";
import { translateTexts, translateTextsWithByok } from "../content/translate.js";
import { detectPageLines, ensurePaddleReady, recognizeClusterWithPaddle } from "./paddle-ocr.js";
import { detectComicBubbles, ensureBubbleDetectorReady } from "./bubble-detector.js";
import { effectivePageArea, shouldTileVertically } from "./vertical-tiling.js";
import {
  expandInscribedWhiteBox,
  expandInsideBg,
  refineBubbleContours,
  shrinkBoxInsideBubbleWalls,
} from "./contour.js";
import {
  analyzeOuterSurround,
  buildFastInpaintPass,
  classifyDarkOnLight,
  classifyLightOnDark,
  runPendingAiInpaintJob,
} from "./inpaint.js";
import { beginOcrActivity, endOcrActivity, inspectNormalBackground, scheduleLamaPrewarm } from "./lama-inpaint.js";
import {
  CJK,
  boxesFromTsv,
  cleanBubbleText,
  isLikelyPosterOrSign,
  isLikelySfx,
  isPlausibleText,
  overlapRatio,
  sanitizeClusterWords,
  tightenClusterToWords,
} from "./text-filter.js";


let workerPromise = null;
let workerLang = null;


function vendorUrl(path) {
  return chrome.runtime.getURL(path);
}

async function disposeWorker() {
  const pending = workerPromise;
  workerPromise = null;
  workerLang = null;
  const worker = await pending?.catch(() => null);
  await worker?.terminate?.().catch(() => {});
}

async function getWorker(langs) {
  if (workerPromise && workerLang === langs) return workerPromise;
  await disposeWorker();
  workerLang = langs;
  workerPromise = Tesseract.createWorker(langs, 1, {
    workerPath: vendorUrl("vendor/worker.min.js"),
    corePath: vendorUrl("vendor/core"),
    langPath: vendorUrl("vendor/tessdata"),
    workerBlobURL: false,
    gzip: false,
    cacheMethod: "none",
    logger: () => {},
  }).then(async (worker) => {
    await worker.setParameters({
      tessedit_pageseg_mode: "6",
      preserve_interword_spaces: "1",
      user_defined_dpi: "70",
      debug_file: "/dev/null",
    });
    return worker;
  });
  workerPromise.catch(() => disposeWorker());
  return workerPromise;
}

function loadDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode image for OCR"));
    img.src = dataUrl;
  });
}

function drawScaledCanvas(img) {
  const { width, height, scale } = computeScaledDimensions(img.naturalWidth || 0, img.naturalHeight || 0);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, width, height);
  return { canvas, ctx, width, height, scale };
}

// Lightweight 1-pass background region labeler (used by ONNX Bubble AI mode instead of full
// connected-component glyph clustering across the entire page).
function labelBackgroundRegions(data, lums, width, height, mode) {
  const total = width * height;
  const isBg = new Uint8Array(total);
  if (mode === "dark-on-light") {
    for (let i = 0; i < total; i++) {
      const lum = data[(i << 2) + 3] < 128 ? 255 : lums[i];
      if (lum >= 210) isBg[i] = 1;
    }
  } else {
    for (let i = 0; i < total; i++) {
      const lum = data[(i << 2) + 3] < 128 ? 255 : lums[i];
      if (lum < 155) isBg[i] = 1;
    }
  }

  const bgId = new Int32Array(total);
  const queue = new Int32Array(total);
  const bgArea = [0];
  let nextBgId = 1;

  for (let idx = 0; idx < total; idx++) {
    if (!isBg[idx] || bgId[idx]) continue;
    const bid = nextBgId++;
    let head = 0;
    let tail = 0;
    queue[tail++] = idx;
    bgId[idx] = bid;

    while (head < tail) {
      const p = queue[head++];
      const x = p % width;
      const y = (p - x) / width;
      if (x > 0 && isBg[p - 1] && !bgId[p - 1]) {
        bgId[p - 1] = bid;
        queue[tail++] = p - 1;
      }
      if (x + 1 < width && isBg[p + 1] && !bgId[p + 1]) {
        bgId[p + 1] = bid;
        queue[tail++] = p + 1;
      }
      if (y > 0 && isBg[p - width] && !bgId[p - width]) {
        bgId[p - width] = bid;
        queue[tail++] = p - width;
      }
      if (y + 1 < height && isBg[p + width] && !bgId[p + width]) {
        bgId[p + width] = bid;
        queue[tail++] = p + width;
      }
    }
    bgArea.push(tail);
  }
  return { bgId, bgArea };
}

// Detect text clusters for one polarity:
// - "dark-on-light": dark glyphs inside white bubbles or open white margins
// - "light-on-dark": bright white glyphs on dark banners or with dark display-title outlines
function detectByPolarity(data, lums, width, height, mode) {
  const total = width * height;
  const isBg = new Uint8Array(total);
  const isFg = new Uint8Array(total);

  for (let i = 0; i < total; i++) {
    const alpha = data[i * 4 + 3];
    const lum = alpha < 128 ? 255 : lums[i];
    if (mode === "dark-on-light") {
      if (lum >= 210) isBg[i] = 1;
      // Separate crisp dark ink (< 178) from light-gray background lines/screentones (178..209)
      // so glyphs never fuse onto faint panel lines crossing a jagged bubble edge.
      else if (lum < 178) isFg[i] = 1;
    } else {
      if (lum < 155) isBg[i] = 1;
      else isFg[i] = 1;
    }
  }

  // 1. Label 4-connected background regions.
  const bgId = new Int32Array(total);
  const queue = new Int32Array(total);
  const bgMargin = [true];
  const bgArea = [0];
  let nextBgId = 1;

  for (let idx = 0; idx < total; idx++) {
    if (!isBg[idx] || bgId[idx]) continue;
    const bid = nextBgId++;
    let head = 0;
    let tail = 0;
    queue[tail++] = idx;
    bgId[idx] = bid;
    let touchesBorder = false;

    while (head < tail) {
      const p = queue[head++];
      const x = p % width;
      const y = (p - x) / width;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesBorder = true;
      if (x > 0 && isBg[p - 1] && !bgId[p - 1]) {
        bgId[p - 1] = bid;
        queue[tail++] = p - 1;
      }
      if (x + 1 < width && isBg[p + 1] && !bgId[p + 1]) {
        bgId[p + 1] = bid;
        queue[tail++] = p + 1;
      }
      if (y > 0 && isBg[p - width] && !bgId[p - width]) {
        bgId[p - width] = bid;
        queue[tail++] = p - width;
      }
      if (y + 1 < height && isBg[p + width] && !bgId[p + width]) {
        bgId[p + width] = bid;
        queue[tail++] = p + width;
      }
    }
    bgMargin.push(touchesBorder);
    bgArea.push(tail);
  }

  // 2. Label 4-connected foreground glyph blobs, and record large non-glyph outlines as walls.
  const fgVisited = new Uint8Array(total);
  const isWall = new Uint8Array(total);
  const maxGlyphMargin = Math.max(48, Math.round(Math.min(width, height) * 0.085));
  const maxGlyph =
    mode === "light-on-dark"
      ? Math.max(96, Math.round(Math.min(width, height) * 0.22))
      : Math.max(96, Math.round(Math.min(width, height) * 0.18));
  const glyphsByGroup = new Map();

  const markWall = (pixels, count) => {
    for (let k = 0; k < count; k++) isWall[pixels[k]] = 1;
  };

  for (let idx = 0; idx < total; idx++) {
    if (!isFg[idx] || fgVisited[idx]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = idx;
    fgVisited[idx] = 1;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    const adjBgs = new Set();
    let touchesBorder = false;
    let bgLumSum = 0;
    let bgLumCount = 0;
    let fgLumSum = 0;
    let minFgLum = 255;
    let darkCoreCount = 0;

    while (head < tail) {
      const p = queue[head++];
      const x = p % width;
      const y = (p - x) / width;
      const pl = lums[p];
      fgLumSum += pl;
      if (pl < minFgLum) minFgLum = pl;
      if (pl < 145) darkCoreCount += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesBorder = true;

      const n0 = x > 0 ? p - 1 : -1;
      const n1 = x + 1 < width ? p + 1 : -1;
      const n2 = y > 0 ? p - width : -1;
      const n3 = y + 1 < height ? p + width : -1;
      for (const q of [n0, n1, n2, n3]) {
        if (q < 0) continue;
        if (isFg[q]) {
          if (!fgVisited[q]) {
            fgVisited[q] = 1;
            queue[tail++] = q;
          }
        } else if (isBg[q]) {
          adjBgs.add(bgId[q]);
          bgLumSum += lums[q];
          bgLumCount += 1;
        } else if (mode === "dark-on-light") {
          // Peek 1px across the 178..209 anti-aliased fringe to attach dark ink to its enclosing white cavity.
          const qx = q % width;
          const qy = (q - qx) / width;
          const stepX = qx + (qx - x);
          const stepY = qy + (qy - y);
          if (stepX >= 0 && stepX < width && stepY >= 0 && stepY < height) {
            const q2 = stepY * width + stepX;
            if (isBg[q2]) {
              adjBgs.add(bgId[q2]);
              bgLumSum += lums[q2];
              bgLumCount += 1;
            }
          }
        }
      }
    }

    const avgFg = fgLumSum / tail;
    const avgBg = bgLumCount ? bgLumSum / bgLumCount : 255;

    if (touchesBorder || adjBgs.size === 0) {
      if (tail >= 24 && (mode !== "dark-on-light" || avgFg < 175)) markWall(queue, tail);
      continue;
    }
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (bw > maxGlyph || bh > maxGlyph) {
      if (mode !== "dark-on-light" || avgFg < 175) markWall(queue, tail);
      continue;
    }
    if (bw < 2 && bh < 2) continue;

    if (mode === "light-on-dark") {
      if (avgFg < 180 || avgBg > 92) continue;
    } else {
      // Reject light-gray screentone/polka-dot blobs that lack dark ink cores.
      if (tail > 8) {
        if (minFgLum >= 125 || avgFg >= 175 || darkCoreCount / tail < 0.2) continue;
      } else if (minFgLum >= 145 || avgFg >= 185) {
        continue;
      }
    }

    let mainBg = 0;
    let mainArea = -1;
    for (const b of adjBgs) {
      if (bgArea[b] > mainArea) {
        mainArea = bgArea[b];
        mainBg = b;
      }
    }
    const bboxArea = bw * bh;

    if (mode === "dark-on-light") {
      if (bgMargin[mainBg] && (bw > maxGlyphMargin || bh > maxGlyphMargin)) {
        markWall(queue, tail);
        continue;
      }
      // Allow enclosed letter holes (< bboxArea), reject blobs bridging two large white regions.
      let touchesOutside = false;
      for (const b of adjBgs) {
        if (b === mainBg) continue;
        if (bgMargin[b] || bgArea[b] >= bboxArea) {
          touchesOutside = true;
          break;
        }
      }
      if (touchesOutside) {
        markWall(queue, tail);
        continue;
      }
    }

    const groupKey = mode === "light-on-dark" ? 1 : mainBg;
    const blob = {
      x: minX,
      y: minY,
      w: bw,
      h: bh,
      bgId: mainBg,
      bgMargin: bgMargin[mainBg],
      avgBg,
      avgFg,
      pixels: queue.slice(0, tail),
    };
    const list = glyphsByGroup.get(groupKey);
    if (list) list.push(blob);
    else glyphsByGroup.set(groupKey, [blob]);
  }

  // 3. Spatially cluster glyphs into text blocks.
  const clusters = [];
  for (const allBlobs of glyphsByGroup.values()) {
    const isMargin = mode === "dark-on-light" && allBlobs[0]?.bgMargin;
    const groupBgArea = bgArea[allBlobs[0]?.bgId || 0] || 0;
    const isCompactEnclosed =
      mode === "dark-on-light" && !isMargin && groupBgArea >= 260 && groupBgArea <= effectivePageArea(width, height) * 0.14;
    const minSize = mode === "light-on-dark" ? 6 : isCompactEnclosed ? 2 : 5;
    const blobs = allBlobs.filter((b) => b.h >= minSize || b.w >= minSize);
    if (blobs.length < (isCompactEnclosed ? 2 : 3)) continue;

    const parent = blobs.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const unite = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    const hasWallBetween = (a, b) => {
      if (mode !== "dark-on-light") return false;
      const x0 = Math.round(a.x + a.w * 0.5);
      const y0 = Math.round(a.y + a.h * 0.5);
      const x1 = Math.round(b.x + b.w * 0.5);
      const y1 = Math.round(b.y + b.h * 0.5);
      const dx = x1 - x0;
      const dy = y1 - y0;
      const steps = Math.max(Math.abs(dx), Math.abs(dy));
      if (steps < 2) return false;
      let prevX = x0;
      let prevY = y0;
      for (let s = 1; s < steps; s++) {
        const x = Math.round(x0 + (dx * s) / steps);
        const y = Math.round(y0 + (dy * s) / steps);
        if (isWall[y * width + x]) return true;
        if (x !== prevX && y !== prevY && (isWall[prevY * width + x] || isWall[y * width + prevX])) {
          return true;
        }
        prevX = x;
        prevY = y;
      }
      return false;
    };

    // Detect a figure-8 pinched neck between two connected speech bubbles sharing the same bgId
    // so adjacent bubbles (both stacked "8" and side-by-side) stay separated into distinct blocks.
    const measureBgSpan = (cx, cy, vertical) => {
      const bid = bgId[cy * width + cx];
      if (!bid) return 0;
      const limit = Math.min(260, vertical ? height : width);
      let span = 1;
      for (let d = 1; d < limit; d++) {
        const nx = vertical ? cx : cx - d;
        const ny = vertical ? cy - d : cy;
        if (nx < 0 || ny < 0 || bgId[ny * width + nx] !== bid) break;
        span += 1;
      }
      for (let d = 1; d < limit; d++) {
        const nx = vertical ? cx : cx + d;
        const ny = vertical ? cy + d : cy;
        if (nx >= width || ny >= height || bgId[ny * width + nx] !== bid) break;
        span += 1;
      }
      return span;
    };

    const hasPinchedNeck = (a, b, gapX, gapY, ref) => {
      if (!isCompactEnclosed) return false;
      const acx = Math.round(a.x + a.w * 0.5);
      const acy = Math.round(a.y + a.h * 0.5);
      const bcx = Math.round(b.x + b.w * 0.5);
      const bcy = Math.round(b.y + b.h * 0.5);
      if (gapY >= ref * 0.55) {
        const mx = Math.round((acx + bcx) * 0.5);
        const my = Math.round((Math.min(a.y + a.h, b.y + b.h) + Math.max(a.y, b.y)) * 0.5);
        const neckW = measureBgSpan(mx, my, false);
        const wA = measureBgSpan(acx, acy, false);
        const wB = measureBgSpan(bcx, bcy, false);
        const minLobe = Math.min(wA, wB);
        if (minLobe >= 48 && neckW > 0 && neckW < minLobe * 0.65) return true;
      }
      if (gapX >= ref * 0.45) {
        const mx = Math.round((Math.min(a.x + a.w, b.x + b.w) + Math.max(a.x, b.x)) * 0.5);
        const my = Math.round((acy + bcy) * 0.5);
        const neckH = measureBgSpan(mx, my, true);
        const hA = measureBgSpan(acx, acy, true);
        const hB = measureBgSpan(bcx, bcy, true);
        const minLobe = Math.min(hA, hB);
        if (minLobe >= 48 && neckH > 0 && neckH < minLobe * 0.65) return true;
      }
      return false;
    };

    for (let i = 0; i < blobs.length; i++) {
      const a = blobs[i];
      for (let j = i + 1; j < blobs.length; j++) {
        const b = blobs[j];
        if (mode === "light-on-dark") {
          const ratio = Math.max(a.h, b.h) / Math.max(1, Math.min(a.h, b.h));
          if (ratio > 2.2) continue;
        } else {
          // Keep white-halo text isolated from gray-tone shirt/artwork strokes and mismatched tall lines.
          if (Math.abs(a.avgBg - b.avgBg) > 16) continue;
          const maxH = Math.max(a.h, b.h);
          const minH = Math.max(1, Math.min(a.h, b.h));
          const ratio = maxH / minH;
          // Allow small punctuation dots (e.g. "..." next to "I", "uh", "Wha") inside compact enclosed bubbles.
          const isPunctPair = isCompactEnclosed && minH <= 5 && maxH <= 20;
          if (!isPunctPair && maxH >= 12 && ratio > (isMargin ? 2.1 : 2.6)) continue;
        }
        const ref = Math.max(a.h, b.h, 10);
        const gapX = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
        const gapY = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
        const maxXFactor = isMargin ? 0.8 : mode === "light-on-dark" ? 0.9 : 1.05;
        const maxYFactor = isMargin ? 1.0 : mode === "light-on-dark" ? 0.95 : 1.35;
        // Require horizontal or vertical alignment (no diagonal corner-to-corner bridges)
        // so stepped double narration boxes and figure-8 bubbles stay cleanly separated.
        if (
          gapX <= ref * maxXFactor &&
          gapY <= ref * maxYFactor &&
          (gapX <= 3 || gapY <= 2) &&
          !hasWallBetween(a, b) &&
          !hasPinchedNeck(a, b, gapX, gapY, ref)
        ) {
          unite(i, j);
        }
      }
    }

    const groups = new Map();
    for (let i = 0; i < blobs.length; i++) {
      const root = find(i);
      const list = groups.get(root);
      if (list) list.push(blobs[i]);
      else groups.set(root, [blobs[i]]);
    }

    for (const group of groups.values()) {
      const letterBlobs = group.filter((b) => b.h >= 5 || b.w >= 5);
      if (isCompactEnclosed) {
        // Allow short dialogue like "I...", "uh...", "Wha..." (1-2 letter blobs + dots).
        const hasStrongLetter = letterBlobs.some((b) => b.h >= 8 || b.w >= 8);
        if (!hasStrongLetter || group.length < 3) continue;
      } else if (group.length < 3) {
        continue;
      }
      const minX = Math.min(...group.map((b) => b.x));
      const minY = Math.min(...group.map((b) => b.y));
      const maxX = Math.max(...group.map((b) => b.x + b.w));
      const maxY = Math.max(...group.map((b) => b.y + b.h));
      const cw = maxX - minX;
      const ch = maxY - minY;
      if (cw < (isCompactEnclosed ? 12 : 16) || ch < 10) continue;
      if (cw > width * 0.92 || ch > height * 0.55) continue;

      const sizeSource = letterBlobs.length ? letterBlobs : group;
      const heights = sizeSource.map((b) => b.h).sort((a, b) => a - b);
      const medH = heights[heights.length >> 1];
      if (medH < (mode === "light-on-dark" ? 7 : 5)) continue;
      // Estimate cap-height (85th percentile of letter blobs) so mixed-case English dialogue
      // does not underestimate original font size from lowercase x-height.
      const capCandidates = heights.filter((h) => h >= Math.max(5, medH * 0.72));
      const capH = capCandidates.length
        ? capCandidates[Math.min(capCandidates.length - 1, Math.floor(capCandidates.length * 0.85))]
        : medH;

      // Reject uniform tiny halftone / polka-dot grids even if they are dark-gray,
      // while never dropping bold rounded comic lettering inside speech bubbles.
      if (mode === "dark-on-light" && group.length >= 14 && medH <= 12) {
        let dotLike = 0;
        const ws = [];
        for (const b of group) {
          ws.push(b.w);
          const fill = b.pixels.length / Math.max(1, b.w * b.h);
          const aspect = Math.max(b.w, b.h) / Math.max(1, Math.min(b.w, b.h));
          if (fill >= 0.62 && aspect <= 1.32) dotLike += 1;
        }
        ws.sort((a, b) => a - b);
        const medW = ws[ws.length >> 1];
        const hIqr = heights[Math.floor(heights.length * 0.75)] - heights[Math.floor(heights.length * 0.25)];
        const wIqr = ws[Math.floor(ws.length * 0.75)] - ws[Math.floor(ws.length * 0.25)];
        if (medW <= 13 && dotLike / group.length >= 0.78 && hIqr <= 2 && wIqr <= 2) continue;
      }

      const padX = Math.round(medH * 0.55);
      const padY = isMargin ? Math.round(medH * 0.55) : Math.max(14, Math.round(medH * 1.45));
      const groupSet = new Set(group);
      const clusterAvgBg = group.reduce((sum, b) => sum + b.avgBg, 0) / group.length;
      const withPunct = allBlobs.filter(
        (b) =>
          groupSet.has(b) ||
          (b.x >= minX - padX &&
            b.y >= minY - padY &&
            b.x + b.w <= maxX + padX &&
            b.y + b.h <= maxY + padY &&
            b.h <= medH * 1.1 &&
            b.w <= medH * 1.15 &&
            (mode !== "dark-on-light" || Math.abs(b.avgBg - clusterAvgBg) <= 18)),
      );
      const fx = Math.min(...withPunct.map((b) => b.x));
      const fy = Math.min(...withPunct.map((b) => b.y));
      const fmaxX = Math.max(...withPunct.map((b) => b.x + b.w));
      const fmaxY = Math.max(...withPunct.map((b) => b.y + b.h));
      clusters.push({
        mode,
        isMargin,
        bgId: group[0].bgId,
        x: fx,
        y: fy,
        w: fmaxX - fx,
        h: fmaxY - fy,
        medH,
        capH,
        blobs: withPunct,
      });
    }
  }

  return { clusters, bgId, bgArea };
}

function cropCluster(data, lums, width, height, cluster, { deskewDeg = 0, deslant = 0 } = {}) {
  const pad = 16;
  const cw = cluster.w + pad * 2;
  const ch = cluster.h + pad * 2;
  const tmp = document.createElement("canvas");
  tmp.width = cw;
  tmp.height = ch;
  const tctx = tmp.getContext("2d");
  tctx.fillStyle = "#fff";
  tctx.fillRect(0, 0, cw, ch);
  const outImg = tctx.getImageData(0, 0, cw, ch);
  const out = outImg.data;
  const invert = cluster.mode === "light-on-dark";
  const normalizeContrast = !invert && cluster.medH <= 22;

  for (const blob of cluster.blobs) {
    for (let k = 0; k < blob.pixels.length; k++) {
      const p = blob.pixels[k];
      const px = p % width;
      const py = (p - px) / width;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx;
          if (nx < 0 || nx >= width) continue;
          const ox = nx - cluster.x + pad;
          const oy = ny - cluster.y + pad;
          if (ox < 0 || ox >= cw || oy < 0 || oy >= ch) continue;
          const np = ny * width + nx;
          const dstO = (oy * cw + ox) * 4;
          if (invert) {
            const v = Math.max(0, Math.min(255, 255 - lums[np]));
            out[dstO] = v;
            out[dstO + 1] = v;
            out[dstO + 2] = v;
            out[dstO + 3] = 255;
          } else if (normalizeContrast) {
            const lum = lums[np];
            const v = lum >= 210 ? 255 : lum <= 88 ? 0 : Math.round(((lum - 88) / 122) * 255);
            out[dstO] = v;
            out[dstO + 1] = v;
            out[dstO + 2] = v;
            out[dstO + 3] = 255;
          } else {
            const srcO = np * 4;
            out[dstO] = data[srcO];
            out[dstO + 1] = data[srcO + 1];
            out[dstO + 2] = data[srcO + 2];
            out[dstO + 3] = 255;
          }
        }
      }
    }
  }
  tctx.putImageData(outImg, 0, 0);

  const scale = cluster.medH < 26 ? Math.min(3, Math.max(2, Math.ceil(34 / Math.max(8, cluster.medH)))) : 1;
  const needsDeskew = Math.abs(deskewDeg) >= 2.5;
  const shear = !needsDeskew && deslant >= 0.13 ? Math.min(0.18, deslant * 0.6) : 0;
  if (scale === 1 && !needsDeskew && !shear) return { dataUrl: tmp.toDataURL("image/png"), pad, scale: 1 };
  const up = document.createElement("canvas");
  const extraW = shear ? Math.ceil(ch * scale * shear * 0.6) : 0;
  up.width = cw * scale + extraW * 2;
  up.height = ch * scale;
  const uctx = up.getContext("2d");
  uctx.fillStyle = "#fff";
  uctx.fillRect(0, 0, up.width, up.height);
  uctx.imageSmoothingEnabled = true;
  uctx.imageSmoothingQuality = "high";
  if (needsDeskew) {
    uctx.save();
    uctx.translate(up.width / 2, up.height / 2);
    uctx.rotate((-deskewDeg * Math.PI) / 180);
    uctx.drawImage(tmp, -(cw * scale) / 2, -up.height / 2, cw * scale, up.height);
    uctx.restore();
  } else if (shear) {
    // Straighten slanted italic comic lettering upright so Tesseract doesn't confuse
    // slanted T/O/S/I with 7/0/$/T or merge "I TOLD" into "ITOLD".
    uctx.save();
    const cy = up.height / 2;
    uctx.transform(1, 0, shear, 1, extraW - shear * cy, 0);
    uctx.drawImage(tmp, 0, 0, cw * scale, up.height);
    uctx.restore();
  } else {
    uctx.drawImage(tmp, 0, 0, cw * scale, up.height);
  }
  return { dataUrl: up.toDataURL("image/png"), pad: pad + Math.round(extraW / scale), scale };
}

function estimateStrokeBoldness(cluster, width) {
  const glyphSet = new Set();
  for (const blob of cluster.blobs) {
    for (let k = 0; k < blob.pixels.length; k++) glyphSet.add(blob.pixels[k]);
  }
  if (!glyphSet.size) return 0;
  let interior = 0;
  for (const p of glyphSet) {
    if (
      glyphSet.has(p - 1) &&
      glyphSet.has(p + 1) &&
      glyphSet.has(p - width) &&
      glyphSet.has(p + width)
    ) {
      interior += 1;
    }
  }
  return interior / glyphSet.size;
}

// Estimate horizontal slant of glyph blobs (-cov(x,y)/var(y)) to detect italic lettering.
function estimateSlant(cluster, width) {
  const slants = [];
  const minBlobH = Math.max(6, Math.round(cluster.medH * 0.65));
  for (const b of cluster.blobs) {
    if (b.h < minBlobH || b.w < 3) continue;
    const aspect = b.h / b.w;
    if (aspect < 0.65 || aspect > 5.5) continue;
    const n = b.pixels.length;
    if (n < 7) continue;
    let sx = 0;
    let sy = 0;
    for (let k = 0; k < n; k++) {
      const p = b.pixels[k];
      const px = p % width;
      sx += px;
      sy += (p - px) / width;
    }
    const mx = sx / n;
    const my = sy / n;
    let cov = 0;
    let vy = 0;
    for (let k = 0; k < n; k++) {
      const p = b.pixels[k];
      const px = p % width;
      const py = (p - px) / width;
      const dy = py - my;
      cov += (px - mx) * dy;
      vy += dy * dy;
    }
    if (vy > 1.8) slants.push(-cov / vy);
  }
  if (slants.length < 4) return { medSlant: 0, rightLean: 0 };
  slants.sort((a, b) => a - b);
  const medSlant = slants[slants.length >> 1];
  const rightLean = slants.filter((s) => s >= 0.08).length / slants.length;
  return { medSlant, rightLean };
}

// Merge adjacent white-halo dark-on-light clusters (e.g. narration words on dark night skies whose
// individual white halos do not touch) into one unified paragraph cluster before OCR and inpainting.
function mergeAdjacentHaloClusters(clusters, lums, bgId, bgArea, width, height) {
  if (!clusters || clusters.length <= 1) return clusters;
  const isHalo = clusters.map((c) => classifyDarkOnLight(lums, bgId, bgArea, width, height, c) === "halo");
  const haloIdx = [];
  for (let i = 0; i < clusters.length; i += 1) {
    if (isHalo[i] && clusters[i].w <= 280 && clusters[i].h <= 220) haloIdx.push(i);
  }
  if (haloIdx.length <= 1) return clusters;

  const parent = clusters.map((_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const unite = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let ii = 0; ii < haloIdx.length; ii += 1) {
    const i = haloIdx[ii];
    const a = clusters[i];
    const ax2 = a.x + a.w;
    const ay2 = a.y + a.h;
    for (let jj = ii + 1; jj < haloIdx.length; jj += 1) {
      const j = haloIdx[jj];
      const b = clusters[j];
      const minMed = Math.max(4, Math.min(a.medH || 12, b.medH || 12));
      const maxMed = Math.max(a.medH || 12, b.medH || 12);
      if (maxMed / minMed > 1.55) continue;

      const bx2 = b.x + b.w;
      const by2 = b.y + b.h;
      const gapX = Math.max(0, Math.max(a.x - bx2, b.x - ax2));
      const gapY = Math.max(0, Math.max(a.y - by2, b.y - ay2));
      const ovY = Math.min(ay2, by2) - Math.max(a.y, b.y);
      const ovX = Math.min(ax2, bx2) - Math.max(a.x, b.x);
      const minH = Math.max(1, Math.min(a.h, b.h));

      const sameRow = ovY >= minH * 0.3 && gapX <= maxMed * 1.9;
      const stackedRow = gapY <= maxMed * 1.25 && (ovX >= -maxMed * 0.6);
      if (sameRow || stackedRow) {
        unite(i, j);
      }
    }
  }

  const groups = new Map();
  for (let i = 0; i < clusters.length; i += 1) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(clusters[i]);
  }

  const merged = [];
  for (const grp of groups.values()) {
    if (grp.length === 1) {
      merged.push(grp[0]);
      continue;
    }
    const blobs = grp.flatMap((c) => c.blobs || []);
    const x1 = Math.min(...grp.map((c) => c.x));
    const y1 = Math.min(...grp.map((c) => c.y));
    const x2 = Math.max(...grp.map((c) => c.x + c.w));
    const y2 = Math.max(...grp.map((c) => c.y + c.h));
    const hs = blobs.map((b) => b.h).filter((h) => h >= 4).sort((a, b) => a - b);
    const medH = hs.length ? hs[hs.length >> 1] : grp[0].medH;
    const capCandidates = hs.filter((h) => h >= Math.max(5, medH * 0.72));
    const capH = capCandidates.length
      ? capCandidates[Math.min(capCandidates.length - 1, Math.floor(capCandidates.length * 0.85))]
      : medH;
    merged.push({
      ...grp[0],
      x: x1,
      y: y1,
      w: x2 - x1,
      h: y2 - y1,
      medH,
      capH,
      blobs,
    });
  }
  return merged;
}

// Recover text blocks detected by PaddleOCR DBNet that detectByPolarity missed
// (e.g. irregular starburst/spiky/cloud bubbles or fused ultra-bold comic lettering).
function buildUnclaimedPaddleClusters(paddleLines, claimedLines, bubbles, lums, bgId, bgArea, width, height) {
  if (!Array.isArray(paddleLines) || !paddleLines.length) return [];
  const candidates = [];
  for (const l of paddleLines) {
    if (claimedLines.has(l)) continue;
    if ((l.score || 0) < 0.42) continue;
    if (l.w < 10 || l.h < 8 || l.w > width * 0.72 || l.h > height * 0.28) continue;
    const lBox = { x: l.x, y: l.y, width: l.w, height: l.h };
    if (bubbles.some((b) => overlapRatio(b, lBox) > 0.35)) continue;

    // Sample dominant white bgId inside and just around the line box.
    const counts = new Map();
    const sx0 = Math.max(0, l.x - 2);
    const sy0 = Math.max(0, l.y - 2);
    const sx1 = Math.min(width - 1, l.x + l.w + 2);
    const sy1 = Math.min(height - 1, l.y + l.h + 2);
    let darkPx = 0;
    let brightPx = 0;
    for (let y = sy0; y <= sy1; y += 2) {
      const row = y * width;
      for (let x = sx0; x <= sx1; x += 2) {
        const p = row + x;
        const lum = lums[p];
        if (lum < 155) darkPx += 1;
        else if (lum >= 210) {
          brightPx += 1;
          const b = bgId[p];
          if (b > 0) counts.set(b, (counts.get(b) || 0) + 1);
        }
      }
    }
    if (darkPx < 4 || brightPx < 6) continue;
    let domBg = 0;
    let domCnt = 0;
    for (const [b, c] of counts) {
      if (c > domCnt) {
        domCnt = c;
        domBg = b;
      }
    }
    const domArea = domBg ? bgArea?.[domBg] || 0 : 0;
    const isCompactBg = domBg > 0 && domArea >= 260 && domArea <= effectivePageArea(width, height) * 0.16;
    candidates.push({ line: l, domBg, domArea, isCompactBg });
  }
  if (!candidates.length) return [];

  const parent = candidates.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const unite = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i];
    for (let j = i + 1; j < candidates.length; j++) {
      const b = candidates[j];
      if (a.isCompactBg && b.isCompactBg && a.domBg !== b.domBg) continue;
      if (a.isCompactBg !== b.isCompactBg) continue;
      const la = a.line;
      const lb = b.line;
      const refH = Math.max(la.h, lb.h, 12);
      const gapX = Math.max(0, Math.max(la.x, lb.x) - Math.min(la.x + la.w, lb.x + lb.w));
      const gapY = Math.max(0, Math.max(la.y, lb.y) - Math.min(la.y + la.h, lb.y + lb.h));
      const ovX = Math.min(la.x + la.w, lb.x + lb.w) - Math.max(la.x, lb.x);
      const minW = Math.max(1, Math.min(la.w, lb.w));
      const stacked = gapY <= refH * 1.15 && (ovX >= minW * 0.2 || gapX <= refH * 0.4);
      const sameRow = gapY <= 2 && gapX <= refH * 0.9;
      if (stacked || sameRow) unite(i, j);
    }
  }

  const groups = new Map();
  for (let i = 0; i < candidates.length; i++) {
    const r = find(i);
    const list = groups.get(r);
    if (list) list.push(candidates[i]);
    else groups.set(r, [candidates[i]]);
  }

  const out = [];
  for (const grp of groups.values()) {
    const compactHit = grp.find((g) => g.isCompactBg);
    const strongSingleLine =
      grp.length === 1 && (grp[0].line.score || 0) >= 0.55 && grp[0].line.w >= 36 && grp[0].line.h >= 12;
    if (!compactHit && grp.length < 2 && !strongSingleLine) continue;
    const fx = Math.min(...grp.map((g) => g.line.x));
    const fy = Math.min(...grp.map((g) => g.line.y));
    const fx2 = Math.max(...grp.map((g) => g.line.x + g.line.w));
    const fy2 = Math.max(...grp.map((g) => g.line.y + g.line.h));
    const fw = fx2 - fx;
    const fh = fy2 - fy;
    if (fw < 14 || fh < 10 || fw > width * 0.72 || fh > height * 0.45) continue;

    // Extract interior dark ink pixels inside the grouped line boxes so tighten/slant/inpaint work seamlessly.
    const blobs = [];
    const rx0 = Math.max(0, fx - 2);
    const ry0 = Math.max(0, fy - 2);
    const rx1 = Math.min(width - 1, fx2 + 2);
    const ry1 = Math.min(height - 1, fy2 + 2);
    const rw = rx1 - rx0 + 1;
    const rh = ry1 - ry0 + 1;
    const vis = new Uint8Array(rw * rh);
    const q = new Int32Array(rw * rh);
    for (const g of grp) {
      const lx0 = Math.max(rx0, g.line.x);
      const ly0 = Math.max(ry0, g.line.y);
      const lx1 = Math.min(rx1, g.line.x + g.line.w);
      const ly1 = Math.min(ry1, g.line.y + g.line.h);
      for (let y = ly0; y <= ly1; y++) {
        for (let x = lx0; x <= lx1; x++) {
          const li = (y - ry0) * rw + (x - rx0);
          if (vis[li] || lums[y * width + x] >= 178) continue;
          let hd = 0;
          let tl = 0;
          vis[li] = 1;
          q[tl++] = li;
          let bMinX = width;
          let bMaxX = 0;
          let bMinY = height;
          let bMaxY = 0;
          let escaped = false;
          let fgSum = 0;
          while (hd < tl) {
            const cur = q[hd++];
            const cx = cur % rw;
            const cy = (cur - cx) / rw;
            const gx = rx0 + cx;
            const gy = ry0 + cy;
            fgSum += lums[gy * width + gx];
            if (cx === 0 || cy === 0 || cx === rw - 1 || cy === rh - 1) escaped = true;
            if (gx < bMinX) bMinX = gx;
            if (gx > bMaxX) bMaxX = gx;
            if (gy < bMinY) bMinY = gy;
            if (gy > bMaxY) bMaxY = gy;
            if (cx > 0 && !vis[cur - 1] && lums[gy * width + gx - 1] < 178) {
              vis[cur - 1] = 1;
              q[tl++] = cur - 1;
            }
            if (cx + 1 < rw && !vis[cur + 1] && lums[gy * width + gx + 1] < 178) {
              vis[cur + 1] = 1;
              q[tl++] = cur + 1;
            }
            if (cy > 0 && !vis[cur - rw] && lums[(gy - 1) * width + gx] < 178) {
              vis[cur - rw] = 1;
              q[tl++] = cur - rw;
            }
            if (cy + 1 < rh && !vis[cur + rw] && lums[(gy + 1) * width + gx] < 178) {
              vis[cur + rw] = 1;
              q[tl++] = cur + rw;
            }
          }
          if (escaped && tl > 400) continue;
          const pxArr = new Int32Array(tl);
          for (let k = 0; k < tl; k++) {
            const cur = q[k];
            const cx = cur % rw;
            const cy = (cur - cx) / rw;
            pxArr[k] = (ry0 + cy) * width + (rx0 + cx);
          }
          blobs.push({
            x: bMinX,
            y: bMinY,
            w: bMaxX - bMinX + 1,
            h: bMaxY - bMinY + 1,
            bgId: compactHit ? compactHit.domBg : grp[0].domBg,
            bgMargin: !compactHit,
            avgBg: 250,
            avgFg: fgSum / Math.max(1, tl),
            pixels: pxArr,
          });
        }
      }
    }
    if (!blobs.length) continue;
    const hs = blobs.filter((b) => b.h >= 5).map((b) => b.h).sort((a, b) => a - b);
    const lineMedH = grp.map((g) => g.line.h).sort((a, b) => a - b)[grp.length >> 1] || 16;
    const medH = hs.length ? hs[hs.length >> 1] : Math.max(8, Math.round(lineMedH * 0.72));
    const capH = hs.length ? hs[Math.min(hs.length - 1, Math.floor(hs.length * 0.85))] : medH;
    out.push({
      mode: "dark-on-light",
      isMargin: !compactHit,
      bgId: compactHit ? compactHit.domBg : grp[0].domBg,
      x: fx,
      y: fy,
      w: fw,
      h: fh,
      medH,
      capH,
      blobs,
      fromPaddleFallback: true,
    });
  }
  return out;
}

function buildClusterFromAiRegion(region, lums, darkPass, getLightPass, width, height, regionLines = []) {
  const tb = region.textBox;
  const bb = region.bubbleBox;
  const padRoi = region.kind === "bubble" ? 4 : 6;
  const x0 = Math.max(0, Math.min(width - 1, Math.max(bb.x - 2, tb.x - padRoi)));
  const y0 = Math.max(0, Math.min(height - 1, Math.max(bb.y - 2, tb.y - padRoi)));
  const x1 = Math.max(x0 + 1, Math.min(width - 1, Math.min(bb.x + bb.w + 2, tb.x + tb.w + padRoi)));
  const y1 = Math.max(y0 + 1, Math.min(height - 1, Math.min(bb.y + bb.h + 2, tb.y + tb.h + padRoi)));
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;

  // Estimate polarity (dark-on-light vs light-on-dark) from interior luminance distribution.
  let sampleTotal = 0;
  let darkPx = 0;
  let veryDarkPx = 0;
  let brightPx = 0;
  let veryBrightPx = 0;
  const bgVotesDark = new Map();
  const step = Math.max(1, Math.floor(Math.max(rw, rh) / 96));
  for (let y = y0; y <= y1; y += step) {
    const row = y * width;
    for (let x = x0; x <= x1; x += step) {
      const p = row + x;
      const lum = lums[p];
      sampleTotal += 1;
      if (lum < 120) darkPx += 1;
      if (lum < 72) veryDarkPx += 1;
      if (lum >= 180) brightPx += 1;
      if (lum >= 210) veryBrightPx += 1;
      const dId = darkPass.bgId[p];
      if (dId > 0) bgVotesDark.set(dId, (bgVotesDark.get(dId) || 0) + 1);
    }
  }
  let isLightOnDark = sampleTotal > 0 && darkPx / sampleTotal >= 0.48 && brightPx / sampleTotal >= 0.045;
  // White glowing titles over medium-tone artwork/rooftops (e.g. lum ~110..165) have bright white
  // letter cores (>=215) and virtually zero dark ink (<65) strictly inside the DBNet text lines.
  if (!isLightOnDark && sampleTotal > 0 && veryBrightPx / sampleTotal >= 0.05) {
    let lineTot = 0;
    let lineVeryDark = 0;
    let lineVeryBright = 0;
    const probeBoxes = Array.isArray(regionLines) && regionLines.length ? regionLines : [tb];
    for (const pb of probeBoxes) {
      const px0 = Math.max(0, Math.floor(pb.x));
      const py0 = Math.max(0, Math.floor(pb.y));
      const px1 = Math.min(width - 1, Math.ceil(pb.x + pb.w));
      const py1 = Math.min(height - 1, Math.ceil(pb.y + pb.h));
      for (let y = py0; y <= py1; y += 2) {
        const row = y * width;
        for (let x = px0; x <= px1; x += 2) {
          const lum = lums[row + x];
          lineTot += 1;
          if (lum < 65) lineVeryDark += 1;
          if (lum >= 215) lineVeryBright += 1;
        }
      }
    }
    if (lineTot >= 30 && lineVeryBright / lineTot >= 0.14 && lineVeryDark / lineTot <= 0.05) {
      isLightOnDark = true;
    }
  }
  // Distinguish true white-on-dark text (including glowing white serif text whose O/A/R/D/P
  // counters trap small dark holes) from black text with a thick white halo on a dark panel:
  // true black letters inside a white halo produce >=5 full-height dark ink components (>=46%
  // of line height), whereas enclosed counters inside white letters stay much shorter.
  if (isLightOnDark && rw >= 16 && rh >= 12) {
    const lineHeights = Array.isArray(regionLines) && regionLines.length
      ? regionLines.map((l) => l.h).filter((h) => h >= 8).sort((a, b) => a - b)
      : [];
    const medLineH = lineHeights.length
      ? lineHeights[lineHeights.length >> 1]
      : Math.min(rh, Math.max(14, Math.round(rh * 0.28)));
    const minTallInkH = Math.max(9, Math.round(medLineH * 0.48));
    const darkInkThresh = 115;

    const outerDark = new Uint8Array(rw * rh);
    const dq = new Int32Array(rw * rh);
    let dhd = 0;
    let dtl = 0;
    const pushOuter = (lx, ly) => {
      const li = ly * rw + lx;
      if (outerDark[li] || lums[(y0 + ly) * width + (x0 + lx)] >= darkInkThresh) return;
      outerDark[li] = 1;
      dq[dtl++] = li;
    };
    for (let lx = 0; lx < rw; lx++) {
      pushOuter(lx, 0);
      pushOuter(lx, rh - 1);
    }
    for (let ly = 1; ly < rh - 1; ly++) {
      pushOuter(0, ly);
      pushOuter(rw - 1, ly);
    }
    while (dhd < dtl) {
      const cur = dq[dhd++];
      const cx = cur % rw;
      const cy = (cur - cx) / rw;
      const gy = y0 + cy;
      if (cx > 0 && !outerDark[cur - 1] && lums[gy * width + (x0 + cx - 1)] < darkInkThresh) {
        outerDark[cur - 1] = 1;
        dq[dtl++] = cur - 1;
      }
      if (cx + 1 < rw && !outerDark[cur + 1] && lums[gy * width + (x0 + cx + 1)] < darkInkThresh) {
        outerDark[cur + 1] = 1;
        dq[dtl++] = cur + 1;
      }
      if (cy > 0 && !outerDark[cur - rw] && lums[(gy - 1) * width + (x0 + cx)] < darkInkThresh) {
        outerDark[cur - rw] = 1;
        dq[dtl++] = cur - rw;
      }
      if (cy + 1 < rh && !outerDark[cur + rw] && lums[(gy + 1) * width + (x0 + cx)] < darkInkThresh) {
        outerDark[cur + rw] = 1;
        dq[dtl++] = cur + rw;
      }
    }
    let tallIsoBlobs = 0;
    let isoDarkPx = 0;
    let roiBrightPx = 0;
    const isoVis = new Uint8Array(rw * rh);
    for (let ly = 0; ly < rh; ly++) {
      const row = (y0 + ly) * width;
      for (let lx = 0; lx < rw; lx++) {
        const li = ly * rw + lx;
        const lum = lums[row + x0 + lx];
        if (lum >= 180) {
          roiBrightPx += 1;
          continue;
        }
        if (lum >= darkInkThresh || outerDark[li] || isoVis[li]) continue;
        let hd = 0;
        let tl = 0;
        isoVis[li] = 1;
        dq[tl++] = li;
        let bMinX = lx;
        let bMaxX = lx;
        let bMinY = ly;
        let bMaxY = ly;
        while (hd < tl) {
          const cur = dq[hd++];
          const cx = cur % rw;
          const cy = (cur - cx) / rw;
          if (cx < bMinX) bMinX = cx;
          if (cx > bMaxX) bMaxX = cx;
          if (cy < bMinY) bMinY = cy;
          if (cy > bMaxY) bMaxY = cy;
          const gy = y0 + cy;
          if (cx > 0 && !isoVis[cur - 1] && !outerDark[cur - 1] && lums[gy * width + (x0 + cx - 1)] < darkInkThresh) {
            isoVis[cur - 1] = 1;
            dq[tl++] = cur - 1;
          }
          if (cx + 1 < rw && !isoVis[cur + 1] && !outerDark[cur + 1] && lums[gy * width + (x0 + cx + 1)] < darkInkThresh) {
            isoVis[cur + 1] = 1;
            dq[tl++] = cur + 1;
          }
          if (cy > 0 && !isoVis[cur - rw] && !outerDark[cur - rw] && lums[(gy - 1) * width + (x0 + cx)] < darkInkThresh) {
            isoVis[cur - rw] = 1;
            dq[tl++] = cur - rw;
          }
          if (cy + 1 < rh && !isoVis[cur + rw] && !outerDark[cur + rw] && lums[(gy + 1) * width + (x0 + cx)] < darkInkThresh) {
            isoVis[cur + rw] = 1;
            dq[tl++] = cur + rw;
          }
        }
        const bw = bMaxX - bMinX + 1;
        const bh = bMaxY - bMinY + 1;
        if (tl >= 14 && bh >= minTallInkH && bw <= Math.min(rw * 0.6, medLineH * 2.4) && bh <= rh * 0.65) {
          // Verify that this isolated dark component is genuinely surrounded by a bright white halo
          // (>=60% of its immediate perimeter >= 165) rather than a dark background forest/cloud patch
          // trapped between glowing white lines.
          let rimTotal = 0;
          let rimBright = 0;
          for (let k = 0; k < tl; k++) {
            const cur = dq[k];
            const cx = cur % rw;
            const cy = (cur - cx) / rw;
            const gy = y0 + cy;
            const gx = x0 + cx;
            if (cx > 0 && !isoVis[cur - 1]) {
              rimTotal += 1;
              if (lums[gy * width + (gx - 1)] >= 165) rimBright += 1;
            }
            if (cx + 1 < rw && !isoVis[cur + 1]) {
              rimTotal += 1;
              if (lums[gy * width + (gx + 1)] >= 165) rimBright += 1;
            }
            if (cy > 0 && !isoVis[cur - rw]) {
              rimTotal += 1;
              if (lums[(gy - 1) * width + gx] >= 165) rimBright += 1;
            }
            if (cy + 1 < rh && !isoVis[cur + rw]) {
              rimTotal += 1;
              if (lums[(gy + 1) * width + gx] >= 165) rimBright += 1;
            }
          }
          if (rimTotal > 0 && rimBright / rimTotal >= 0.6) {
            tallIsoBlobs += 1;
            isoDarkPx += tl;
          }
        }
      }
    }
    if (tallIsoBlobs >= 5 && roiBrightPx > 0 && isoDarkPx >= roiBrightPx * 0.16) {
      isLightOnDark = false;
    }
  }
  const mode = isLightOnDark ? "light-on-dark" : "dark-on-light";

  let votes = bgVotesDark;
  let bgAreaMap = darkPass.bgArea;
  if (isLightOnDark) {
    const lightPass = getLightPass();
    const bgVotesLight = new Map();
    for (let y = y0; y <= y1; y += step) {
      const row = y * width;
      for (let x = x0; x <= x1; x += step) {
        const lId = lightPass.bgId[row + x];
        if (lId > 0) bgVotesLight.set(lId, (bgVotesLight.get(lId) || 0) + 1);
      }
    }
    votes = bgVotesLight;
    bgAreaMap = lightPass.bgArea;
  }

  let domBg = 0;
  let domVotes = 0;
  for (const [id, cnt] of votes) {
    if (cnt > domVotes) {
      domVotes = cnt;
      domBg = id;
    }
  }
  const bgA = bgAreaMap?.[domBg] || 0;
  const isCompactBg = domBg > 0 && bgA > 0 && bgA <= effectivePageArea(width, height) * 0.14;

  // Extract glyph blobs strictly inside [x0..x1, y0..y1] matching the region polarity.
  const visited = new Uint8Array(rw * rh);
  const qx = new Int32Array(rw * rh);
  const qy = new Int32Array(rw * rh);
  const blobs = [];
  const maxBlobW = Math.max(48, Math.round(rw * 0.88));
  const maxBlobH = Math.max(48, Math.round(rh * 0.88));

  const isInk = (lum) => (isLightOnDark ? lum >= 175 : lum < 178);

  for (let ly = 0; ly < rh; ly++) {
    const gy = y0 + ly;
    const row = gy * width;
    for (let lx = 0; lx < rw; lx++) {
      const li = ly * rw + lx;
      if (visited[li]) continue;
      if (!isInk(lums[row + x0 + lx])) continue;
      let hd = 0;
      let tl = 0;
      visited[li] = 1;
      qx[tl] = lx;
      qy[tl++] = ly;
      let bMinX = x0 + lx;
      let bMaxX = x0 + lx;
      let bMinY = gy;
      let bMaxY = gy;
      let fgSum = 0;
      let continuesOutside = false;
      while (hd < tl) {
        const cx = qx[hd];
        const cy = qy[hd++];
        const gx = x0 + cx;
        const gyy = y0 + cy;
        fgSum += lums[gyy * width + gx];
        if (gx < bMinX) bMinX = gx;
        if (gx > bMaxX) bMaxX = gx;
        if (gyy < bMinY) bMinY = gyy;
        if (gyy > bMaxY) bMaxY = gyy;
        if (
          !continuesOutside &&
          (cx === 0 || cx === rw - 1 || cy === 0 || cy === rh - 1)
        ) {
          if (cx === 0 && gx > 0 && isInk(lums[gyy * width + (gx - 1)])) continuesOutside = true;
          else if (cx === rw - 1 && gx + 1 < width && isInk(lums[gyy * width + (gx + 1)])) continuesOutside = true;
          else if (cy === 0 && gyy > 0 && isInk(lums[(gyy - 1) * width + gx])) continuesOutside = true;
          else if (cy === rh - 1 && gyy + 1 < height && isInk(lums[(gyy + 1) * width + gx])) continuesOutside = true;
        }
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= rh) continue;
          const nrow = (y0 + ny) * width;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= rw) continue;
            const ni = ny * rw + nx;
            if (visited[ni]) continue;
            if (!isInk(lums[nrow + x0 + nx])) continue;
            visited[ni] = 1;
            qx[tl] = nx;
            qy[tl++] = ny;
          }
        }
      }
      const bw = bMaxX - bMinX + 1;
      const bh = bMaxY - bMinY + 1;
      if (tl < 4 || (bw <= 2 && bh <= 2)) continue;
      // Skip giant border/frame strokes or curved dark bubble outlines crossing the ROI perimeter,
      // but never drop normal edge letters or glowing white strokes.
      if (!isLightOnDark && bw > maxBlobW && bh > maxBlobH) continue;
      if (!isLightOnDark && continuesOutside && (bw > rw * 0.55 || bh > rh * 0.55 || tl > 450)) continue;
      const pxArr = new Int32Array(tl);
      for (let k = 0; k < tl; k++) {
        pxArr[k] = (y0 + qy[k]) * width + (x0 + qx[k]);
      }
      blobs.push({
        x: bMinX,
        y: bMinY,
        w: bw,
        h: bh,
        bgId: domBg,
        bgMargin: !isCompactBg,
        avgBg: isLightOnDark ? 20 : 250,
        avgFg: fgSum / Math.max(1, tl),
        pixels: pxArr,
      });
    }
  }

  const hs = blobs.filter((b) => b.h >= 5).map((b) => b.h).sort((a, b) => a - b);
  const medH = hs.length ? hs[hs.length >> 1] : Math.max(10, Math.min(28, Math.round(rh * 0.25)));
  const capH = hs.length ? hs[Math.min(hs.length - 1, Math.floor(hs.length * 0.85))] : medH;

  return {
    mode,
    isMargin: region.kind !== "bubble" || !isCompactBg,
    bgId: domBg,
    x: tb.x,
    y: tb.y,
    w: tb.w,
    h: tb.h,
    medH,
    capH,
    blobs,
    fromAiBubble: true,
    aiKind: region.kind,
    aiBubbleBox: region.bubbleBox,
    aiScore: region.score,
  };
}

function assignPaddleLinesToAiRegions(paddleLines, aiRegions) {
  const assigned = aiRegions.map(() => []);
  if (!paddleLines?.length || !aiRegions?.length) return assigned;

  const boxInter = (a, b) => {
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return ix * iy;
  };

  for (const line of paddleLines) {
    const cx = line.x + line.w * 0.5;
    const cy = line.y + line.h * 0.5;
    const lineArea = Math.max(1, line.w * line.h);
    let bestIdx = -1;
    let bestCov = 0;
    let bestArea = Infinity;
    let bestDistSq = Infinity;

    for (let i = 0; i < aiRegions.length; i++) {
      const bb = aiRegions[i].bubbleBox;
      const pad = 4;
      const rx0 = bb.x - pad;
      const ry0 = bb.y - pad;
      const rx1 = bb.x + bb.w + pad;
      const ry1 = bb.y + bb.h + pad;
      const ix = Math.max(0, Math.min(rx1, line.x + line.w) - Math.max(rx0, line.x));
      const iy = Math.max(0, Math.min(ry1, line.y + line.h) - Math.max(ry0, line.y));
      const cov = (ix * iy) / lineArea;
      const centerIn = cx >= rx0 && cx <= rx1 && cy >= ry0 && cy <= ry1;
      if (!centerIn && cov < 0.45) continue;

      const area = Math.max(1, bb.w * bb.h);
      const dx = (cx - (bb.x + bb.w * 0.5)) / Math.max(1, bb.w);
      const dy = (cy - (bb.y + bb.h * 0.5)) / Math.max(1, bb.h);
      const distSq = dx * dx + dy * dy;

      if (bestIdx < 0 || cov > bestCov + 0.02) {
        bestCov = cov;
        bestArea = area;
        bestDistSq = distSq;
        bestIdx = i;
      } else if (Math.abs(cov - bestCov) <= 0.02) {
        // When two bubbles both contain the line: if one is truly nested inside the other,
        // prefer the smaller inner bubble; if they are staggered/overlapping siblings, prefer
        // the bubble whose center is closer to the line so neither steals sibling lines.
        const bestBb = aiRegions[bestIdx].bubbleBox;
        const minA = Math.max(1, Math.min(area, bestArea));
        const nested = boxInter(bb, bestBb) / minA >= 0.82;
        const wins = nested ? area < bestArea : distSq < bestDistSq;
        if (wins) {
          bestCov = cov;
          bestArea = area;
          bestDistSq = distSq;
          bestIdx = i;
        }
      }
    }
    if (bestIdx >= 0) assigned[bestIdx].push(line);
  }
  return assigned;
}

const MAX_PENDING_INPAINT_JOBS = 6;
const pendingInpaintJobs = new Map();
let inpaintJobSeq = 0;

function enqueuePendingAiInpaint(job, lamaDeep, googleConcurrent) {
  while (pendingInpaintJobs.size >= MAX_PENDING_INPAINT_JOBS) {
    const oldestKey = pendingInpaintJobs.keys().next().value;
    if (!oldestKey) break;
    pendingInpaintJobs.delete(oldestKey);
  }
  const id = `lama-${++inpaintJobSeq}`;
  // Kick off LaMa-Manga WebGPU immediately so it runs in parallel with network translation.
  const start = performance.now();
  const googleWindow = googleConcurrent ? createGoogleLamaWindow() : null;
  const promise = runPendingAiInpaintJob(job, { deep: lamaDeep, googleWindow }).catch(() => {
    if (lamaDeep?.liveGoogle) lamaDeep.liveGoogle.error = 1;
    if (googleWindow) googleWindow.failed = true;
    return null;
  }).then(inpaintDataUrl => {
    googleWindow?.settled();
    return { inpaintDataUrl, lamaDeep, lamaMs: performance.now() - start };
  });
  pendingInpaintJobs.set(id, { promise, googleWindow });
  return id;
}

export async function ocrImage({
  googleConcurrent = false,
  liveGoogleRegionReadback = false,
  deep,
  headlessProfile,
  dataUrl,
  preloadedImg = null,
  sourceLang,
  bubblesOnly = false,
  aiInpainting = true,
  progressiveAiInpaint = false,
  returnInpaintCanvas = false,
  engineMode = "local",
}) {
  const timings = {};
  const langs = OCR_LANG_BY_SOURCE[sourceLang] || "eng";
  const useAiBubbleEngine = engineMode !== "heuristic";
  let worker = null;
  let activePsm = null;
  const ensureTesseractWorker = async (psm = "6") => {
    if (!worker) worker = await getWorker(langs);
    if (activePsm !== psm) {
      await worker.setParameters({ tessedit_pageseg_mode: psm, preserve_interword_spaces: "1" });
      activePsm = psm;
    }
    return worker;
  };

  const decodeStart = deep && performance.now();
  const img = preloadedImg || (await loadDataUrl(dataUrl));
  if (!preloadedImg) elapsedMetric(deep, "decode", decodeStart);
  const canvasStart = deep && performance.now();
  const { canvas, ctx, width, height, scale } = drawScaledCanvas(img);
  if (!width || !height) return { bubbles: [], rawText: "", inpaintDataUrl: null, sourceWidth: 0, sourceHeight: 0 };

  const inputReadStart = deep?.google && performance.now();
  const { data } = ctx.getImageData(0, 0, width, height);
  elapsedMetric(deep?.google, "inputRead", inputReadStart);
  const total = width * height;
  const lums = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    lums[i] = (data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >> 8;
  }

  elapsedMetric(deep, "canvas", canvasStart);
  let paddleLines = null;
  try {
    paddleLines = await timed(timings, "lines", () => detectPageLines(canvas, width, height, { sourceLang, deep }));
  } catch {
    paddleLines = null;
  }

  addMetric(deep, "lineCount", paddleLines?.length || 0);
  const rec = deep?.liveRec;
  let aiRegions = null;
  if (useAiBubbleEngine) {
    try {
      // Keep high-confidence text_free detections even when bubblesOnly is enabled;
      // dark-panel monologues and punctuated floating dialogue are verified after OCR,
      // while wall posters, stickers, and ambient signs remain skipped.
      aiRegions = await timed(timings, "bubbles", () => detectComicBubbles(canvas, width, height, { bubblesOnly: false, deep }));
      addMetric(rec, "regions", aiRegions?.length || 0);
      if (bubblesOnly && aiRegions?.length) {
        aiRegions = aiRegions.filter((r) => r.kind === "bubble" || r.score >= 0.65);
      }
    } catch (err) {
      console.warn("[manga-translator] ONNX bubble detector failed, falling back to heuristic:", err);
      aiRegions = null;
    }
  }

  // Fast exit on silent/textless artwork pages before running any full-page background labeling.
  if (aiRegions && !aiRegions.length && (!paddleLines || !paddleLines.length)) {
    return { timings, bubbles: [], rawText: "", inpaintDataUrl: null, sourceWidth: width, sourceHeight: height };
  }

  const groupingStart = deep && performance.now();
  let darkPass = null;
  let lightPass = null;
  const getLightPass = () => {
    if (!lightPass) {
      lightPass = labelBackgroundRegions(data, lums, width, height, "light-on-dark");
    }
    return lightPass;
  };

  let allClusters = [];
  if (aiRegions) {
    // Lightweight 1-pass dark-on-light background labeling only (skips full-page glyph clustering);
    // light-on-dark background labeling runs lazily only when an inverted bubble is actually present.
    darkPass = labelBackgroundRegions(data, lums, width, height, "dark-on-light");
    const assignedLines = assignPaddleLinesToAiRegions(paddleLines, aiRegions);
    let localDetCount = 0;
    const isWideSpread = width > height * 1.25;
    const maxLocalDet = shouldTileVertically(width, height) || isWideSpread ? 8 : 4;
    let localDetCanvas = null;
    for (let i = 0; i < aiRegions.length; i++) {
      const region = aiRegions[i];
      let regionLines = assignedLines[i];
      const bb = region.bubbleBox;

      // If page-scale DBNet missed part or all of a high-confidence AI text region
      // (e.g. hollow/outlined comic lettering over heavy hatching), run a fast cropped
      // DBNet pass strictly on that region to recover missing lines.
      if (
        localDetCount < maxLocalDet &&
        region.hasTextDet &&
        (region.score || 0) >= 0.55 &&
        region.textBox.w >= 28 &&
        region.textBox.h >= 28
      ) {
        const tb = region.textBox;
        let needsLocalDet = regionLines.length === 0;
        if (!needsLocalDet) {
          let minLy = Infinity;
          let maxLy = -Infinity;
          for (const l of regionLines) {
            if (l.y < minLy) minLy = l.y;
            if (l.y + l.h > maxLy) maxLy = l.y + l.h;
          }
          const topGap = Math.max(0, minLy - tb.y);
          const botGap = Math.max(0, tb.y + tb.h - maxLy);
          const gapThresh = Math.max(26, Math.round(tb.h * 0.25));
          const hasFusedLine = regionLines.some(
            (l) => l.w >= 32 && l.h >= 28 && l.h >= l.w * 0.45 && l.h <= l.w * 1.45,
          );
          if (topGap >= gapThresh || botGap >= gapThresh || hasFusedLine) needsLocalDet = true;
        }
        if (needsLocalDet) {
          localDetCount += 1;
          try {
            const cropStart = deep?.google && performance.now();
            const padC = 8;
            const sx = Math.max(0, tb.x - padC);
            const sy = Math.max(0, tb.y - padC);
            const sw = Math.min(width - sx, tb.w + padC * 2);
            const sh = Math.min(height - sy, tb.h + padC * 2);
            const up = Math.min(3, Math.max(1, Math.floor(420 / Math.max(1, sw, sh))));
            if (!localDetCanvas) localDetCanvas = document.createElement("canvas");
            localDetCanvas.width = sw * up;
            localDetCanvas.height = sh * up;
            // Hint only the page-local crop canvas. Live Google reads these
            // pixels during LaMa too, independently of the batch scheduler.
            const lctx = googleConcurrent || liveGoogleRegionReadback
              ? localDetCanvas.getContext("2d", { willReadFrequently: true })
              : localDetCanvas.getContext("2d");
            lctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, localDetCanvas.width, localDetCanvas.height);
            elapsedMetric(deep?.google, "crop", cropStart);
            const localLinesStart = deep && performance.now();
            const localLines = await detectPageLines(localDetCanvas, localDetCanvas.width, localDetCanvas.height,
              { sourceLang, deep, type: "region" });
            elapsedMetric(deep, "localLines", localLinesStart);
            if (localLines?.length) {
              const mappedLocal = [];
              for (const ll of localLines) {
                const rawX = sx + Math.floor(ll.x / up);
                const rawY = sy + Math.floor(ll.y / up);
                const rawW = Math.max(4, Math.ceil(ll.w / up));
                const rawH = Math.max(4, Math.ceil(ll.h / up));
                const mappedX = Math.max(Math.max(0, tb.x - 2), rawX - 3);
                const mappedX2 = Math.min(Math.min(width, tb.x + tb.w + 2), rawX + rawW + 3);
                const localPadY = up >= 2 ? 2 : 0;
                const mappedY = Math.max(0, rawY - localPadY);
                const mappedY2 = Math.min(height, rawY + rawH + localPadY);
                const mapped = {
                  x: mappedX,
                  y: mappedY,
                  w: Math.max(4, mappedX2 - mappedX),
                  h: Math.max(4, mappedY2 - mappedY),
                  score: ll.score,
                };
                const mcx = mapped.x + mapped.w * 0.5;
                const mcy = mapped.y + mapped.h * 0.5;
                if (mcx < tb.x - 4 || mcx > tb.x + tb.w + 4 || mcy < tb.y - 4 || mcy > tb.y + tb.h + 4) continue;
                mappedLocal.push(mapped);
              }

              const mergedLines = [];
              const consumedLocal = new Set();
              for (const ex of regionLines) {
                const insideLocal = mappedLocal.filter((m) => {
                  const ix = Math.max(0, Math.min(ex.x + ex.w, m.x + m.w) - Math.max(ex.x, m.x));
                  const iy = Math.max(0, Math.min(ex.y + ex.h, m.y + m.h) - Math.max(ex.y, m.y));
                  return (ix * iy) / Math.max(1, m.w * m.h) >= 0.5;
                });
                let replaced = false;
                if (insideLocal.length >= 2) {
                  const hs = insideLocal.map((m) => m.h).sort((a, b) => a - b);
                  const ws = insideLocal.map((m) => m.w).sort((a, b) => a - b);
                  const medLocalH = hs[hs.length >> 1];
                  const medLocalW = ws[ws.length >> 1];
                  if (medLocalH <= ex.h * 0.65 || medLocalW <= ex.w * 0.65) {
                    replaced = true;
                    for (const m of insideLocal) {
                      if (!consumedLocal.has(m)) {
                        consumedLocal.add(m);
                        mergedLines.push(m);
                      }
                    }
                  }
                }
                if (!replaced) mergedLines.push(ex);
              }

              for (const mapped of mappedLocal) {
                if (consumedLocal.has(mapped)) continue;
                const dup = mergedLines.some((ex) => {
                  const iy = Math.max(0, Math.min(ex.y + ex.h, mapped.y + mapped.h) - Math.max(ex.y, mapped.y));
                  const ix = Math.max(0, Math.min(ex.x + ex.w, mapped.x + mapped.w) - Math.max(ex.x, mapped.x));
                  const minH = Math.max(1, Math.min(ex.h, mapped.h));
                  const minW = Math.max(1, Math.min(ex.w, mapped.w));
                  return iy / minH >= 0.45 && ix / minW >= 0.35;
                });
                if (!dup) mergedLines.push(mapped);
              }
              regionLines = mergedLines;
            }
          } catch {}
        }
      }

      // Build effectiveTextBox from assigned PaddleOCR DBNet lines; only union with RT-DETR's
      // textBox when it stays cleanly inside this bubbleBox and does not bleed into a sibling bubble.
      let effectiveTextBox = region.textBox;
      if (regionLines.length) {
        const safeInset = region.kind === "bubble" ? 2 : 0;
        const bx0 = Math.max(0, bb.x + safeInset);
        const by0 = Math.max(0, bb.y + safeInset);
        const bx1 = Math.min(width, bb.x + bb.w - safeInset);
        const by1 = Math.min(height, bb.y + bb.h - safeInset);
        let seedWithTextBox = false;
        if (region.hasTextDet) {
          const tb = region.textBox;
          const tbArea = Math.max(1, tb.w * tb.h);
          const inIx = Math.max(0, Math.min(bb.x + bb.w, tb.x + tb.w) - Math.max(bb.x, tb.x));
          const inIy = Math.max(0, Math.min(bb.y + bb.h, tb.y + tb.h) - Math.max(bb.y, tb.y));
          const selfCov = (inIx * inIy) / tbArea;
          const bleedsIntoSibling = aiRegions.some((other, oi) => {
            if (oi === i) return false;
            const ob = other.bubbleBox;
            const sx = Math.max(0, Math.min(ob.x + ob.w, tb.x + tb.w) - Math.max(ob.x, tb.x));
            const sy = Math.max(0, Math.min(ob.y + ob.h, tb.y + tb.h) - Math.max(ob.y, tb.y));
            return (sx * sy) / tbArea >= 0.25;
          });
          seedWithTextBox = selfCov >= 0.82 && !bleedsIntoSibling;
        }
        let ux0 = seedWithTextBox ? region.textBox.x : Infinity;
        let uy0 = seedWithTextBox ? region.textBox.y : Infinity;
        let ux1 = seedWithTextBox ? region.textBox.x + region.textBox.w : -Infinity;
        let uy1 = seedWithTextBox ? region.textBox.y + region.textBox.h : -Infinity;
        for (const l of regionLines) {
          if (l.x < ux0) ux0 = l.x;
          if (l.y < uy0) uy0 = l.y;
          if (l.x + l.w > ux1) ux1 = l.x + l.w;
          if (l.y + l.h > uy1) uy1 = l.y + l.h;
        }
        const cx0 = Math.max(bx0, Math.floor(ux0));
        const cy0 = Math.max(by0, Math.floor(uy0));
        const cx1 = Math.min(bx1, Math.ceil(ux1));
        const cy1 = Math.min(by1, Math.ceil(uy1));
        if (cx1 > cx0 + 4 && cy1 > cy0 + 4) {
          effectiveTextBox = { x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 };
        }
      }

      const expandedRegion = { ...region, textBox: effectiveTextBox };
      const cluster = buildClusterFromAiRegion(expandedRegion, lums, darkPass, getLightPass, width, height, regionLines);
      // If DBNet missed lines inside an AI-detected bubble, synthesize a fallback crop box from textBox.
      if (!regionLines.length && region.kind === "bubble" && effectiveTextBox.w >= 12 && effectiveTextBox.h >= 12) {
        cluster.aiPaddleLines = [{ x: effectiveTextBox.x, y: effectiveTextBox.y, w: effectiveTextBox.w, h: effectiveTextBox.h }];
      } else {
        cluster.aiPaddleLines = regionLines;
      }
      allClusters.push(cluster);
    }
  } else {
    darkPass = detectByPolarity(data, lums, width, height, "dark-on-light");
    lightPass = detectByPolarity(data, lums, width, height, "light-on-dark");
    darkPass.clusters = mergeAdjacentHaloClusters(
      darkPass.clusters,
      lums,
      darkPass.bgId,
      darkPass.bgArea,
      width,
      height,
    );
    allClusters = [...darkPass.clusters, ...lightPass.clusters];

    // Process compact enclosed speech bubbles first (smallest area first) so tight bubbles
    // always claim their DBNet text lines before surrounding giant artwork/speedline clusters.
    const clusterPriority = (c) => {
      if (c.mode !== "dark-on-light") return 2;
      const bgA = darkPass.bgArea?.[c.bgId] || 0;
      return !c.isMargin && bgA > 0 && bgA <= effectivePageArea(width, height) * 0.14 ? 0 : 1;
    };
    allClusters.sort((a, b) => {
      const pa = clusterPriority(a);
      const pb = clusterPriority(b);
      if (pa !== pb) return pa - pb;
      return a.w * a.h - b.w * b.h;
    });
  }

  const bubbles = [];
  const accepted = [];
  const rawParts = [];

  const claimedLines = new Set();
  const pageState = { lockedRecKind: null, latinHits: 0 };

  // Clusters are processed sequentially. Charge only calls made since this
  // cluster started, including rescues, to its first rejection reason.
  let callsBefore, runBefore, altBefore, altMsBefore;
  function rejected(reason) {
    if (!rec) return;
    addMetric(rec, reason);
    addMetric(rec, "rejectedCalls", (deep.recRuns || 0) - callsBefore);
    addMetric(rec, "rejectedMs", (deep.recRun || 0) - runBefore);
    addMetric(rec, "altRejected", (rec.alternate || 0) - altBefore);
    addMetric(rec, "altRejectedMs", (rec.alternateMs || 0) - altMsBefore);
  }

  const processCluster = async (cluster) => {
    if (rec) {
      callsBefore = deep.recRuns || 0;
      runBefore = deep.recRun || 0;
      altBefore = rec.alternate || 0;
      altMsBefore = rec.alternateMs || 0;
    }
    addMetric(deep, "clusterCount");
    // Skip light-on-dark clusters that heavily overlap an already-accepted dark-on-light bubble
    // (e.g. white halo outlines around black text on dark night skies).
    if (cluster.mode === "light-on-dark" && bubbles.length) {
      const cArea = Math.max(1, cluster.w * cluster.h);
      const cx2 = cluster.x + cluster.w;
      const cy2 = cluster.y + cluster.h;
      const overlapsDark = bubbles.some((b) => {
        const ix = Math.max(0, Math.min(cx2, b.x + b.width) - Math.max(cluster.x, b.x));
        const iy = Math.max(0, Math.min(cy2, b.y + b.height) - Math.max(cluster.y, b.y));
        return (ix * iy) / cArea >= 0.35;
      });
      if (overlapsDark) return rejected("overlap");
    }

    let crop = { pad: 0, scale: 1 };
    let rawWords = [];
    let matchedPaddleLines = [];
    let paddleLineBoxes = null;

    let skipCluster = false;
    let allowTesseractFallback = !paddleLines;
    const activePaddleLines = cluster.fromAiBubble ? cluster.aiPaddleLines : paddleLines;
    if (activePaddleLines?.length) {
      try {
        let pRes = await recognizeClusterWithPaddle(canvas, activePaddleLines, cluster, {
          deep,
          sourceLang,
          claimedLines,
          pageState,
        });
        // Rescue white/glowing free-text captions on colored artwork (e.g. Japanese vertical titles)
        // when dark-on-light polarity returned empty, non-CJK on a CJK source, or low confidence.
        const isCjkSource = sourceLang === "ja" || sourceLang === "ko" || sourceLang === "zh-CN" || sourceLang === "zh-TW";
        const curHasCjk = Boolean(pRes?.words?.some((w) => CJK.test(w.text || "")));
        const curBestConf = pRes?.words?.length
          ? Math.max(...pRes.words.map((w) => Number(w.confidence) || 0))
          : 0;
        const needsInvertRescue =
          cluster.mode === "dark-on-light" &&
          !pRes?.skippedClaimed &&
          cluster.fromAiBubble &&
          cluster.aiKind === "text_free" &&
          (!pRes?.words?.length || curBestConf < 68 || (isCjkSource && !curHasCjk));
        if (needsInvertRescue) {
          addMetric(rec, "rescue");
          const priorRuns = rec && (deep.recRuns || 0);
          const altCluster = { ...cluster, mode: "light-on-dark" };
          const altRes = await recognizeClusterWithPaddle(canvas, activePaddleLines, altCluster, {
            deep,
            sourceLang,
            claimedLines,
            pageState,
          }).catch(() => null);
          if (rec) addMetric(rec, "rescueCalls", (deep.recRuns || 0) - priorRuns);
          const altHasCjk = Boolean(altRes?.words?.some((w) => CJK.test(w.text || "")));
          const altBestConf = altRes?.words?.length
            ? Math.max(...altRes.words.map((w) => Number(w.confidence) || 0))
            : 0;
          const altWins =
            altRes?.words?.length &&
            ((isCjkSource && altHasCjk && !curHasCjk && altBestConf >= 60) || altBestConf >= curBestConf + 10);
          if (altWins) {
            addMetric(rec, "rescueUsed");
            cluster.mode = "light-on-dark";
            pRes = altRes;
          }
        }
        if (pRes?.skippedClaimed) skipCluster = true;
        else if (pRes?.words?.length) {
          rawWords = pRes.words;
          matchedPaddleLines = pRes.matchedLines || [];
          paddleLineBoxes = pRes.lineBoxes || null;
        } else if (pRes?.allowTesseractFallback) allowTesseractFallback = true;
      } catch {
        allowTesseractFallback = true;
      }
    }
    if (skipCluster) return rejected("claimed");

    if (!rawWords.length && allowTesseractFallback && !cluster.fromPaddleFallback) {
      const tessStart = deep && performance.now();
      addMetric(deep, "tessClusters");
      const tess = await ensureTesseractWorker("6");
      crop = cropCluster(data, lums, width, height, cluster);
      addMetric(deep, "tessCalls");
      let result = await tess.recognize(crop.dataUrl, {}, { tsv: true });
      rawWords = boxesFromTsv(result?.data?.tsv || "", 0);
      // For very short single-line enclosed bubbles (e.g. "I...", "Oh!"), retry with PSM 7 if PSM 6 failed.
      const isShortSingleLine =
        !cluster.isMargin &&
        cluster.mode === "dark-on-light" &&
        cluster.h <= cluster.medH * 1.65 &&
        cluster.w <= cluster.medH * 3.2;
      if (isShortSingleLine && (!rawWords.length || rawWords.every((w) => w.confidence < 45))) {
        await ensureTesseractWorker("7");
        addMetric(deep, "tessCalls");
        const retry = await tess.recognize(crop.dataUrl, {}, { tsv: true });
        await ensureTesseractWorker("6");
        const retryWords = boxesFromTsv(retry?.data?.tsv || "", 0);
        if (retryWords.length && retryWords.some((w) => w.confidence >= 45)) {
          result = retry;
          rawWords = retryWords;
        }
      }
      // For slanted italic comic lettering with low confidence or stray digits/symbols, retry with
      // gentle inverse-shear de-slant and keep it only if it preserves word count and improves quality.
      const preSlant = cluster.mode === "dark-on-light" ? estimateSlant(cluster, width) : { medSlant: 0, rightLean: 0 };
      const preClean = rawWords.length ? sanitizeClusterWords(rawWords, cluster.isMargin) : null;
      const preText = preClean?.cleanWords?.length ? cleanBubbleText(preClean.cleanWords) : "";
      if (
        preSlant.medSlant >= 0.13 &&
        preSlant.rightLean >= 0.55 &&
        (!preClean?.cleanWords?.length || preClean.effectiveConfidence < 72 || /[$0-9]/.test(preText))
      ) {
        const deslantCrop = cropCluster(data, lums, width, height, cluster, { deslant: preSlant.medSlant });
        addMetric(deep, "tessCalls");
        const dRes = await tess.recognize(deslantCrop.dataUrl, {}, { tsv: true });
        const dRaw = boxesFromTsv(dRes?.data?.tsv || "", 0);
        const dClean = dRaw.length ? sanitizeClusterWords(dRaw, cluster.isMargin) : null;
        const dText = dClean?.cleanWords?.length ? cleanBubbleText(dClean.cleanWords) : "";
        const fewerGlitches = (dText.match(/[$0-9]/g) || []).length < (preText.match(/[$0-9]/g) || []).length;
        if (
          dClean?.cleanWords?.length &&
          dClean.cleanWords.length >= (preClean?.cleanWords?.length || 0) &&
          (fewerGlitches || dClean.effectiveConfidence > (preClean?.effectiveConfidence || 0) + 4)
        ) {
          crop = deslantCrop;
          result = dRes;
          rawWords = dRaw;
        }
      }
      elapsedMetric(deep, "tessTime", tessStart);
    }
    if (!rawWords.length) return rejected("empty");
    const { cleanWords: words, effectiveConfidence: confidence, rawNoiseRatio } = sanitizeClusterWords(
      rawWords,
      cluster.isMargin,
    );
    if (!words.length) return rejected("filtered");
    // Reject trailing isolated single-digit noise sucked in from thought-bubble dots (e.g. "chocolates 4").
    const text = cleanBubbleText(words).replace(/\s+[0-9]$/, "").trim();

    let style = "normal";
    let fillRgb = null;
    let color = null;
    if (cluster.mode === "light-on-dark") {
      const cls = classifyLightOnDark(data, lums, width, height, cluster);
      style = cls.style;
      fillRgb = cls.fillRgb;
      color = "#ffffff";
    }

    const isAiSpeechBubble = cluster.fromAiBubble && cluster.aiKind === "bubble";
    const bgAreaVal = cluster.mode === "dark-on-light" ? darkPass.bgArea?.[cluster.bgId] || 0 : 0;
    const clusterArea = Math.max(1, cluster.w * cluster.h);
    const refPageArea = effectivePageArea(width, height);
    const isOpenPanel = isAiSpeechBubble
      ? false
      : cluster.isMargin ||
        (cluster.mode === "dark-on-light" &&
          (bgAreaVal > clusterArea * 8 ||
            (bgAreaVal > refPageArea * 0.11 && bgAreaVal > clusterArea * 2.0)));
    if (cluster.fromPaddleFallback) {
      const enclosedFallback = !cluster.isMargin && !isOpenPanel;
      const minConf = enclosedFallback ? 68 : 84;
      const maxNoise = enclosedFallback ? 0.22 : 0.12;
      if (confidence < minConf || rawNoiseRatio >= maxNoise) return rejected("noise");
    }
    if (isLikelySfx(text, isOpenPanel)) return rejected("sfx");
    // Reject katakana/artwork noise misread as short words + digits in open panels (e.g. "wer 7. wer 7").
    if (isOpenPanel && /\b[A-Za-z]{1,4}\s+\d\b/.test(text) && confidence < 86) return rejected("noise");
    if (!isPlausibleText(text, confidence, isOpenPanel, style, rawNoiseRatio)) return rejected("noise");

    const tight = tightenClusterToWords(cluster, words, crop.pad, crop.scale);
    if (tight.mode === "dark-on-light") {
      if (isAiSpeechBubble && cluster.aiScore >= 0.65) {
        const aiBg = inspectNormalBackground(data, lums, width, height, tight);
        const aiSurround = analyzeOuterSurround(data, lums, width, height, tight);
        if (!aiBg.isBusyOrColored && aiBg.medianLum >= 225 && aiSurround.darkRatio < 0.35) {
          style = "normal";
        } else {
          style = classifyDarkOnLight(lums, darkPass.bgId, darkPass.bgArea, width, height, tight);
          if (style === "normal" && aiBg.isBusyOrColored) style = "halo";
        }
      } else {
        style = classifyDarkOnLight(lums, darkPass.bgId, darkPass.bgArea, width, height, tight);
      }
    }

    // Always apply smart poster/sign filter first (skips wall posters, clipped signs, stickers),
    // trusting high-confidence AI speech bubble detections.
    if (!isAiSpeechBubble && isLikelyPosterOrSign(cluster, tight, text, confidence, style, isOpenPanel, rawNoiseRatio)) {
      return rejected("sign");
    }

    const haloSurround = style === "halo" ? analyzeOuterSurround(data, lums, width, height, tight) : null;
    const haloDarkSurround = Boolean(haloSurround && haloSurround.darkRatio >= 0.52);
    const haloUniformDark = Boolean(haloDarkSurround && haloSurround.isUniformDark);

    // Option 1: "Speech Bubbles Only" mode keeps enclosed speech bubbles plus unmistakably
    // real manga monologues/dialogue (solid dark-panel narration or high-confidence punctuated
    // multi-word dialogue), while skipping wall posters, signs, stickers, and ambient labels.
    if (bubblesOnly && !isAiSpeechBubble) {
      const isCompactBubbleBg =
        cluster.mode !== "dark-on-light" || !isOpenPanel || bgAreaVal <= refPageArea * 0.05;
      const isEnclosedBubble =
        !cluster.isMargin && isCompactBubbleBg && (style === "normal" || style === "inverted");
      const wordCount = text.trim().split(/\s+/).filter(Boolean).length;
      const alphaLen = text.replace(/[^A-Za-z\u00c0-\u024f]/g, "").length;
      const isCjkText = CJK.test(text);
      const isHighConfFree =
        cluster.fromAiBubble && cluster.aiKind === "text_free" && (cluster.aiScore || 0) >= 0.68;
      const isDarkPanelMonologue =
        isHighConfFree &&
        confidence >= 76 &&
        (style === "inverted" || haloDarkSurround) &&
        (isCjkText ? text.replace(/\s+/g, "").length >= 3 : wordCount >= 2 && alphaLen >= 6);
      const isFloatingDialogue =
        isHighConfFree &&
        confidence >= 78 &&
        (isCjkText
          ? text.replace(/\s+/g, "").length >= 4
          : wordCount >= 3 && alphaLen >= 10 && /[!?…,.'’]/.test(text));
      if (!isEnclosedBubble && !isDarkPanelMonologue && !isFloatingDialogue) return rejected("panel");
    }

    // For clean enclosed bubbles, erase all original cluster blobs (including tiny ellipses "..." or
    // thin italic "I" that Tesseract may not emit a TSV box for) while keeping artwork/icons untouched.
    // Never expand open-panel non-bubble narrations across the panel background (prevents drifting onto artwork).
    const isTrulyEnclosed = isAiSpeechBubble || (!cluster.isMargin && !isOpenPanel);
    const inpaintStyle = style;
    let renderStyle = style;
    if (haloUniformDark) {
      renderStyle = "inverted";
      color = "#ffffff";
    }
    const eraseCluster =
      isTrulyEnclosed && inpaintStyle === "normal" && rawNoiseRatio < 0.36
        ? { ...tight, blobs: cluster.blobs }
        : tight;
    const bgMap = tight.mode === "dark-on-light" ? darkPass.bgId : getLightPass().bgId;
    let box;
    let boxShape = "rect";
    if (isAiSpeechBubble && cluster.aiBubbleBox) {
      const ab = cluster.aiBubbleBox;
      const isDarkOvalBubble =
        tight.mode === "light-on-dark" && ab.w > tight.w * 1.24 && ab.h > tight.h * 1.38;
      const insetX = isDarkOvalBubble
        ? Math.max(12, Math.round(ab.w * 0.14))
        : Math.min(18, Math.max(4, Math.round(ab.w * 0.1)));
      const insetY = isDarkOvalBubble
        ? Math.max(12, Math.round(ab.h * 0.14))
        : Math.min(18, Math.max(4, Math.round(ab.h * 0.1)));
      const sx1 = Math.max(0, Math.min(tight.x, ab.x + insetX));
      const sy1 = Math.max(0, Math.min(tight.y, ab.y + insetY));
      const sx2 = Math.min(width, Math.max(tight.x + tight.w, ab.x + ab.w - insetX));
      const sy2 = Math.min(height, Math.max(tight.y + tight.h, ab.y + ab.h - insetY));
      const aiSafe = {
        x: sx1,
        y: sy1,
        width: Math.max(tight.w, sx2 - sx1),
        height: Math.max(tight.h, sy2 - sy1),
      };
      if (isDarkOvalBubble) boxShape = "oval";
      if (tight.mode === "dark-on-light") {
        // Expand outward from the tight glyph box strictly through clean white interior pixels
        // inside the AI bubble box so spiky/jagged bubbles never bleed onto borders, faces, or SFX.
        const inscribed = expandInscribedWhiteBox(
          lums,
          inpaintStyle === "normal" ? bgMap : null,
          width,
          height,
          tight,
          ab,
        );
        if (inpaintStyle === "normal" && tight.bgId > 0 && !tight.isMargin) {
          const expanded = expandInsideBg(bgMap, width, height, tight);
          const cx1 = Math.max(ab.x + 2, expanded.x);
          const cy1 = Math.max(ab.y + 2, expanded.y);
          const cx2 = Math.min(ab.x + ab.w - 2, expanded.x + expanded.width);
          const cy2 = Math.min(ab.y + ab.h - 2, expanded.y + expanded.height);
          const bgAreaCand = Math.max(0, cx2 - cx1) * Math.max(0, cy2 - cy1);
          const insArea = inscribed.width * inscribed.height;
          box =
            cx2 - cx1 >= Math.max(16, tight.w * 0.9) &&
            cy2 - cy1 >= Math.max(14, tight.h * 0.9) &&
            bgAreaCand >= insArea * 0.9
              ? { x: cx1, y: cy1, width: cx2 - cx1, height: cy2 - cy1 }
              : inscribed;
        } else {
          box = inpaintStyle === "halo" ? aiSafe : inscribed;
        }
      } else {
        box = aiSafe;
      }
    } else if (tight.mode === "dark-on-light" && inpaintStyle === "normal" && isTrulyEnclosed) {
      const expanded = expandInsideBg(bgMap, width, height, tight);
      const tightArea = Math.max(1, tight.w * tight.h);
      const exploded =
        (tight.w >= 130 && expanded.width > tight.w * 2.15) ||
        (tightArea >= 12000 && expanded.width * expanded.height > tightArea * 3.4);
      box = exploded
        ? {
            x: Math.max(0, tight.x - 4),
            y: Math.max(0, tight.y - 3),
            width: Math.min(width - Math.max(0, tight.x - 4), tight.w + 8),
            height: Math.min(height - Math.max(0, tight.y - 3), tight.h + 6),
          }
        : expanded;
    } else if (inpaintStyle === "halo" || inpaintStyle === "outlined" || inpaintStyle === "inverted" || !isTrulyEnclosed) {
      const padX = Math.min(18, Math.max(6, Math.round(tight.medH * 0.35)));
      const padY = Math.min(12, Math.max(4, Math.round(tight.medH * 0.22)));
      const bx = Math.max(0, tight.x - padX);
      const by = Math.max(0, tight.y - padY);
      box = {
        x: bx,
        y: by,
        width: Math.min(width - bx, tight.w + padX * 2),
        height: Math.min(height - by, tight.h + padY * 2),
      };
    } else {
      box = { x: tight.x, y: tight.y, width: tight.w, height: tight.h };
    }

    // Skip overlapping duplicate across polarities (keep the higher-confidence / primary detection).
    if (
      bubbles.some(
        (existing) =>
          overlapRatio(existing, box) > 0.4 ||
          (existing.text === text && overlapRatio(existing, box) > 0.08),
      )
    ) {
      return rejected("duplicate");
    }

    const slant = estimateSlant(tight, width);
    const tightHeights = tight.blobs
      .filter((bl) => bl.h >= 5 || bl.w >= 5)
      .map((bl) => bl.h)
      .sort((a, b) => a - b);
    const tightMedH = tightHeights.length ? tightHeights[tightHeights.length >> 1] : tight.medH;
    const tightCapCandidates = tightHeights.filter((h) => h >= Math.max(5, tightMedH * 0.72));
    let tightCapH = tightCapCandidates.length
      ? tightCapCandidates[Math.min(tightCapCandidates.length - 1, Math.floor(tightCapCandidates.length * 0.85))]
      : tight.capH || tight.medH;
    if (Array.isArray(paddleLineBoxes) && paddleLineBoxes.length) {
      const horizDbHs = paddleLineBoxes
        .filter((l) => l.w >= l.h * 0.75 && l.h >= 8)
        .map((l) => l.h)
        .sort((a, b) => a - b);
      if (horizDbHs.length) {
        const medDbH = horizDbHs[horizDbHs.length >> 1];
        const estDbCapH = Math.max(8, Math.round(medDbH * 0.72));
        if (tightHeights.length < 3 || tightCapH < estDbCapH * 0.58 || tightCapH > estDbCapH * 1.85) {
          tightCapH = estDbCapH;
        }
      }
    }

    bubbles.push({
      text,
      x: Math.round(box.x),
      y: Math.round(box.y),
      width: Math.round(box.width),
      height: Math.round(box.height),
      glyphHeight: Math.round(tightCapH),
      boldRatio: estimateStrokeBoldness(tight, width),
      medSlant: slant.medSlant,
      rightLean: slant.rightLean,
      angleDeg: 0,
      contour: null,
      shape: boxShape,
      confidence,
      style: renderStyle,
      color,
    });
    accepted.push({
      cluster: eraseCluster,
      glyphBlobs: tight.blobs,
      style: inpaintStyle,
      fillRgb,
      isOpenPanel,
      lineBoxes: paddleLineBoxes,
    });
    rawParts.push(text);
    if (rec) linkFallbackBubble(rawWords, words, bubbles.at(-1));
    // Commit claimed DBNet lines ONLY after the bubble is actually accepted so rejected
    // artwork clusters can never steal lines from a real enclosed speech bubble.
    for (const l of matchedPaddleLines) claimedLines.add(l);
  };

  elapsedMetric(deep, "grouping", groupingStart);
  addMetric(rec, "primary", allClusters.length);
  const recognitionStart = performance.now();
  for (const cluster of allClusters) {
    await processCluster(cluster);
  }

  // Second pass: recover any speech bubbles missed by the primary pass (e.g. narrow/small
  // 4-koma bubbles that scored below RT-DETR's 640px threshold, or irregular bubbles skipped by
  // connected-component clustering) using unclaimed Paddle detector lines.
  if (paddleLines?.length && claimedLines.size < paddleLines.length) {
    const fallbackClusters = buildUnclaimedPaddleClusters(
      paddleLines,
      claimedLines,
      bubbles,
      lums,
      darkPass.bgId,
      darkPass.bgArea,
      width,
      height,
    );
    addMetric(rec, "fallback", fallbackClusters.length);
    for (const cluster of fallbackClusters) {
      await processCluster(cluster);
    }
  }

  timings.recognition = performance.now() - recognitionStart;
  // Align this existing cluster interval with the reader's performance clock.
  if (deep?.liveLlmRecognition) rec.startTime = performance.timeOrigin + recognitionStart;
  // Sound effects (SFX) are intentionally excluded from translation so panel artwork remains clean.

  if (bubbles.length > 0) {
    // Post-pass poster/logo sign filter using page-median dialogue glyph height:
    // Drop oversized low-confidence 1-2 word halo signs/logos (e.g. "GIG To" from a "GIGA" wall poster)
    // before refining contours and building the inpaint mask.
    const prelimNormalH = bubbles
      .filter((b) => b.style === "normal")
      .map((b) => b.glyphHeight)
      .sort((a, b) => a - b);
    const prelimMedH = prelimNormalH.length ? prelimNormalH[prelimNormalH.length >> 1] : 0;
    if (prelimMedH >= 8) {
      for (let i = bubbles.length - 1; i >= 0; i--) {
        const b = bubbles[i];
        const wordCount = b.text.trim().split(/\s+/).filter(Boolean).length;
        const isOversizedHaloSign =
          b.style === "halo" &&
          b.confidence < 88 &&
          b.glyphHeight >= Math.round(prelimMedH * 1.75) &&
          wordCount <= 2;
        if (isOversizedHaloSign) {
          addMetric(rec, "postFilter");
          bubbles.splice(i, 1);
          accepted.splice(i, 1);
          rawParts.splice(i, 1);
        }
      }
    }
  }

  if (bubbles.length > 0) {
    if (rec) countFinalFallbacks(rec, bubbles);
    // Refine enclosed bubble geometry with lobe-aware contour profiles before sorting,
    // then enforce a final wall-clearance pass so spiky/tailed boxes never bleed onto art or SFX.
    const contoursStart = deep && performance.now();
    refineBubbleContours(lums, darkPass.bgId, darkPass.bgArea, width, height, accepted, bubbles);
    elapsedMetric(deep, "contours", contoursStart);
    shrinkBoxInsideBubbleWalls(lums, width, height, accepted, bubbles);

    const normalBubbles = bubbles.filter((b) => b.style === "normal" || b.style === "halo");
    const normalHeights = normalBubbles.map((b) => b.glyphHeight).sort((a, b) => a - b);
    const normalBolds = normalBubbles.map((b) => b.boldRatio).sort((a, b) => a - b);
    const richSlants = normalBubbles
      .filter((b) => b.text.replace(/[^A-Za-z]/g, "").length >= 8 && b.medSlant > 0)
      .map((b) => b.medSlant)
      .sort((a, b) => a - b);
    const pageMedH = normalHeights.length ? normalHeights[normalHeights.length >> 1] : 16;
    const pageMedBold = normalBolds.length ? normalBolds[normalBolds.length >> 1] : 0.2;
    const minRichSlant = richSlants.length ? richSlants[0] : 0;
    for (const b of bubbles) {
      const isSfx = b.style === "sfx";
      const isDisplay = isSfx || b.style === "inverted" || b.style === "outlined";
      const isLarge = isDisplay || b.glyphHeight >= Math.max(26, Math.round(pageMedH * 1.48));
      const relativeBold = normalBolds.length >= 2 && b.boldRatio >= Math.max(0.18, pageMedBold * 1.45);
      const absoluteBold =
        (b.glyphHeight >= Math.max(18, Math.round(pageMedH * 1.18)) && b.boldRatio >= 0.45) ||
        b.boldRatio >= 0.54;
      const isBold = isLarge || relativeBold || absoluteBold;
      b.isLarge = isLarge;
      b.weight = isSfx ? "heavy" : isDisplay ? "display" : isLarge ? "heavy" : isBold ? "bold" : "normal";
      // Page-relative italic detection: preserve genuine italic thoughts/narration while keeping
      // uniform slightly-slanted comic body fonts upright and crisp like professional manga lettering.
      const strongAbsoluteItalic = b.medSlant >= 0.195 && b.rightLean >= 0.64;
      const relativeItalic =
        richSlants.length >= 2 &&
        b.medSlant >= 0.155 &&
        b.rightLean >= 0.62 &&
        b.medSlant - minRichSlant >= 0.085;
      b.italic = !isDisplay && !CJK.test(b.text) && (strongAbsoluteItalic || relativeItalic);
      delete b.boldRatio;
      delete b.medSlant;
      delete b.rightLean;
    }
    bubbles.sort((a, b) => a.y - b.y || a.x - b.x);
    const maskStart = performance.now();
    const {
      inpaintDataUrl: fastInpaintDataUrl,
      inpaintCanvas: fastInpaintCanvas,
      pendingAiJob,
      inpaintRgba,
    } = buildFastInpaintPass(
      data,
      lums,
      width,
      height,
      darkPass.bgId,
      darkPass.bgArea,
      lightPass?.bgId || null,
      accepted,
      { aiInpainting, skipDataUrl: returnInpaintCanvas },
    );

    timings.mask = performance.now() - maskStart;
    // Post-inpaint contrast guard: inspect actual composited background luminance under every
    // bubble so dark text can never clash with a dark background and light text can never clash
    // with a bright or textured background.
    if (inpaintRgba) {
      for (const b of bubbles) {
        const x0 = Math.max(0, Math.floor(b.x));
        const y0 = Math.max(0, Math.floor(b.y));
        const x1 = Math.min(width - 1, Math.ceil(b.x + b.width));
        const y1 = Math.min(height - 1, Math.ceil(b.y + b.height));
        const bgLums = [];
        const step = Math.max(2, Math.floor(Math.max(x1 - x0, y1 - y0) / 48));
        for (let gy = y0; gy <= y1; gy += step) {
          const row = gy * width;
          for (let gx = x0; gx <= x1; gx += step) {
            const o = (row + gx) * 4;
            const src = inpaintRgba[o + 3] >= 128 ? inpaintRgba : data;
            bgLums.push((src[o] * 77 + src[o + 1] * 150 + src[o + 2] * 29) >> 8);
          }
        }
        if (bgLums.length < 8) continue;
        bgLums.sort((a, c) => a - c);
        const bgMedLum = bgLums[bgLums.length >> 1];
        const bgP90Lum = bgLums[Math.min(bgLums.length - 1, Math.floor(bgLums.length * 0.9))];
        if (b.style === "normal") {
          if (bgMedLum < 95) {
            b.style = "outlined";
            b.color = "#ffffff";
          } else if (bgMedLum < 155) {
            b.style = "halo";
            b.color = "#0d0d0d";
          }
        } else if (b.style === "inverted") {
          if (bgMedLum > 165) {
            b.style = "halo";
            b.color = "#0d0d0d";
          } else if (bgMedLum >= 42 || bgP90Lum >= 95) {
            b.style = "outlined";
            b.color = "#ffffff";
          }
        } else if (b.style === "outlined") {
          if (bgMedLum > 195) {
            b.style = "halo";
            b.color = "#0d0d0d";
          }
        }
      }
    }

    let inpaintDataUrl = fastInpaintDataUrl;
    let inpaintCanvas = returnInpaintCanvas ? fastInpaintCanvas : null;
    let inpaintJobId = null;
    let inpaintRefinePromise = null;
    if (!pendingAiJob && (fastInpaintDataUrl || fastInpaintCanvas)) addMetric(deep, "fastOnly");
    if (pendingAiJob) {
      if (returnInpaintCanvas) {
        inpaintRefinePromise = timed(headlessProfile ?? {}, "lama", () =>
          runPendingAiInpaintJob(pendingAiJob, { returnCanvas: true, deep })).catch(() => null);
      } else if (progressiveAiInpaint) {
        const lamaDeep = deep?.liveGoogle ? { liveGoogle: {} } : deep ? {} : undefined;
        inpaintJobId = enqueuePendingAiInpaint(pendingAiJob, lamaDeep, googleConcurrent);
      } else {
        const refined = await runPendingAiInpaintJob(pendingAiJob);
        if (refined) inpaintDataUrl = refined;
      }
    } else if (aiInpainting) {
      // Pre-warm LaMa-Manga WebGPU session in idle background after a clean white-bubble page
      // so the first complex artwork page skips the ~3s cold model load.
      scheduleLamaPrewarm();
    }

    const result = {
      timings,
      bubbles,
      rawText: rawParts.join("\n"),
      inpaintDataUrl,
      inpaintJobId,
      ...(googleConcurrent && inpaintJobId ? { googleLamaId: inpaintJobId } : {}),
      sourceWidth: width,
      sourceHeight: height,
    };
    if (returnInpaintCanvas) {
      result.inpaintCanvas = inpaintCanvas;
      result.inpaintRefinePromise = inpaintRefinePromise;
    }
    return result;
  }

  // Silent/textless artwork spreads (e.g. full-bleed scenery) produce 0 clusters in both polarities:
  // never run Tesseract PSM 11 over pure artwork, which hallucinates katakana/dash noise on hatching.
  return {
    timings,
    bubbles: [],
    rawText: "",
    inpaintDataUrl: null,
    sourceWidth: width,
    sourceHeight: height,
  };
}

const HEADLESS_MAX_WEBP_DIM = 16383;
const HEADLESS_MAX_TRANSLATE_RETRIES = 3;

function loadImageElementOffscreen(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode image in offscreen"));
    img.src = src;
  });
}

function isOffscreenRateLimitError(error) {
  const msg = String(error?.message || error || "");
  return /\b429\b|rate[\s-]*limit|quota/i.test(msg);
}

async function translateOffscreenWithRetries(entries, { useLlm, from, to, previousContext = [], batchTrace }) {
  let attempt = 0;
  while (true) {
    try {
      if (useLlm) {
        return await translateTextsWithByok(entries, { from, to, previousContext, batchDownload: true, batchTrace });
      }
      return await translateTexts(entries, { from, to });
    } catch (err) {
      if (!isOffscreenRateLimitError(err) || attempt >= HEADLESS_MAX_TRANSLATE_RETRIES) throw err;
      const delayMs = Math.min(20000, Math.round(1500 * Math.pow(2, attempt) * 2));
      attempt += 1;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

async function createOffscreenCoverThumbnail(baseImg) {
  try {
    const srcW = Math.max(1, baseImg?.naturalWidth || baseImg?.width || 0);
    const srcH = Math.max(1, baseImg?.naturalHeight || baseImg?.height || 0);
    if (srcW <= 1 || srcH <= 1) return null;
    const outW = Math.min(360, srcW);
    const cropH = srcH > srcW * 2.2 ? Math.round(srcW * 1.5) : srcH;
    const outH = Math.max(1, Math.round(cropH * (outW / srcW)));
    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(baseImg, 0, 0, srcW, cropH, 0, 0, outW, outH);
    return await new Promise((resolve) => {
      canvas.toBlob((thumb) => resolve(thumb || null), "image/webp", 0.85);
    });
  } catch {
    return null;
  }
}

let ocrQueueTail = Promise.resolve();
function runOcrExclusive(fn, deep, concurrent) {
  const queuedAt = deep && performance.now();
  const next = ocrQueueTail.then(async () => {
    elapsedMetric(deep, "queue", queuedAt);
    const workStart = deep && performance.now();
    concurrent?.window.observeOcr(workStart);
    if (deep?.liveGoogle) liveResources.setOcr(deep.google);
    beginOcrActivity();
    try {
      return await fn();
    } finally {
      endOcrActivity();
      if (deep?.liveGoogle) liveResources.setOcr(null);
      elapsedMetric(deep, "ocrWork", workStart);
      if (concurrent) {
        concurrent.overlap = concurrent.window.overlap(workStart, performance.now());
      }
    }
  });
  ocrQueueTail = next.catch(() => {});
  return next;
}

async function prepareHeadlessPage(dataUrl, ocrOptions, valid) {
  const deep = {};
  const profile = { deep };
  const decodeStart = performance.now();
  const baseImg = await loadImageElementOffscreen(dataUrl);
  elapsedMetric(deep, "decode", decodeStart);
  if (valid && !valid()) return null;
  const ocr = await timed(profile, "ocr", () => runOcrExclusive(() => {
    if (valid && !valid()) return null;
    return ocrImage({
      dataUrl,
      preloadedImg: baseImg,
      headlessProfile: profile,
      deep,
      ...ocrOptions,
      progressiveAiInpaint: true,
      returnInpaintCanvas: true,
    });
  }, deep));
  if (!ocr) return null;
  recordOcrWork(deep, ocr);
  if (valid) {
    deep.aheadPages = 1;
    profile.headlessAheadOcr = profile.ocr;
    delete profile.ocr;
  } else {
    splitOcr(profile, ocr.timings);
  }
  return { baseImg, ocr, profile };
}

const headlessAhead = createHeadlessLookahead(prepareHeadlessPage);

async function processHeadlessPage({
  dataUrl,
  pageIndex,
  preparedTicket,
  nextTicket,
  batchTrace,
  needFallbackCover = false,
  settings = {},
  previousContext = [],
  mode = "translated",
} = {}) {
  if (!dataUrl && !preparedTicket) throw new Error("Missing image dataUrl");
  if (mode === "original") {
    const baseImg = await loadImageElementOffscreen(dataUrl);
    const match = /^data:([^;,]+)?;base64,(.+)$/i.exec(String(dataUrl));
    if (!match) throw new Error("Invalid image dataUrl");
    const mimeType = String(match[1] || "image/png").trim().toLowerCase() || "image/png";
    let coverBase64 = null;
    let coverMimeType = null;
    if (needFallbackCover) {
      const coverBlob = await createOffscreenCoverThumbnail(baseImg);
      if (coverBlob) {
        const enc = await blobToBase64(coverBlob);
        coverBase64 = enc.base64;
        coverMimeType = enc.mimeType;
      }
    }
    return {
      blobBase64: match[2],
      mimeType,
      width: baseImg.naturalWidth || baseImg.width || 0,
      height: baseImg.naturalHeight || baseImg.height || 0,
      coverBase64,
      coverMimeType,
      nextContext: [],
      usedTranslate: false,
    };
  }
  const from = settings?.[PREFERENCE_KEY.FROM_LANG] || "auto";
  const to = settings?.[PREFERENCE_KEY.TO_LANG] || "en";
  const useLlm = (settings?.[PREFERENCE_KEY.ENGINE_MODE] || "local") === "byok";
  const fontKey = settings?.[PREFERENCE_KEY.FONT_FAMILY] || "wild-words";
  const fontSizeOverride = settings?.[PREFERENCE_KEY.FONT_SIZE] || "auto";

  const prepared = preparedTicket && headlessAhead.take(preparedTicket, pageIndex);
  if (preparedTicket && !prepared) return { preparationMiss: true };
  const ocrOptions = {
    sourceLang: from,
    bubblesOnly: Boolean(settings?.[PREFERENCE_KEY.BUBBLES_ONLY]),
    aiInpainting: settings?.[PREFERENCE_KEY.AI_INPAINTING] !== false,
  };
  const allowNext = useLlm && nextTicket ? headlessAhead.reserve(nextTicket, ocrOptions) : null;
  const { baseImg, ocr, profile } = prepared || await prepareHeadlessPage(dataUrl, ocrOptions);
  const { deep } = profile;
  allowNext?.(ocr.inpaintRefinePromise);

  const sourceWidth = ocr?.sourceWidth || baseImg.naturalWidth || 1;
  const sourceHeight = ocr?.sourceHeight || baseImg.naturalHeight || 1;
  let activeEntries = [];
  let inpaintSource = null;
  let nextContext = [];
  let usedTranslate = false;

  if (ocr?.bubbles?.length) {
    usedTranslate = true;
    const translated = await timed(profile, useLlm ? "llm" : "local", () =>
      translateOffscreenWithRetries(ocr.bubbles, {
        useLlm,
        batchTrace,
        from,
        to,
        previousContext: Array.isArray(previousContext) ? previousContext : [],
      }),
    );
    const refinedCanvas = ocr.inpaintRefinePromise
      ? await timed(profile, "refine", () => ocr.inpaintRefinePromise.catch(() => null))
      : null;
    activeEntries = translated;

    if (useLlm && translated.length) {
      nextContext = translated
        .filter((b) => b.style !== "sfx" && b.text && b.translated)
        .map((b) => ({ s: b.text, t: b.translated }))
        .slice(-6);
    }

    inpaintSource = refinedCanvas || ocr.inpaintCanvas || null;
    const fontsStart = deep && performance.now();
    await ensureFontsLoaded(fontKey).catch(() => {});
    await document.fonts?.ready?.catch(() => {});
    elapsedMetric(deep, "fonts", fontsStart);
  }

  const maxDim = Math.max(sourceWidth, sourceHeight);
  const clampScale = maxDim > HEADLESS_MAX_WEBP_DIM ? HEADLESS_MAX_WEBP_DIM / maxDim : 1;
  const outWidth = Math.max(1, Math.round(sourceWidth * clampScale));
  const outHeight = Math.max(1, Math.round(sourceHeight * clampScale));

  const renderStart = performance.now();
  const blob = await renderTranslatedImageBlob(baseImg, inpaintSource, activeEntries, {
    deep,
    sourceWidth,
    sourceHeight,
    fontFamily: resolveFontFamily(fontKey),
    fontSizeOverride,
    mimeType: "image/webp",
    quality: 0.9,
  });

  const encodeStart = performance.now();
  const { base64: blobBase64, mimeType } = await blobToBase64(blob);
  recordRender(deep, renderStart, encodeStart, blob);
  profile.render = performance.now() - renderStart;
  let coverBase64 = null;
  let coverMimeType = null;
  if (needFallbackCover) {
    const coverBlob = await createOffscreenCoverThumbnail(baseImg);
    if (coverBlob) {
      const enc = await blobToBase64(coverBlob);
      coverBase64 = enc.base64;
      coverMimeType = enc.mimeType;
    }
  }

  return {
    profile,
    blobBase64,
    mimeType,
    width: outWidth,
    height: outHeight,
    coverBase64,
    coverMimeType,
    nextContext,
    usedTranslate,
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "offscreen") return false;
  if (message.type === MESSAGE.OFFSCREEN_OCR) {
    const deep = message.payload?.deepProfile ? {} : null;
    const googleConcurrent = Boolean(deep && message.payload?.googleConcurrent);
    // Reuse the detector stopwatches only. Live pages never enter the batch
    // concurrency gate or opt into its region canvas settings.
    if (deep && !googleConcurrent && message.payload.liveDiagnostics && message.payload.liveGoogleResources) {
      deep.liveGoogle = true;
      const source = message.payload.sourceLang ?? "auto";
      deep.liveRec = { sourceAuto: Number(source === "auto"), sourceEn: Number(source === "en") };
    } else if (deep && !googleConcurrent && message.payload.liveDiagnostics && message.payload.liveLlmRecognition) {
      // Only the passive recognition counters. Keep the normal LLM canvas and LaMa paths.
      deep.liveLlmRecognition = true;
      deep.liveLlmBatch = {};
      deep.liveRec = {};
    }
    if (googleConcurrent || deep?.liveGoogle) deep.google = {};
    const prior = googleConcurrent && pendingInpaintJobs.get(message.payload.previousGoogleLamaId);
    const concurrent = prior?.googleWindow ? { window: prior.googleWindow } : null;
    const run = () => runOcrExclusive(
      () => ocrImage({ ...message.payload, deep, googleConcurrent }), deep, concurrent,
    );
    // Never reserve the OCR queue while waiting for LaMa to pass its idle check.
    const queued = concurrent && performance.now();
    const task = concurrent ? concurrent.window.ready.then(() => {
      concurrent.wait = performance.now() - queued;
      return run();
    }) : run();
    task
      .then((result) => {
        if (deep) {
          recordOcrWork(deep, result);
          if (googleConcurrent) groupGoogleOcr(deep, concurrent?.overlap);
          result.deep = deep;
          if (concurrent) {
            result.googleConcurrency = { wait: concurrent.wait, overlap: concurrent.overlap };
          }
        }
        sendResponse({ ok: true, result });
      })
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message.type === MESSAGE.OFFSCREEN_PARSE_CHAPTER_HTML) {
    try {
      const html = String(message.payload?.html || "");
      const pageUrl = String(message.payload?.pageUrl || "");
      const doc = new DOMParser().parseFromString(html, "text/html");
      const parsed = extractChapterImagesFromDocument(doc, pageUrl);
      sendResponse({ ok: true, ...parsed });
    } catch (error) {
      sendResponse({ ok: false, pageUrls: [], htmxUrls: [], error: String(error?.message || error) });
    }
    return false;
  }
  if (message.type === MESSAGE.OFFSCREEN_PREPARE_PAGE) {
    const { ticket, dataUrl } = message.payload;
    headlessAhead.start(ticket, dataUrl).then(ok => sendResponse({ ok }));
    return true;
  }
  if (message.type === MESSAGE.OFFSCREEN_DROP_PAGE) {
    headlessAhead.discard(message.payload.ticket).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === MESSAGE.OFFSCREEN_PROCESS_PAGE) {
    processHeadlessPage(message.payload)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message.type === MESSAGE.OFFSCREEN_INPAINT_REFINE) {
    const jobId = message.payload?.inpaintJobId;
    const pending = jobId ? pendingInpaintJobs.get(jobId) : null;
    const jobPromise = pending?.promise;
    if (!jobPromise) {
      sendResponse({ ok: true, inpaintDataUrl: null });
      return false;
    }
    jobPromise
      .then(({ inpaintDataUrl, lamaMs, lamaDeep }) => {
        pendingInpaintJobs.delete(jobId);
        sendResponse({
          ok: true, inpaintDataUrl: inpaintDataUrl || null, lamaMs, lamaDeep,
          ...(pending.googleWindow?.emptyMask ? { googleEmptyMask: true } : {}),
          ...(pending.googleWindow?.failed ? { googleLamaFailed: true } : {}),
        });
      })
      .catch(() => {
        pendingInpaintJobs.delete(jobId);
        sendResponse({ ok: true, inpaintDataUrl: null });
      });
    return true;
  }
  return false;
});

// Pre-warm detection, English recognition, and bubble detector ONNX sessions in the background,
// then pre-warm LaMa-Manga WebGPU once idle so the first non-bubble page skips cold model init.
setTimeout(() => {
  ensurePaddleReady("en")
    .then(() => ensureBubbleDetectorReady())
    .then(() => scheduleLamaPrewarm(900))
    .catch(() => {});
}, 50);

