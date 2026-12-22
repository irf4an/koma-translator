# OCR, Inpainting & Comic Sites Reference

Concise reference of verified architecture, invariants, known custom-site gaps, and verification commands (baseline commit `48fe576`).

## 1. Key File Map

### OCR, Translation, Inpainting & Overlay
- `src/offscreen/ocr.js`: Offscreen orchestrator (`ocrImage`, `processHeadlessPage`), `labelBackgroundRegions` (`lum >= 210`), `buildClusterFromAiRegion`, `assignPaddleLinesToAiRegions`, `buildUnclaimedPaddleClusters`.
- `src/offscreen/paddle-ocr.js`: PP-OCRv5 ONNX line detection/recognition (`detectPageLines`, `recognizeClusterWithPaddle`).
- `src/offscreen/bubble-detector.js`: RT-DETR ONNX bubble detection (`detectComicBubbles`).
- `src/offscreen/contour.js`: Cavity expansion and lobe-aware contour profiling (`expandInsideBg`, `expandInscribedWhiteBox`, `refineBubbleContours`).
- `src/offscreen/inpaint.js`: Fast local erase mask builder (`buildBubbleInteriorMask`, `fillFastInpaintItems`, `buildFastInpaintPass`, `runPendingAiInpaintJob`). Supports `skipDataUrl` and `returnCanvas` for headless rendering.
- `src/offscreen/lama-inpaint.js`: Selective WebGPU LaMa-Manga ONNX refinement (`inspectNormalBackground`, `needsAiInpaint`, `buildTightAiMask`, `planLamaCrops`, `runLamaInpaintCrops`). Auto-falls back to fast local inpainting when WebGPU is unavailable.
- `src/content/overlay.js`: Light-DOM bubble/inpaint layer (`createImageLayer`, `buildBubbles`, `fitBubbleFonts`, `renderTranslatedImageBlob`, `createSideDrawer`, `createBadge`).
- `src/background/byok.js`: BYOK LLM text translation (`resolveGeminiThinkingConfig`, `parseByokTextResponse`, `runByokTextTranslate`, `testByokConnection`).
- `src/content/translate.js`: Local Google Translate / MyMemory contextual batch client + BYOK bridge.

