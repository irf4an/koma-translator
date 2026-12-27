import { addMetric, elapsedMetric } from "../shared/deep-profile.js";
import { liveResources } from "./live-google-resources.js";
// Hybrid Selective Local AI Inpainting using LaMa-Manga INT8 ONNX (Apache-2.0).
// Model: Liiesl/lama-manga-onnx-quant (lama-manga_int8.onnx, ~57 MB, derived from mayocream/lama-manga-onnx).
// Runs strictly on-device via onnxruntime-web (WebGPU) ONLY for complex non-bubble,
// textured/screentone, or colored regions; clean white bubbles and solid dark panels stay instant.

import { analyzeOuterSurround } from "./inpaint.js";

const LAMA_MODEL_ASSET = {
  localPath: "vendor/models/lama_manga_int8.onnx",
  remoteUrl: "https://huggingface.co/Liiesl/lama-manga-onnx-quant/resolve/main/lama-manga_int8.onnx",
};

const CACHE_NAME = "mt-lama-inpaint-v1";
const MODEL_SIZE = 512;
const DEFAULT_MAX_CROPS_PER_PAGE = 1;
const MAX_QUEUED_LAMA_TASKS = 2;

let lamaInitPromise = null;
let lamaSess = null;
let lamaUnavailable = false;
let lamaPrewarmScheduled = false;
let inputBuf = null;
let winMaskBuf = null;

// OCR-first priority scheduler: active offscreen OCR always runs ahead of background LaMa
// refinement, and pending LaMa tasks run LIFO (latest visible page first) with a 2-slot cap
// so rapid scrolling never builds a 10-second FIFO backlog.
let activeOcrCount = 0;
let ocrIdleWaiters = [];
let lamaBusy = false;
const pendingLamaTasks = [];

export function beginOcrActivity() {
  activeOcrCount += 1;
}

export function endOcrActivity() {
  activeOcrCount = Math.max(0, activeOcrCount - 1);
  if (activeOcrCount === 0 && ocrIdleWaiters.length) {
    const waiters = ocrIdleWaiters;
    ocrIdleWaiters = [];
    for (const wake of waiters) wake();
  }
}

function waitForOcrIdle() {
  if (activeOcrCount === 0) return Promise.resolve();
  return new Promise((resolve) => ocrIdleWaiters.push(resolve));
}

function scheduleLamaTask(fn, { priority = "high", live } = {}) {
  return new Promise((resolve) => {
    const task = { fn, resolve };
    if (live) {
      task.live = live;
      task.endWait = liveResources.queued(live, pendingLamaTasks.length);
    }
    if (priority === "high") pendingLamaTasks.unshift(task);
    else pendingLamaTasks.push(task);
    // Drop stale off-screen jobs beyond the 2-slot cap so they keep their fast Phase 1 inpaint.
    while (pendingLamaTasks.length > MAX_QUEUED_LAMA_TASKS) {
      const dropped = pendingLamaTasks.pop();
      dropped?.endWait?.(true);
      dropped?.resolve(null);
    }
    drainLamaQueue();
  });
}

async function drainLamaQueue() {
  if (lamaBusy) return;
  lamaBusy = true;
  try {
    while (pendingLamaTasks.length) {
      if (activeOcrCount) liveResources.setBlocker("ocr");
      await waitForOcrIdle();
      liveResources.setBlocker(null);
      const task = pendingLamaTasks.shift();
      if (!task) continue;
      task.endWait?.(false);
      liveResources.setBlocker("task");
      let result = null;
      try {
        result = await task.fn();
      } catch {
        if (task.live) task.live.error = 1;
        result = null;
      }
      liveResources.setBlocker(null);
      task.resolve(result);
    }
  } finally {
    lamaBusy = false;
  }
}

function runtimeUrl(path) {
  return typeof chrome !== "undefined" && chrome?.runtime?.getURL ? chrome.runtime.getURL(path) : path;
}

