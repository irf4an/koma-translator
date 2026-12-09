// Image -> canvas helpers: load, downscale, and export data URLs.
import { MAX_IMAGE_HEIGHT, MAX_IMAGE_WIDTH } from "../shared/consts.js";

export function loadImage(url, { crossOrigin = true } = {}) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${url.slice(0, 120)}`));
    img.src = url;
  });
}

// Probe whether a <canvas> actually has drawn artwork (not empty transparent or flat solid fill).
export function isCanvasPopulated(srcCanvas) {
  if (!srcCanvas || srcCanvas.width < 8 || srcCanvas.height < 8) return false;
  const probe = document.createElement("canvas");
  probe.width = 24;
  probe.height = 24;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  try {
    ctx.drawImage(srcCanvas, 0, 0, 24, 24);
    const { data } = ctx.getImageData(0, 0, 24, 24);
    let opaqueCount = 0;
    let minLum = 255;
    let maxLum = 0;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a <= 16) continue;
      opaqueCount += 1;
      const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }
    return opaqueCount >= 16 && maxLum - minLum >= 16;
  } catch {
    // Tainted cross-origin canvas means an image was already drawn onto it.
    return true;
  }
}

export function elementToCanvas(target) {
  if (target.kind === "canvas") {
    const src = target.el;
    const canvas = document.createElement("canvas");
    canvas.width = src.width;
    canvas.height = src.height;
    canvas.getContext("2d").drawImage(src, 0, 0);
    return canvas;
  }
  if (target.kind === "img") {
    const img = target.el;
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  }
  const rect = target.el.getBoundingClientRect();
  return loadImage(target.url).then((img) => {
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || rect.width;
    canvas.height = img.naturalHeight || rect.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  });
}

// Same downscale contract as upstream: keep aspect ratio, clamp to max box, never upscale past min box.
export function downscale(source, { maxWidth = MAX_IMAGE_WIDTH, maxHeight = MAX_IMAGE_HEIGHT } = {}) {
  const scale = Math.min(maxWidth / source.width, maxHeight / source.height, 1);
  if (scale >= 1) return source;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(source.width * scale);
  canvas.height = Math.round(source.height * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function toDataUrl(canvas, quality = 0.95) {
  // Prefer lossless PNG for standard manga pages so crisp lettering and thin bubble outlines
  // are never softened by lossy WebP/JPEG compression before local Tesseract OCR.
  if (canvas.width * canvas.height <= 2_600_000 && Math.max(canvas.width, canvas.height) <= 4096) {
    return canvas.toDataURL("image/png");
  }
  const type = Math.max(canvas.width, canvas.height) > 16383 ? "image/jpeg" : "image/webp";
  return canvas.toDataURL(type, quality);
}

export function elementRect(el) {
  const rect = el.getBoundingClientRect();
  return {
    left: rect.left + window.scrollX,
    top: rect.top + window.scrollY,
    width: rect.width,
    height: rect.height,
  };
}
