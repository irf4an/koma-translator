// Offscreen document: local OCR (PaddleOCR ONNX primary, Tesseract WASM fallback). Detects dark-on-light
// speech bubbles plus light-on-dark inverted banners and outlined titles, extracts text accurately,
// and generates a transparent inpaint overlay.
import { MAX_IMAGE_HEIGHT, MAX_IMAGE_WIDTH, MESSAGE, MIN_OCR_CONFIDENCE, OCR_LANG_BY_SOURCE } from "../shared/consts.js";
import { detectPageLines, ensurePaddleReady, recognizeClusterWithPaddle } from "./paddle-ocr.js";
import { detectComicBubbles, ensureBubbleDetectorReady } from "./bubble-detector.js";

let workerPromise = null;
let workerLang = null;

const CJK = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const LETTER_OR_CJK = /[A-Za-z\u00c0-\u024f\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g;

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
  const scale = Math.min(MAX_IMAGE_WIDTH / (img.naturalWidth || 1), MAX_IMAGE_HEIGHT / (img.naturalHeight || 1), 1);
  const width = Math.round((img.naturalWidth || 0) * scale);
  const height = Math.round((img.naturalHeight || 0) * scale);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, width, height);
  return { canvas, ctx, width, height, scale };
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
      mode === "dark-on-light" && !isMargin && groupBgArea >= 260 && groupBgArea <= width * height * 0.14;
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

// Classify a light-on-dark cluster as solid dark banner ("inverted") vs outlined title over artwork ("outlined").
function classifyLightOnDark(data, lums, width, height, cluster) {
  let darkCount = 0;
  let totalCount = 0;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  const x0 = Math.max(0, cluster.x - 8);
  const x1 = Math.min(width - 1, cluster.x + cluster.w + 8);
  const y0 = Math.max(0, cluster.y - 8);
  const y1 = Math.min(height - 1, cluster.y + cluster.h + 8);

  const sample = (x, y) => {
    const p = y * width + x;
    totalCount += 1;
    if (lums[p] < 90) {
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
    return {
      style: "inverted",
      fillRgb: [
        Math.round(rSum / Math.max(1, darkCount)),
        Math.round(gSum / Math.max(1, darkCount)),
        Math.round(bSum / Math.max(1, darkCount)),
      ],
    };
  }
  return { style: "outlined", fillRgb: null };
}

function expandInsideBg(bgId, width, height, cluster) {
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

// Extract lobe-aware interior contours for enclosed dark-on-light speech bubbles.
// Handles both single bubbles (oval, circular, rectangular, thought clouds) and connected
// multi-lobe bubbles (partitioned at the neck via simultaneous multi-source BFS) so text
// centers naturally inside the actual bubble shape and wraps along curved walls.
// Also uses a stricter local outline threshold (lum < 236) when bgId leaked through a
// thin anti-aliased / JPEG-compressed bubble border.
function refineBubbleContours(lums, bgId, bgArea, width, height, accepted, bubbles) {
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
          if (rowLeft[ly] < minLobeL) rowLeft[ly] = Math.min(medL, c.x - 6);
          if (rowRight[ly] > maxLobeR) rowRight[ly] = Math.max(medR, c.x + c.w + 6);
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
      let boxLeft = width;
      let boxRight = 0;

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
        if (safeLeft[ly] < boxLeft) boxLeft = safeLeft[ly];
        if (safeRight[ly] > boxRight) boxRight = safeRight[ly];
      }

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
      if (overlapsOtherBubble(idx, candBox)) continue;

      b.x = candBox.x;
      b.y = candBox.y;
      b.width = candBox.width;
      b.height = candBox.height;
      b.contour = contour;
      b.shape = shape;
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
    if (area <= 0 || area > width * height * 0.16 || area > totalClusterArea * 12) {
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
        let boxLeft = width;
        let boxRight = 0;
        for (let gy = innerTop; gy <= innerBottom; gy++) {
          const r = gy - scanTop;
          const rawW = smR[r] - smL[r] + 1;
          const inset = Math.min(padX, Math.max(2, Math.floor((rawW - 12) / 2)));
          safeL[r] = smL[r] + inset;
          safeR[r] = Math.max(safeL[r] + 4, smR[r] - inset);
          if (safeL[r] < boxLeft) boxLeft = safeL[r];
          if (safeR[r] > boxRight) boxRight = safeR[r];
        }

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
        const asymmetricBlowup =
          (accepted[idx].isOpenPanel || c.isMargin) &&
          candBox.width > c.w * 2.05 &&
          Math.abs(newCenterX - oldCenterX) > Math.max(24, c.w * 0.45);
        if (asymmetricBlowup || overlapsOtherBubble(idx, candBox)) return;

        const midW =
          (contour[3][1] - contour[3][0] + (contour[4][1] - contour[4][0]) + (contour[5][1] - contour[5][0])) / 3;
        const edgeW = (contour[0][1] - contour[0][0] + (contour[8][1] - contour[8][0])) / 2;
        b.x = candBox.x;
        b.y = candBox.y;
        b.width = candBox.width;
        b.height = candBox.height;
        b.contour = contour;
        b.shape = midW > 0 && edgeW / midW < 0.88 ? "oval" : "rect";
      };

      for (let m = 0; m < group.length; m++) {
        buildScanlineContour(m);
      }
    }
  }
}

// Measure outer-ring background darkness/brightness around a cluster to distinguish
// solid dark panels (e.g. black narration strips), faint/subtle light backgrounds, and mid-tone screentone.
function analyzeOuterSurround(data, lums, width, height, cluster) {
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
    }
  }
  if (!outerLums.length) {
    return { darkRatio: 0, medianLum: 255, darkRgb: [0, 0, 0] };
  }
  outerLums.sort((a, b) => a - b);
  const medianLum = outerLums[outerLums.length >> 1];
  const darkRatio = darkCount / outerLums.length;
  const darkRgb =
    darkCount > 0 && data
      ? [Math.round(darkR / darkCount), Math.round(darkG / darkCount), Math.round(darkB / darkCount)]
      : [0, 0, 0];
  return { darkRatio, medianLum, darkRgb };
}

