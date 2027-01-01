const base = "https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/b703cc4d45acb2fd6efa0f1de1abc2c6d2938730/recognition";

export const chineseRecognitionAssets = [
  { localPath: "vendor/models/rec_v6_small.onnx", remoteUrl: `${base}/PP-OCRv6_small_rec.onnx` },
  { localPath: "vendor/models/dict_v6_small.txt", remoteUrl: `${base}/ppocrv6_dict.txt` },
];

export function recognitionKind(sourceLang) {
  if (sourceLang === "zh" || sourceLang === "zh-CN" || sourceLang === "zh-TW") return "zh";
  return sourceLang === "ko" || sourceLang === "en" ? sourceLang : "multi";
}