### Sites, Reader Detection & Offline Downloader
- `manifest.json`: MV3 permissions (incl. `tabGroups` for expanded worker-tab grouping), static `host_permissions` (16 built-in sites + 9 CDN hosts), `optional_host_permissions: ["<all_urls>"]`, `content_scripts` (`content.bundle.js` on built-ins with `all_frames: false`; `sites-rail.bundle.js` on all `http(s)` pages).
- `src/shared/consts.js`: Message constants (`MESSAGE`), preferences (`PREFERENCE_KEY`), and `BATCH_ERROR_CODE.TAB_CLOSED` (`"worker_tab_closed"`).
- `src/shared/sites.js`: `BUILTIN_SITES` catalog, `normalizeSiteUrl`, `buildCustomSite`, `normalizeHostKey` (strips `www.` only), `hostToMatchPattern`, `buildBuiltinMatchPatterns`, `buildCustomSiteMatchPatterns`, `isKnownComicHost`, `isComicReaderHost`, `prepareSiteOpen`.
- `src/shared/storage.js`: `getSettings`/`setSettings` (`CUSTOM_SITES` and `BYOK_GLOSSARY` pinned to `LOCAL_ONLY_KEYS`), `ALLOW_LIST` helpers (`normalizeHost` does NOT strip `www.`).
- `src/background/main.js`: Dynamic `scripting.registerContentScripts` (`mt-custom-sites-content`), context menu sync, icon active/inactive state, `missingPermissionOrigins` (in-memory `Set`), DNR `Referer` image proxy (`fetchWithDnrHeaders`, `fetchWithReferer`, `fetchImageAsDataUrl`).
- `src/sidepanel/main.js`: Side panel Comic Sites Hub; calls `chrome.permissions.request({ origins: [pattern] })` on custom site save.
- `src/content/sites-rail.js` & `src/content/sites-drawer.js`: Lightweight launcher + Shadow DOM floating `SITES` drawer on all `http(s)` pages.
- `src/popup/main.js`: Status display (`siteInactive`), missing-permission banner/grant button, settings UI.
- `src/content/main.js`: Content-script orchestrator (`isSiteTranslationEnabled`, `handleTarget`, `drawOverlay`, `handleRouteChangeIfNeeded`, `pumpWindow`).
- `src/content/detect.js` & `src/content/chapter-gate.js`: 3-layer reader gate (`classifyPageUrl`) and live target detection (`candidateTargets`, `observeViewportChanges`).
- `src/content/image.js`: `loadImage` (defaults `crossOrigin: true`), `elementToCanvas`, `downscale`, `toDataUrl`.
- `src/shared/headless-chapter-parser.js` & `src/background/headless-downloader.js`: Zero-tab chapter discovery (hardcoded plans for `mangadex.org` API and `weebcentral.com` HTMX, plus DOM/script fallback incl. `.wt_viewer`, `.viewer__body`, `.js-episode-article` for Naver Webtoon/Tapas SSR). Original mode (`mode: "original"`) bypasses `processOffscreenPage` and translation settings, preserving raw image MIME/bytes.
- `src/content/series-scanner.js`, `src/content/chapter-downloader.js`, `src/content/batch-drawer.js`, `src/background/batch-downloader.js`: Series chapter scanning (`MANGAPLUS_HOST_RE` fast path), live lazy-image extraction (`extractLazyImageUrl`), `Translated` vs `Original` batch toggle/retry UX (`formatBatchErrorText`, `formatRetryFailedCta`, `usingBackgroundTab` notice, EN/ID i18n), and single reused expanded `Koma Downloads` background-tab fallback queue (`WORKER_TAB_GROUP_TITLE`, `autoDiscardable: false`, `closingTabIds`, `tabAbortController`, orphan cleanup on cancel).
- `src/shared/chapter-db.js`, `src/shared/cbz.js`, `src/reader/series.js`: IndexedDB offline chapter store (`normalizeChapterId` strips `#hash`; `buildChapterStorageId` appends `::original` for original mode; `withNormalizedMode` infers mode on read) and CBZ export (`sanitizeCbzFilename` appends `(Original)`, `extensionFromMimeType` preserves jpg/png/webp/avif/gif). `findAdjacentChapters` navigates strictly within the active chapter's mode.

## 2. Hard Invariants & Past Bug Pitfalls
- **Bubble-interior erase masking (`src/offscreen/inpaint.js`, `lama-inpaint.js`)**:
  - Always gate enclosed `normal`/`halo`/AI erase passes through `buildBubbleInteriorMask(...).safe` (local flood-fill bounded by dark outlines, `sidesHit <= 2` for panel-clipped bubbles, strict `lum >= 234` 1px crack-sealing fallback, 1px erosion away from `!cavity && lum < 225`).
  - Seed from the cluster's inner oval core first with a dot-free `5x5` white check (falling back to shrunk `lineBoxes` / `3x3` only if `< 12` seeds); never seed overhanging rectangular corners into halftone screentone.
  - Keep ROI padding generous (`clamp(52..96, 0.55 * max(bw, bh))`) so wide-margin bubbles reach their dark outlines.
  - Filter out border-arc/screentone blobs crossing outside `interior.safe` (`outsideSafe >= 8 || outsideSafe / len >= 0.25`) from both `glyphSet` and the Pass 2 rectangular blob-bbox wipe (`glyphBlobs`).
  - Keep `touchesBubbleBg` returning `false` when `bid <= 0` and unenclosed, and restrict `isLetterHole` (`whiteBgArea < 1200`) to `interior.enclosed` so halftone dot gaps are never wiped white.
  - Never demote a confirmed clean-white enclosed bubble (`interior.enclosed && interior.cleanWhiteInterior`) to `halo` or AI inpainting just because outer bbox corners touch screentone.
- **Canvas & overlay isolation (`src/content/overlay.js`)**:
  - Reset `ctx.globalCompositeOperation = "source-over"` and `ctx.globalAlpha = 1` before drawing base image, inpaint mask, and text in `renderTranslatedImageBlob`, and guard against zero-dimension `baseSource`.
  - Keep overlay scheme attribute namespaced as `data-mt-scheme` (never `data-theme`, which collides with host DaisyUI `[data-theme="dark"]`), and keep `.mt-root`/`.mt-layer` `background: transparent !important`.
  - Keep `createSitesDrawer` isolated inside Shadow DOM (`all: initial`), and never import `createSitesDrawer` or OCR/translation code into `sites-rail.js`.