async function fetchModelBuffer({ localPath, remoteUrl }) {
  try {
    const localRes = await fetch(runtimeUrl(localPath));
    if (localRes.ok) return await localRes.arrayBuffer();
  } catch {}

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(remoteUrl);
      if (hit && hit.ok) return await hit.arrayBuffer();
      const netRes = await fetch(remoteUrl);
      if (!netRes.ok) throw new Error(`HTTP ${netRes.status}`);
      await cache.put(remoteUrl, netRes.clone());
      return await netRes.arrayBuffer();
    } catch {}
  }

  const res = await fetch(remoteUrl);
  if (!res.ok) throw new Error(`Failed loading ${localPath}: HTTP ${res.status}`);
  return await res.arrayBuffer();
}

async function hasWebGpuAdapter() {
  if (typeof navigator === "undefined" || !navigator.gpu) return false;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter || adapter.isFallbackAdapter) return false;
    return true;
  } catch {
    return false;
  }
}

export async function ensureLamaReady() {
  if (lamaUnavailable) return null;
  if (lamaSess) return lamaSess;
  if (lamaInitPromise) return lamaInitPromise;
  lamaInitPromise = (async () => {
    const ort = globalThis.ort;
    if (!ort) {
      lamaUnavailable = true;
      return null;
    }
    const gpuOk = await hasWebGpuAdapter();
    if (!gpuOk) {
      // Single-threaded WASM takes ~19s per 512x512 crop for LaMa; skip on CPU-only devices
      // so fast local inpainting stays responsive instead of stalling page translation.
      lamaUnavailable = true;
      console.info("[manga-translator] WebGPU unavailable; falling back to fast local inpainting.");
      return null;
    }
    ort.env.wasm.wasmPaths = runtimeUrl("vendor/ort/");
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    const buf = await fetchModelBuffer(LAMA_MODEL_ASSET);
    lamaSess = await ort.InferenceSession.create(buf, {
      executionProviders: ["webgpu"],
      graphOptimizationLevel: "all",
    });
    return lamaSess;
  })().catch((err) => {
    lamaInitPromise = null;
    console.warn("[manga-translator] LaMa-Manga ONNX init failed; using fast inpainting:", err);
    return null;
  });
  return lamaInitPromise;
}

export function scheduleLamaPrewarm(delayMs = 800) {
  if (lamaPrewarmScheduled || lamaSess || lamaInitPromise || lamaUnavailable) return;
  lamaPrewarmScheduled = true;
  setTimeout(async () => {
    await waitForOcrIdle();
    ensureLamaReady().catch(() => {});
  }, delayMs);
}

