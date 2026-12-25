import { detectorTimer } from "../shared/google-resource-profile.js";
import { addMetric, elapsedMetric } from "../shared/deep-profile.js";
// On-device ONNX AI comic speech-bubble & text-region detector.
// Uses RT-DETR (ogkalu/comic-text-and-bubble-detector, detector-v4-s_int8.onnx, Apache-2.0)
// via onnxruntime-web WASM. Classes: 0=bubble, 1=text_bubble, 2=text_free.
import { mapTileRawDetection, mergeTiledRawDetections, planVerticalTiles } from "./vertical-tiling.js";

const BUBBLE_MODEL_ASSET = {
  localPath: "vendor/models/bubble_det.onnx",
  remoteUrl: "https://huggingface.co/ogkalu/comic-text-and-bubble-detector/resolve/main/detector-v4-s_int8.onnx",
};

const CACHE_NAME = "mt-bubble-det-v1";
const INPUT_SIZE = 640;

const LABEL_BUBBLE = 0;
const LABEL_TEXT_BUBBLE = 1;
const LABEL_TEXT_FREE = 2;

let bubbleInitPromise = null;
let bubbleSess = null;
let scratchCanvas = null;
let inputTensorBuf = null;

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

function ensureOrtConfig() {
  const ort = globalThis.ort;
  if (!ort) throw new Error("ONNX Runtime Web (ort) is not loaded");
  ort.env.wasm.wasmPaths = runtimeUrl("vendor/ort/");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  return ort;
}

