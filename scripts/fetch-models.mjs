import fs from "node:fs";
import path from "node:path";
import { textDetectors } from "../src/shared/ocr-detectors.js";
import { chineseRecognitionAssets } from "../src/shared/ocr-recognition.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const MODELS_DIR = path.join(ROOT, "vendor", "models");
const ORT_DST = path.join(ROOT, "vendor", "ort");
const ORT_SRC = path.join(ROOT, "node_modules", "onnxruntime-web", "dist");

const HF_BASE = "https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main";
const HF_BUBBLE_BASE = "https://huggingface.co/ogkalu/comic-text-and-bubble-detector/resolve/main";
const HF_LAMA_BASE = "https://huggingface.co/Liiesl/lama-manga-onnx-quant/resolve/main";
const MODEL_FILES = [
  ...[...Object.values(textDetectors), ...chineseRecognitionAssets]
    .map(({ localPath, remoteUrl }) => [path.basename(localPath), remoteUrl]),
  ["rec_multi.onnx", `${HF_BASE}/recognition/PP-OCRv5_mobile_rec_infer.onnx`],
  ["dict_multi.txt", `${HF_BASE}/recognition/ppocrv5_dict.txt`],
  ["en_rec.onnx", `${HF_BASE}/recognition/multi/en/v5/en_PP-OCRv5_mobile_rec_infer.onnx`],
  ["en_dict.txt", `${HF_BASE}/recognition/multi/en/v5/ppocrv5_en_dict.txt`],
  ["ko_rec.onnx", `${HF_BASE}/recognition/multi/korean/v5/korean_PP-OCRv5_mobile_rec_infer.onnx`],
  ["ko_dict.txt", `${HF_BASE}/recognition/multi/korean/v5/ppocrv5_korean_dict.txt`],
  ["bubble_det.onnx", `${HF_BUBBLE_BASE}/detector-v4-s_int8.onnx`],
  ["lama_manga_int8.onnx", `${HF_LAMA_BASE}/lama-manga_int8.onnx`],
];

const ORT_FILES = [
  "ort.webgpu.min.js",
  "ort-wasm-simd-threaded.asyncify.mjs",
  "ort-wasm-simd-threaded.asyncify.wasm",
];

fs.mkdirSync(MODELS_DIR, { recursive: true });
fs.mkdirSync(ORT_DST, { recursive: true });

for (const name of ORT_FILES) {
  const src = path.join(ORT_SRC, name);
  const dst = path.join(ORT_DST, name);
  if (fs.existsSync(dst) && fs.statSync(dst).size > 0) {
    console.log(`[ok] vendor/ort/${name}`);
    continue;
  }
  if (!fs.existsSync(src)) {
    throw new Error(`Missing ${src}. Run "bun install" or "npm install" first.`);
  }
  fs.copyFileSync(src, dst);
  console.log(`[copied] vendor/ort/${name}`);
}

for (const [filename, url] of MODEL_FILES) {
  const dst = path.join(MODELS_DIR, filename);
  if (fs.existsSync(dst) && fs.statSync(dst).size > 0) {
    console.log(`[ok] vendor/models/${filename}`);
    continue;
  }
  console.log(`[downloading] ${filename}...`);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dst, buf);
  console.log(`[saved] vendor/models/${filename} (${buf.length} bytes)`);
}

console.log("Model & ONNX Runtime setup complete.");