- **Registered-site gating (`manifest.json`, `src/content/main.js`, `src/background/main.js`)**:
  - Keep `manifest.json` `content_scripts[0].matches` equal to `buildBuiltinMatchPatterns()` and included in `host_permissions` (never grant `<all_urls>` statically).
  - Gate `content/main.js`, context menus, and `Alt+T` strictly with `isKnownComicHost` (do not re-introduce `isComicReaderHost` regex bypass or `isAllowed` bypass; verified by `tests/sites.test.mjs`).
  - Cache prefix in `src/content/main.js` is `mt-cache-v40:`; after changing inpaint logic, users must click **Clear cache** (or Retranslate) to evict old masks.
- **Original vs Translated offline storage & background-tab downloader (`chapter-db.js`, `cbz.js`, `batch-downloader.js`, `content/main.js`, `batch-drawer.js`)**:
  - Use `buildChapterStorageId(urlOrId, mode, toLang)` for every offline operation. Translations use `::translated:<toLang>`, originals use `::original`. Freeze the target at batch start. IndexedDB v3 migrates legacy translations with a known target and their pages atomically. Verify migration and language separation with `node tests/chapter-language.mjs`.
  - Keep `BATCH_ERROR_CODE.TAB_CLOSED` in `src/shared/consts.js` (do not import `src/background/*` from `src/content/*`).
  - Attach `tabsApi.onUpdated` before calling `tabsApi.update(tabId, { url })` when reusing a worker tab so stale `status: "complete"` does not short-circuit navigation; guard `handleTabRemoved` with `closingTabIds` so internal cleanup never emits `worker_tab_closed`, and abort the per-chapter `tabAbortController` on user close so load/handshake settles immediately.
  - Worker tabs always open with `active: false`, attempt grouping into expanded grey `Koma Downloads` (`tabGroups` permission, degrading gracefully on unsupported windows), set `autoDiscardable: false`, prefix `document.title` with `[Koma Downloading ...]` (persisted via `MutationObserver` during SPA hydration), and always close on completion, cancel (incl. in-flight `tabsApi.create`), or recycle on handshake/timeout errors.
  - `mangafire.to` intentionally stays on tab fallback (`getDirectApiPlan` returns `null`) due to client-side `vrf` tokens and possible `<canvas>` descrambling; Naver Webtoon/Tapas SSR containers match Pass A headlessly.
  - Reader stalls and watchdog timeouts share a limit of five recovery passes per chapter (1, 2, 4, 8, 16 seconds). Close the old worker before resuming from stored indices. Defer missing slots behind untried pages. Verify the complete set of page keys in the IndexedDB finalization transaction. Explicit user tab closure and cancellation must never restart the worker.
  - Finished/cancelled status banners, error boxes, and one-click `Retry N failed` actions stay scoped to the active mode and preserve `batchState.mode`.
- **BYOK Gemini translation (`src/background/byok.js`)**:
  - Preserve `resolveGeminiThinkingConfig`: Gemini 3.x uses `{ thinkingLevel: "MINIMAL" }`, Gemini 2.5 uses `{ thinkingBudget: 0 }`, Gemini 2.0 returns `null`.
  - Keep `maxOutputTokens: 8192`, structured `responseSchema`, index-map parsing (`parseByokTextResponse`), targeted retry for missing bubble indices, and strict completeness throw (`incomplete translations`) instead of silently keeping source text.