// Classify a dark-on-light cluster as normal speech bubble ("normal") vs floating dark text with
// a white halo over gray/shaded/black artwork ("halo").
function classifyDarkOnLight(lums, whiteBgId, bgArea, width, height, cluster) {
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

function buildInpaintDataUrl(data, lums, width, height, whiteBgId, whiteBgArea, darkBgId, accepted) {
  if (!accepted.length) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const maskImg = ctx.createImageData(width, height);
  const out = maskImg.data;

  for (const item of accepted) {
    const { cluster, style, fillRgb } = item;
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
      // 1) Solid dark panel (black narration strip): expand haloPad generously to absorb thick white outlines
      //    and fill directly with the pure dark background RGB (zero gray blobs or leftover English strokes).
      // 2) Subtle/faint light background (clouds, sky, faint wall siding): keep haloPad tight (2-4px) so
      //    only letter strokes + immediate fringe are erased, preserving 95% of subtle background line-art.
      // 3) Mid-tone screentone: moderate haloPad + balanced 8-way inverse-distance interpolation.
      const surround = analyzeOuterSurround(data, lums, width, height, cluster);
      const isSolidDarkPanel = surround.darkRatio >= 0.52;
      const isLightSubtleBg = !isSolidDarkPanel && surround.medianLum >= 165;
      const haloPad = isSolidDarkPanel
        ? Math.min(20, Math.max(10, Math.round(cluster.medH * 0.65)))
        : isLightSubtleBg
          ? Math.min(4, Math.max(2, Math.round(cluster.medH * 0.18)))
          : Math.min(8, Math.max(4, Math.round(cluster.medH * 0.35)));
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

      for (const p of glyphSet) {
        const px = p % width;
        const py = (p - px) / width;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = py + dy;
          if (ny < y0 || ny > y1) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = px + dx;
            if (nx < x0 || nx > x1) continue;
            const li = (ny - y0) * lw + (nx - x0);
            if (dist[li] !== -1) continue;
            dist[li] = dx === 0 && dy === 0 ? 0 : 1;
            eraseMask[li] = 1;
            qx[tail] = nx;
            qy[tail] = ny;
            tail += 1;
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
          ? 95
          : isLightSubtleBg
            ? 232
            : cd >= haloPad - 2
              ? 195
              : 218;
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
          if (lums[ny * width + nx] < minHaloLum) continue;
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
          if (isSolidDarkPanel) {
            if ((count >= 2 && lum >= 55) || (count >= 1 && lum >= 95)) closed[li] = 1;
          } else if (isLightSubtleBg) {
            if (count >= 3 && lum >= 160) closed[li] = 1;
          } else if ((count >= 3 && lum >= 145) || (count >= 1 && lum >= 180)) {
            closed[li] = 1;
          }
        }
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
    } else if (style === "inverted") {
      const [fr, fg, fb] = fillRgb || [0, 0, 0];
      for (const p of glyphSet) {
        const px = p % width;
        const py = (p - px) / width;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = py + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = px + dx;
            if (nx < 0 || nx >= width) continue;
            const np = ny * width + nx;
            if (!darkBgId[np] && !glyphSet.has(np)) continue;
            const o = np * 4;
            out[o] = fr;
            out[o + 1] = fg;
            out[o + 2] = fb;
            out[o + 3] = 255;
          }
        }
      }
    } else if (style === "outlined") {
      // Erase outlined display letters + their dark strokes by interpolating vertically from nearby artwork.
      const pad = Math.min(4, Math.max(2, Math.round(cluster.medH * 0.08)));
      const eraseMask = new Uint8Array(width * height);
      const x0 = Math.max(0, cluster.x - pad);
      const x1 = Math.min(width - 1, cluster.x + cluster.w + pad);
      const y0 = Math.max(0, cluster.y - pad);
      const y1 = Math.min(height - 1, cluster.y + cluster.h + pad);
      for (const p of glyphSet) {
        const px = p % width;
        const py = (p - px) / width;
        for (let dy = -pad; dy <= pad; dy++) {
          const ny = py + dy;
          if (ny < y0 || ny > y1) continue;
          for (let dx = -pad; dx <= pad; dx++) {
            const nx = px + dx;
            if (nx < x0 || nx > x1) continue;
            eraseMask[ny * width + nx] = 1;
          }
        }
      }
      for (let x = x0; x <= x1; x++) {
        let y = y0;
        while (y <= y1) {
          if (!eraseMask[y * width + x]) {
            y += 1;
            continue;
          }
          const runStart = y;
          while (y <= y1 && eraseMask[y * width + x]) y += 1;
          const runEnd = y - 1;
          const topY = Math.max(0, runStart - 1);
          const botY = Math.min(height - 1, runEnd + 1);
          const topO = (topY * width + x) * 4;
          const botO = (botY * width + x) * 4;
          const span = Math.max(1, runEnd - runStart + 2);
          for (let ry = runStart; ry <= runEnd; ry++) {
            const t = (ry - runStart + 1) / span;
            const o = (ry * width + x) * 4;
            out[o] = Math.round(data[topO] * (1 - t) + data[botO] * t);
            out[o + 1] = Math.round(data[topO + 1] * (1 - t) + data[botO + 1] * t);
            out[o + 2] = Math.round(data[topO + 2] * (1 - t) + data[botO + 2] * t);
            out[o + 3] = 255;
          }
        }
      }
    }
  }

  ctx.putImageData(maskImg, 0, 0);
  return canvas.toDataURL("image/png");
}

function boxesFromTsv(tsv, minConf = MIN_OCR_CONFIDENCE) {
  const words = [];
  for (const line of tsv.split("\n").slice(1)) {
    const cols = line.split("\t");
    if (cols.length < 12) continue;
    const [level, , block, par, ln, word, left, top, width, height, conf, text] = cols;
    if (level !== "5") continue;
    const body = text?.trim();
    if (!body) continue;
    const confidence = Number(conf);
    if (!Number.isFinite(confidence) || confidence < minConf) continue;
    const w = Number(width);
    const h = Number(height);
    if (w <= 0 || h <= 0) continue;
    words.push({
      group: `${block}:${par}`,
      line: `${block}:${par}:${ln}`,
      word: Number(word),
      x: Number(left),
      y: Number(top),
      width: w,
      height: h,
      confidence,
      text: body,
    });
  }
  return words;
}

function joinWords(words) {
  let out = "";
  for (const word of words) {
    if (!out) {
      out = word.text;
      continue;
    }
    const glue = CJK.test(out.at(-1)) || CJK.test(word.text[0]) ? "" : " ";
    out += glue + word.text;
  }
  return out.replace(/\s+([、。！？）」』.,!?])/g, "$1");
}