// Inspect non-glyph background pixels inside a "normal" bubble to catch misclassified
// busy artwork, screentone, or colored manhwa/manhua panels before they get painted pure white.
export function inspectNormalBackground(data, lums, width, height, cluster) {
  const pad = Math.min(8, Math.max(4, Math.round((cluster.medH || 16) * 0.35)));
  const x0 = Math.max(0, cluster.x - pad);
  const y0 = Math.max(0, cluster.y - pad);
  const x1 = Math.min(width - 1, cluster.x + cluster.w + pad);
  const y1 = Math.min(height - 1, cluster.y + cluster.h + pad);
  const lw = x1 - x0 + 1;
  const lh = y1 - y0 + 1;
  const nearGlyph = new Uint8Array(lw * lh);

  for (const blob of cluster.blobs || []) {
    const pixels = blob.pixels || [];
    for (let k = 0; k < pixels.length; k++) {
      const p = pixels[k];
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

  const sampledLums = [];
  let nonWhite = 0;
  let colored = 0;
  const cx = (x0 + x1) * 0.5;
  const cy = (y0 + y1) * 0.5;
  const rx = Math.max(1, (x1 - x0) * 0.5);
  const ry = Math.max(1, (y1 - y0) * 0.5);
  const clipOvalCorners = lw >= 28 && lh >= 28;
  const step = Math.max(1, Math.floor(Math.max(lw, lh) / 100));
  for (let y = y0; y <= y1; y += step) {
    const row = y * width;
    const lrow = (y - y0) * lw;
    const dyNorm = (y - cy) / ry;
    const dySq = dyNorm * dyNorm;
    for (let x = x0; x <= x1; x += step) {
      if (clipOvalCorners) {
        const dxNorm = (x - cx) / rx;
        if (dxNorm * dxNorm + dySq > 1.05) continue;
      }
      if (nearGlyph[lrow + (x - x0)]) continue;
      const p = row + x;
      const lum = lums[p];
      sampledLums.push(lum);
      if (lum < 228) nonWhite += 1;
      if (data) {
        const o = p * 4;
        const r = data[o];
        const g = data[o + 1];
        const b = data[o + 2];
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (chroma >= 24) colored += 1;
      }
    }
  }

  if (sampledLums.length < 20) {
    return { isBusyOrColored: false, nonWhiteRatio: 0, chromaRatio: 0, medianLum: 255 };
  }
  sampledLums.sort((a, b) => a - b);
  const medianLum = sampledLums[sampledLums.length >> 1];
  const nonWhiteRatio = nonWhite / sampledLums.length;
  const chromaRatio = colored / sampledLums.length;
  const isBusyOrColored = chromaRatio >= 0.12 || nonWhiteRatio >= 0.16 || medianLum < 228;
  return { isBusyOrColored, nonWhiteRatio, chromaRatio, medianLum };
}

// Hybrid Selective gate:
// - Clean white speech bubbles ("normal" on clean white) -> false (instant ~1ms fill)
// - Solid black panels ("inverted" or solid-dark "halo") -> false (instant ~1ms dark fill)
// - Artwork / screentone / colored / outlined / misclassified busy regions -> true (LaMa-Manga ONNX)
export function needsAiInpaint(data, lums, width, height, item) {
  if (!item?.cluster) return false;
  const { cluster, style } = item;
  if (style === "inverted") {
    const surround = analyzeOuterSurround(data, lums, width, height, cluster);
    return !surround.isUniformDark;
  }
  if (style === "outlined") return true;
  if (style === "halo" || style === "sfx") {
    const surround = analyzeOuterSurround(data, lums, width, height, cluster);
    if (surround.whiteRatio >= 0.88 && surround.medianLum >= 246 && surround.darkRatio <= 0.02) return false;
    if (surround.darkRatio >= 0.52 && surround.isUniformDark) return false;
    return true;
  }
  if (style === "normal") {
    if (item._interiorMask?.enclosed && item._interiorMask.cleanWhiteInterior) return false;
    const bg = item._bgInfo || (item._bgInfo = inspectNormalBackground(data, lums, width, height, cluster));
    if (bg.isBusyOrColored) return true;
    if (item.isOpenPanel && bg.nonWhiteRatio >= 0.08) return true;
    return false;
  }
  return false;
}

// Build a tight per-letter + halo erase mask so LaMa reconstructs only the narrow
// lettering strokes and white/dark outlines while preserving intact surrounding artwork.
export function buildTightAiMask(data, lums, width, height, item) {
  const { cluster, style } = item;
  const medH = cluster.medH || 16;
  const glyphSet = new Set();
  for (const blob of cluster.blobs || []) {
    const pixels = blob.pixels || [];
    for (let k = 0; k < pixels.length; k++) glyphSet.add(pixels[k]);
  }

  const surround = analyzeOuterSurround(data, lums, width, height, cluster);
  const isLightText = style === "outlined" || style === "inverted" || cluster.mode === "light-on-dark";
  const isLightSubtleBg = surround.medianLum >= 175 && surround.darkRatio < 0.18;
  const isDarkTexturedBg = !isLightText && surround.medianLum < 165;
  const haloPad = isLightText
    ? Math.min(16, Math.max(7, Math.round(medH * 0.44)))
    : isLightSubtleBg
      ? Math.min(5, Math.max(3, Math.round(medH * 0.22)))
      : isDarkTexturedBg
        ? Math.min(14, Math.max(7, Math.round(medH * 0.42)))
        : Math.min(10, Math.max(5, Math.round(medH * 0.36)));
  const dilate = Math.min(5, Math.max(3, Math.round(medH * 0.16)));

  const x0 = Math.max(0, cluster.x - haloPad - dilate);
  const y0 = Math.max(0, cluster.y - haloPad - dilate);
  const x1 = Math.min(width - 1, cluster.x + cluster.w + haloPad + dilate);
  const y1 = Math.min(height - 1, cluster.y + cluster.h + haloPad + dilate);
  const lw = x1 - x0 + 1;
  const lh = y1 - y0 + 1;

  const dist = new Int16Array(lw * lh).fill(-1);
  const mask = new Uint8Array(lw * lh);
  const qx = new Int32Array(lw * lh);
  const qy = new Int32Array(lw * lh);
  let head = 0;
  let tail = 0;

  const interior = item?._interiorMask?.enclosed ? item._interiorMask : null;
  const inSafe = (gx, gy) =>
    !interior ||
    (gx >= interior.rx0 &&
      gx <= interior.rx1 &&
      gy >= interior.ry0 &&
      gy <= interior.ry1 &&
      interior.safe[(gy - interior.ry0) * interior.rw + (gx - interior.rx0)] === 1);

  const seedPixel = (gx, gy, d) => {
    if (gx < x0 || gx > x1 || gy < y0 || gy > y1) return;
    if (!inSafe(gx, gy)) return;
    const li = (gy - y0) * lw + (gx - x0);
    if (dist[li] !== -1) return;
    dist[li] = d;
    mask[li] = 1;
    qx[tail] = gx;
    qy[tail] = gy;
    tail += 1;
  };

  for (const p of glyphSet) {
    const px = p % width;
    const py = (p - px) / width;
    seedPixel(px, py, 0);
  }

  // Fallback if cluster has lineBoxes with glyphs missed by blob segmentation (e.g. hollow/thin/glowing strokes).
  if (Array.isArray(item.lineBoxes)) {
    const wantDark = !isLightText;
    const brightSeedLum = Math.max(135, Math.min(205, surround.medianLum + 48));
    const punctPadX = Math.min(22, Math.max(8, Math.round(medH * 0.55)));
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
          const lum = lums[row + gx];
          if ((wantDark && lum < 135) || (!wantDark && lum >= brightSeedLum)) {
            seedPixel(gx, gy, 0);
          }
        }
      }
    }
  }

  // BFS outward into bright white text halos (dark-on-light) or bright glow / dark outline (light-on-dark).
  const lightGlowMinLum = Math.min(185, surround.medianLum + 26);
  const isLightArt = surround.medianLum >= 120;
  while (head < tail) {
    const cx = qx[head];
    const cy = qy[head];
    head += 1;
    const cd = dist[(cy - y0) * lw + (cx - x0)];
    if (cd >= haloPad) continue;
    const minHaloLum = isLightSubtleBg
      ? 230
      : isDarkTexturedBg
        ? cd >= haloPad - 3
          ? Math.max(150, surround.medianLum + 32)
          : Math.max(170, surround.medianLum + 42)
        : cd >= haloPad - 2
          ? 195
          : 215;
    const neighbors = [
      [cx - 1, cy],
      [cx + 1, cy],
      [cx, cy - 1],
      [cx, cy + 1],
    ];
    for (const [nx, ny] of neighbors) {
      if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue;
      if (!inSafe(nx, ny)) continue;
      const li = (ny - y0) * lw + (nx - x0);
      if (dist[li] !== -1) continue;
      const lum = lums[ny * width + nx];
      const matchesOutline = isLightText
        ? isLightArt
          ? lum >= 195 || (cd <= 4 && lum < 110)
          : lum >= lightGlowMinLum
        : lum >= minHaloLum;
      if (!matchesOutline && cd >= 1) continue;
      dist[li] = cd + 1;
      mask[li] = 1;
      qx[tail] = nx;
      qy[tail] = ny;
      tail += 1;
    }
  }

  // Uniform morphological dilation (+dilate px) around the glyph+halo mask so anti-aliased
  // fringes and JPEG ringing are cleanly inside the hole for LaMa to rebuild.
  const dilated = mask.slice();
  for (let ly = 0; ly < lh; ly++) {
    for (let lx = 0; lx < lw; lx++) {
      if (!mask[ly * lw + lx]) continue;
      const ny0 = Math.max(0, ly - dilate);
      const ny1 = Math.min(lh - 1, ly + dilate);
      const nx0 = Math.max(0, lx - dilate);
      const nx1 = Math.min(lw - 1, lx + dilate);
      for (let ny = ny0; ny <= ny1; ny++) {
        const dy = ny - ly;
        const row = ny * lw;
        for (let nx = nx0; nx <= nx1; nx++) {
          const dx = nx - lx;
          if (dx * dx + dy * dy <= dilate * dilate + 1 && inSafe(x0 + nx, y0 + ny)) {
            dilated[row + nx] = 1;
          }
        }
      }
    }
  }

  let maskedPixels = 0;
  for (let i = 0; i < dilated.length; i++) {
    if (dilated[i]) maskedPixels += 1;
  }

  return { item, x0, y0, lw, lh, mask: dilated, maskedPixels };
}

