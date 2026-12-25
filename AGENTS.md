# Koma Translator

Read [docs/ocr-and-sites-notes.md](docs/ocr-and-sites-notes.md) before editing OCR, inpainting, reader detection, site support, or downloads. It covers implementation details, known gaps, and verification commands.

## Locate the execution path

- Live translation uses `pumpWindow` and `handleTarget` in `src/content/main.js`. Its viewport lookahead is independent of batch prefetch.
- Tab downloads use `src/content/chapter-downloader.js`. The Google and BYOK pipelines require a numbered MangaFire batch reader. Keep their scheduling and diagnostics separate.
- Headless downloads use `src/background/headless-downloader.js` and the offscreen page processor. Original mode preserves image bytes and bypasses OCR and translation.

## Preserve behavior

- Keep chapter variants distinct by reader URL. Use `buildChapterStorageId` with the mode and frozen target language for storage, resume, and completion checks.
- Keep speculative work bounded. Revalidate the page index and live URL, save in order, and respect cancellation. Preserve OCR, LaMa, and output quality when changing scheduling.
- Keep timing observers passive. Record only counters, timings, and fixed categories. Exclude dialogue, URLs, credentials, and raw provider errors. Keep overlapping work separate from elapsed time.

## Verify changes

Run `bun run build` and `npm run test:unit` for extension changes. For language or storage changes, also run `node tests/chapter-language.mjs`. Check `git diff --cached --check` before committing. Generated bundles live in `dist/` and are rebuilt from source.