function cleanBubbleText(words) {
  const lineMap = new Map();
  for (const word of words) {
    const bucket = lineMap.get(word.line);
    if (bucket) bucket.push(word);
    else lineMap.set(word.line, [word]);
  }
  const lines = [...lineMap.values()]
    .sort((a, b) => a[0].y - b[0].y || a[0].x - b[0].x)
    .map((lineWords) => joinWords([...lineWords].sort((a, b) => a.word - b.word)).trim())
    .filter(Boolean);
  if (!lines.length) return "";
  const joined = lines.join("\n");
  if (CJK.test(joined)) return joined;
  return joined
    .replace(/-\s*\n\s*/g, "")
    .replace(/\s*\n\s*/g, " ")
    .replace(/^Lf\s+(?=[A-Za-z]{2,})/i, "")
    .replace(/(^|\s)\$[0O]\b(?!\.\d|\d)/g, "$1SO")
    .replace(/\bSOT(?=\s+(?:ENDURED|WENT|SAID|THOUGHT|DID|CAN|WILL|HAD|WAS|JUST|GOT|TOLD|MADE|TOOK|KEPT|LEFT|RAN|TRIED|DON['’]?T|COULDN['’]?T|WOULDN['’]?T|SHOULDN['’]?T|HAVE|KNOW|THINK|WANT|NEED|FEEL|SEE|HEARD|HOPE|MUST|GUESS|MEAN)\b)/gi, "SO I")
    .replace(/\bTT(?=[,.\?!…\s]|$)/g, "IT")
    .replace(/\bI(TOLD|KNOW|THINK|WANT|NEED|WAS|WILL|CAN|DON['’]?T|DIDN['’]?T|HAVE|HAD|GOT|JUST|FEEL|SEE|SAID|HEARD|HOPE|MUST|WOULD|COULD|SHOULD|GUESS|MEAN|LOVE|HATE|GIVE|ENDURED)\b/gi, "I $1")
    .replace(/\b(NOT|WANT|NEED|HAVE|HAS|HAD|GOING|GONNA|TRY|TRIED|TRYING|USED|ABOUT|SUPPOSED|READY|ABLE|HERE|THERE|BACK|UP|DOWN|COME|GO|HOW|TIME|WAY|WHAT|WHERE)\s+70\b/gi, "$1 TO")
    .replace(/\b70(?=\s+(?:BE|DO|GO|GET|SEE|SAY|MAKE|TAKE|COME|KNOW|BITE|STOP|STAY|EAT|RUN|KILL|FIGHT|TELL|GIVE|KEEP|HELP|FIND|LOOK|WORK|WAIT|LEAVE|THINK|HEAR|FEEL|TRY|USE|PLAY|LIVE|DIE|SLEEP|WAKE|TALK|SPEAK|MOVE|OPEN|CLOSE|SAVE|HURT|HIT|TOUCH|HOLD|CALL|ASK|READ|WRITE|BUY|PAY|WIN|LOSE|HIDE)\b)/gi, "TO")
    .replace(/\b([A-Z]{3,})(\d+)\b/g, "$1 $2")
    .replace(/\s{2,}/g, " ")
    .trim();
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

const NORMAL_PUNCT = /[.,!?…'"\-~:;()[\]{}]/g;
const GARBAGE_SYMBOLS = /[\\/|_=<>§¥¢£¤¦¨©ª«¬®¯°±²³µ¶·¹º»¼½¾×÷^`*@#]/g;
const EDGE_GARBAGE = /^[\\/|_=<>§¥¢£¤¦¨©ª«¬®¯°±²³µ¶·¹º»¼½¾×÷^`*@#]+|[\\/|_=<>§¥¢£¤¦¨©ª«¬®¯°±²³µ¶·¹º»¼½¾×÷^`*@#]+$/g;
const VALID_SHORT_WORDS = new Set([
  "a", "i", "no", "oh", "ah", "ha", "hi", "ok", "go", "so", "eh", "uh", "mm", "hm",
  "my", "me", "we", "he", "it", "is", "do", "to", "up", "in", "on", "of", "or",
  "by", "if", "at", "us", "ya", "yo", "aw", "ow", "ew", "ma", "pa", "di", "ke",
]);

// Pure onomatopoeia skipped everywhere (even if enclosed in a small bubble/circle).
const PURE_SFX_WORDS = new Set([
  "whumf", "whump", "whume", "thump", "thud", "fwoosh", "whoosh", "woosh", "swoosh",
  "clatter", "rustle", "rattle", "rumble", "slurp", "gobble", "munch", "chomp", "badump", "ba-dump",
  "doki", "fwip", "fwish", "shing", "krrk", "krak", "klang", "kling", "bzz", "zzz", "zzt",
  "shh", "pfft", "hmph", "tsk", "splat", "splash", "squish", "squelch", "boing", "bonk",
  "doink", "thwack", "sizzle", "creak", "clack", "clank", "clang", "vroom", "broom", "skid",
  "screech", "squeak", "squeal", "plop", "splosh", "bloop", "glug", "whir", "grr",
  "beep", "beeps", "boop", "ding", "dong", "buzz", "click", "crack", "crash", "crunch",
  "bam", "bang", "boom", "pow", "wham", "slam", "smack", "slap", "snap", "gasp", "sigh",
  "swish", "drip", "bark", "woof", "meow", "chirp", "tweet", "honk", "hum", "hiss", "fizz",
  "tick", "tock", "snore", "hic", "burp",
]);

// Action/sound labels skipped when floating outside a compact speech bubble (panel bg / margin).
const PANEL_SFX_WORDS = new Set([
  ...PURE_SFX_WORDS,
  "bam", "bang", "boom", "pow", "wham", "slam", "smack", "slap", "snap", "crack",
  "crash", "crunch", "click", "rattle", "swish", "zoom", "dash", "slide", "splash",
  "drip", "gulp", "chew", "sip", "puff", "huff", "pant", "gasp", "sigh", "sob",
  "sniff", "sniffle", "cough", "sneeze", "yawn", "hic", "burp", "groan", "moan",
  "growl", "rumble", "grumble", "mumble", "mutter", "whisper", "giggle", "chuckle",
  "snicker", "cackle", "stare", "glare", "glance", "peek", "blink", "flinch",
  "shiver", "tremble", "twitch", "jolt", "wince", "blush", "fret", "fidget",
  "sweat", "nod", "shake", "poke", "tap", "pat", "grab", "grip", "clench",
  "squeeze", "tug", "yank", "pull", "push", "shove", "step", "stomp", "shuffle",
  "tiptoe", "ring", "beep", "buzz", "ding", "dong", "tick", "tock", "chirp",
  "tweet", "meow", "woof", "bark", "honk", "scrape", "scratch", "rip", "tear",
  "zip", "pop", "fizz", "hiss", "throb", "hum", "flutter", "flap",
]);

// Standalone English SFX words that translate cleanly and deserve bold manga SFX typography
// (style: "sfx") with white outline halo and preserved rotation over background artwork.
const TRANSLATABLE_SFX_WORDS = new Set([
  "murmur", "murmurs", "whisper", "whispers", "mumble", "mutter", "rumble", "rustle",
  "clatter", "rattle", "stare", "glare", "glance", "shiver", "tremble", "flinch",
  "jolt", "gasp", "sigh", "sob", "groan", "growl", "gulp", "blush", "nod", "shake",
  "crack", "crash", "slam", "thud", "thump", "bang", "boom", "snap", "click", "creak",
  "squeak", "splash", "drip", "smack", "slap", "whoosh", "swoosh", "zoom", "dash",
  "step", "stomp", "shuffle", "ring", "buzz", "cough", "sneeze", "sniff", "sniffle",
]);

function isTranslatableSfxText(text) {
  if (CJK.test(text)) return false;
  const cleaned = String(text || "").replace(/[^A-Za-z\s]/g, " ").trim();
  if (!cleaned) return false;
  const tokens = cleaned.split(/\s+/);
  if (tokens.length === 1) {
    const t = normalizeSfxToken(tokens[0]);
    return t.length >= 4 && TRANSLATABLE_SFX_WORDS.has(t);
  }
  if (tokens.length === 2 && tokens[0].toLowerCase() === tokens[1].toLowerCase()) {
    const t = normalizeSfxToken(tokens[0]);
    return t.length >= 4 && TRANSLATABLE_SFX_WORDS.has(t);
  }
  return false;
}

// Detect standalone dark-ink SFX words with white halos over background/lined artwork
// (including slightly rotated baselines like "MURMUR" next to katakana SFX that cross locker lines).
function detectHaloSfxClusters(lums, width, height, existingBubbles) {
  const total = width * height;
  const vis = new Uint8Array(total);
  const q = new Int32Array(total);
  const candidates = [];

  const insideExisting = (x, y, w, h) => {
    const cx = x + w * 0.5;
    const cy = y + h * 0.5;
    for (const b of existingBubbles) {
      if (cx >= b.x - 4 && cx <= b.x + b.width + 4 && cy >= b.y - 4 && cy <= b.y + b.height + 4) {
        return true;
      }
    }
    return false;
  };

  for (let idx = 0; idx < total; idx++) {
    if (vis[idx] || lums[idx] >= 168) continue;
    let hd = 0;
    let tl = 0;
    vis[idx] = 1;
    q[tl++] = idx;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    let fgSum = 0;
    let darkCore = 0;
    let touchesBorder = false;

    while (hd < tl) {
      const p = q[hd++];
      const x = p % width;
      const y = (p - x) / width;
      const lum = lums[p];
      fgSum += lum;
      if (lum < 120) darkCore += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesBorder = true;
      if (x > 0 && !vis[p - 1] && lums[p - 1] < 168) {
        vis[p - 1] = 1;
        q[tl++] = p - 1;
      }
      if (x + 1 < width && !vis[p + 1] && lums[p + 1] < 168) {
        vis[p + 1] = 1;
        q[tl++] = p + 1;
      }
      if (y > 0 && !vis[p - width] && lums[p - width] < 168) {
        vis[p - width] = 1;
        q[tl++] = p - width;
      }
      if (y + 1 < height && !vis[p + width] && lums[p + width] < 168) {
        vis[p + width] = 1;
        q[tl++] = p + width;
      }
    }

    if (touchesBorder) continue;
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (bh < 9 || bh > 36 || bw < 4 || bw > 34) continue;
    if (tl < 14 || fgSum / tl > 125 || darkCore / tl < 0.35) continue;
    if (insideExisting(minX, minY, bw, bh)) continue;

    // Require a light/white halo around the letter so we ignore solid artwork/hair strokes.
    let ringTotal = 0;
    let ringBright = 0;
    const rx0 = Math.max(0, minX - 3);
    const rx1 = Math.min(width - 1, maxX + 3);
    const ry0 = Math.max(0, minY - 3);
    const ry1 = Math.min(height - 1, maxY + 3);
    for (let x = rx0; x <= rx1; x++) {
      ringTotal += 2;
      if (lums[ry0 * width + x] >= 204) ringBright += 1;
      if (lums[ry1 * width + x] >= 204) ringBright += 1;
    }
    for (let y = ry0; y <= ry1; y++) {
      ringTotal += 2;
      if (lums[y * width + rx0] >= 204) ringBright += 1;
      if (lums[y * width + rx1] >= 204) ringBright += 1;
    }
    if (ringTotal < 16 || ringBright / ringTotal < 0.38) continue;

    candidates.push({
      x: minX,
      y: minY,
      w: bw,
      h: bh,
      cx: minX + bw * 0.5,
      cy: minY + bh * 0.5,
      pixels: q.slice(0, tl),
    });
  }

  if (candidates.length < 4) return [];

  // Union-find single-line uniform-height SFX letter runs (tolerant of slight tilt & crossing lines).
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
      const maxH = Math.max(a.h, b.h);
      const minH = Math.min(a.h, b.h);
      if (maxH / Math.max(1, minH) > 1.38) continue;
      const gapX = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
      const dy = Math.abs(a.cy - b.cy);
      if (gapX <= maxH * 0.72 && dy <= maxH * 0.55) {
        unite(i, j);
      }
    }
  }

  const groups = new Map();
  for (let i = 0; i < candidates.length; i++) {
    const r = find(i);
    const list = groups.get(r);
    if (list) list.push(candidates[i]);
    else groups.set(r, [candidates[i]]);
  }

  const sfxClusters = [];
  for (const grp of groups.values()) {
    if (grp.length < 4 || grp.length > 16) continue;
    grp.sort((a, b) => a.cx - b.cx);
    const hs = grp.map((b) => b.h).sort((a, b) => a - b);
    const medH = hs[hs.length >> 1];
    const minX = Math.min(...grp.map((b) => b.x));
    const minY = Math.min(...grp.map((b) => b.y));
    const maxX = Math.max(...grp.map((b) => b.x + b.w));
    const maxY = Math.max(...grp.map((b) => b.y + b.h));
    const cw = maxX - minX;
    const ch = maxY - minY;
    if (cw < medH * 2.2 || ch > medH * 3.0) continue;

    // Linear regression on glyph centers to estimate baseline tilt angleDeg.
    let sx = 0;
    let sy = 0;
    for (const b of grp) {
      sx += b.cx;
      sy += b.cy;
    }
    const mx = sx / grp.length;
    const my = sy / grp.length;
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    for (const b of grp) {
      const dx = b.cx - mx;
      const dy = b.cy - my;
      sxx += dx * dx;
      sxy += dx * dy;
      syy += dy * dy;
    }
    const slope = sxx > 1 ? sxy / sxx : 0;
    const r2 = sxx > 1 && syy > 1 ? (sxy * sxy) / (sxx * syy) : 1;
    let angleDeg = (Math.atan(slope) * 180) / Math.PI;
    if (Math.abs(angleDeg) > 24) continue;
    if (Math.abs(angleDeg) < 2.5 || r2 < 0.7) angleDeg = 0;

    sfxClusters.push({
      mode: "dark-on-light",
      isMargin: true,
      bgId: 0,
      x: minX,
      y: minY,
      w: cw,
      h: ch,
      medH,
      capH: hs[Math.min(hs.length - 1, Math.floor(hs.length * 0.85))],
      angleDeg: Math.round(angleDeg * 10) / 10,
      blobs: grp,
    });
  }
  return sfxClusters;
}

function normalizeSfxToken(tok) {
  return tok.toLowerCase().replace(/(.)\1{2,}$/g, "$1$1");
}

function isLikelySfx(text, isOpenPanel) {
  if (/^\s*sfx\s*[:\-]/i.test(text)) return true;
  if (CJK.test(text)) return false;
  const tokens = text.match(/[A-Za-z-]+/g) || [];
  if (!tokens.length) return false;
  const norm = tokens.map(normalizeSfxToken);
  const dict = isOpenPanel ? PANEL_SFX_WORDS : PURE_SFX_WORDS;
  if (tokens.length <= 2 && norm.every((t) => dict.has(t) || dict.has(t.replace(/(.)\1+$/g, "$1")))) {
    return true;
  }
  // Open-panel single ALL-CAPS word with no sentence punctuation is almost always an SFX (e.g. "FRET", "WHUMF").
  if (isOpenPanel && tokens.length === 1 && !/[.!?…]/.test(text) && text === text.toUpperCase()) {
    return true;
  }
  // Open-panel mixed katakana/artwork noise next to an English SFX (e.g. "O 4 PAN AT WHUME").
  if (isOpenPanel && norm.some((t) => PURE_SFX_WORDS.has(t))) {
    return true;
  }
  return false;
}

// Strip artwork-induced OCR noise lines/tokens (e.g. "\ \ | | / / _ ->4") before text joining and box tightening.
// Also preserves clean comic-font words (e.g. "WON'T", "COULDN'T.", "DO~") inside enclosed bubbles even when
// Tesseract LSTM reports low confidence on apostrophes or tildes.
function sanitizeClusterWords(words, isMargin = false) {
  const lineMap = new Map();
  for (const w of words) {
    const list = lineMap.get(w.line);
    if (list) list.push(w);
    else lineMap.set(w.line, [w]);
  }

  // Check if this enclosed bubble contains at least one strong English word so standalone
  // italic capital "I" misread by Tesseract as "|" or "/" can be recovered instead of dropped.
  const hasStrongLatinWord =
    !isMargin &&
    words.some((w) => {
      const m = w.text.match(/[A-Za-z]/g) || [];
      return m.length >= 3 && w.confidence >= 55;
    });

  let totalRaw = 0;
  let totalGarbage = 0;
  const cleanWords = [];

  for (const rawLine of lineMap.values()) {
    let lineGarbage = 0;
    const kept = [];
    for (let wi = 0; wi < rawLine.length; wi++) {
      const w = rawLine[wi];
      totalRaw += 1;
      // Repair italic capital "I" misread as standalone "|" or "/" inside enclosed English bubbles,
      // but never convert a trailing "|" at the right edge of a multi-word line (curved bubble border).
      const isTrailingEdgeBar = rawLine.length >= 2 && wi === rawLine.length - 1;
      if (hasStrongLatinWord && /^[|/]$/.test(w.text) && w.confidence >= 30 && !isTrailingEdgeBar) {
        kept.push({ ...w, text: "I", confidence: Math.max(w.confidence, 65) });
        continue;
      }
      // Repair italic-Y misread as "»" inside English words (e.g. "DA»." -> "DAY.").
      const normalizedText = w.text.replace(/([A-Za-z])»/g, (_, ch) =>
        ch === ch.toLowerCase() ? `${ch}y` : `${ch}Y`,
      );
      const gMatches = normalizedText.match(GARBAGE_SYMBOLS) || [];
      const lMatches = normalizedText.match(LETTER_OR_CJK) || [];
      const isGarbage =
        gMatches.length > 0 && (lMatches.length === 0 || gMatches.length / normalizedText.length >= 0.35);
      if (isGarbage) {
        totalGarbage += 1;
        lineGarbage += 1;
        continue;
      }
      const trimmed = normalizedText.replace(EDGE_GARBAGE, "").trim();
      if (!trimmed) {
        totalGarbage += 1;
        lineGarbage += 1;
        continue;
      }
      const trimmedLetters = trimmed.match(LETTER_OR_CJK) || [];
      const trimmedNoPunct = trimmed.replace(NORMAL_PUNCT, "");
      const letterRatio = trimmedNoPunct.length ? trimmedLetters.length / trimmedNoPunct.length : 0;

      // Filter low-confidence words unless they are genuine letter-rich words inside an enclosed bubble.
      if (w.confidence < MIN_OCR_CONFIDENCE) {
        const allowLowConfComicWord =
          !isMargin &&
          !CJK.test(trimmed) &&
          ((trimmedLetters.length >= 3 && letterRatio >= 0.72 && (w.confidence >= 28 || /['’”\-~]/.test(trimmed))) ||
            (trimmedLetters.length >= 2 && /['’”~]/.test(trimmed) && w.confidence >= 20 && letterRatio >= 0.72));
        if (!allowLowConfComicWord) {
          totalGarbage += 1;
          lineGarbage += 1;
          continue;
        }
      }

      const isWeakStray =
        !CJK.test(trimmed) &&
        trimmedLetters.length <= 1 &&
        w.confidence < 72 &&
        !/^[IaA0-9]$/.test(trimmedNoPunct);
      if (isWeakStray) {
        totalGarbage += 1;
        lineGarbage += 1;
        continue;
      }
      kept.push(trimmed === w.text ? w : { ...w, text: trimmed });
    }

    const pollutedLine = lineGarbage >= 2 && lineGarbage / rawLine.length >= 0.45;
    if (pollutedLine) {
      // On heavily stroke-polluted lines, only keep strong real words (>= 3 letters, solid confidence).
      for (const w of kept) {
        const letters = w.text.match(LETTER_OR_CJK) || [];
        if (letters.length >= 3 && w.confidence >= 50) cleanWords.push(w);
      }
    } else {
      cleanWords.push(...kept);
    }
  }

  // Compute effective confidence: inside enclosed bubbles with at least one high-confidence word,
  // avoid penalizing clean alpha contractions/stylized words (e.g. "WON'T", "COULDN'T.") where LSTM outputs conf ~ 0..30.
  const maxConf = cleanWords.reduce((m, w) => Math.max(m, w.confidence), 0);
  const effectiveConfidence = cleanWords.length
    ? Math.round(
        cleanWords.reduce((sum, w) => {
          let c = w.confidence;
          if (!isMargin && maxConf >= 75 && c < 55) {
            const noPunct = w.text.replace(NORMAL_PUNCT, "");
            const letters = noPunct.match(LETTER_OR_CJK) || [];
            if (letters.length >= 3 && noPunct.length > 0 && letters.length / noPunct.length >= 0.85) {
              c = 55;
            }
          }
          return sum + c;
        }, 0) / cleanWords.length,
      )
    : 0;

  return {
    cleanWords,
    effectiveConfidence,
    rawNoiseRatio: totalRaw ? totalGarbage / totalRaw : 0,
  };
}

function isPlausibleText(text, confidence, isMargin = false, style = "normal", rawNoiseRatio = 0) {
  const compact = text.replace(/\s+/g, "");
  if (!compact) return false;
  const letters = compact.match(LETTER_OR_CJK) || [];
  if (!letters.length) return false;
  if (rawNoiseRatio >= 0.62) return false;
  // Reject low-confidence artwork/SFX hallucinations (e.g. "www", "hokpack", "Lokoth", "Sp LSH LS").
  if (confidence < 72 && (isMargin || style === "halo" || letters.length <= 14)) return false;
  if (/^([a-zA-Z])\1{2,}$/.test(compact) && confidence < 82) return false;
  // Enclosed speech bubbles with an adjacent manga icon (e.g. anger vein next to "It's cold!!")
  // may have 1-2 noisy symbol tokens; allow when solid words remain with good confidence.
  if (rawNoiseRatio >= 0.42 && letters.length < 18) {
    const strongEnclosed = !isMargin && letters.length >= 6 && confidence >= 65 && rawNoiseRatio < 0.58;
    if (!strongEnclosed) return false;
  }
  const remGarbage = (compact.match(GARBAGE_SYMBOLS) || []).length;
  if (remGarbage / compact.length > 0.08) return false;
  const isCjk = CJK.test(compact);
  let minConf = isMargin ? 68 : isCjk ? 50 : letters.length >= 6 && style === "normal" ? 52 : 60;
  if (isMargin && rawNoiseRatio > 0.2) minConf = Math.max(minConf, 72);
  if (style === "outlined") minConf = Math.max(minConf, letters.length <= 5 ? 84 : 72);
  if (confidence < minConf) return false;
  const withoutPunct = compact.replace(NORMAL_PUNCT, "");
  if (!withoutPunct.length || letters.length / withoutPunct.length < 0.72) return false;
  if (!isCjk) {
    // Reject artwork/face hallucinations with unbalanced brackets or dashes on short strings (e.g. "n fer —)").
    if (letters.length < 10) {
      const openParens = (compact.match(/[(\[{]/g) || []).length;
      const closeParens = (compact.match(/[)\]}]/g) || []).length;
      if (openParens !== closeParens) return false;
      const wordToks = text.match(/[A-Za-z\u00c0-\u024f]+/g) || [];
      const hasInvalidSingleLetter = wordToks.some((tok) => tok.length === 1 && !/^[iaIA]$/.test(tok));
      if (hasInvalidSingleLetter && letters.length <= 6) return false;
    }
    // Reject single-letter artwork hallucinations (e.g. open mouth read as "Q"),
    // while allowing valid punctuated interjections ("I...", "A...") inside enclosed bubbles.
    if (letters.length <= 1) {
      const only = letters[0].toLowerCase();
      const minSingleConf = isMargin ? 88 : 55;
      if (!((only === "i" || only === "a") && /[!?….]/.test(compact) && confidence >= minSingleConf)) return false;
    }
    // Reject short gibberish on enclosed artwork (e.g. "OY :- NI" on belt/pants) unless every token is a real short word.
    const hasRealWord = /[A-Za-z\u00c0-\u024f]{3,}/.test(text);
    if (!hasRealWord) {
      if (/[:;]/.test(text)) return false;
      const tokens = text.match(/[A-Za-z\u00c0-\u024f]+/g) || [];
      if (!tokens.length || !tokens.every((tok) => VALID_SHORT_WORDS.has(tok.toLowerCase()))) return false;
      const minShortConf = isMargin ? 85 : /[.!?…]/.test(compact) ? 55 : 78;
      if (confidence < minShortConf) return false;
    }
  }
  if (isMargin && letters.length < 4 && confidence < 85) return false;
  return true;
}

function tightenClusterToWords(cluster, words, pad, scale) {
  const goodWords = words.filter((w) => {
    const clean = w.text.replace(NORMAL_PUNCT, "");
    return Boolean(clean.match(LETTER_OR_CJK));
  });
  const active = goodWords.length ? goodWords : words;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const w of active) {
    const x0 = cluster.x + w.x / scale - pad;
    const y0 = cluster.y + w.y / scale - pad;
    const x1 = cluster.x + (w.x + w.width) / scale - pad;
    const y1 = cluster.y + (w.y + w.height) / scale - pad;
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (x1 > maxX) maxX = x1;
    if (y1 > maxY) maxY = y1;
  }
  const margin = Math.max(4, Math.round(cluster.medH * 0.55));
  const keptBlobs = cluster.blobs.filter(
    (b) =>
      b.x + b.w >= minX - margin &&
      b.x <= maxX + margin &&
      b.y + b.h >= minY - margin &&
      b.y <= maxY + margin,
  );
  if (!keptBlobs.length) return cluster;
  const fx = Math.min(...keptBlobs.map((b) => b.x));
  const fy = Math.min(...keptBlobs.map((b) => b.y));
  const fmaxX = Math.max(...keptBlobs.map((b) => b.x + b.w));
  const fmaxY = Math.max(...keptBlobs.map((b) => b.y + b.h));
  return {
    ...cluster,
    x: fx,
    y: fy,
    w: fmaxX - fx,
    h: fmaxY - fy,
    blobs: keptBlobs,
  };
}

function overlapRatio(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const minArea = Math.min(a.width * a.height, b.width * b.height);
  return minArea > 0 ? inter / minArea : 0;
}

function groupFallbackBubbles(words) {
  const lineMap = new Map();
  for (const word of words) {
    if (word.height > 110 || word.width > 400) continue;
    const bucket = lineMap.get(word.line);
    if (bucket) bucket.push(word);
    else lineMap.set(word.line, [word]);
  }
  const lines = [];
  for (const bucket of lineMap.values()) {
    const text = joinWords([...bucket].sort((a, b) => a.word - b.word)).trim();
    if (!text) continue;
    const minX = Math.min(...bucket.map((w) => w.x));
    const minY = Math.min(...bucket.map((w) => w.y));
    const maxX = Math.max(...bucket.map((w) => w.x + w.width));
    const maxY = Math.max(...bucket.map((w) => w.y + w.height));
    lines.push({
      text,
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
      confSum: bucket.reduce((sum, w) => sum + w.confidence, 0),
      count: bucket.length,
    });
  }

  const parent = lines.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const unite = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i];
    for (let j = i + 1; j < lines.length; j++) {
      const b = lines[j];
      const lineH = Math.max(a.height, b.height, 12);
      const gapY = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height));
      const gapX = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width));
      if (gapY <= lineH * 0.85 && gapX <= lineH * 0.8) unite(i, j);
    }
  }

  const clusters = new Map();
  for (let i = 0; i < lines.length; i++) {
    const root = find(i);
    const list = clusters.get(root);
    if (list) list.push(lines[i]);
    else clusters.set(root, [lines[i]]);
  }

  const bubbles = [];
  for (const cluster of clusters.values()) {
    cluster.sort((a, b) => a.y - b.y || a.x - b.x);
    const text = cluster.map((l) => l.text).join(CJK.test(cluster[0].text) ? "\n" : " ").trim();
    const totalWords = cluster.reduce((sum, l) => sum + l.count, 0);
    const confidence = Math.round(cluster.reduce((sum, l) => sum + l.confSum, 0) / totalWords);
    if (!isPlausibleText(text, confidence)) continue;
    const minX = Math.min(...cluster.map((l) => l.x));
    const minY = Math.min(...cluster.map((l) => l.y));
    const maxX = Math.max(...cluster.map((l) => l.x + l.width));
    const maxY = Math.max(...cluster.map((l) => l.y + l.height));
    const lineHeights = cluster.map((l) => l.height).sort((a, b) => a - b);
    const glyphHeight = Math.round(lineHeights[lineHeights.length >> 1] || 14);
    bubbles.push({
      text,
      x: Math.round(minX),
      y: Math.round(minY),
      width: Math.round(maxX - minX),
      height: Math.round(maxY - minY),
      glyphHeight,
      weight: "normal",
      isLarge: false,
      confidence,
      style: "normal",
    });
  }
  return bubbles.sort((a, b) => a.y - b.y || a.x - b.x);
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

// Heuristic filter to skip non-dialogue wall posters, stickers, and clipped background signs
// (e.g. mixed giant title + tiny credit print on screentone posters, or clipped lowercase wall words).
function isLikelyPosterOrSign(cluster, tight, text, confidence, style, isOpenPanel, rawNoiseRatio) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return true;
  if (CJK.test(trimmed)) return false;

  const words = trimmed.split(/\s+/).filter(Boolean);
  const alphaOnly = trimmed.replace(/[^A-Za-z]/g, "");

  // Clipped 1-word all-lowercase fragment (e.g. "ace" from a wall sign "Place" partially covered by hair).
  // Genuine English manga speech bubbles are uppercase or capitalized, except rare interjections.
  const COMMON_LOWER_INTERJECTIONS = /^(yes|no|oh|ah|ok|uh|hm|hmm|hey|why|who|huh|wow|ugh|tsk|oof|heh|eh|um|ow|ya|yo|ha|hi|me|my|so|do|go|up|in|on|it|is|if|or|to|we|he|be|by|at|as|an|of|no\.|oh\.|ok\.|hm\.)$/;
  if (
    words.length === 1 &&
    alphaOnly.length >= 2 &&
    alphaOnly.length <= 5 &&
    trimmed === trimmed.toLowerCase() &&
    !COMMON_LOWER_INTERJECTIONS.test(alphaOnly) &&
    (isOpenPanel || style === "halo" || (tight.w <= 65 && tight.h <= 65))
  ) {
    return true;
  }

  // Only inspect non-enclosed / halo / screentone surfaces for poster signatures.
  if (style !== "halo" && !isOpenPanel) return false;

  // Measure glyph height spread inside the cluster: wall posters mix large display titles with
  // tiny credits/subtitles, whereas manga narration uses a uniform font height.
  const heights = (tight.blobs || [])
    .filter((b) => b.h >= 4 && b.w >= 2)
    .map((b) => b.h)
    .sort((a, b) => a - b);
  let heightSpread = 1;
  if (heights.length >= 6) {
    const p25 = Math.max(1, heights[Math.floor(heights.length * 0.25)]);
    const p90 = heights[Math.min(heights.length - 1, Math.floor(heights.length * 0.9))];
    heightSpread = p90 / p25;
  }

  // Shaded/screentone poster with mixed display + tiny credit text and degraded OCR confidence.
  if (style === "halo" && heightSpread >= 2.05 && confidence < 89) return true;
  // Hand-drawn/noisy poster text over illustrations (e.g. mascot + promo copy, low conf or noisy).
  if (style === "halo" && confidence < 85 && (rawNoiseRatio >= 0.12 || /\d{3,}/.test(trimmed) || words.length >= 4)) {
    return true;
  }
  return false;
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
    const isCompactBg = domBg > 0 && domArea >= 260 && domArea <= width * height * 0.16;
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

function buildClusterFromAiRegion(region, lums, darkPass, lightPass, width, height) {
  const tb = region.textBox;
  const bb = region.bubbleBox;
  const x0 = Math.max(0, Math.min(width - 1, Math.max(bb.x, tb.x - 2)));
  const y0 = Math.max(0, Math.min(height - 1, Math.max(bb.y, tb.y - 2)));
  const x1 = Math.max(x0 + 1, Math.min(width - 1, Math.min(bb.x + bb.w - 1, tb.x + tb.w + 2)));
  const y1 = Math.max(y0 + 1, Math.min(height - 1, Math.min(bb.y + bb.h - 1, tb.y + tb.h + 2)));
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;

  // Estimate polarity (dark-on-light vs light-on-dark) from interior luminance distribution.
  let sampleTotal = 0;
  let darkPx = 0;
  let brightPx = 0;
  const bgVotesDark = new Map();
  const bgVotesLight = new Map();
  const step = Math.max(1, Math.floor(Math.max(rw, rh) / 96));
  for (let y = y0; y <= y1; y += step) {
    const row = y * width;
    for (let x = x0; x <= x1; x += step) {
      const p = row + x;
      const lum = lums[p];
      sampleTotal += 1;
      if (lum < 120) darkPx += 1;
      if (lum >= 185) brightPx += 1;
      const dId = darkPass.bgId[p];
      if (dId > 0) bgVotesDark.set(dId, (bgVotesDark.get(dId) || 0) + 1);
      const lId = lightPass.bgId[p];
      if (lId > 0) bgVotesLight.set(lId, (bgVotesLight.get(lId) || 0) + 1);
    }
  }
  const isLightOnDark = sampleTotal > 0 && darkPx / sampleTotal >= 0.52 && brightPx / sampleTotal >= 0.08;
  const mode = isLightOnDark ? "light-on-dark" : "dark-on-light";

  let domBg = 0;
  let domVotes = 0;
  const votes = isLightOnDark ? bgVotesLight : bgVotesDark;
  for (const [id, cnt] of votes) {
    if (cnt > domVotes) {
      domVotes = cnt;
      domBg = id;
    }
  }
  const bgAreaMap = isLightOnDark ? lightPass.bgArea : darkPass.bgArea;
  const bgA = bgAreaMap?.[domBg] || 0;
  const isCompactBg = domBg > 0 && bgA > 0 && bgA <= width * height * 0.14;

  // Extract glyph blobs strictly inside [x0..x1, y0..y1] matching the region polarity.
  const visited = new Uint8Array(rw * rh);
  const qx = new Int32Array(rw * rh);
  const qy = new Int32Array(rw * rh);
  const blobs = [];
  const maxBlobW = Math.max(48, Math.round(rw * 0.88));
  const maxBlobH = Math.max(48, Math.round(rh * 0.88));

  const isInk = (lum) => (isLightOnDark ? lum >= 165 : lum < 178);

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
      // Skip giant border/frame strokes or curved bubble outlines crossing the ROI perimeter.
      if (bw > maxBlobW && bh > maxBlobH) continue;
      if (continuesOutside && (bw >= 12 || bh >= 12 || tl >= 45)) continue;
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

  for (const line of paddleLines) {
    const cx = line.x + line.w * 0.5;
    const cy = line.y + line.h * 0.5;
    const lineArea = Math.max(1, line.w * line.h);
    let bestIdx = -1;
    let bestCov = 0;
    let bestArea = Infinity;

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
      if (cov > bestCov + 0.05 || (Math.abs(cov - bestCov) <= 0.05 && area < bestArea)) {
        bestCov = cov;
        bestArea = area;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) assigned[bestIdx].push(line);
  }
  return assigned;
}

export async function ocrImage({ dataUrl, sourceLang, bubblesOnly = false, engineMode = "local" }) {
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

  const img = await loadDataUrl(dataUrl);
  const { canvas, ctx, width, height, scale } = drawScaledCanvas(img);
  if (!width || !height) return { bubbles: [], rawText: "", inpaintDataUrl: null, sourceWidth: 0, sourceHeight: 0 };

  const { data } = ctx.getImageData(0, 0, width, height);
  const total = width * height;
  const lums = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    lums[i] = (data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >> 8;
  }

  const darkPass = detectByPolarity(data, lums, width, height, "dark-on-light");
  const lightPass = detectByPolarity(data, lums, width, height, "light-on-dark");

  let paddleLines = null;
  try {
    paddleLines = await detectPageLines(canvas, width, height);
  } catch {
    paddleLines = null;
  }

  let allClusters = [];
  let aiRegions = null;
  if (useAiBubbleEngine) {
    try {
      aiRegions = await detectComicBubbles(canvas, width, height, { bubblesOnly });
    } catch (err) {
      console.warn("[manga-translator] ONNX bubble detector failed, falling back to heuristic:", err);
      aiRegions = null;
    }
  }

  if (aiRegions) {
    const assignedLines = assignPaddleLinesToAiRegions(paddleLines, aiRegions);
    for (let i = 0; i < aiRegions.length; i++) {
      const region = aiRegions[i];
      const regionLines = assignedLines[i];
      const bb = region.bubbleBox;

      // Expand textBox to cover ALL PaddleOCR DBNet lines inside bubbleBox so partial
      // text_bubble detections never chop off bottom/top dialogue lines.
      let effectiveTextBox = region.textBox;
      if (regionLines.length) {
        const safeInset = region.kind === "bubble" ? 2 : 0;
        const bx0 = Math.max(0, bb.x + safeInset);
        const by0 = Math.max(0, bb.y + safeInset);
        const bx1 = Math.min(width, bb.x + bb.w - safeInset);
        const by1 = Math.min(height, bb.y + bb.h - safeInset);
        let ux0 = region.hasTextDet ? region.textBox.x : Infinity;
        let uy0 = region.hasTextDet ? region.textBox.y : Infinity;
        let ux1 = region.hasTextDet ? region.textBox.x + region.textBox.w : -Infinity;
        let uy1 = region.hasTextDet ? region.textBox.y + region.textBox.h : -Infinity;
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
      const cluster = buildClusterFromAiRegion(expandedRegion, lums, darkPass, lightPass, width, height);
      // If DBNet missed lines inside an AI-detected bubble, synthesize a fallback crop box from textBox.
      if (!regionLines.length && region.kind === "bubble" && effectiveTextBox.w >= 12 && effectiveTextBox.h >= 12) {
        cluster.aiPaddleLines = [{ x: effectiveTextBox.x, y: effectiveTextBox.y, w: effectiveTextBox.w, h: effectiveTextBox.h }];
      } else {
        cluster.aiPaddleLines = regionLines;
      }
      allClusters.push(cluster);
    }
  } else {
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
      return !c.isMargin && bgA > 0 && bgA <= width * height * 0.14 ? 0 : 1;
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

  const processCluster = async (cluster) => {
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
      if (overlapsDark) return;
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
        const pRes = await recognizeClusterWithPaddle(canvas, activePaddleLines, cluster, {
          sourceLang,
          claimedLines,
          pageState,
        });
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
    if (skipCluster) return;

    if (!rawWords.length && allowTesseractFallback && !cluster.fromPaddleFallback) {
      const tess = await ensureTesseractWorker("6");
      crop = cropCluster(data, lums, width, height, cluster);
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
    }
    if (!rawWords.length) return;
    const { cleanWords: words, effectiveConfidence: confidence, rawNoiseRatio } = sanitizeClusterWords(
      rawWords,
      cluster.isMargin,
    );
    if (!words.length) return;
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
    const isOpenPanel = isAiSpeechBubble
      ? false
      : cluster.isMargin ||
        (cluster.mode === "dark-on-light" &&
          (bgAreaVal > clusterArea * 8 ||
            (bgAreaVal > width * height * 0.11 && bgAreaVal > clusterArea * 2.0)));
    if (cluster.fromPaddleFallback) {
      const enclosedFallback = !cluster.isMargin && !isOpenPanel;
      const minConf = enclosedFallback ? 68 : 84;
      const maxNoise = enclosedFallback ? 0.22 : 0.12;
      if (confidence < minConf || rawNoiseRatio >= maxNoise) return;
    }
    if (isLikelySfx(text, isOpenPanel)) return;
    // Reject katakana/artwork noise misread as short words + digits in open panels (e.g. "wer 7. wer 7").
    if (isOpenPanel && /\b[A-Za-z]{1,4}\s+\d\b/.test(text) && confidence < 86) return;
    if (!isPlausibleText(text, confidence, isOpenPanel, style, rawNoiseRatio)) return;

    const tight = tightenClusterToWords(cluster, words, crop.pad, crop.scale);
    if (tight.mode === "dark-on-light") {
      style = isAiSpeechBubble && cluster.aiScore >= 0.65
        ? "normal"
        : classifyDarkOnLight(lums, darkPass.bgId, darkPass.bgArea, width, height, tight);
    }

    // Always apply smart poster/sign filter first (skips wall posters, clipped signs, stickers),
    // trusting high-confidence AI speech bubble detections.
    if (!isAiSpeechBubble && isLikelyPosterOrSign(cluster, tight, text, confidence, style, isOpenPanel, rawNoiseRatio)) {
      return;
    }

    // Option 1: Strict "Speech Bubbles Only" mode keeps enclosed speech bubbles (normal white
    // or inverted black) and skips floating narration, wall posters, signs, and background text.
    if (bubblesOnly && !isAiSpeechBubble) {
      const isCompactBubbleBg =
        cluster.mode !== "dark-on-light" || !isOpenPanel || bgAreaVal <= width * height * 0.05;
      const isEnclosedBubble =
        !cluster.isMargin && isCompactBubbleBg && (style === "normal" || style === "inverted");
      if (!isEnclosedBubble) return;
    }

    // For clean enclosed bubbles, erase all original cluster blobs (including tiny ellipses "..." or
    // thin italic "I" that Tesseract may not emit a TSV box for) while keeping artwork/icons untouched.
    // Never expand open-panel non-bubble narrations across the panel background (prevents drifting onto artwork).
    const isTrulyEnclosed = isAiSpeechBubble || (!cluster.isMargin && !isOpenPanel);
    const inpaintStyle = style;
    let renderStyle = style;
    if (style === "halo" && analyzeOuterSurround(null, lums, width, height, tight).darkRatio >= 0.52) {
      renderStyle = "inverted";
      color = "#ffffff";
    }
    const eraseCluster =
      isTrulyEnclosed && inpaintStyle === "normal" && rawNoiseRatio < 0.36
        ? { ...tight, blobs: cluster.blobs }
        : tight;
    const bgMap = tight.mode === "dark-on-light" ? darkPass.bgId : lightPass.bgId;
    let box;
    if (isAiSpeechBubble && cluster.aiBubbleBox) {
      const ab = cluster.aiBubbleBox;
      const insetX = Math.min(18, Math.max(4, Math.round(ab.w * 0.1)));
      const insetY = Math.min(18, Math.max(4, Math.round(ab.h * 0.1)));
      const aiSafe = {
        x: Math.min(tight.x, ab.x + insetX),
        y: Math.min(tight.y, ab.y + insetY),
        width: Math.max(tight.w, ab.w - insetX * 2),
        height: Math.max(tight.h, ab.h - insetY * 2),
      };
      if (tight.mode === "dark-on-light" && inpaintStyle === "normal" && tight.bgId > 0) {
        const expanded = expandInsideBg(bgMap, width, height, tight);
        const cx1 = Math.max(ab.x + 2, expanded.x);
        const cy1 = Math.max(ab.y + 2, expanded.y);
        const cx2 = Math.min(ab.x + ab.w - 2, expanded.x + expanded.width);
        const cy2 = Math.min(ab.y + ab.h - 2, expanded.y + expanded.height);
        box = cx2 - cx1 >= Math.max(16, tight.w * 0.9) && cy2 - cy1 >= Math.max(14, tight.h * 0.9)
          ? { x: cx1, y: cy1, width: cx2 - cx1, height: cy2 - cy1 }
          : aiSafe;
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
    } else if (inpaintStyle === "halo" || !isTrulyEnclosed) {
      const padX = Math.min(6, Math.max(3, Math.round(tight.medH * 0.25)));
      const padY = Math.min(5, Math.max(2, Math.round(tight.medH * 0.2)));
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
      return;
    }

    const slant = estimateSlant(tight, width);
    const tightHeights = tight.blobs
      .filter((bl) => bl.h >= 5 || bl.w >= 5)
      .map((bl) => bl.h)
      .sort((a, b) => a - b);
    const tightMedH = tightHeights.length ? tightHeights[tightHeights.length >> 1] : tight.medH;
    const tightCapCandidates = tightHeights.filter((h) => h >= Math.max(5, tightMedH * 0.72));
    const tightCapH = tightCapCandidates.length
      ? tightCapCandidates[Math.min(tightCapCandidates.length - 1, Math.floor(tightCapCandidates.length * 0.85))]
      : tight.capH || tight.medH;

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
      shape: "rect",
      confidence,
      style: renderStyle,
      color,
    });
    accepted.push({
      cluster: eraseCluster,
      style: inpaintStyle,
      fillRgb,
      isOpenPanel,
      lineBoxes: paddleLineBoxes,
    });
    rawParts.push(text);
    // Commit claimed DBNet lines ONLY after the bubble is actually accepted so rejected
    // artwork clusters can never steal lines from a real enclosed speech bubble.
    for (const l of matchedPaddleLines) claimedLines.add(l);
  };

  for (const cluster of allClusters) {
    await processCluster(cluster);
  }

  // Second pass: recover any speech bubbles missed by the primary pass (e.g. narrow/small
  // 4-koma bubbles that scored below RT-DETR's 640px threshold, or irregular bubbles skipped by
  // connected-component clustering) using unclaimed PP-OCRv5 DBNet lines (960px).
  if (paddleLines?.length) {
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
    for (const cluster of fallbackClusters) {
      await processCluster(cluster);
    }
  }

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
          bubbles.splice(i, 1);
          accepted.splice(i, 1);
          rawParts.splice(i, 1);
        }
      }
    }
  }

  if (bubbles.length > 0) {
    // Refine enclosed bubble geometry with lobe-aware contour profiles before sorting.
    refineBubbleContours(lums, darkPass.bgId, darkPass.bgArea, width, height, accepted, bubbles);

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
    const inpaintDataUrl = buildInpaintDataUrl(
      data,
      lums,
      width,
      height,
      darkPass.bgId,
      darkPass.bgArea,
      lightPass.bgId,
      accepted,
    );
    return {
      bubbles,
      rawText: rawParts.join("\n"),
      inpaintDataUrl,
      sourceWidth: width,
      sourceHeight: height,
    };
  }

  // Silent/textless artwork spreads (e.g. full-bleed scenery) produce 0 clusters in both polarities:
  // never run Tesseract PSM 11 over pure artwork, which hallucinates katakana/dash noise on hatching.
  return {
    bubbles: [],
    rawText: "",
    inpaintDataUrl: null,
    sourceWidth: width,
    sourceHeight: height,
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "offscreen") return false;
  if (message.type === MESSAGE.OFFSCREEN_OCR) {
    ocrImage(message.payload)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  return false;
});

// Pre-warm detection and English recognition ONNX sessions in the background
// so the user's first page translation skips cold model initialization.
setTimeout(() => {
  ensurePaddleReady("en")
    .then(() => ensureBubbleDetectorReady())
    .catch(() => {});
}, 50);
