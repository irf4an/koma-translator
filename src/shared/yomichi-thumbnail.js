// Only draw decoded local files or an already loaded, verified series cover.
export function thumbnail(image, width, height) {
  const canvas = typeof document === "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
  const scale = Math.min(1, 240 / width, 360 / height);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  if (canvas.convertToBlob) return canvas.convertToBlob({ type: "image/webp", quality: .8 });
  return new Promise(resolve => canvas.toBlob(resolve, "image/webp", .8));
}
