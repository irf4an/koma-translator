




<p align="center">
  <img src="img/icon128.png" width="96" height="96" alt="Koma Translator icon: two overlapping comic speech bubbles" />
</p>

<h1 align="center">Koma Translator</h1>

<p align="center"><strong>Read manga across languages with zero credits and zero setup.</strong></p>

<p align="center">A local-first Chrome extension that translates manga speech bubbles directly over the page using on-device <strong>PaddleOCR (PP-OCRv5) ONNX</strong> and 1-page contextual translation. No credit caps, no subscriptions, no mandatory API keys, no analytics.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4" alt="Chrome Manifest V3" />
  <img src="https://img.shields.io/badge/OCR-PaddleOCR%20PP--OCRv5%20ONNX-00A86B" alt="PaddleOCR PP-OCRv5 ONNX" />
  <img src="https://img.shields.io/badge/runtime-onnxruntime--web-5C4EE5" alt="ONNX Runtime Web" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-orange" alt="PolyForm Noncommercial 1.0.0" /></a>
</p>

<p align="center">
  <a href="#showcase">Showcase</a> ·
  <a href="#why-koma-translator">Why Koma Translator</a> ·
  <a href="#interface">Interface</a> ·
  <a href="#features">Features</a> ·
  <a href="#install-from-source">Install</a> ·
  <a href="#license">License</a>
</p>

---

## Showcase
https://github.com/user-attachments/assets/6555099a-501a-4134-bef3-d14a8af311f7
<p align="center">
  <a href="docs/Koma-Translator.mp4">
    <img src="docs/showcase-poster.png" width="840" alt="Koma Translator showcase video preview — click to watch" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/irf4an/koma-translator/raw/main/docs/Koma-Translator.mp4">Watch / Download Full Demo Video (1080p MP4)</a>
</p>

---

## Why Koma Translator

Most manga translator extensions lock reading behind weekly credit limits or paid API keys before you even finish a chapter. Koma Translator flips that model so reading stays free and effortless:

- **No credits, no paywalls.** Local mode runs with zero servers and zero usage quotas. Read one chapter or a hundred.
- **No setup required.** Install the extension, toggle a site on, and click **Translate**. API keys are completely optional.
- **On-device PaddleOCR (`PP-OCRv5`).** Replaces blurry legacy OCR with neural text-line detection and recognition inside Chrome's offscreen runtime.
- **Whole-page context.** Sends all bubbles on a page together in reading order instead of isolated lines, keeping pronouns and tone consistent across panels.
- **Built for casual reading.** Natural Indonesian dialogue rules, comic lettering fonts, and automatic sound-effect filtering so artwork stays clean.
- **Private.** No user accounts, no tracking, no telemetry, and BYOK keys stay strictly in your browser storage.
- **Free for personal use,** under the [PolyForm Noncommercial License 1.0.0](LICENSE).

---

## Interface

<p align="center">
  <img src="docs/ui-translate.png" width="320" alt="Koma Translator Translate tab showing site toggle, Source language, Target language, Font size, and Clear cache" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="docs/ui-settings.png" width="320" alt="Koma Translator Settings tab showing Theme picker, Text, Reader Tools, AI Engine (BYOK), and System Language" />
</p>

---

## Features

What Koma Translator does, area by area, and where you find each control.

### OCR & Detection

- **Page-level neural detection.** Scans manga pages once with `PP-OCRv5` (`det.onnx`) via `onnxruntime-web` to locate dialogue lines inside speech bubbles. *Automatic*
- **Dual recognition routing.** Uses `en_rec.onnx` for crisp English spacing and `rec_multi.onnx` for multilingual/CJK text, with single-character blob recovery (such as standalone `"I"` or `"!"`) and lazy Tesseract WASM fallback for vertical CJK columns. *Automatic*
- **SFX / onomatopoeia exclusion.** Ignores floating sound effects so background art and dramatic panels are never covered by oversized text boxes. *Automatic*

### Translation & Context

- **1-page contextual translation.** Packs all bubbles `[0..N]` on a page into a single indexed context call so dialogue flows naturally from panel to panel, with automatic batch fallback if needed. *Translate tab*
- **Natural Indonesian dialogue.** Normalizes stiff machine phrasing into casual conversational Indonesian when targeting Indonesian (`id`). *Translate › Target language*
- **Smart defaults.** Automatically defaults Indonesian Chrome/timezone users to Indonesian (`id`), while supporting English, Japanese, Korean, Simplified/Traditional Chinese, Indonesian, and `Auto` source detection. *Translate tab*

### Reader Overlay

- **Clean bubble replacement.** Masks original text inside each bubble and redraws translated text with auto-fitted comic fonts (`CC Wild Words`, `Bangers`, `Comic Neue`, `Komika Axis`, `Noto Sans`). *Settings › Text*
- **Hover tooltips.** Point at any translated bubble to inspect the original OCR text in a compact dark tooltip. *Settings › Reader Tools*
- **Quick view & page controls.** Switch between **Translated** and **Original** views, trigger per-page **Re-Translate**, or **Download** the translated page image. *Settings › Reader Tools*
- **7-day local cache.** Reopening a translated chapter loads instantly from local cache, with one-click clearing anytime. *Translate › Clear translation cache*

### AI Engine (BYOK — Optional)

- **1-shot Vision + Translate.** Switch from `Local (PaddleOCR + Context)` to `BYOK AI (Vision + Translate)` to use your own **Gemini**, **OpenAI**, **OpenRouter**, or custom OpenAI-compatible endpoint. *Settings › AI Engine (BYOK)*
- **Built-in connection test.** Verify your API key and model latency directly from Settings before translating. *Settings › AI Engine (BYOK)*

### Themes & Localization

- **Three comic themes.** Switch between **Classic Paper**, **Shounen Cobalt**, and **Shoujo Iris**. *Settings › Theme*
- **Bilingual interface.** Available in English and Bahasa Indonesia (`Auto`, `English`, `Bahasa Indonesia`). *Settings › System Language*

---

## Install from source

Requires [Bun](https://bun.sh/) (or Node.js 20+) and Google Chrome / Chromium (v116+).

```bash
git clone https://github.com/irf4an/koma-translator.git
cd koma-translator
bun install
bun run setup
bun run build
```

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `koma-translator` folder.

---

## Testing

```bash
bun run test:unit
```

---

## License

This project's source code is licensed under the **[PolyForm Noncommercial License 1.0.0](LICENSE)** — free for personal, educational, and non-commercial use. Commercial use, resale, paid credit systems, and monetization are prohibited.

Third-party models (`PP-OCRv5` Apache-2.0), runtimes (`onnxruntime-web` MIT, `tesseract.js` Apache-2.0), and fonts remain under their respective licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
