# Koma Translator

A free, unlimited, local-first Chrome extension for reading manga across languages directly in your browser — **no credits, no subscriptions, and no mandatory API keys**.

Text detection and recognition run locally on your device using **PaddleOCR (`PP-OCRv5`) ONNX** via `onnxruntime-web`, paired with **1-page contextual translation** and clean comic-style speech-bubble overlays.

---

## Interface

| Translate | Settings |
| :---: | :---: |
| ![Translate tab](docs/ui-translate.png) | ![Settings tab](docs/ui-settings.png) |

---

## Features

- **Local On-Device OCR (`PP-OCRv5` ONNX)**
  Runs page-level text line detection (`det.onnx`) and high-accuracy recognition (`en_rec.onnx` / `rec_multi.onnx`) locally inside a Manifest V3 offscreen document, with lazy Tesseract WASM fallback for vertical CJK columns.
- **1-Page Contextual Translation**
  Combines all speech bubbles on a page into a single indexed context request so pronouns, subjects, and conversational tone stay consistent across panels, with natural casual Indonesian dialogue rules.
- **SFX / Onomatopoeia Filtering**
  Skips floating sound effects so background artwork stays intact instead of being covered by oversized boxes.
- **Comic-Native Bubble Overlays**
  Replaces bubble text with clean background masking and comic typefaces (`CC Wild Words`, `Bangers`, `Comic Neue`, `Komika Axis`, `Noto Sans`), plus:
  - Hover **Tooltips** to inspect the original text
  - Quick **Translated / Original** view toggle
  - Per-page **Re-Translate** and **Download** buttons
  - Persistent 7-day local translation cache
- **Optional BYOK AI Mode**
  Prefer an LLM? Switch to **BYOK AI** in Settings with your own **Gemini**, **OpenAI**, **OpenRouter**, or custom OpenAI-compatible API key for 1-shot Vision + Translation.
- **Themes & Localization**
  Includes **Classic Paper**, **Shounen Cobalt**, and **Shoujo Iris** themes, with English and Bahasa Indonesia interface support (`Auto` defaults Indonesian Chrome/timezone users to Indonesian).

---

## Installation (From Source)

### Prerequisites
- [Bun](https://bun.sh/) (or Node.js 20+)
- Google Chrome / Chromium (v116+)

### Steps
1. Clone the repository and install dependencies:
   ```bash
   git clone https://github.com/irf4an/koma-translator.git
   cd koma-translator
   bun install
   ```
2. Download the local `PP-OCRv5` ONNX models and copy `onnxruntime-web` WASM files:
   ```bash
   bun run setup
   ```
3. Build the extension bundles:
   ```bash
   bun run build
   ```
4. Load in Chrome:
   - Open `chrome://extensions`
   - Enable **Developer mode**
   - Click **Load unpacked** and select the project root folder

---

## Testing

Run unit tests (typography layout + contextual translation):

```bash
bun run test:unit
```

---

## License

This project's source code is licensed under the **[PolyForm Noncommercial License 1.0.0](LICENSE)** — free for personal, educational, and non-commercial use. Commercial use, resale, paid credit systems, and monetization are strictly prohibited.

Third-party models, runtimes, and fonts remain under their respective licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
