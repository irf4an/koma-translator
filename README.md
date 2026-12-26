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

- **Translate as you read.** Read manga, manhwa, manhua, and webtoons with translated dialogue directly on the artwork. Press `Alt+T` to toggle translation.
- **Save a whole reading session.** On supported sites, select a range of chapters and download the originals or a translated edition.
- **Pick up where you left off.** Open **Offline Library** and select **Continue** to return to your saved page, even without an internet connection.
- **Read your way.** Pair pages for manga spreads, show one page at a time, or scroll through a long webtoon strip.
- **Get started for free.** No Koma account, subscription, or daily credit limit.

---

## Interface

### Extension popup

Choose your languages in **Translate**, then open **Settings** to change the theme, comic font, or interface language.

<p align="center">
  <img src="docs/ui-translate.png" width="320" alt="Translate tab with language selectors, Offline Library, and the Sites Sidebar switch" />
  &nbsp;&nbsp;
  <img src="docs/ui-settings.png" width="320" alt="Settings with four themes, manga fonts, reader tools, and interface language" />
</p>

### Comic Sites and Batch Download

Find a site by name or domain. On a supported series page, open **Batch Download**, scan for chapters, and select the originals or translations you want to save.

<p align="center">
  <img src="docs/ui-sites.png" width="320" alt="Comic Sites sidebar showing the current site, search, and category filters" />
  &nbsp;&nbsp;
  <img src="docs/ui-batch.png" width="320" alt="Batch Download showing language and edition filters, chapter range, and selected chapters" />
</p>

<details>
<summary>Add a site and scan for chapters</summary>

<p align="center">
  <img src="docs/ui-add-site.png" width="320" alt="Add Site form with name, URL, category, and source language" />
  &nbsp;&nbsp;
  <img src="docs/ui-scan.png" width="284" alt="Batch Download before scanning, with the Scan Chapters button" />
</p>

</details>

### Offline Library

Open **Offline Library** from the popup or the sites sidebar. Before your first download, the library shows how to find a chapter, save it, and read it offline.

![Empty Offline Library with a Browse sites button and three steps for saving a first chapter](docs/ui-welcome.png)

### Series details

Open a saved series to read its synopsis, browse downloaded chapters, or continue from your last page.

![Sample series with cover art, synopsis, genres, and chapter controls](docs/ui-series.png)

### Offline reader

Use **Layout** to switch between **Single**, **Double**, and **Strip**. Scrolling hides the navigation bar. Click or tap the center of the page to bring it back.

![Double mode with two facing pages and page markers along the left edge](docs/ui-double.png)

<details>
<summary>Single page, vertical strip, and layout settings</summary>

**Single** fits one page on screen.

![Single mode with previous and next page controls](docs/ui-single.png)

**Strip** stacks pages for continuous scrolling.

![Strip mode showing the current page in a continuous vertical chapter](docs/ui-strip.png)

**Layout** lets you change the reading direction, show the cover on its own, and toggle swipe navigation.

![Layout menu with page order, double-page offset, and swipe options](docs/ui-layout.png)

</details>

*The screenshots use sample series and artwork to demonstrate the interface.*

---

## Features

### On-page translation

- Detect speech bubbles, narration boxes, and floating text on individual pages and vertical strips. Turn on **Speech Bubbles Only** to skip background text such as signs and posters.
- Choose automatic language detection or select Japanese, Korean, Chinese (Simplified or Traditional), or English as the source.
- Click a translated bubble to check the original text. You can also switch the whole page back to the original, translate it again, or save it as an image.
- Where available, choose a dialogue style and add glossary entries such as `Original = Translation` to keep names and terms consistent across chapters.

### Batch downloads and offline library

- Filter available chapter versions, select individual chapters, or enter a range such as `1-10, 12`. Hold **Shift** and click to select consecutive chapters.
- Keep originals and translations in different languages as separate editions. Resume interrupted downloads without starting over.
- Search saved titles, chapters, or sites. Sort series by recent activity, title, or chapter count.
- Open a series to see its synopsis, creators, genres, and tags when available. Export a saved chapter as a `.cbz` file for another comic reader.

### Offline reader

- **Single** shows one page at a time. **Double** pairs facing pages and keeps wide spreads on their own. **Strip** stacks pages for continuous scrolling.
- Turn on **Offset double pages** to show the cover alone so the following pages pair correctly.
- Choose left-to-right or right-to-left reading. Tap zones, swipes, and arrow keys follow the selected direction.
- Hover over the page markers on the left to see page numbers, then click a marker to jump there. The current page is highlighted in blue.
- Switch between **Fit**, **Wide**, and **Original** to adjust the page size.

### Appearance and language

- Choose **Koma Pop**, **Tangerine**, **Matcha**, or **Taro** for the popup, sidebars, and library.
- Pick from five comic fonts and adjust the text size or let Koma size the lettering automatically.
- Use the interface in English or Bahasa Indonesia independently of your translation language.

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
