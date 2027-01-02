# Koma Translator

Read [docs/ocr-and-sites-notes.md](docs/ocr-and-sites-notes.md) before editing live translation, OCR, inpainting, reader detection, site support, or downloads. It covers the live reader through L8 and batch downloads through 2C.4.

## Locate the execution path

- Live translation uses `pumpWindow` and `handleTarget` in `src/content/main.js`. Both engines use `live-google-window.js` and `live-google-pipeline.js` with independent session state. Check both engines when editing these modules.
- Tab downloads use `src/content/chapter-downloader.js`. Google and BYOK can prepare one verified image ahead in translated batches using numbered MangaFire slots or discovered chapter targets. Keep their scheduling and diagnostics separate. Only numbered MangaFire batches opt into concurrent Google OCR during LaMa inference.
- Headless downloads use `src/background/headless-downloader.js` and the offscreen page processor. Google uses two workers with ordered saves. BYOK can prefetch the next missing image and prepare its OCR in one offscreen slot after the current LaMa job settles. Keep translation and context updates sequential. Original mode preserves image bytes and bypasses OCR and translation.

## Live reader invariants

- Select the viewport anchor, up to two pages ahead and one behind. Image prefetch can reach three pages ahead. Limit each engine to one prefetched image and one speculative OCR job. Keep translation, context updates and overlays in foreground order.
- Prefer the translation cache. Revalidate the selected source, dimensions, cache key and encoded bytes after a wait. Live LLM OCR can follow an index shift only for the same connected element and unique URL. Discard stale work on navigation or cancellation.
- Keep Google service cooldowns separate from image cooldowns. For LLM, wait for tracked LaMa jobs before speculative OCR and preserve the 350 ms minimum interval between live translation starts, including manual retries.
- Keep `liveDiagnostics` observational. Live BYOK uses `liveReader` for compact prompts and adaptive retries. Batch BYOK uses `batchDownload` for compact prompts with separate format fallback and its existing retry policy. Single-chapter downloads and connection tests keep their original behavior.
- Recognition fallback and Paddle batching projections must leave inference unchanged.

## Preserve behavior

- Keep chapter variants distinct by reader URL. Use `buildChapterStorageId` with the mode and frozen target language for storage, resume, and completion checks.
- Keep speculative work bounded. Revalidate the page index and live URL, save in order, and respect cancellation. Preserve OCR, LaMa, and output quality when changing scheduling.
- Keep timing observers passive. Record only counters, timings, and fixed categories. Exclude dialogue, URLs, credentials, and raw provider errors. Keep overlapping work separate from elapsed time.

## Verify changes

- Run `bun run build` and `npm run test:unit` for extension changes. Generated bundles live in `dist/` and are rebuilt from source.
- For batch tab scheduling, run `node tests/batch-reader-pipeline.mjs` and `node tests/hidden-reader.mjs` for discovered and numbered reader fixtures.
- For headless scheduling, run `node tests/headless-ocr-pipeline.mjs` to compare serial and speculative OCR, dialogue context and WebP output with local Chrome fixtures.
- For live reader changes, run `node tests/live-google-reader.mjs` for both engines, `node tests/live-ocr-resources.mjs` for OCR parity and `node tests/reader-drawer.mjs` for report controls. The optional `npm run bench:live-llm` replay uses simulated provider replies.
- For language or storage changes, also run `node tests/chapter-language.mjs`. Check `git diff --cached --check` before committing.