## 3. Known Gaps & Custom-Site Tuning Checklist
When adding or debugging an unrecognized site via "+ Add Site":
1. **Permissions & open-tab injection**: `src/content/sites-drawer.js` cannot call `chrome.permissions.request` (only `src/sidepanel/main.js` and `src/popup/main.js` can). `syncCustomSiteContentScripts` registers future loads only—no `scripting.executeScript` into already-open tabs, no `permissions.onAdded` retry, and `missingPermissionOrigins` is volatile in MV3 memory. Check `all_frames: false` for iframe readers.
2. **Domain normalization & CDNs**: `normalizeHostKey` only strips `www.` (so adding `read.site.com` misses `site.com`/`m.site.com`), `buildCustomSite` deduplicates by full URL instead of host, and custom sites get 0 pre-granted CDN `host_permissions`. Built-in fast paths exist only for `mangadex.org`, `weebcentral.com`, and `mangaplus.shueisha.co.jp`.
3. **Reader gate & lazy detection**: `classifyPageUrl` returns hard `"non_reader"` on hash/localized/2-segment paths before Layer 3 DOM checks. Live `detect.js` requires populated `img.src` (does not reuse `extractLazyImageUrl` from `chapter-downloader.js`), skips Shadow DOM and CSS-class `background-image`, uses static `canvas:WxH` signature, and drops desktop images `< 275px` tall. Hash-only SPA chapter changes are ignored because `normalizeChapterId` strips `#hash`.
4. **CORS / Referer / overlay layout**: `elementToCanvas` loads `kind === "bg"` with `crossOrigin="anonymous"` before SW fallback; tainted `<canvas>` has `url: ""`; DNR `Referer` only matches initial URL host (not cross-host 3xx redirects); HTTP 403 masks missing permissions. Light-DOM `.mt-layer` leaks host CSS and does not adjust for `object-fit: contain`/`cover`, non-static `<body>`, transforms, or fullscreen top layer.
5. **State & per-site config**: `CUSTOM_SITES` is local-only with no override fields (`extraOrigins`, `ignoreChapterGate`, `imageSelector`, `refererPolicy`, `hashRouting`). `isSiteTranslationEnabled` ignores `ALLOW_LIST`; `prepareSiteOpen` mutates global `FROM_LANG` only for `RAW_SOURCE_LANGS`; `sidepanel/main.js` and `sites-drawer.js` pass empty `pinnedIds`/`hiddenIds`.

## 4. Verification, Build & Offline Evaluation
- **Build all 7 bundles** (`content`, `sites-rail`, `background`, `popup`, `offscreen`, `sidepanel`, `reader`):
  ```powershell
  bun run build
  ```
- **Run unit test suite** (14 scripts incl. `inpaint`, `contour`, `sites`, `byok`, `cbz`, `chapter-downloader`, `batch-downloader`, `headless-downloader` — covering original mode storage/CBZ, single-tab reuse & expanded `Koma Downloads` grouping, cancel race orphan cleanup, `worker_tab_closed` immediate failure, EN/ID error/retry formatters, and Naver/Tapas SSR selectors):
  ```powershell
  npm run test:unit
  ```
- **Single targeted tests**: `node tests/inpaint.test.mjs`, `node tests/sites.test.mjs`, `node tests/byok.test.mjs`, `node tests/contour.test.mjs` (full suite + e2e: `npm test`).
- **Visual typography eval**: `npm run eval:visual` (`tests/visual-eval.mjs` via Playwright + headless Chrome).
- **Offline multi-page inpaint eval notes**:
  - Serve repo root + local chapter folder over `127.0.0.1` in headless Chrome (`playwright-core` at `C:/Program Files/Google/Chrome/Application/chrome.exe`), loading `/vendor/tesseract.min.js`, `/vendor/ort/ort.webgpu.min.js`, `/tests/shim.js`, and `/dist/offscreen.bundle.js` with `aiInpainting: false` (avoids SwiftShader WebGPU hangs while testing the fast mask path).
  - Serve `.js`/`.mjs` with `; charset=utf-8` MIME header to avoid regex parse errors in content/offscreen bundles.
  - Verified baseline on `Wave, Listen to Me! 2 - Chapter 2 [Official]` (22 pages, 217 bubbles: 132 enclosed / 85 open): `border_bleed_pixels` dropped from `28,639 px` (90/132 flagged) to `60 px` (1/132 flagged, 21/22 pages at `0 px`), `background_leak_px` from `28,396 px` to `28 px`, with `0` uncleaned regressions.
  - Note: live WebGPU LaMa output was not benchmarked on CPU-only headless Chrome; `needsAiInpaint` and `buildTightAiMask` share the same `interior.safe` guard.
