import { detectorTimer } from "../shared/google-resource-profile.js";
import { textDetectorKind, textDetectors } from "../shared/ocr-detectors.js";
import { chineseRecognitionAssets, recognitionKind } from "../shared/ocr-recognition.js";
import { recordLineRun, compareFallback, linkFallbackLine, linkFallbackWords } from "./live-recognition.js";
import { noteBatchLine, finishBatchGroup } from "../shared/llm-recognition-batch.js";
import { addMetric, elapsedMetric } from "../shared/deep-profile.js";
// Local PaddleOCR via onnxruntime-web. Detection and recognition select models independently.
// Runs page-level text line detection once per page and high-accuracy SVTR/CTC recognition
// per line inside bubble cavities detected by ocr.js, with zero cloud cost.
import { mapTileLineBox, mergeTiledLineBoxes, planVerticalTiles } from "./vertical-tiling.js";

const HF_MODEL_BASE = "https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main";
const MODEL_ASSETS = {
  recMulti: {
    localPath: "vendor/models/rec_multi.onnx",
    remoteUrl: `${HF_MODEL_BASE}/recognition/PP-OCRv5_mobile_rec_infer.onnx`,
  },
  dictMulti: {
    localPath: "vendor/models/dict_multi.txt",
    remoteUrl: `${HF_MODEL_BASE}/recognition/ppocrv5_dict.txt`,
  },
  recEn: {
    localPath: "vendor/models/en_rec.onnx",
    remoteUrl: `${HF_MODEL_BASE}/recognition/multi/en/v5/en_PP-OCRv5_mobile_rec_infer.onnx`,
  },
  dictEn: {
    localPath: "vendor/models/en_dict.txt",
    remoteUrl: `${HF_MODEL_BASE}/recognition/multi/en/v5/ppocrv5_en_dict.txt`,
  },
  recKo: {
    localPath: "vendor/models/ko_rec.onnx",
    remoteUrl: `${HF_MODEL_BASE}/recognition/multi/korean/v5/korean_PP-OCRv5_mobile_rec_infer.onnx`,
  },
  dictKo: {
    localPath: "vendor/models/ko_dict.txt",
    remoteUrl: `${HF_MODEL_BASE}/recognition/multi/korean/v5/ppocrv5_korean_dict.txt`,
  },
};

const recognitionAssets = {
  zh: chineseRecognitionAssets,
  en: [MODEL_ASSETS.recEn, MODEL_ASSETS.dictEn],
  ko: [MODEL_ASSETS.recKo, MODEL_ASSETS.dictKo],
  multi: [MODEL_ASSETS.recMulti, MODEL_ASSETS.dictMulti],
};

const CACHE_NAME = "mt-paddle-models-v1";
const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];
const DET_PROB_THRESH = 0.3;
const REC_MAX_WIDTH = 640;

const detLoaders = new Map();
const recLoaders = new Map(); // "en" | "ko" | "zh" | "multi" -> Promise<{ recSess, dict, recH }>
let sessionLatinStreak = 0;
let detScratchCanvas = null;
let recScratchCanvas = null;
let detTensorBuf = null;
let detVisBuf = null;
let detQueueBuf = null;
let recTensorBuf = null;

function runtimeUrl(path) {
  return typeof chrome !== "undefined" && chrome?.runtime?.getURL ? chrome.runtime.getURL(path) : path;
}

async function fetchModelBuffer({ localPath, remoteUrl }, asText = false) {
  try {
    const localRes = await fetch(runtimeUrl(localPath));
    if (localRes.ok) {
      return asText ? await localRes.text() : await localRes.arrayBuffer();
    }
  } catch {}

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(remoteUrl);
      if (hit && hit.ok) {
        return asText ? await hit.text() : await hit.arrayBuffer();
      }
      const netRes = await fetch(remoteUrl);
      if (!netRes.ok) throw new Error(`HTTP ${netRes.status}`);
      await cache.put(remoteUrl, netRes.clone());
      return asText ? await netRes.text() : await netRes.arrayBuffer();
    } catch {}
  }

  const res = await fetch(remoteUrl);
  if (!res.ok) throw new Error(`Failed loading ${localPath}: HTTP ${res.status}`);
  return asText ? await res.text() : await res.arrayBuffer();
}

function ensureOrtConfig() {
  const ort = globalThis.ort;
  if (!ort) throw new Error("ONNX Runtime Web (ort) is not loaded");
  ort.env.wasm.wasmPaths = runtimeUrl("vendor/ort/");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  return ort;
}