// Group nearby AI-inpaint masks into compact 512x512 native-scale windows (1:1 whenever
// possible to avoid rescaling screentone dots), capped at maxCrops per page.
export function planLamaCrops(
  maskEntries,
  width,
  height,
  { maxCrops = DEFAULT_MAX_CROPS_PER_PAGE, cropSize = MODEL_SIZE, contextPad = 48 } = {},
) {
  if (!maskEntries.length) return [];

  // Sort largest masked blocks first so primary dialogue gets priority if capped.
  const sorted = [...maskEntries].sort((a, b) => b.maskedPixels - a.maskedPixels);
  const groups = [];

  for (const entry of sorted) {
    const ex0 = entry.x0;
    const ey0 = entry.y0;
    const ex1 = entry.x0 + entry.lw;
    const ey1 = entry.y0 + entry.lh;

    let merged = false;
    for (const g of groups) {
      const nx0 = Math.min(g.bx0, ex0);
      const ny0 = Math.min(g.by0, ey0);
      const nx1 = Math.max(g.bx1, ex1);
      const ny1 = Math.max(g.by1, ey1);
      if (nx1 - nx0 + contextPad * 2 <= cropSize && ny1 - ny0 + contextPad * 2 <= cropSize) {
        g.bx0 = nx0;
        g.by0 = ny0;
        g.bx1 = nx1;
        g.by1 = ny1;
        g.entries.push(entry);
        g.totalMasked += entry.maskedPixels;
        merged = true;
        break;
      }
    }
    if (!merged) {
      groups.push({
        bx0: ex0,
        by0: ey0,
        bx1: ex1,
        by1: ey1,
        entries: [entry],
        totalMasked: entry.maskedPixels,
      });
    }
  }

  groups.sort((a, b) => b.totalMasked - a.totalMasked);
  const selected = groups.slice(0, maxCrops);

  return selected.map((g) => {
    const bw = g.bx1 - g.bx0;
    const bh = g.by1 - g.by0;
    // Use native 1:1 512x512 window when block + context fits inside 512px (zero screentone blur);
    // only scale down when a huge free-text block exceeds 512px.
    const needed = Math.max(bw, bh) + contextPad * 2;
    const winSize = needed <= cropSize ? cropSize : needed;
    const cx = Math.round((g.bx0 + g.bx1) * 0.5);
    const cy = Math.round((g.by0 + g.by1) * 0.5);
    let wx0 = cx - Math.floor(winSize * 0.5);
    let wy0 = cy - Math.floor(winSize * 0.5);
    // Keep window inside page bounds whenever page is large enough.
    if (width >= winSize) {
      wx0 = Math.max(0, Math.min(width - winSize, wx0));
    } else {
      wx0 = Math.floor((width - winSize) * 0.5);
    }
    if (height >= winSize) {
      wy0 = Math.max(0, Math.min(height - winSize, wy0));
    } else {
      wy0 = Math.floor((height - winSize) * 0.5);
    }
    return {
      wx0,
      wy0,
      winSize,
      entries: g.entries,
    };
  });
}