export async function ensureBubbleDetectorReady() {
  if (bubbleSess) return bubbleSess;
  if (bubbleInitPromise) return bubbleInitPromise;
  bubbleInitPromise = (async () => {
    const ort = ensureOrtConfig();
    const buf = await fetchModelBuffer(BUBBLE_MODEL_ASSET);
    bubbleSess = await ort.InferenceSession.create(buf, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
    return bubbleSess;
  })().catch((err) => {
    bubbleInitPromise = null;
    throw err;
  });
  return bubbleInitPromise;
}

function boxArea(b) {
  return Math.max(0, b.w) * Math.max(0, b.h);
}

function intersectArea(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ix * iy;
}

function boxIoU(a, b) {
  const inter = intersectArea(a, b);
  if (inter <= 0) return 0;
  const union = boxArea(a) + boxArea(b) - inter;
  return union > 0 ? inter / union : 0;
}

function nmsByClass(dets, iouThresh = 0.55) {
  const sorted = [...dets].sort((a, b) => b.score - a.score);
  const kept = [];
  for (const cand of sorted) {
    const dup = kept.some((k) => {
      if (k.label !== cand.label) return false;
      if (boxIoU(k, cand) >= iouThresh) return true;
      const inter = intersectArea(k, cand);
      const minA = Math.min(boxArea(k), boxArea(cand));
      return minA > 0 && inter / minA >= 0.85;
    });
    if (!dup) kept.push(cand);
  }
  return kept;
}

function clampBox(x1, y1, x2, y2, width, height) {
  const cx1 = Math.max(0, Math.min(width - 1, Math.round(x1)));
  const cy1 = Math.max(0, Math.min(height - 1, Math.round(y1)));
  const cx2 = Math.max(cx1 + 1, Math.min(width, Math.round(x2)));
  const cy2 = Math.max(cy1 + 1, Math.min(height, Math.round(y2)));
  return { x: cx1, y: cy1, w: cx2 - cx1, h: cy2 - cy1 };
}

// Pair RT-DETR bubble boxes (label 0) with their nested text_bubble boxes (label 1),
// plus optional free text boxes (label 2) when bubblesOnly is false.
export function groupAiDetections(rawDets, width, height, { bubblesOnly = false } = {}) {
  const filtered = [];
  for (const d of rawDets) {
    const minScore =
      d.label === LABEL_BUBBLE ? 0.34 : d.label === LABEL_TEXT_BUBBLE ? 0.32 : 0.36;
    if (d.score < minScore) continue;
    const box = clampBox(d.x1, d.y1, d.x2, d.y2, width, height);
    if (box.w < 10 || box.h < 10) continue;
    filtered.push({ ...box, label: d.label, score: d.score });
  }

  const kept = nmsByClass(filtered, 0.55);
  const bubbles = kept.filter((d) => d.label === LABEL_BUBBLE);
  const textBubbles = kept.filter((d) => d.label === LABEL_TEXT_BUBBLE);
  const textFrees = bubblesOnly ? [] : kept.filter((d) => d.label === LABEL_TEXT_FREE);

  // Sort smaller bubbles first so a nested inner bubble claims its text_bubble before an enclosing panel bubble.
  bubbles.sort((a, b) => boxArea(a) - boxArea(b));
  const usedTextBubbles = new Set();
  const regions = [];

  for (const b of bubbles) {
    const inside = [];
    for (const tb of textBubbles) {
      if (usedTextBubbles.has(tb)) continue;
      const cx = tb.x + tb.w * 0.5;
      const cy = tb.y + tb.h * 0.5;
      const centerIn = cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h;
      const cov = intersectArea(b, tb) / Math.max(1, boxArea(tb));
      if (!centerIn && cov < 0.5) continue;
      // Do not let a single bubble claim a giant merged text_bubble that spans across
      // two staggered/double bubbles; let each bubble resolve its own PaddleOCR lines instead.
      if (cov < 0.72) {
        const spansSibling = bubbles.some(
          (ob) => ob !== b && intersectArea(ob, tb) / Math.max(1, boxArea(tb)) >= 0.25,
        );
        if (spansSibling) continue;
      }
      inside.push(tb);
      usedTextBubbles.add(tb);
    }

    let textBox;
    if (inside.length) {
      const tx1 = Math.min(...inside.map((t) => t.x));
      const ty1 = Math.min(...inside.map((t) => t.y));
      const tx2 = Math.max(...inside.map((t) => t.x + t.w));
      const ty2 = Math.max(...inside.map((t) => t.y + t.h));
      textBox = clampBox(tx1, ty1, tx2, ty2, width, height);
    } else {
      // Gently inset speech bubble perimeter if model predicted bubble without text_bubble.
      const insetX = Math.min(18, Math.round(b.w * 0.1));
      const insetY = Math.min(18, Math.round(b.h * 0.1));
      textBox = clampBox(
        b.x + insetX,
        b.y + insetY,
        b.x + b.w - insetX,
        b.y + b.h - insetY,
        width,
        height,
      );
    }

    regions.push({
      kind: "bubble",
      bubbleBox: { x: b.x, y: b.y, w: b.w, h: b.h },
      textBox,
      score: b.score,
      hasTextDet: inside.length > 0,
    });
  }

  // Keep orphan text_bubble detections (e.g. borderless/partial bubbles where label 0 scored below threshold).
  for (const tb of textBubbles) {
    if (usedTextBubbles.has(tb)) continue;
    const padX = Math.min(14, Math.max(4, Math.round(tb.w * 0.08)));
    const padY = Math.min(14, Math.max(4, Math.round(tb.h * 0.08)));
    const bubbleBox = clampBox(tb.x - padX, tb.y - padY, tb.x + tb.w + padX, tb.y + tb.h + padY, width, height);
    regions.push({
      kind: "bubble",
      bubbleBox,
      textBox: { x: tb.x, y: tb.y, w: tb.w, h: tb.h },
      score: tb.score,
      hasTextDet: true,
    });
  }

  // Keep free/floating text regions (narration/captions outside bubbles) when bubblesOnly is false.
  for (const tf of textFrees) {
    const overlapsBubble = regions.some(
      (r) => intersectArea(r.bubbleBox, tf) / Math.max(1, boxArea(tf)) >= 0.4,
    );
    if (overlapsBubble) continue;
    regions.push({
      kind: "text_free",
      bubbleBox: { x: tf.x, y: tf.y, w: tf.w, h: tf.h },
      textBox: { x: tf.x, y: tf.y, w: tf.w, h: tf.h },
      score: tf.score,
      hasTextDet: true,
    });
  }

  // Order smaller enclosed bubbles first for clean line claiming, then top-to-bottom.
  regions.sort((a, b) => {
    const ka = a.kind === "bubble" ? 0 : 1;
    const kb = b.kind === "bubble" ? 0 : 1;
    if (ka !== kb) return ka - kb;
    return boxArea(a.bubbleBox) - boxArea(b.bubbleBox);
  });

  return regions;
}

async function runBubbleDetectorSlice(session, ort, sourceCanvas, width, tileY, tileH, deep) {
  const mark = deep?.google && detectorTimer(deep.google, "bubble");
  if (!scratchCanvas) scratchCanvas = document.createElement("canvas");
  scratchCanvas.width = INPUT_SIZE;
  scratchCanvas.height = INPUT_SIZE;
  const ctx = scratchCanvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(sourceCanvas, 0, tileY, width, tileH, 0, 0, INPUT_SIZE, INPUT_SIZE);
  mark?.("Canvas");
  const px = ctx.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data;

  mark?.("Read");
  const plane = INPUT_SIZE * INPUT_SIZE;
  if (!inputTensorBuf) inputTensorBuf = new Float32Array(3 * plane);
  const floatData = inputTensorBuf;
  const inv255 = 1 / 255;
  for (let i = 0; i < plane; i++) {
    const o = i << 2;
    floatData[i] = px[o] * inv255;
    floatData[plane + i] = px[o + 1] * inv255;
    floatData[(plane << 1) + i] = px[o + 2] * inv255;
  }

  const feeds = {
    images: new ort.Tensor("float32", floatData, [1, 3, INPUT_SIZE, INPUT_SIZE]),
    orig_target_sizes: new ort.Tensor("int64", BigInt64Array.from([BigInt(width), BigInt(tileH)]), [1, 2]),
  };

  mark?.("Tensor");
  const bubbleRunStart = deep && performance.now();
  const out = await session.run(feeds);
  mark?.("Run");
  elapsedMetric(deep, "bubbleRun", bubbleRunStart);
  addMetric(deep, "bubbleRuns");
  const labels = out.labels?.data;
  const boxes = out.boxes?.data;
  const scores = out.scores?.data;
  if (!labels || !boxes || !scores) return [];

  const rawDets = [];
  for (let i = 0; i < scores.length; i++) {
    const score = scores[i];
    if (score < 0.30) continue;
    rawDets.push({
      label: Number(labels[i]),
      score,
      x1: boxes[i * 4],
      y1: boxes[i * 4 + 1],
      x2: boxes[i * 4 + 2],
      y2: boxes[i * 4 + 3],
    });
  }
  mark?.("Post");
  return rawDets;
}

export async function detectComicBubbles(sourceCanvas, width, height, { bubblesOnly = false, deep } = {}) {
  const modelReadyStart = deep && performance.now();
  const session = await ensureBubbleDetectorReady();
  elapsedMetric(deep, "modelReady", modelReadyStart);
  const ort = globalThis.ort;
  const tiles = planVerticalTiles(width, height);

  if (tiles.length === 1) {
    const rawDets = await runBubbleDetectorSlice(session, ort, sourceCanvas, width, 0, height, deep);
    return groupAiDetections(rawDets, width, height, { bubblesOnly });
  }

  const tiledRaw = [];
  for (const tile of tiles) {
    const sliceDets = await runBubbleDetectorSlice(session, ort, sourceCanvas, width, tile.y, tile.h, deep);
    for (const det of sliceDets) {
      tiledRaw.push(mapTileRawDetection(det, tile));
    }
  }
  const mergedRaw = mergeTiledRawDetections(tiledRaw);
  return groupAiDetections(mergedRaw, width, height, { bubblesOnly });
}