async function ensureDetReady(sourceLang) {
  const key = textDetectorKind(sourceLang);
  if (detLoaders.has(key)) return detLoaders.get(key);
  const loader = (async () => {
    const ort = ensureOrtConfig();
    const detBuf = await fetchModelBuffer(textDetectors[key]);
    return ort.InferenceSession.create(detBuf, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
  })().catch((err) => {
    detLoaders.delete(key);
    throw err;
  });
  detLoaders.set(key, loader);
  return loader;
}

async function ensureRecReady(kind = "multi") {
  const key = recognitionKind(kind);
  if (recLoaders.has(key)) return recLoaders.get(key);
  const loader = (async () => {
    const ort = ensureOrtConfig();
    const [recAsset, dictAsset] = recognitionAssets[key];
    const [recBuf, dictRaw] = await Promise.all([
      fetchModelBuffer(recAsset, false),
      fetchModelBuffer(dictAsset, true),
    ]);
    const recSess = await ort.InferenceSession.create(recBuf, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
    const metaShape = recSess.inputMetadata?.[0]?.shape;
    const metaH = Number(metaShape?.[2]);
    const recH = Number.isFinite(metaH) && (metaH === 32 || metaH === 48) ? metaH : 48;
    const lines = String(dictRaw || "")
      .split(/\r?\n/)
      .filter((l) => l.length > 0);
    const dict = ["blank", ...lines, " "];
    return { recSess, dict, recH };
  })().catch((err) => {
    recLoaders.delete(key);
    throw err;
  });
  recLoaders.set(key, loader);
  return loader;
}

export async function ensurePaddleReady(sourceLang = "auto") {
  const recKind = recognitionKind(sourceLang);
  await Promise.all([ensureDetReady(sourceLang), ensureRecReady(recKind)]);
}

async function detectLinesOnSlice(session, ort, sourceCanvas, width, tileY, tileH, deep, type) {
  const mark = deep?.google && detectorTimer(deep.google, type);
  const maxSide = 800;
  const probThresh = DET_PROB_THRESH;
  const scale = Math.min(maxSide / Math.max(1, width), maxSide / Math.max(1, tileH), 1);
  const detW = Math.max(32, Math.round((width * scale) / 32) * 32);
  const detH = Math.max(32, Math.round((tileH * scale) / 32) * 32);

  if (!detScratchCanvas) detScratchCanvas = document.createElement("canvas");
  detScratchCanvas.width = detW;
  detScratchCanvas.height = detH;
  const dctx = detScratchCanvas.getContext("2d", { willReadFrequently: true });
  dctx.drawImage(sourceCanvas, 0, tileY, width, tileH, 0, 0, detW, detH);
  mark?.("Canvas");
  const rgba = dctx.getImageData(0, 0, detW, detH).data;

  mark?.("Read");
  const area = detW * detH;
  const tensorLen = 3 * area;
  if (!detTensorBuf || detTensorBuf.length < tensorLen) {
    detTensorBuf = new Float32Array(tensorLen);
  }
  const tensorData = detTensorBuf.length === tensorLen ? detTensorBuf : detTensorBuf.subarray(0, tensorLen);
  const inv255 = 1 / 255;
  const invStd0 = 1 / DET_STD[0];
  const invStd1 = 1 / DET_STD[1];
  const invStd2 = 1 / DET_STD[2];
  const m0 = DET_MEAN[0];
  const m1 = DET_MEAN[1];
  const m2 = DET_MEAN[2];
  for (let i = 0; i < area; i += 1) {
    const o = i << 2;
    // PaddleOCR DBNet expects BGR planar tensor normalized with ImageNet mean/std.
    tensorData[i] = (rgba[o + 2] * inv255 - m0) * invStd0;
    tensorData[area + i] = (rgba[o + 1] * inv255 - m1) * invStd1;
    tensorData[(area << 1) + i] = (rgba[o] * inv255 - m2) * invStd2;
  }

  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const inputTensor = new ort.Tensor("float32", tensorData, [1, 3, detH, detW]);
  let outputs = null;
  let prob;
  try {
    mark?.("Tensor");
    const detRunStart = deep && performance.now();
    outputs = await session.run({ [inputName]: inputTensor });
    mark?.("Run");
    elapsedMetric(deep, "detRun", detRunStart);
    addMetric(deep, "detRuns");
    prob = new Float32Array(outputs[outputName].data);
  } finally {
    inputTensor.dispose?.();
    outputs?.[outputName]?.dispose?.();
  }

  if (!detVisBuf || detVisBuf.length < area) detVisBuf = new Uint8Array(area);
  else detVisBuf.fill(0, 0, area);
  if (!detQueueBuf || detQueueBuf.length < area) detQueueBuf = new Int32Array(area);
  const vis = detVisBuf;
  const queue = detQueueBuf;
  const lines = [];

  for (let i = 0; i < area; i += 1) {
    if (vis[i] || prob[i] < probThresh) continue;
    let hd = 0;
    let tl = 0;
    vis[i] = 1;
    queue[tl++] = i;
    let x1 = detW;
    let x2 = 0;
    let y1 = detH;
    let y2 = 0;
    let sumP = 0;

    while (hd < tl) {
      const idx = queue[hd++];
      const py = (idx / detW) | 0;
      const px = idx - py * detW;
      if (px < x1) x1 = px;
      if (px > x2) x2 = px;
      if (py < y1) y1 = py;
      if (py > y2) y2 = py;
      sumP += prob[idx];

      if (px > 0 && !vis[idx - 1] && prob[idx - 1] >= probThresh) {
        vis[idx - 1] = 1;
        queue[tl++] = idx - 1;
      }
      if (px + 1 < detW && !vis[idx + 1] && prob[idx + 1] >= probThresh) {
        vis[idx + 1] = 1;
        queue[tl++] = idx + 1;
      }
      if (py > 0 && !vis[idx - detW] && prob[idx - detW] >= probThresh) {
        vis[idx - detW] = 1;
        queue[tl++] = idx - detW;
      }
      if (py + 1 < detH && !vis[idx + detW] && prob[idx + detW] >= probThresh) {
        vis[idx + detW] = 1;
        queue[tl++] = idx + detW;
      }
    }

    const bw = x2 - x1 + 1;
    const bh = y2 - y1 + 1;
    if (tl < 6 || bw < 3 || bh < 4) continue;

    // Unclip slightly (matching DBNet unclip) with capped vertical expansion so adjacent rows don't touch.
    const refH = Math.min(bh, bw * 1.4);
    const padX = Math.max(3, Math.round(refH * 0.28));
    const padY = Math.max(2, Math.round(refH * 0.24));
    const bx1 = Math.max(0, Math.round(((x1 - padX) / detW) * width));
    const by1 = Math.max(0, Math.round(((y1 - padY) / detH) * tileH));
    const bx2 = Math.min(width, Math.round(((x2 + 1 + padX) / detW) * width));
    const by2 = Math.min(tileH, Math.round(((y2 + 1 + padY) / detH) * tileH));

    if (bx2 > bx1 + 2 && by2 > by1 + 2) {
      lines.push({
        x: bx1,
        y: by1,
        w: bx2 - bx1,
        h: by2 - by1,
        score: sumP / tl,
      });
    }
  }

  mark?.("Post");
  return lines;
}

export async function detectPageLines(sourceCanvas, width, height, { sourceLang, deep, type = "page" } = {}) {
  const modelReadyStart = deep && performance.now();
  const session = await ensureDetReady(sourceLang);
  elapsedMetric(deep, "modelReady", modelReadyStart);
  const ort = globalThis.ort;
  const tiles = planVerticalTiles(width, height);

  if (tiles.length === 1) {
    return detectLinesOnSlice(session, ort, sourceCanvas, width, 0, height, deep, type);
  }

  const allLines = [];
  for (const tile of tiles) {
    const sliceLines = await detectLinesOnSlice(session, ort, sourceCanvas, width, tile.y, tile.h, deep, type);
    for (const line of sliceLines) {
      allLines.push(mapTileLineBox(line, tile));
    }
  }
  return mergeTiledLineBoxes(allLines);
}

export async function recognizeLineBox(
  sourceCanvas,
  box,
  { invert = false, recKind = "multi", glowCore = false, deep, passKind, batchLines } = {},
) {
  const rec = deep?.liveRec;
  const modelReadyStart = deep && performance.now();
  const { recSess, dict, recH } = await ensureRecReady(recKind);
  elapsedMetric(deep, "modelReady", modelReadyStart);
  const prepStart = rec && performance.now();
  if (rec) addMetric(rec, "ready", prepStart - modelReadyStart);
  const ort = globalThis.ort;

  const padLeft = 4;
  const padRight = 8;
  const contentW = Math.max(8, Math.ceil((recH * box.w) / Math.max(1, box.h)));
  const rw = Math.min(REC_MAX_WIDTH, contentW + padLeft + padRight);
  const drawW = Math.max(4, Math.min(contentW, rw - padLeft - padRight));

  if (!recScratchCanvas) recScratchCanvas = document.createElement("canvas");
  recScratchCanvas.width = rw;
  recScratchCanvas.height = recH;
  const rctx = recScratchCanvas.getContext("2d", { willReadFrequently: true });
  rctx.fillStyle = "#ffffff";
  rctx.fillRect(0, 0, rw, recH);
  rctx.imageSmoothingEnabled = true;
  rctx.imageSmoothingQuality = "high";
  rctx.drawImage(sourceCanvas, box.x, box.y, box.w, box.h, padLeft, 0, drawW, recH);

  const readStart = rec && performance.now();
  const pr = rctx.getImageData(0, 0, rw, recH).data;
  const tensorStart = rec && performance.now();
  if (rec) {
    addMetric(rec, "canvas", readStart - prepStart);
    addMetric(rec, "read", tensorStart - readStart);
  }
  const area = rw * recH;
  const recLen = 3 * area;
  if (!recTensorBuf || recTensorBuf.length < recLen) {
    recTensorBuf = new Float32Array(recLen);
  }
  const recArr = recTensorBuf.length === recLen ? recTensorBuf : recTensorBuf.subarray(0, recLen);
  const inv1275 = 1 / 127.5;

  if (invert) {
    // Invert light-on-dark crops strictly inside the image region [padLeft .. padLeft + drawW)
    // so white letter cores become crisp dark ink while outer margins stay pure white.
    const drawEnd = padLeft + drawW;
    for (let i = 0; i < area; i += 1) {
      const col = i % rw;
      let v;
      if (col < padLeft || col >= drawEnd) {
        v = 255;
      } else {
        const o = i << 2;
        const lum = (pr[o] * 77 + pr[o + 1] * 150 + pr[o + 2] * 29) >> 8;
        if (glowCore) {
          // Suppress colored glow halos (lum <= 155 -> white bg) while turning bright white glyph strokes crisp black.
          if (lum <= 155) v = 255;
          else if (lum >= 230) v = 0;
          else v = Math.round(((230 - lum) / 75) * 255);
        } else {
          v = Math.max(0, Math.min(255, Math.round((255 - lum) * 1.15)));
        }
      }
      const norm = v * inv1275 - 1;
      recArr[i] = norm;
      recArr[area + i] = norm;
      recArr[(area << 1) + i] = norm;
    }
  } else {
    for (let i = 0; i < area; i += 1) {
      const o = i << 2;
      recArr[i] = pr[o + 2] * inv1275 - 1;
      recArr[area + i] = pr[o + 1] * inv1275 - 1;
      recArr[(area << 1) + i] = pr[o] * inv1275 - 1;
    }
  }

  const inputName = recSess.inputNames[0];
  const outputName = recSess.outputNames[0];
  const recInput = new ort.Tensor("float32", recArr, [1, 3, recH, rw]);
  let outputs = null;
  let seqLen = 0;
  let numCls = 0;
  let logits = null;
  let postStart, runMs;
  try {
    const recRunStart = deep && performance.now();
    outputs = await recSess.run({ [inputName]: recInput });
    if (rec) {
      postStart = performance.now();
      runMs = postStart - recRunStart;
      addMetric(deep, "recRun", runMs);
      addMetric(rec, "tensor", recRunStart - tensorStart);
    } else elapsedMetric(deep, "recRun", recRunStart);
    addMetric(deep, "recRuns");
    const out = outputs[outputName];
    [, seqLen, numCls] = out.dims;
    logits = new Float32Array(out.data);
  } finally {
    recInput.dispose?.();
    outputs?.[outputName]?.dispose?.();
  }

  let prevIdx = 0;
  let text = "";
  let confSum = 0;
  let confCnt = 0;

  for (let s = 0; s < seqLen; s += 1) {
    const base = s * numCls;
    let bestIdx = 0;
    let bestVal = logits[base];
    for (let k = 1; k < numCls; k += 1) {
      if (logits[base + k] > bestVal) {
        bestVal = logits[base + k];
        bestIdx = k;
      }
    }
    if (bestIdx !== 0 && bestIdx !== prevIdx) {
      text += dict[bestIdx] ?? "";
      confSum += bestVal;
      confCnt += 1;
    }
    prevIdx = bestIdx;
  }

  const avgProb = confCnt > 0 ? Math.max(0, Math.min(1, confSum / confCnt)) : 0;
  if (rec) {
    elapsedMetric(rec, "post", postStart);
    recordLineRun(rec, box, recKind, invert, glowCore, passKind, rw, runMs);
    if (batchLines) noteBatchLine(batchLines, recKind, recH, rw, logits.byteLength, runMs);
    if (deep.liveLlmRecognition && (passKind === "vertical" || passKind === "tight")) {
      addMetric(rec, "verticalMs", runMs);
      if (passKind === "tight") addMetric(rec, "tightMs", runMs);
    }
  }
  return {
    text: text.trim(),
    confidence: Math.round(avgProb * 100),
  };
}

// Recognize a vertical Japanese/CJK column (tategaki) by segmenting upright characters along Y,
// selectively rotating only vertical-only punctuation ("ー", 「」『』) -90deg, and repacking the
// upright glyphs left-to-right into a horizontal strip for recognition.
export async function recognizeVerticalColumnBox(
  sourceCanvas,
  box,
  { invert = false, glowTight = false, deep, recKind = "multi" } = {},
) {
  const padX = 2;
  const padY = 2;
  const sx = Math.max(0, Math.floor(box.x) - padX);
  const sy = Math.max(0, Math.floor(box.y) - padY);
  const sw = Math.min(sourceCanvas.width - sx, Math.ceil(box.w) + padX * 2);
  const sh = Math.min(sourceCanvas.height - sy, Math.ceil(box.h) + padY * 2);
  if (sw < 6 || sh < 12) return { text: "", confidence: 0 };

  const sctx = sourceCanvas.getContext("2d", { willReadFrequently: true });
  const imgData = sctx.getImageData(sx, sy, sw, sh).data;

  const xStart = Math.max(0, Math.floor(sw * 0.08));
  const xEnd = Math.min(sw, Math.ceil(sw * 0.92));
  const lightThresh = glowTight ? 228 : 206;
  const darkThresh = glowTight ? 128 : 148;
  const rowInk = new Float32Array(sh);
  const colInk = new Float32Array(sw);

  for (let y = 0; y < sh; y += 1) {
    let sum = 0;
    for (let x = xStart; x < xEnd; x += 1) {
      const o = (y * sw + x) << 2;
      const lum = (imgData[o] * 77 + imgData[o + 1] * 150 + imgData[o + 2] * 29) >> 8;
      const isInk = invert ? lum >= lightThresh : lum <= darkThresh;
      if (isInk) {
        sum += 1;
        colInk[x] += 1;
      }
    }
    rowInk[y] = sum;
  }

  let ix0 = sw;
  let ix1 = 0;
  for (let x = 0; x < sw; x += 1) {
    if (colInk[x] >= 2) {
      if (x < ix0) ix0 = x;
      if (x > ix1) ix1 = x;
    }
  }
  const rawPitch = ix1 > ix0 ? ix1 - ix0 + 1 : box.w * 0.8;
  // Cap charPitch on glowing light-on-dark captions where outer glow widens apparent width.
  const charPitch = Math.max(10, invert ? Math.min(rawPitch, sw * 0.74) : rawPitch);

  const rawSegs = [];
  let inRun = false;
  let rStart = 0;
  for (let y = 0; y < sh; y += 1) {
    if (rowInk[y] >= 1) {
      if (!inRun) {
        inRun = true;
        rStart = y;
      }
    } else if (inRun) {
      rawSegs.push({ y0: rStart, y1: y - 1 });
      inRun = false;
    }
  }
  if (inRun) rawSegs.push({ y0: rStart, y1: sh - 1 });
  if (!rawSegs.length) return { text: "", confidence: 0 };

  const merged = [];
  for (const seg of rawSegs) {
    if (!merged.length) {
      merged.push({ ...seg });
      continue;
    }
    const prev = merged[merged.length - 1];
    const gap = seg.y0 - prev.y1 - 1;
    const combinedH = seg.y1 - prev.y0 + 1;
    const prevH = prev.y1 - prev.y0 + 1;
    const segH = seg.y1 - seg.y0 + 1;
    const shouldMerge =
      (gap <= Math.max(2, charPitch * 0.14) && combinedH <= charPitch * 1.15) ||
      (gap <= Math.max(4, charPitch * 0.25) &&
        (prevH < charPitch * 0.52 || segH < charPitch * 0.52) &&
        combinedH <= charPitch * 1.18);
    if (shouldMerge) prev.y1 = seg.y1;
    else merged.push({ ...seg });
  }

  const cells = [];
  for (const seg of merged) {
    const queue = [seg];
    while (queue.length) {
      const cur = queue.shift();
      const ch = cur.y1 - cur.y0 + 1;
      if (ch < charPitch * 1.55) {
        cells.push(cur);
        continue;
      }
      const nChars = Math.max(2, Math.round(ch / charPitch));
      const targetY = cur.y0 + Math.round(ch / nChars);
      const searchLo = Math.max(cur.y0 + Math.round(charPitch * 0.45), targetY - Math.round(charPitch * 0.35));
      const searchHi = Math.min(cur.y1 - Math.round(charPitch * 0.45), targetY + Math.round(charPitch * 0.35));
      if (searchHi <= searchLo) {
        cells.push(cur);
        continue;
      }
      let bestY = targetY;
      let bestVal = Infinity;
      let peakVal = 0;
      for (let y = cur.y0; y <= cur.y1; y += 1) {
        if (rowInk[y] > peakVal) peakVal = rowInk[y];
      }
      for (let y = searchLo; y <= searchHi; y += 1) {
        if (rowInk[y] < bestVal) {
          bestVal = rowInk[y];
          bestY = y;
        }
      }
      // Do not slice a single tall/narrow kana like "く" whose stroke has no genuine valley near midpoint.
      if (ch < charPitch * 1.95 && peakVal > 0 && bestVal > peakVal * 0.52) {
        cells.push(cur);
        continue;
      }
      queue.unshift({ y0: bestY + 1, y1: cur.y1 });
      queue.unshift({ y0: cur.y0, y1: bestY });
    }
  }
  if (!cells.length) return { text: "", confidence: 0 };

  const cellH = 40;
  const gapX = 3;
  const padOuter = 6;
  const drawCells = cells.map((seg, idx) => {
    const ch = seg.y1 - seg.y0 + 1;
    let bx0 = sw;
    let bx1 = 0;
    for (let y = seg.y0; y <= seg.y1; y += 1) {
      for (let x = xStart; x < xEnd; x += 1) {
        const o = (y * sw + x) << 2;
        const lum = (imgData[o] * 77 + imgData[o + 1] * 150 + imgData[o + 2] * 29) >> 8;
        const isInk = invert ? lum >= lightThresh : lum <= darkThresh;
        if (isInk) {
          if (x < bx0) bx0 = x;
          if (x > bx1) bx1 = x;
        }
      }
    }
    const inkW = bx1 >= bx0 ? bx1 - bx0 + 1 : sw;
    // Distinguish continuous vertical prolonged sound bar "ー" from "！" (which has a gap above its bottom dot).
    let hasInternalGap = false;
    for (let y = seg.y0 + 2; y <= seg.y1 - 2; y += 1) {
      if (rowInk[y] === 0) {
        hasInternalGap = true;
        break;
      }
    }
    // A Japanese word never starts with prolonged bar "ー", and a true vertical "ー" is thin & straight
    // (height >= 2.6 * inkW), preventing curved kana like "く", "し", "ノ" from being rotated 90deg.
    const isVertBar =
      idx > 0 &&
      !hasInternalGap &&
      inkW <= charPitch * 0.32 &&
      ch >= Math.max(charPitch * 0.68, inkW * 2.6);
    const isVertBracket =
      ch <= charPitch * 0.56 &&
      inkW >= charPitch * 0.45 &&
      (idx === 0 || idx === cells.length - 1 || ch <= charPitch * 0.44);
    return { y0: seg.y0, y1: seg.y1, ch, rotateCCW: isVertBar || isVertBracket };
  });

  const cellScale = cellH / Math.max(12, charPitch * 1.15);
  const totalW =
    padOuter * 2 +
    drawCells.reduce(
      (acc, c) => acc + Math.max(14, Math.round((c.rotateCCW ? c.ch : sw) * cellScale)) + gapX,
      0,
    );
  const strip = document.createElement("canvas");
  strip.width = Math.max(48, Math.min(REC_MAX_WIDTH, totalW));
  strip.height = 48;
  const ctx = strip.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = invert ? "#000000" : "#ffffff";
  ctx.fillRect(0, 0, strip.width, strip.height);

  let cursorX = padOuter;
  for (const c of drawCells) {
    const srcY = Math.max(0, sy + c.y0 - 1);
    const srcH = Math.min(sourceCanvas.height - srcY, c.ch + 2);
    const dstH = Math.min(42, Math.max(10, Math.round(srcH * cellScale)));
    const dstW = Math.max(14, Math.round((c.rotateCCW ? srcH : sw) * cellScale));
    if (cursorX + dstW > strip.width - 2) break;
    if (c.rotateCCW) {
      ctx.save();
      ctx.translate(cursorX + dstW / 2, 24);
      ctx.rotate(-Math.PI / 2);
      const rotW = Math.min(42, Math.max(10, Math.round(sw * cellScale)));
      ctx.drawImage(sourceCanvas, sx, srcY, sw, srcH, -rotW / 2, -dstW / 2, rotW, dstW);
      ctx.restore();
    } else {
      const dstY = Math.round((48 - dstH) / 2);
      ctx.drawImage(sourceCanvas, sx, srcY, sw, srcH, cursorX, dstY, dstW, dstH);
    }
    cursorX += dstW + gapX;
  }

  return recognizeLineBox(
    strip,
    { x: 0, y: 0, w: strip.width, h: strip.height },
    { invert, recKind, glowCore: invert, deep, passKind: glowTight ? "tight" : "vertical" },
  );
}

// Split a fused multi-column vertical CJK box (e.g. DBNet merging 2-3 adjacent vertical
// columns into one 100x124 rectangle) into individual vertical column boxes using X-projection valleys.
function splitFusedVerticalColumns(sourceCanvas, box, { invert = false } = {}) {
  const bx = Math.max(0, Math.floor(box.x));
  const by = Math.max(0, Math.floor(box.y));
  const bw = Math.min(sourceCanvas.width - bx, Math.ceil(box.w));
  const bh = Math.min(sourceCanvas.height - by, Math.ceil(box.h));
  if (bw < 36 || bh < 36) return [box];

  const sctx = sourceCanvas.getContext("2d", { willReadFrequently: true });
  const data = sctx.getImageData(bx, by, bw, bh).data;
  const colInk = new Uint16Array(bw);
  const yStart = Math.max(0, Math.floor(bh * 0.05));
  const yEnd = Math.min(bh, Math.ceil(bh * 0.95));

  for (let x = 0; x < bw; x += 1) {
    let count = 0;
    for (let y = yStart; y < yEnd; y += 1) {
      const o = (y * bw + x) << 2;
      const lum = (data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >> 8;
      if (invert ? lum >= 208 : lum <= 155) count += 1;
    }
    colInk[x] = count;
  }

  // Find contiguous horizontal ink columns separated by empty or near-empty vertical gutters.
  const runs = [];
  let inRun = false;
  let rStart = 0;
  for (let x = 0; x < bw; x += 1) {
    if (colInk[x] >= 2) {
      if (!inRun) {
        inRun = true;
        rStart = x;
      }
    } else if (inRun) {
      runs.push({ x0: rStart, x1: x - 1 });
      inRun = false;
    }
  }
  if (inRun) runs.push({ x0: rStart, x1: bw - 1 });
  if (runs.length < 2) return [box];

  // Merge narrow sub-stroke fragments (e.g. left/right kanji radicals separated by 1-3px)
  // while keeping distinct vertical columns separated.
  const maxCharW = Math.min(46, Math.max(18, Math.round(bh * 0.38)));
  const merged = [];
  for (const run of runs) {
    if (!merged.length) {
      merged.push({ ...run });
      continue;
    }
    const prev = merged[merged.length - 1];
    const gap = run.x0 - prev.x1 - 1;
    const combW = run.x1 - prev.x0 + 1;
    if (gap <= 2 && combW <= maxCharW) {
      prev.x1 = run.x1;
    } else {
      merged.push({ ...run });
    }
  }
  if (merged.length < 2) return [box];

  const cols = [];
  for (const seg of merged) {
    const segW = seg.x1 - seg.x0 + 1;
    if (segW < 5) continue;
    // Measure tight Y extent of this column so short tail columns (e.g. "だ", "…") get exact bounds.
    let y0 = bh;
    let y1 = 0;
    for (let y = 0; y < bh; y += 1) {
      for (let x = seg.x0; x <= seg.x1; x += 1) {
        const o = (y * bw + x) << 2;
        const lum = (data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >> 8;
        if (invert ? lum >= 208 : lum <= 155) {
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (y1 <= y0 + 4) continue;
    const padX = 2;
    const padY = 2;
    const cx = Math.max(0, bx + seg.x0 - padX);
    const cy = Math.max(0, by + y0 - padY);
    const cw = Math.min(sourceCanvas.width - cx, segW + padX * 2);
    const ch = Math.min(sourceCanvas.height - cy, y1 - y0 + 1 + padY * 2);
    cols.push({ x: cx, y: cy, w: cw, h: ch, score: box.score || 0.8 });
  }
  return cols.length >= 2 ? cols : [box];
}

export function mergeHorizontalFragmentsInCluster(lines) {
  if (lines.length <= 1) return lines;
  const sorted = [...lines].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const box of sorted) {
    let targetRow = null;
    const cy = box.y + box.h * 0.5;
    for (const row of rows) {
      const rowMidY = row.y + row.h * 0.5;
      const minH = Math.min(box.h, row.h);
      const maxH = Math.max(box.h, row.h);
      if (maxH <= minH * 1.85 && Math.abs(cy - rowMidY) <= minH * 0.6) {
        targetRow = row;
        break;
      }
    }
    if (!targetRow) {
      rows.push({ y: box.y, h: box.h, items: [box] });
    } else {
      targetRow.items.push(box);
      const top = Math.min(targetRow.y, box.y);
      const bottom = Math.max(targetRow.y + targetRow.h, box.y + box.h);
      targetRow.y = top;
      targetRow.h = bottom - top;
    }
  }

  const merged = [];
  for (const row of rows) {
    const items = row.items.sort((a, b) => a.x - b.x);
    let cur = { ...items[0] };
    for (let i = 1; i < items.length; i += 1) {
      const nxt = items[i];
      const gap = nxt.x - (cur.x + cur.w);
      if (gap <= Math.max(14, Math.min(cur.h, nxt.h) * 0.9)) {
        const ny = Math.min(cur.y, nxt.y);
        const nb = Math.max(cur.y + cur.h, nxt.y + nxt.h);
        const nr = Math.max(cur.x + cur.w, nxt.x + nxt.w);
        cur = {
          x: cur.x,
          y: ny,
          w: nr - cur.x,
          h: nb - ny,
          score: Math.min(cur.score, nxt.score),
        };
      } else {
        merged.push(cur);
        cur = { ...nxt };
      }
    }
    merged.push(cur);
  }
  return merged;
}

export function splitTallLineBoxesWithBlobs(lines, cluster, canvasW, canvasH, sourceLang) {
  if (!lines.length || !Array.isArray(cluster.blobs) || cluster.blobs.length < 2) return lines;
  const refH = Math.max(6, cluster.capH || cluster.medH || 12);
  const out = [];

  for (const box of lines) {
    if (box.h < refH * 1.75 || box.w < refH * 1.6) {
      out.push(box);
      continue;
    }

    const bx1 = box.x - 2;
    const by1 = box.y - 2;
    const bx2 = box.x + box.w + 2;
    const by2 = box.y + box.h + 2;

    const insideBlobs = cluster.blobs.filter((b) => {
      const cx = b.x + b.w * 0.5;
      const cy = b.y + b.h * 0.5;
      return cx >= bx1 && cx <= bx2 && cy >= by1 && cy <= by2;
    });

    const minLetterH = Math.max(4, refH * 0.45);
    const letterBlobs = insideBlobs
      .filter((b) => b.h >= minLetterH && b.w >= 2)
      .sort((a, b) => a.y + a.h * 0.5 - (b.y + b.h * 0.5) || a.x - b.x);
    const punctBlobs = insideBlobs.filter((b) => b.h < minLetterH && b.h >= 2 && b.w >= 2);

    if (letterBlobs.length < 2) {
      out.push(box);
      continue;
    }

    // Never slice a single tall title line (e.g. bold 50px heading below a 32px subtitle)
    // whose own letters already span >52% of box.h.
    const sortedBlobH = letterBlobs.map((b) => b.h).sort((a, b) => a - b);
    const p85BlobH = sortedBlobH[Math.min(sortedBlobH.length - 1, Math.floor(sortedBlobH.length * 0.85))];
    if (p85BlobH >= box.h * 0.52) {
      out.push(box);
      continue;
    }

    const rows = [];
    for (const b of letterBlobs) {
      const bCy = b.y + b.h * 0.5;
      const last = rows[rows.length - 1];
      if (last) {
        const ovY = Math.min(last.y2, b.y + b.h) - Math.max(last.y1, b.y);
        const minH = Math.max(1, Math.min(last.y2 - last.y1, b.h));
        if (ovY >= minH * 0.35 || Math.abs(bCy - last.midY) <= refH * 0.55) {
          last.x1 = Math.min(last.x1, b.x);
          last.y1 = Math.min(last.y1, b.y);
          last.x2 = Math.max(last.x2, b.x + b.w);
          last.y2 = Math.max(last.y2, b.y + b.h);
          last.cySum += bCy;
          last.count += 1;
          last.midY = last.cySum / last.count;
          continue;
        }
      }
      rows.push({
        x1: b.x,
        y1: b.y,
        x2: b.x + b.w,
        y2: b.y + b.h,
        cySum: bCy,
        count: 1,
        midY: bCy,
      });
    }

    if (rows.length < 2) {
      out.push(box);
      continue;
    }

    // Require genuine multi-row separation (each row substantial, minimal vertical overlap)
    // so broken serif strokes inside a single large heading are never split into thin shards.
    const minRowH = Math.max(5, Math.min(Math.round(refH * 0.6), Math.round((box.h / Math.max(2, rows.length)) * 0.55)));
    const maxRowOverlap = Math.min(3, Math.round(refH * 0.15));
    let validSplit = rows.every((r) => r.y2 - r.y1 >= minRowH);
    if (validSplit) {
      for (let i = 0; i < rows.length - 1; i += 1) {
        if (rows[i].y2 - rows[i + 1].y1 > maxRowOverlap) {
          validSplit = false;
          break;
        }
      }
    }
    if (!validSplit) {
      out.push(box);
      continue;
    }

    // Require genuine vertical stacking (horizontal overlap between adjacent rows) so a single
    // diagonally slanted word (e.g. "completely" / "forgot.") is never sliced into pieces.
    let hasStackedOverlap = false;
    for (let i = 0; i < rows.length - 1; i += 1) {
      const a = rows[i];
      const b = rows[i + 1];
      const ovX = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
      const minW = Math.max(1, Math.min(a.x2 - a.x1, b.x2 - b.x1));
      if (ovX >= minW * 0.25) {
        hasStackedOverlap = true;
        break;
      }
    }
    if (!hasStackedOverlap) {
      out.push(box);
      continue;
    }

    // Avoid splitting vertical CJK columns into single-character horizontal slices.
    if (sourceLang !== "en") {
      const wideRows = rows.filter((r) => r.x2 - r.x1 >= refH * 1.45).length;
      if (wideRows < Math.ceil(rows.length * 0.5)) {
        out.push(box);
        continue;
      }
    }

    // Attach small punctuation blobs (., ,, ?, !, ', -) to the nearest row.
    for (const p of punctBlobs) {
      const pCy = p.y + p.h * 0.5;
      let bestRow = null;
      let bestDist = Infinity;
      for (const r of rows) {
        const dist = pCy < r.y1 ? r.y1 - pCy : pCy > r.y2 ? pCy - r.y2 : 0;
        if (dist < bestDist && dist <= refH * 0.65) {
          bestDist = dist;
          bestRow = r;
        }
      }
      if (bestRow) {
        bestRow.x1 = Math.min(bestRow.x1, p.x);
        bestRow.y1 = Math.min(bestRow.y1, p.y);
        bestRow.x2 = Math.max(bestRow.x2, p.x + p.w);
        bestRow.y2 = Math.max(bestRow.y2, p.y + p.h);
      }
    }

    const padX = Math.max(4, Math.round(refH * 0.3));
    const defaultPadY = Math.max(2, Math.round(refH * 0.24));
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      const gapAbove = i > 0 ? Math.max(0, r.y1 - rows[i - 1].y2) : defaultPadY * 3;
      const gapBelow = i + 1 < rows.length ? Math.max(0, rows[i + 1].y1 - r.y2) : defaultPadY * 3;
      const padTop = i > 0 ? Math.min(defaultPadY, Math.max(1, Math.floor(gapAbove * 0.45))) : defaultPadY;
      const padBot = i + 1 < rows.length ? Math.min(defaultPadY, Math.max(1, Math.floor(gapBelow * 0.45))) : defaultPadY;
      const rx1 = Math.max(0, r.x1 - padX);
      const ry1 = Math.max(0, r.y1 - padTop);
      const rx2 = Math.min(canvasW, r.x2 + padX);
      const ry2 = Math.min(canvasH, r.y2 + padBot);
      if (rx2 > rx1 + 2 && ry2 > ry1 + 2) {
        out.push({
          x: rx1,
          y: ry1,
          w: rx2 - rx1,
          h: ry2 - ry1,
          score: box.score,
        });
      }
    }
  }

  return out;
}

function trimVerticalLineOverlaps(lines, refH = 14) {
  if (lines.length <= 1) return lines;
  const maxNormalH = Math.max(12, refH * 1.65);
  const trimmed = lines.map((l) => ({ ...l }));
  trimmed.sort((a, b) => a.y - b.y || a.x - b.x);
  for (let i = 0; i < trimmed.length - 1; i += 1) {
    const a = trimmed[i];
    const b = trimmed[i + 1];
    // Never trim tall diagonally-slanted lines whose bounding boxes naturally overlap vertically.
    if (a.h > maxNormalH || b.h > maxNormalH) continue;
    const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    if (overlapX <= 0) continue;
    const overlapY = a.y + a.h - b.y;
    const minH = Math.min(a.h, b.h);
    if (overlapY > 0 && overlapY < minH * 0.45) {
      const mid = Math.round((a.y + a.h + b.y) * 0.5);
      const newAH = mid - a.y;
      const newBY2 = b.y + b.h;
      const newBH = newBY2 - mid;
      if (newAH >= 6 && newBH >= 6) {
        a.h = newAH;
        b.y = mid;
        b.h = newBH;
      }
    }
  }
  return trimmed;
}

export async function recognizeClusterWithPaddle(
  sourceCanvas,
  pageLines,
  cluster,
  { sourceLang = "auto", claimedLines = null, pageState = null, deep } = {},
) {
  const cx1 = cluster.x - 2;
  const cy1 = cluster.y - 2;
  const cx2 = cluster.x + cluster.w + 2;
  const cy2 = cluster.y + cluster.h + 2;
  const clusterArea = Math.max(1, (cx2 - cx1) * (cy2 - cy1));

  const insideCluster = pageLines.filter((l) => {
    const lx = l.x + l.w * 0.5;
    const ly = l.y + l.h * 0.5;
    if (lx < cx1 || lx > cx2 || ly < cy1 || ly > cy2) return false;
    const ix = Math.max(0, Math.min(cx2, l.x + l.w) - Math.max(cx1, l.x));
    const iy = Math.max(0, Math.min(cy2, l.y + l.h) - Math.max(cy1, l.y));
    const interArea = ix * iy;
    const lineArea = Math.max(1, l.w * l.h);
    return Math.max(interArea / lineArea, interArea / clusterArea) >= 0.45;
  });

  const matched = claimedLines ? insideCluster.filter((l) => !claimedLines.has(l)) : insideCluster;
  if (insideCluster.length > 0 && matched.length === 0) {
    return { words: null, skippedClaimed: true, allowTesseractFallback: false };
  }

  const isLightOnDark = cluster.mode === "light-on-dark";
  const isExplicitCjk =
    sourceLang === "ja" || sourceLang === "ko" || sourceLang === "zh-CN" || sourceLang === "zh-TW";

  // Native Vertical Japanese/CJK (tategaki) pipeline:
  // Trigger when:
  //  - At least 1 clear vertical column exists (h > w * 1.45, or h > w * 1.25 for explicit CJK)
  //  - No wide horizontal line exists (w > h * 1.45)
  //  - Either vertical columns represent >= 50% of line area (handles 2-col bubbles with a
  //    1-character tail column like "高校二年生" + "だ" or "なんなんだ" + "…"), OR a fused
  //    square-ish CJK bubble box splits cleanly into >= 2 vertical columns via X-projection valleys.
  const expandedMatched = [];
  for (const l of matched) {
    if (
      sourceLang !== "en" &&
      l.w >= 48 &&
      l.h >= 50 &&
      l.w / Math.max(1, l.h) >= 0.45 &&
      l.w / Math.max(1, l.h) <= 1.35
    ) {
      const splitCols = splitFusedVerticalColumns(sourceCanvas, l, { invert: isLightOnDark });
      if (splitCols.length >= 2 && splitCols.some((c) => c.h > c.w * 1.45)) {
        expandedMatched.push(...splitCols);
        continue;
      }
    }
    expandedMatched.push(l);
  }

  const vertAspectMin = isExplicitCjk ? 1.25 : 1.45;
  const vertLines = expandedMatched.filter((l) => l.h > l.w * vertAspectMin);
  const hasWideHoriz = expandedMatched.some((l) => l.w > l.h * 1.45);
  const totalLineArea = expandedMatched.reduce((acc, l) => acc + Math.max(1, l.w * l.h), 0);
  const vertLineArea = vertLines.reduce((acc, l) => acc + Math.max(1, l.w * l.h), 0);
  const vertDominant =
    vertLines.length > 0 &&
    !hasWideHoriz &&
    (vertLines.length >= Math.ceil(expandedMatched.length * 0.5) || vertLineArea >= totalLineArea * 0.52);

  // Never let pageState.lockedRecKind === "en" block explicit CJK sourceLang or strong vertical columns.
  const canTryVertical =
    sourceLang !== "en" &&
    vertDominant &&
    (isExplicitCjk || pageState?.lockedRecKind !== "en" || vertLines.some((l) => l.h > l.w * 1.75));

  if (canTryVertical) {
    // Keep all vertical & single-character square-ish tail columns (e.g. "だ", "ね", "…", "今…").
    let vertCols = expandedMatched.filter((l) => l.h >= l.w * 0.78);
    if (!vertCols.length) vertCols = [...expandedMatched];

    // Drop tiny furigana (ruby) side columns when >= 2 wider main kanji/kana columns exist.
    if (vertCols.length >= 2) {
      const widths = vertCols.map((c) => c.w).sort((a, b) => a - b);
      const maxColW = widths[widths.length - 1];
      const maxColH = Math.max(...vertCols.map((c) => c.h));
      const mainCols = vertCols.filter((c) => !(c.w <= maxColW * 0.52 && c.h <= maxColH * 0.85));
      if (mainCols.length >= 1) vertCols = mainCols;
    }

    // Standard Japanese vertical reading order: Right-to-Left, then Top-to-Bottom.
    vertCols.sort((a, b) => b.x + b.w * 0.5 - (a.x + a.w * 0.5) || a.y - b.y);

    const vWords = [];
    const keptCols = [];
    let sawCjk = false;

    for (let ci = 0; ci < vertCols.length; ci += 1) {
      const colBox = vertCols[ci];
      let res = await recognizeVerticalColumnBox(sourceCanvas, colBox, {
        deep,
        recKind: recognitionKind(sourceLang),
        invert: isLightOnDark,
        glowTight: false,
      });

      // On glowing/low-contrast columns, test a tighter threshold and pick the stronger CJK reading.
      if (isLightOnDark || !res.text || res.confidence < 80) {
        const alt = await recognizeVerticalColumnBox(sourceCanvas, colBox, {
          deep,
          recKind: recognitionKind(sourceLang),
          invert: isLightOnDark,
          glowTight: true,
        }).catch(() => null);
        if (alt?.text) {
          const scoreRes =
            (res.text ? res.confidence : 0) +
            (res.text.match(/[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/g) || []).length * 10;
          const scoreAlt =
            alt.confidence +
            (alt.text.match(/[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/g) || []).length * 10;
          if (scoreAlt > scoreRes + 2) {
            addMetric(deep?.liveRec, "tightUsed");
            res = alt;
          }
        }
      }

      if (!res.text) continue;
      // Drop low-confidence standalone punctuation-only columns (e.g. vertical ellipsis "..." at c=33)
      // when another solid CJK column exists, so they don't drag down bubble confidence.
      const hasCjk = /[\u3000-\u9fff\uac00-\ud7af]/.test(res.text);
      if (hasCjk) sawCjk = true;
      keptCols.push(colBox);
      vWords.push({
        group: "0:0",
        line: `0:0:${ci + 1}`,
        order: ci,
        vertical: true,
        word: 1,
        x: Math.max(0, Math.round(colBox.x - cluster.x)),
        y: Math.max(0, Math.round(colBox.y - cluster.y)),
        width: Math.round(colBox.w),
        height: Math.round(colBox.h),
        confidence: !hasCjk && /^[.…・!！?？]+$/.test(res.text) ? Math.max(res.confidence, 75) : res.confidence,
        text: res.text,
      });
    }

    if (sawCjk) {
      sessionLatinStreak = 0;
      if (pageState) pageState.lockedRecKind = recognitionKind(sourceLang);
    }

    // Only accept vertical-repacked output when it actually read CJK (or explicit CJK sourceLang).
    // In "auto" mode, if a narrow English bubble (e.g. stacked "OH / NO" or "I!") had tall boxes
    // and produced zero CJK characters, fall through cleanly to standard horizontal recognition.
    if (vWords.length && (sawCjk || isExplicitCjk)) {
      return {
        words: vWords,
        matchedLines: matched,
        lineBoxes: keptCols,
        skippedClaimed: false,
        allowTesseractFallback: false,
        isVerticalCjk: sawCjk,
      };
    }
    if (isExplicitCjk) {
      return { words: null, skippedClaimed: false, allowTesseractFallback: true, isVerticalCjk: false };
    }
    // Otherwise fall through to normal horizontal pipeline for Latin/English bubbles in "auto" mode.
  }
  // Exclude tall vertical side-SFX strips (e.g. vertical "STOMP" / "DASH" right beside a spiky
  // English bubble) from horizontal dialogue clusters without dropping normal single-char "I" lines.
  let filteredMatched = matched;
  if (matched.length >= 2) {
    const horiz = matched.filter((l) => l.w >= l.h * 1.15);
    if (horiz.length >= 1) {
      const hSorted = horiz.map((l) => l.h).sort((a, b) => a - b);
      const medHorizH = hSorted[hSorted.length >> 1];
      const cleaned = matched.filter((l) => !(l.h > l.w * 1.65 && l.h >= medHorizH * 1.75));
      if (cleaned.length >= 1) filteredMatched = cleaned;
    }
  }
  const splitMatched = filteredMatched.length
    ? splitTallLineBoxesWithBlobs(filteredMatched, cluster, sourceCanvas.width, sourceCanvas.height, sourceLang)
    : [];
  let targetLines = splitMatched.length ? mergeHorizontalFragmentsInCluster(splitMatched) : [];

  // Recover short/single-character rows (such as a standalone "I" at the top of a bubble)
  // that page-scale DBNet detection can skip, using dark ink blobs already inside the cluster.
  if (targetLines.length && Array.isArray(cluster.blobs) && cluster.blobs.length) {
    const refH = Math.max(6, cluster.capH || cluster.medH || 12);
    const minRecovH = Math.max(5, refH * 0.45);
    const maxRecovH = Math.max(18, Math.round(refH * 1.65));
    let minLineY = Infinity;
    let maxLineY = -Infinity;
    for (const line of targetLines) {
      if (line.y < minLineY) minLineY = line.y;
      if (line.y + line.h > maxLineY) maxLineY = line.y + line.h;
    }
    const maxVerticalGap = Math.max(20, Math.round(refH * 1.45));
    const uncovered = cluster.blobs.filter((blob) => {
      if (blob.h < minRecovH || blob.h > maxRecovH || blob.w < 2) return false;
      if (
        (blob.x <= cluster.x + 1 || blob.x + blob.w >= cluster.x + cluster.w - 1) &&
        blob.h > refH * 1.35
      ) {
        return false;
      }
      if (cluster.mode === "dark-on-light" && blob.avgFg != null && blob.avgFg >= 150) return false;
      // Ignore distant blobs (such as detached spiky bubble peaks far above/below the dialogue).
      if (blob.y + blob.h < minLineY - maxVerticalGap || blob.y > maxLineY + maxVerticalGap) return false;
      const by1 = blob.y;
      const by2 = blob.y + blob.h;
      return !targetLines.some((line) => {
        const iy = Math.max(0, Math.min(by2, line.y + line.h) - Math.max(by1, line.y));
        return iy / Math.max(1, blob.h) >= 0.35;
      });
    });
    if (uncovered.length) {
      const extraBoxes = mergeHorizontalFragmentsInCluster(
        uncovered.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h, score: 0.75 })),
      ).map((box) => {
        const padX = Math.max(4, Math.round(box.h * 0.25));
        const padY = Math.max(3, Math.round(box.h * 0.18));
        const x1 = Math.max(0, box.x - padX);
        const y1 = Math.max(0, box.y - padY);
        const x2 = Math.min(sourceCanvas.width, box.x + box.w + padX);
        const y2 = Math.min(sourceCanvas.height, box.y + box.h + padY);
        return { x: x1, y: y1, w: Math.max(4, x2 - x1), h: Math.max(4, y2 - y1), score: box.score };
      });
      if (extraBoxes.length) {
        targetLines = mergeHorizontalFragmentsInCluster([...targetLines, ...extraBoxes]);
      }
    }
  }

  if (targetLines.length) {
    targetLines = splitTallLineBoxesWithBlobs(
      targetLines,
      cluster,
      sourceCanvas.width,
      sourceCanvas.height,
      sourceLang,
    );
    targetLines = trimVerticalLineOverlaps(targetLines, Math.max(6, cluster.capH || cluster.medH || 12));
  }

  // Single short enclosed bubble missed by page-scale det: run recognition directly on cluster box.
  if (!targetLines.length && cluster.h <= (cluster.medH || cluster.h) * 2.1 && cluster.w >= 14) {
    targetLines = [
      {
        x: Math.max(0, cluster.x - 3),
        y: Math.max(0, cluster.y - 3),
        w: Math.min(sourceCanvas.width - Math.max(0, cluster.x - 3), cluster.w + 6),
        h: Math.min(sourceCanvas.height - Math.max(0, cluster.y - 3), cluster.h + 6),
        score: 0.7,
      },
    ];
  }
  if (!targetLines.length) return { words: null, skippedClaimed: false, allowTesseractFallback: false };

  targetLines.sort((a, b) => a.y - b.y || a.x - b.x);
  const recognizedLines = [];
  const rec = deep?.liveRec;
  const batchLines = deep?.liveLlmBatch ? [] : null;

  for (let li = 0; li < targetLines.length; li += 1) {
    const lineBox = targetLines[li];
    const softAutoEn = sourceLang === "auto" && sessionLatinStreak >= 2;
    const primaryRecKind = sourceLang === "auto" && (pageState?.lockedRecKind === "en" || softAutoEn)
      ? "en" : recognitionKind(sourceLang);
    let res = await recognizeLineBox(sourceCanvas, lineBox, {
      deep,
      batchLines,
      invert: isLightOnDark,
      recKind: primaryRecKind,
    });
    // In "auto" mode, refine ASCII Latin lines with the faster/cleaner EN model and lock the page
    // (plus a soft cross-page streak) to EN once 2+ clean Latin lines are seen with zero CJK/Hangul.
    if ((primaryRecKind === "multi" || primaryRecKind === "zh") && res.text) {
      const hasCjk = /[\u3000-\u9fff\uac00-\ud7af]/.test(res.text);
      if (hasCjk) {
        sessionLatinStreak = 0;
      } else if (/[A-Za-z]/.test(res.text)) {
        const primary = res, priorMs = rec?.alternateMs || 0;
        const enRes = await recognizeLineBox(sourceCanvas, lineBox, {
          deep,
          passKind: "alternate",
          invert: isLightOnDark,
          recKind: "en",
        }).catch(() => null);
        // rec_multi is CJK-biased and often glues English words ("Afterthe", "andnow") with high
        // confidence; prefer en_rec whenever it reads clean Latin text with solid confidence.
        const enHasMoreSpaces = (enRes?.text?.match(/\s+/g) || []).length > (res.text.match(/\s+/g) || []).length;
        const confFloor = enHasMoreSpaces ? Math.max(55, res.confidence - 22) : Math.max(40, res.confidence - 10);
        if (enRes?.text && enRes.confidence >= confFloor) {
          addMetric(deep?.liveRec, "alternateUsed");
          res = enRes;
        }
        if (rec) compareFallback(rec, "latin", primary, enRes, res, priorMs);
        if (sourceLang === "auto") {
          sessionLatinStreak = Math.min(8, sessionLatinStreak + 1);
          if (pageState) {
            pageState.latinHits = (pageState.latinHits || 0) + 1;
            if (pageState.latinHits >= 2) {
              pageState.lockedRecKind = "en";
            }
          }
        }
      }
    } else if (primaryRecKind === "en") {
      // Hollow/outlined or heavily stylized English display fonts (e.g. "IT GO,") can be clipped
      // or under-read by en_rec; also verifies softAutoEn in case user switched to a CJK chapter.
      const compactEn = (res.text || "").replace(/\s+/g, "");
      const aspect = lineBox.w / Math.max(1, lineBox.h);
      const suspiciouslyShort =
        (aspect >= 2.25 && compactEn.length <= 3) || (aspect >= 3.3 && compactEn.length <= 5);
      const enLowConf = !compactEn || res.confidence < (softAutoEn ? 78 : 82) || suspiciouslyShort;
      if (enLowConf) {
        const primary = res, priorMs = rec?.alternateMs || 0;
        const multiRes = await recognizeLineBox(sourceCanvas, lineBox, {
          deep,
          passKind: "alternate",
          invert: isLightOnDark,
          recKind: "multi",
        }).catch(() => null);
        if (multiRes?.text) {
          const multiHasCjk = /[\u3000-\u9fff\uac00-\ud7af]/.test(multiRes.text);
          const multiCjkCount = (multiRes.text.match(/[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/g) || []).length;
          const allowCjkFlip =
            multiHasCjk &&
            sourceLang !== "en" &&
            (pageState?.lockedRecKind !== "en" || (multiCjkCount >= 2 && multiRes.confidence >= 82));
          if (allowCjkFlip) {
            addMetric(deep?.liveRec, "alternateUsed");
            sessionLatinStreak = 0;
            if (pageState) pageState.lockedRecKind = null;
            res = multiRes;
          } else if (!multiHasCjk) {
            const enLetters = (compactEn.match(/[A-Za-z]/g) || []).length;
            const multiLetters = (multiRes.text.match(/[A-Za-z]/g) || []).length;
            const betterShort = suspiciouslyShort && multiLetters > enLetters && multiRes.confidence >= 78;
            const betterConf =
              !suspiciouslyShort && multiLetters >= enLetters && multiRes.confidence >= res.confidence + 6;
            if (betterShort || betterConf) {
              addMetric(deep?.liveRec, "alternateUsed");
              res = multiRes;
            }
          }
        }
        if (rec) {
          const low = primary.confidence < (softAutoEn ? 78 : 82);
          const trigger = !compactEn ? "blank" : suspiciouslyShort ? (low ? "shortLow" : "shortOnly") : "low";
          compareFallback(rec, trigger, primary, multiRes, res, priorMs,
            res === multiRes && /[\u3000-\u9fff\uac00-\ud7af]/.test(res.text));
        }
      } else if (softAutoEn && /[A-Za-z]/.test(compactEn)) {
        sessionLatinStreak = Math.min(8, sessionLatinStreak + 1);
      }
    }
    if (!res.text) continue;
    const tokens = res.text.split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    recognizedLines.push({ lineBox, text: res.text, confidence: res.confidence, tokens });
    if (rec) linkFallbackLine(res, recognizedLines.at(-1));
  }
  if (batchLines) finishBatchGroup(deep.liveLlmBatch, batchLines, sourceLang);

  // Drop stray leading/trailing single-digit OCR artifacts caused by sharp spiky bubble peaks
  // (e.g. a pointed top spike misread as "4" right above "THE FLY SWATTER!!").
  if (recognizedLines.length >= 2) {
    const heights = recognizedLines.map((r) => r.lineBox.h).sort((a, b) => a - b);
    const medLineH = Math.max(8, heights[heights.length >> 1]);
    const LEADING_DIGIT_FOLLOW = /^(?:THE|A|AN|I|IT|HE|SHE|WE|THEY|YOU|MY|OUR|HIS|HER|THIS|THAT|WHAT|WHO|WHY|HOW|WHEN|WHERE|OH|AH|NO|YES|WAIT|HEY|STOP|SO|BUT|AND|IF|DON['’]?T|CAN['’]?T|WON['’]?T)$/i;
    const first = recognizedLines[0];
    const second = recognizedLines[1];
    if (first.tokens.length === 1 && /^\d$/.test(first.tokens[0])) {
      const gap = second.lineBox.y - (first.lineBox.y + first.lineBox.h);
      const looksLikeSpike =
        first.confidence < 92 ||
        (first.lineBox.w <= first.lineBox.h * 1.45 && gap > medLineH * 0.45) ||
        LEADING_DIGIT_FOLLOW.test(second.tokens[0] || "");
      if (looksLikeSpike) recognizedLines.shift();
    }
    if (recognizedLines.length >= 2) {
      const last = recognizedLines[recognizedLines.length - 1];
      const prev = recognizedLines[recognizedLines.length - 2];
      if (last.tokens.length === 1 && /^\d$/.test(last.tokens[0])) {
        const gap = last.lineBox.y - (prev.lineBox.y + prev.lineBox.h);
        if (last.confidence < 90 || (last.lineBox.w <= last.lineBox.h * 1.45 && gap > medLineH * 0.65)) {
          recognizedLines.pop();
        }
      }
    }
    // Drop isolated 1-3 char side-SFX fragments (e.g. vertical "STOMP" misread as "OR") that
    // have zero horizontal overlap with the rest of the bubble's dialogue column.
    if (recognizedLines.length >= 3) {
      const filtered = [];
      for (let ri = 0; ri < recognizedLines.length; ri++) {
        const cur = recognizedLines[ri];
        const compact = cur.text.replace(/[^A-Za-z0-9]/g, "");
        if (compact.length > 0 && compact.length <= 3 && cur.tokens.length === 1) {
          let oMinX = Infinity;
          let oMaxX = -Infinity;
          for (let oi = 0; oi < recognizedLines.length; oi++) {
            if (oi === ri) continue;
            const ob = recognizedLines[oi].lineBox;
            if (ob.x < oMinX) oMinX = ob.x;
            if (ob.x + ob.w > oMaxX) oMaxX = ob.x + ob.w;
          }
          const curX0 = cur.lineBox.x;
          const curX1 = cur.lineBox.x + cur.lineBox.w;
          const horizDisjoint = curX1 < oMinX - 4 || curX0 > oMaxX + 4;
          if (horizDisjoint) continue;
        }
        filtered.push(cur);
      }
      if (filtered.length >= 1) {
        recognizedLines.length = 0;
        recognizedLines.push(...filtered);
      }
    }
  }

  const words = [];
  const keptLineBoxes = [];
  for (let li = 0; li < recognizedLines.length; li += 1) {
    const { lineBox, text, confidence, tokens } = recognizedLines[li];
    keptLineBoxes.push(lineBox);
    const totalChars = Math.max(1, text.replace(/\s+/g, "").length);
    let cursor = 0;

    for (let wi = 0; wi < tokens.length; wi += 1) {
      const tok = tokens[wi];
      const relX = lineBox.x - cluster.x + (cursor / totalChars) * lineBox.w;
      const wWidth = Math.max(4, (tok.length / totalChars) * lineBox.w);
      words.push({
        group: "0:0",
        line: `0:0:${li + 1}`,
        word: wi + 1,
        x: Math.max(0, Math.round(relX)),
        y: Math.max(0, Math.round(lineBox.y - cluster.y)),
        width: Math.round(wWidth),
        height: Math.round(lineBox.h),
        confidence,
        text: tok,
      });
      cursor += tok.length;
    }
  }

  // Return matchedLines to caller so ocrImage commits claimedLines only after the bubble is accepted.
  if (rec) linkFallbackWords(recognizedLines, words);
  return {
    words: words.length ? words : null,
    matchedLines: matched,
    lineBoxes: keptLineBoxes,
    skippedClaimed: false,
    allowTesseractFallback: false,
  };
}
