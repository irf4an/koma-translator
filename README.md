<p align="center">
  <img src="img/icon128.png" width="96" height="96" alt="Koma Translator icon: two overlapping comic speech bubbles" />
</p>

<h1 align="center">Koma Translator</h1>

<p align="center"><strong>Translate manga, manhwa, and manhua directly on the web in one click.</strong></p>

<p align="center">A free, local-first browser extension that translates comic pages right over the original artwork. Read manga, full-color manhwa, and manhua seamlessly — no credit limits, no subscriptions, no accounts, and no tracking.</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-2.0.0-E11D48" alt="Version 2.0.0" />
  <img src="https://img.shields.io/badge/browser-Chrome%20%26%20Chromium-4285F4" alt="Chrome and Chromium" />
  <img src="https://img.shields.io/badge/supports-Manga%20%C2%B7%20Manhwa%20%C2%B7%20Manhua-00A86B" alt="Supports Manga, Manhwa, and Manhua" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-orange" alt="PolyForm Noncommercial 1.0.0" /></a>
</p>

<p align="center">
  <a href="#showcase">Showcase</a> ·
  <a href="#highlights">Highlights</a> ·
  <a href="#interface">Interface</a> ·
  <a href="#features">Features</a> ·
  <a href="#how-to-install">How to Install</a> ·
  <a href="#license">License</a>
</p>

---

## Showcase
https://github.com/user-attachments/assets/bef1a22a-643a-4f85-be87-29758a3a29d8


---

## Highlights

- **One-click reading on the web.** Enable a comic site once and Koma Translator translates chapters right inside the page (or toggle anytime with `Alt+T`).
- **Manga, Manhwa & Manhua ready.** Works across Japanese manga, long vertical Korean manhwa/webtoons, Chinese manhua, and English scanlations — including full-color pages, dark panels, spiky shout balloons, and double bubbles.
- **No credits, no paywalls.** Free to use out of the box with no daily or weekly limits. Read one chapter or a hundred.
- **Smart chapter detection.** Stays quiet on homepages, covers, and search grids, and only activates when you open an actual chapter.
- **Clean artwork & natural lettering.** Erases original text cleanly — even on detailed artwork and dark skies — and redraws translated text with matched scale, readable contrast, and comic fonts.
- **Free mode or Bring Your Own AI.** Start translating immediately for free, or optionally plug in your own AI provider (Groq, Gemini, OpenRouter, OpenAI, or local Ollama) for extra-natural dialogue.
- **Private by design.** Runs locally in your browser with no user accounts, no telemetry, and no tracking.

---

## Interface

<p align="center">
  <img src="docs/ui-translate.png" width="320" alt="Koma Translator Translate tab" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="docs/ui-settings.png" width="320" alt="Koma Translator Settings tab" />
</p>

---

## Features

### Smart Page Reading
- **Automatic text & bubble detection.** Finds speech bubbles, narration boxes, and floating dialogue automatically across standard pages and long vertical webtoon strips.
- **Clean background cleanup.** Clears original text cleanly over white bubbles, dark panels, glowing text, and busy artwork, with an optional **AI Inpainting** toggle for detailed full-color scenes.
- **Speech Bubbles Only mode.** Optionally skip wall posters, shop signs, and ambient background text while keeping all real dialogue intact.
- **Zoom-safe overlays.** Translated text stays aligned and crisp even when you zoom in, zoom out, or resize your browser window.

### Translation & Customization
- **Multi-language support.** Translates from Japanese, Korean, Chinese (Simplified & Traditional), English, or **Auto** detection into your preferred language.
- **Whole-page & chapter context.** Translates bubbles together in reading order so conversations flow naturally from panel to panel.
- **Dialogue styles & Custom Glossary.** When using your own AI provider, pick a dialogue tone (**Casual**, **Slang**, or **Neutral**) and define a **Custom Glossary** (`Original = Translation`) so character names, skills, and terms stay consistent across chapters.
- **Comic fonts & sizing.** Choose from 5 built-in comic lettering fonts (`CC Wild Words`, `Bangers`, `Comic Neue`, `Komika Axis`, `Noto Sans`) with **Auto** or custom text size.

### Reader Controls & Themes
- **Click to peek & hover tooltips.** Click any translated bubble to view the original panel text, or hover over a bubble to see the original text in a tooltip.
- **Quick view, re-translate & download.** Switch instantly between **Translated** and **Original** views, re-translate individual pages, or download any translated page as an image.
- **Instant local cache.** Chapters you have already read reopen immediately from local cache, with one-click cache clearing anytime.
- **Themes & bilingual UI.** Pick from **Classic Paper**, **Shounen Cobalt**, or **Shoujo Iris** themes, with English and Bahasa Indonesia interface options.

---

## How to Install

### Requirements
- A Chromium-based browser (**Chrome**, **Helium**, **Brave**, **Edge**, etc., version 116+)
- [Bun](https://bun.sh/) (or Node.js 20+)

### Installation Steps

```bash
git clone https://github.com/irf4an/koma-translator.git
cd koma-translator
bun install
bun run setup
bun run build
```

1. Open your browser's extensions page (`chrome://extensions` or `helium://extensions`).
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `koma-translator` folder.

### Quick Start

1. Open your favorite manga, manhwa, or manhua site and navigate to any chapter.
2. Click the **Koma Translator** icon in the toolbar and switch **Translate this site** to **ON**.
3. Pick your source and target language — pages translate automatically as you read.

---

## License

This project's source code is licensed under the **[PolyForm Noncommercial License 1.0.0](LICENSE)** — free for personal, educational, and non-commercial use. Commercial use, resale, paid credit systems, and monetization are prohibited.

Third-party components and fonts remain under their respective licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