function mirrorCoord(v, maxLen) {
  if (v >= 0 && v < maxLen) return v;
  if (maxLen <= 1) return 0;
  let m = v;
  while (m < 0 || m >= maxLen) {
    if (m < 0) m = -m;
    if (m >= maxLen) m = 2 * maxLen - 2 - m;
  }
  return Math.max(0, Math.min(maxLen - 1, m));
}

// Run LaMa-Manga ONNX on all planned crops and write ONLY the masked pixels (with 1px soft
// edge feathering) into `outRgba`. Returns the Set of accepted items handled by LaMa.
export async function runLamaInpaintCrops(data, lums, width, height, aiItems, outRgba, opts = {}) {
  const handled = new Set();
  if (!aiItems?.length) return handled;

  const { deep } = opts;
  const live = deep?.liveGoogle;
  const planStart = deep && performance.now();
  const maskEntries = aiItems
    .map((item) => buildTightAiMask(data, lums, width, height, item))
    .filter((entry) => entry.maskedPixels > 0);
  elapsedMetric(deep, "lamaPrep", planStart);
  if (!maskEntries.length) {
    if (live) live.emptyMask = 1;
    if (opts.googleWindow) opts.googleWindow.emptyMask = true;
    return handled;
  }

  const crops = planLamaCrops(maskEntries, width, height, opts);
  const plane = MODEL_SIZE * MODEL_SIZE;
  const inv255 = 1 / 255;

  const queuedAt = deep && performance.now();
  const cropOutputs = await scheduleLamaTask(async () => {
    elapsedMetric(deep, "lamaQueue", queuedAt);
    const lamaInitStart = deep && performance.now();
    const sess = await ensureLamaReady();
    elapsedMetric(deep, "lamaInit", lamaInitStart);
    if (live && !sess) live.noModel = 1;
    if (!sess) return null;
    const ort = globalThis.ort;
    if (!inputBuf) inputBuf = new Float32Array(4 * plane);
    const inName = sess.inputNames[0];
    const outName = sess.outputNames[0];
    const results = [];

    for (const crop of crops) {
      const idleStart = deep && performance.now();
      await waitForOcrIdle();
      elapsedMetric(deep, "lamaQueue", idleStart);
      if (live) elapsedMetric(live, "cropIdle", idleStart);
      const tensorStart = deep && performance.now();
      let masked = 0;
      const { wx0, wy0, winSize, entries } = crop;
      const scale = winSize / MODEL_SIZE;

      // Reuse a static 512x512 mask buffer on native 1:1 crops to avoid 256 KB churn per crop.
      const neededLen = winSize * winSize;
      let winMask;
      if (neededLen === plane) {
        if (!winMaskBuf) winMaskBuf = new Uint8Array(plane);
        winMaskBuf.fill(0);
        winMask = winMaskBuf;
      } else {
        winMask = new Uint8Array(neededLen);
      }
      for (const entry of entries) {
        for (let ly = 0; ly < entry.lh; ly++) {
          const wy = entry.y0 + ly - wy0;
          if (wy < 0 || wy >= winSize) continue;
          const wRow = wy * winSize;
          const eRow = ly * entry.lw;
          for (let lx = 0; lx < entry.lw; lx++) {
            if (!entry.mask[eRow + lx]) continue;
            const wx = entry.x0 + lx - wx0;
            if (wx < 0 || wx >= winSize) continue;
            winMask[wRow + wx] = 1;
          }
        }
      }

      for (let my = 0; my < MODEL_SIZE; my++) {
        const wy = scale === 1 ? my : Math.min(winSize - 1, Math.floor(my * scale));
        const gy = mirrorCoord(wy0 + wy, height);
        const srcRow = gy * width;
        const wRow = wy * winSize;
        const mRow = my * MODEL_SIZE;
        for (let mx = 0; mx < MODEL_SIZE; mx++) {
          const wx = scale === 1 ? mx : Math.min(winSize - 1, Math.floor(mx * scale));
          const gx = mirrorCoord(wx0 + wx, width);
          const isHole = winMask[wRow + wx] === 1;
          const idx = mRow + mx;
          if (isHole) {
            masked++;
            inputBuf[idx] = 0;
            inputBuf[plane + idx] = 0;
            inputBuf[2 * plane + idx] = 0;
            inputBuf[3 * plane + idx] = 1;
          } else {
            const o = (srcRow + gx) * 4;
            inputBuf[idx] = data[o] * inv255;
            inputBuf[plane + idx] = data[o + 1] * inv255;
            inputBuf[2 * plane + idx] = data[o + 2] * inv255;
            inputBuf[3 * plane + idx] = 0;
          }
        }
      }

      const inputTensor = new ort.Tensor("float32", inputBuf, [1, 4, MODEL_SIZE, MODEL_SIZE]);
      let res = null;
      let outData = null;
      addMetric(deep, "lamaCrops");
      addMetric(deep, "lamaPixels", plane);
      addMetric(deep, "maskPixels", masked);
      elapsedMetric(deep, "lamaPrep", tensorStart);
      // Only release lookahead on the last crop. Earlier crops still need
      // the OCR-idle barrier before they can submit the next GPU run.
      const finalWindow = crop === crops[crops.length - 1] ? opts.googleWindow : null;
      const runStart = deep && performance.now();
      let postStart;
      try {
        if (live) liveResources.setInference(live);
        const inference = sess.run({ [inName]: inputTensor });
        finalWindow?.submitted();
        res = await inference;
        postStart = deep && performance.now();
        if (live) liveResources.setInference(null);
        const outTensor = res[outName];
        const rawOut = outTensor?.data;
        if (rawOut && rawOut.length >= 3 * plane) {
          outData = new Float32Array(rawOut);
        } else if (live) live.invalidOutput = 1;
      } catch (err) {
        if (live) live.inferenceError = 1;
        if (opts.googleWindow) opts.googleWindow.failed = true;
        console.warn("[manga-translator] LaMa-Manga inference error on crop; falling back:", err);
      } finally {
        if (live && postStart == null) liveResources.setInference(null);
        finalWindow?.settled();
        inputTensor.dispose?.();
        res?.[outName]?.dispose?.();
      }
      if (deep) {
        const inferenceMs = (postStart ?? performance.now()) - runStart;
        addMetric(deep, "lamaRun", inferenceMs);
        if (opts.googleWindow) {
          const group = finalWindow?.hadOverlap ? "parallel" : "serial";
          addMetric(deep, group + "Crops");
          addMetric(deep, group + "Inference", inferenceMs);
        }
        if (postStart != null) elapsedMetric(deep, "lamaPost", postStart);
      }
      results.push({ crop, outData });
    }
    return results;
  }, { live });

  if (!cropOutputs) return handled;
  const compositeStart = deep && performance.now();

  for (const { crop, outData } of cropOutputs) {
    if (!outData) continue;
    const { wx0, wy0, winSize, entries } = crop;
    const scale = winSize / MODEL_SIZE;

    // Composite ONLY masked pixels (with 1px soft feather on mask boundary) back onto outRgba.
    for (const entry of entries) {
      for (let ly = 0; ly < entry.lh; ly++) {
        const gy = entry.y0 + ly;
        if (gy < 0 || gy >= height) continue;
        const wy = gy - wy0;
        if (wy < 0 || wy >= winSize) continue;
        const eRow = ly * entry.lw;
        const fmy = scale === 1 ? wy : Math.min(MODEL_SIZE - 1, (wy + 0.5) / scale - 0.5);
        const my0 = Math.max(0, Math.floor(fmy));
        const my1 = Math.min(MODEL_SIZE - 1, my0 + 1);
        const ty = scale === 1 ? 0 : Math.max(0, fmy - my0);

        for (let lx = 0; lx < entry.lw; lx++) {
          if (!entry.mask[eRow + lx]) continue;
          const gx = entry.x0 + lx;
          if (gx < 0 || gx >= width) continue;
          const wx = gx - wx0;
          if (wx < 0 || wx >= winSize) continue;

          // Check whether pixel is on the 1px outer perimeter of the mask for smooth edge feathering.
          const isEdge =
            lx === 0 ||
            ly === 0 ||
            lx === entry.lw - 1 ||
            ly === entry.lh - 1 ||
            !entry.mask[eRow + lx - 1] ||
            !entry.mask[eRow + lx + 1] ||
            !entry.mask[eRow - entry.lw + lx] ||
            !entry.mask[eRow + entry.lw + lx];

          let r;
          let g;
          let b;
          if (scale === 1) {
            const mIdx = wy * MODEL_SIZE + wx;
            r = Math.max(0, Math.min(255, Math.round(outData[mIdx] * 255)));
            g = Math.max(0, Math.min(255, Math.round(outData[plane + mIdx] * 255)));
            b = Math.max(0, Math.min(255, Math.round(outData[2 * plane + mIdx] * 255)));
          } else {
            const fmx = Math.min(MODEL_SIZE - 1, (wx + 0.5) / scale - 0.5);
            const mx0 = Math.max(0, Math.floor(fmx));
            const mx1 = Math.min(MODEL_SIZE - 1, mx0 + 1);
            const tx = Math.max(0, fmx - mx0);
            const i00 = my0 * MODEL_SIZE + mx0;
            const i10 = my0 * MODEL_SIZE + mx1;
            const i01 = my1 * MODEL_SIZE + mx0;
            const i11 = my1 * MODEL_SIZE + mx1;
            const w00 = (1 - tx) * (1 - ty);
            const w10 = tx * (1 - ty);
            const w01 = (1 - tx) * ty;
            const w11 = tx * ty;
            r = Math.max(0, Math.min(255, Math.round((outData[i00] * w00 + outData[i10] * w10 + outData[i01] * w01 + outData[i11] * w11) * 255)));
            g = Math.max(0, Math.min(255, Math.round((outData[plane + i00] * w00 + outData[plane + i10] * w10 + outData[plane + i01] * w01 + outData[plane + i11] * w11) * 255)));
            b = Math.max(0, Math.min(255, Math.round((outData[2 * plane + i00] * w00 + outData[2 * plane + i10] * w10 + outData[2 * plane + i01] * w01 + outData[2 * plane + i11] * w11) * 255)));
          }

          const o = (gy * width + gx) * 4;
          if (isEdge) {
            outRgba[o] = Math.round(r * 0.7 + data[o] * 0.3);
            outRgba[o + 1] = Math.round(g * 0.7 + data[o + 1] * 0.3);
            outRgba[o + 2] = Math.round(b * 0.7 + data[o + 2] * 0.3);
          } else {
            outRgba[o] = r;
            outRgba[o + 1] = g;
            outRgba[o + 2] = b;
          }
          outRgba[o + 3] = 255;
        }
      }
      handled.add(entry.item);
    }
  }

  elapsedMetric(deep, "lamaPost", compositeStart);
  return handled;
}
