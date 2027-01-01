const base = "https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve";

export const textDetectors = {
  mobile: {
    localPath: "vendor/models/det.onnx",
    remoteUrl: `${base}/main/detection/PP-OCRv5_mobile_det_infer.onnx`,
  },
  tiny: {
    localPath: "vendor/models/det_v6_tiny.onnx",
    remoteUrl: `${base}/b703cc4d45acb2fd6efa0f1de1abc2c6d2938730/detection/PP-OCRv6_tiny_det.onnx`,
  },
};

// Auto uses Tiny unless the reader already resolved a Chinese source.
export function textDetectorKind(sourceLang = "auto") {
  return ["auto", "ko", "ja", "en"].includes(sourceLang) ? "tiny" : "mobile";
}
