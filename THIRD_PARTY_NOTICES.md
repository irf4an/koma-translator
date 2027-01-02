# Third-Party Notices

This project's own source code is licensed under `LICENSE` (PolyForm Noncommercial 1.0.0).
The third-party models, runtimes, and fonts bundled or fetched by setup remain under their respective licenses:

1. **PaddleOCR `PP-OCRv5`, `PP-OCRv6 Tiny` and `PP-OCRv6 Small` ONNX Models** (`vendor/models/`)
   - Source: PaddlePaddle / `snowfluke/ppu-paddle-ocr-models`
   - License: Apache License 2.0

2. **Comic Text and Bubble Detector ONNX Model** (`vendor/models/bubble_det.onnx`)
   - Source: `ogkalu/comic-text-and-bubble-detector` (`detector-v4-s_int8.onnx`, RT-DETR)
   - License: Apache License 2.0

3. **LaMa-Manga Quantized Inpainting ONNX Model** (`vendor/models/lama_manga_int8.onnx`)
   - Source: `Liiesl/lama-manga-onnx-quant` (`lama-manga_int8.onnx`, derived from `mayocream/lama-manga-onnx` / Suvorov et al., LaMa)
   - License: Apache License 2.0

4. **ONNX Runtime Web** (`onnxruntime-web`, `vendor/ort/`)
   - Copyright (c) Microsoft Corporation
   - License: MIT License

5. **Tesseract.js & Tessdata** (`vendor/tesseract.min.js`, `vendor/worker.min.js`, `vendor/core/`, `vendor/tessdata/`)
   - Copyright (c) Tesseract.js contributors
   - License: Apache License 2.0 (see `vendor/core/LICENSE`, `vendor/tesseract.min.js.LICENSE.txt`, `vendor/worker.min.js.LICENSE.txt`)

6. **Comic Fonts** (`vendor/fonts/`)
   - Bangers (Vernon Adams, SIL Open Font License 1.1)
   - Comic Neue (Craig Rozynski, SIL Open Font License 1.1)
   - Komika Axis (Apostrophic Labs)
   - CC Wild Words (Comicraft)
