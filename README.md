<p align="center">
  <img src="img/icon128.png" width="96" height="96" alt="Koma Translator icon: two overlapping comic speech bubbles" />
</p>

<h1 align="center">Koma Translator</h1>

<p align="center"><strong>Read manga, manhwa, and manhua across languages with zero credits and zero setup.</strong></p>

<p align="center">A local-first Chrome extension that translates manga, manhwa, and manhua speech bubbles directly over the page using on-device <strong>ONNX Bubble AI (RT-DETR)</strong>, <strong>PaddleOCR (PP-OCRv5) ONNX</strong>, and contextual translation (free Google Translate or your own LLM). No credit caps, no subscriptions, no mandatory API keys, no analytics.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4" alt="Chrome Manifest V3" />
  <img src="https://img.shields.io/badge/Bubble%20AI-RT--DETR%20ONNX-E11D48" alt="RT-DETR Bubble Detector ONNX" />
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

---

## Why Koma Translator

Most comic translator extensions lock reading behind weekly credit limits or paid API keys before you even finish a chapter. Koma Translator flips that model so reading stays free and effortless:

- **Manga, Manhwa & Manhua ready.** Supports Japanese manga, Korean manhwa/webtoons, Chinese manhua, and English scanlations — handling standard oval bubbles, jagged shout balloons, double bubbles, dark-panel monologues, and full-color open-margin manhwa panels.
- **No credits, no paywalls.** Local mode runs with zero servers and zero usage quotas. Read one chapter or a hundred.
- **No setup required.** Install the extension, toggle a site on, and click **Translate**. API keys are completely optional.
- **On-device ONNX Bubble AI + PaddleOCR (`PP-OCRv5`).** Combines an RT-DETR comic bubble detector (`bubble_det.onnx`) with neural text-line detection and recognition inside Chrome's offscreen runtime — keeping speech bubbles accurate without uploading images to third-party vision servers.
- **Whole-page & cross-page context.** Sends all bubbles on a page together in reading order (plus recent chapter lines in LLM mode), keeping character names, pronouns, and tone consistent across panels.
- **Built for casual reading.** Natural Indonesian dialogue presets (`Casual`, `Slang`, `Neutral`), comic lettering fonts, and automatic sound-effect filtering so artwork stays clean.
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

- **AI speech-bubble detection for manga, manhwa & manhua.** Runs an on-device RT-DETR INT8 model (`bubble_det.onnx`, ~10.6 MB) via `onnxruntime-web` to locate speech bubbles, bubble text, and free text separately — splitting double bubbles cleanly, preserving jagged/spiky balloons and full-color manhwa/manhua panels, with automatic heuristic fallback if unavailable. *Automatic*
- **Page-level neural text detection & dual recognition.** Combines `PP-OCRv5` (`det.onnx`) with `en_rec.onnx` for crisp English spacing and `rec_multi.onnx` for Japanese, Korean (Hangul), Chinese (Simplified/Traditional), and stylized display lettering, plus local region re-detection for hollow/outlined fonts, dark-panel polarity detection, and lazy Tesseract WASM fallback for vertical CJK columns. *Automatic*
- **SFX & background text filtering.** Ignores floating sound effects and posters so artwork stays clean, plus a smart **Speech Bubbles Only** mode that keeps real comic dialogue and dark-panel monologues while filtering ambient signage. *Settings › Reader Tools*

### Translation & Context

- **1-page contextual translation.** Packs all bubbles `[0..N]` on a page into a single indexed context call so dialogue flows naturally from panel to panel, with automatic 3-tier fallback if Google Translate rate-limits. *Translate tab*
- **Natural Indonesian dialogue.** Normalizes stiff machine phrasing into conversational Indonesian when targeting Indonesian (`id`), with selectable dialogue tone (**Casual `aku/kamu`**, **Slang `gue/elo`**, or **Neutral**) in LLM mode. *Translate › Target language / Settings › Translation Engine*
- **Multi-script comic support.** Supports Japanese (Manga), Korean (Manhwa), Simplified & Traditional Chinese (Manhua), English, Indonesian, and `Auto` source detection, with automatic Indonesian defaults for Indonesian Chrome/timezone users. *Translate tab*

### Reader Overlay

- **Smart chapter-only activation.** Stays quietly on standby across homepages, search grids, and series detail pages, and automatically wakes up as soon as you open a chapter reader page (including SPA navigation). *Automatic*
- **Clean bubble replacement.** Masks original text inside each bubble with border-safe inpainting and redraws translated text with auto-fitted comic fonts (`CC Wild Words`, `Bangers`, `Comic Neue`, `Komika Axis`, `Noto Sans`). *Settings › Text*
- **Click-to-revert & hover tooltips.** Click any translated bubble to toggle back to the original panel text, or hover to inspect the original OCR text in a compact dark tooltip. *Settings › Reader Tools*
- **Quick view & page controls.** Switch between **Translated** and **Original** views, trigger per-page **Re-Translate**, or **Download** the translated page image. *Settings › Reader Tools*
- **7-day local cache.** Reopening a translated chapter loads instantly from local cache, with one-click clearing anytime. *Translate › Clear translation cache*

### Translation Engine (Optional LLM / BYOK)

- **Hybrid Local OCR + LLM Translate.** Switch from `Local OCR + Google Translate` to `Local OCR + LLM Translate` to keep fast on-device OCR & inpainting while sending only compact page text JSON (~10x fewer tokens than Vision APIs) to your chosen LLM. *Settings › Translation Engine*
- **Six ready-to-use provider presets.** Built-in presets for **Groq Free Tier** (`openai/gpt-oss-20b` & `openai/gpt-oss-120b`), **Google Gemini** (`gemini-3.5-flash-lite`), **OpenRouter**, **Ollama Local** (no API key required), **OpenAI**, and any **Custom** OpenAI-compatible endpoint. *Settings › Translation Engine*
- **Chapter context memory & dialogue style.** Carries the last ~6 translated lines from previous pages in the same chapter so character voice and pronouns stay consistent, paired with selectable **Casual**, **Slang**, and **Neutral** dialogue styles and a built-in **Test Connection** check. *Settings › Translation Engine*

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
bun run setup   # downloads PP-OCRv5 OCR models + RT-DETR bubble detector (~10.6 MB) + ORT WASM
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

Third-party models (`PP-OCRv5` Apache-2.0, `ogkalu/comic-text-and-bubble-detector` Apache-2.0), runtimes (`onnxruntime-web` MIT, `tesseract.js` Apache-2.0), and fonts remain under their respective licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
