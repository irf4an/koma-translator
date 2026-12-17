// Local PaddleOCR (PP-OCRv5 mobile) ONNX inference engine via onnxruntime-web.
// Runs page-level text line detection once per page and high-accuracy SVTR/CTC recognition
// per line inside bubble cavities detected by ocr.js, with zero cloud cost.
import { mapTileLineBox, mergeTiledLineBoxes, planVerticalTiles } from "./vertical-tiling.js";

const HF_MODEL_BASE = "https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main";
const MODEL_ASSETS = {
  det: {
    localPath: "vendor/models/det.onnx",
    remoteUrl: `${HF_MODEL_BASE}/detection/PP-OCRv5_mobile_det_infer.onnx`,
  },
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
};

const CACHE_NAME = "mt-paddle-models-v1";
const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];
const DET_PROB_THRESH = 0.3;
const REC_MAX_WIDTH = 640;

let detInitPromise = null;
let detSess = null;
const recLoaders = new Map(); // "en" | "multi" -> Promise<{ recSess, dict, recH }>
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

async function ensureDetReady() {
  if (detSess) return detSess;
  if (detInitPromise) return detInitPromise;
  detInitPromise = (async () => {
    const ort = ensureOrtConfig();
    const detBuf = await fetchModelBuffer(MODEL_ASSETS.det, false);
    detSess = await ort.InferenceSession.create(detBuf, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
    return detSess;
  })().catch((err) => {
    detInitPromise = null;
    throw err;
  });
  return detInitPromise;
}

async function ensureRecReady(kind = "multi") {
  const key = kind === "en" ? "en" : "multi";
  if (recLoaders.has(key)) return recLoaders.get(key);
  const loader = (async () => {
    const ort = ensureOrtConfig();
    const recAsset = key === "en" ? MODEL_ASSETS.recEn : MODEL_ASSETS.recMulti;
    const dictAsset = key === "en" ? MODEL_ASSETS.dictEn : MODEL_ASSETS.dictMulti;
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
  const recKind = sourceLang === "en" ? "en" : "multi";
  await Promise.all([ensureDetReady(), ensureRecReady(recKind)]);
}

async function detectLinesOnSlice(session, ort, sourceCanvas, width, tileY, tileH) {
  const maxSide = 800;
  const scale = Math.min(maxSide / Math.max(1, width), maxSide / Math.max(1, tileH), 1);
  const detW = Math.max(32, Math.round((width * scale) / 32) * 32);
  const detH = Math.max(32, Math.round((tileH * scale) / 32) * 32);

  if (!detScratchCanvas) detScratchCanvas = document.createElement("canvas");
  detScratchCanvas.width = detW;
  detScratchCanvas.height = detH;
  const dctx = detScratchCanvas.getContext("2d", { willReadFrequently: true });
  dctx.drawImage(sourceCanvas, 0, tileY, width, tileH, 0, 0, detW, detH);
  const rgba = dctx.getImageData(0, 0, detW, detH).data;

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
    outputs = await session.run({ [inputName]: inputTensor });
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
    if (vis[i] || prob[i] < DET_PROB_THRESH) continue;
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

      if (px > 0 && !vis[idx - 1] && prob[idx - 1] >= DET_PROB_THRESH) {
        vis[idx - 1] = 1;
        queue[tl++] = idx - 1;
      }
      if (px + 1 < detW && !vis[idx + 1] && prob[idx + 1] >= DET_PROB_THRESH) {
        vis[idx + 1] = 1;
        queue[tl++] = idx + 1;
      }
      if (py > 0 && !vis[idx - detW] && prob[idx - detW] >= DET_PROB_THRESH) {
        vis[idx - detW] = 1;
        queue[tl++] = idx - detW;
      }
      if (py + 1 < detH && !vis[idx + detW] && prob[idx + detW] >= DET_PROB_THRESH) {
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

  return lines;
}

export async function detectPageLines(sourceCanvas, width, height) {
  const session = await ensureDetReady();
  const ort = globalThis.ort;
  const tiles = planVerticalTiles(width, height);

  if (tiles.length === 1) {
    return detectLinesOnSlice(session, ort, sourceCanvas, width, 0, height);
  }

  const allLines = [];
  for (const tile of tiles) {
    const sliceLines = await detectLinesOnSlice(session, ort, sourceCanvas, width, tile.y, tile.h);
    for (const line of sliceLines) {
      allLines.push(mapTileLineBox(line, tile));
    }
  }
  return mergeTiledLineBoxes(allLines);
}

export async function recognizeLineBox(sourceCanvas, box, { invert = false, recKind = "multi" } = {}) {
  const { recSess, dict, recH } = await ensureRecReady(recKind);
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

  const pr = rctx.getImageData(0, 0, rw, recH).data;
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
        v = Math.max(0, Math.min(255, Math.round((255 - lum) * 1.15)));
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
  try {
    outputs = await recSess.run({ [inputName]: recInput });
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
  return {
    text: text.trim(),
    confidence: Math.round(avgProb * 100),
  };
}

function mergeHorizontalFragmentsInCluster(lines) {
  if (lines.length <= 1) return lines;
  const sorted = [...lines].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const box of sorted) {
    let targetRow = null;
    const cy = box.y + box.h * 0.5;
    for (const row of rows) {
      const rowMidY = row.y + row.h * 0.5;
      const maxH = Math.max(box.h, row.h);
      if (Math.abs(cy - rowMidY) <= maxH * 0.45) {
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

function splitTallLineBoxesWithBlobs(lines, cluster, canvasW, canvasH, sourceLang) {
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
    const minRowH = Math.max(8, Math.round(box.h * 0.22));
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
  { sourceLang = "auto", claimedLines = null, pageState = null } = {},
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

  // Tall vertical CJK strips require vertical reading support (let Tesseract handle them cleanly),
  // but do not reject horizontal English bubbles that happen to contain a narrow single-char "I" line.
  const vertCount = matched.filter((l) => l.h > l.w * 1.65).length;
  const hasWideHoriz = matched.some((l) => l.w > l.h * 1.45);
  if (
    sourceLang !== "en" &&
    pageState?.lockedRecKind !== "en" &&
    vertCount > 0 &&
    !hasWideHoriz &&
    vertCount >= Math.ceil(matched.length * 0.6)
  ) {
    return { words: null, skippedClaimed: false, allowTesseractFallback: true };
  }

  const isLightOnDark = cluster.mode === "light-on-dark";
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
    let minLineY = Infinity;
    let maxLineY = -Infinity;
    for (const line of targetLines) {
      if (line.y < minLineY) minLineY = line.y;
      if (line.y + line.h > maxLineY) maxLineY = line.y + line.h;
    }
    const maxVerticalGap = Math.max(20, Math.round(refH * 1.45));
    const uncovered = cluster.blobs.filter((blob) => {
      if (blob.h < minRecovH || blob.w < 2) return false;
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

  for (let li = 0; li < targetLines.length; li += 1) {
    const lineBox = targetLines[li];
    const softAutoEn = sourceLang === "auto" && sessionLatinStreak >= 2;
    const primaryRecKind =
      sourceLang === "en" || pageState?.lockedRecKind === "en" || softAutoEn ? "en" : "multi";
    let res = await recognizeLineBox(sourceCanvas, lineBox, {
      invert: isLightOnDark,
      recKind: primaryRecKind,
    });
    // In "auto" mode, refine ASCII Latin lines with the faster/cleaner EN model and lock the page
    // (plus a soft cross-page streak) to EN once 2+ clean Latin lines are seen with zero CJK/Hangul.
    if (primaryRecKind === "multi" && res.text) {
      const hasCjk = /[\u3000-\u9fff\uac00-\ud7af]/.test(res.text);
      if (hasCjk) {
        sessionLatinStreak = 0;
      } else if (/[A-Za-z]/.test(res.text)) {
        const enRes = await recognizeLineBox(sourceCanvas, lineBox, {
          invert: isLightOnDark,
          recKind: "en",
        }).catch(() => null);
        // rec_multi is CJK-biased and often glues English words ("Afterthe", "andnow") with high
        // confidence; prefer en_rec whenever it reads clean Latin text with solid confidence.
        const enHasMoreSpaces = (enRes?.text?.match(/\s+/g) || []).length > (res.text.match(/\s+/g) || []).length;
        const confFloor = enHasMoreSpaces ? Math.max(55, res.confidence - 22) : Math.max(40, res.confidence - 10);
        if (enRes?.text && enRes.confidence >= confFloor) {
          res = enRes;
        }
        sessionLatinStreak = Math.min(8, sessionLatinStreak + 1);
        if (pageState) {
          pageState.latinHits = (pageState.latinHits || 0) + 1;
          if (pageState.latinHits >= 2) {
            pageState.lockedRecKind = "en";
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
        const multiRes = await recognizeLineBox(sourceCanvas, lineBox, {
          invert: isLightOnDark,
          recKind: "multi",
        }).catch(() => null);
        if (multiRes?.text) {
          const multiHasCjk = /[\u3000-\u9fff\uac00-\ud7af]/.test(multiRes.text);
          if (multiHasCjk && sourceLang !== "en") {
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
              res = multiRes;
            }
          }
        }
      } else if (softAutoEn && /[A-Za-z]/.test(compactEn)) {
        sessionLatinStreak = Math.min(8, sessionLatinStreak + 1);
      }
    }
    if (!res.text) continue;
    const tokens = res.text.split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    recognizedLines.push({ lineBox, text: res.text, confidence: res.confidence, tokens });
  }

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
  return {
    words: words.length ? words : null,
    matchedLines: matched,
    lineBoxes: keptLineBoxes,
    skippedClaimed: false,
    allowTesseractFallback: false,
  };
}
