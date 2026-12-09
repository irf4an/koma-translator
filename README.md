# Manga Translator — clone (clean-room)

Klon bersih pipeline "Manga Translator" (IsManga, `oooikipggipaohjibkmoiacmmlilgokn` v0.2.953).
Backend ismanga **tidak** dipakai: OCR lokal (Tesseract WASM) + Google Translate.

Artefak bedah asli: `../manga-translator-re/` (CRX + bundle ter-prettify + skrip probe).

## Hasil bedah ekstensi asli

| Aspek | Temuan |
|---|---|
| Bundle | `dist/{content,background,popup}.bundle.js` (webpack, minified, tersedia `.LICENSE.txt`) |
| Stack | React 19 (`react-dom-client`), Firebase Auth, Sentry, i18n `_locales` 55 bahasa |
| Backend | `api.ismanga.com/graphql`, `wss://api.ismanga.com`, `ip.ismanga.com` (image proxy), `ai.ismanga.com` |
| Header auth | `Authorization` (Firebase ID token), `ismanga-visit-id`, `ismanga-device-id`, `ismanga-service-secret` |
| Operasi inti | `createMangaByDataUrl`, `createMangaByUrl`, `pollTranslationQueue`, `logEvent`, `reportBug`, `createMagicToken` |
| Respons | `code` (`1` sukses, `12` antre, `13` proses, `15` task hilang, `10003` kuota habis) + `payload[]` berisi `x/y/width/height/imgWidth/imgHeight/inpaintingUrl/colors/fromLang/toLang` |
| Real-time | WebSocket kirim `{"action":"assign_task", payload:{taskId, langCode, canHandleProcesingEvent:true}}` |
| Batas | gambar min 275 px (120 px mobile), downscale 1920×3840, timeout request 10 s, timeout terjemahan 60 s, upload ≤300 gambar, ≤5 MB |
| Kuota | 40 kredit/minggu (free); `THROTTLED`/`QUOTA_EXCEEDED`/`TRANSLATION_BLOCKED` |
| UI | overlay `.ismanga*`, `data-ismanga-testid`, `data-ismanga-container`, panel kontrol, bookmark, font custom (Komika/Bangers/Comic Neue/Noto) |

**Status API upstream (diuji 2026-12-01):** `createMangaByUrl`/`createMangaByDataUrl` anonim selalu balas
`code: 14` (`QUEUE_PROCESS_FAILED`), `pollTranslationQueue` balas `15`. Jalur anonim mati → klon pakai backend sendiri.

Temuan sampingan: paket CRX memuat `coverage/` (lcov report) berisi path sumber asli
`/Users/chilin/Projects/ismanga/ismanga-chrome-extension/shared/...`, dan `oauth2.client_id` Google +
kunci Firebase web publik tertanam di bundle.

## Arsitektur klon

```mermaid
flowchart LR
  A[content script<br/>detect images] -->|dataURL 1920x3840| B[service worker]
  B --> C[offscreen document<br/>Tesseract WASM]
  C -->|bubbles x/y/w/h| A
  A -->|batch teks| D[Google Translate gtx]
  D --> A
  A --> E[overlay .mt-bubble + tooltip]
```

- `src/content/detect.js` — cari `img`/background-image ≥275 px, MutationObserver + scroll, dedupe via `data-mt-owner`.
- `src/content/image.js` — canvas, downscale, `toDataURL` (webp/jpeg).
- `src/content/translate.js` — `translate.googleapis.com/translate_a/t`, batch ≤900 karakter.
- `src/content/layout.js` — anti-overlap + fit font.
- `src/content/overlay.js` — bubble, tooltip teks asli, badge status, font/ukuran.
- `src/content/main.js` — orkestrasi + cache `chrome.storage.local` (7 hari) + abort on toggle.
- `src/offscreen/ocr.js` — sisi OCR: worker Tesseract (PSM 11), strip border/outline gelap besar pada canvas, pengelompokan baris spasial ke balon (minim confidence 35), fallback ke gambar asli.
- `src/background/main.js` — offscreen lifecycle, context menu, `Alt+T`, allowlist per host.
- `src/popup/*` — toggle situs, bahasa sumber/tujuan, font, ukuran, reset cache.

Perbedaan sengaja vs asli: tanpa akun/kuota, tanpa server, tanpa telemetri, tanpa WebSocket, `all_frames: false`.

## Build

```bash
bun scripts/build.mjs     # dist/{content,background,popup,offscreen}.bundle.js
```

Muat folder ini via `chrome://extensions` → Developer mode → **Load unpacked**.

## Verifikasi

```bash
bun tests/serve.mjs                                 # static server :8787 (root -> /tests/fixture/harness.html)
node tests/e2e.mjs                                  # harness di Chrome (menghasilkan tests/output.png)
```

Port dapat diubah lewat `PORT=<port> bun tests/serve.mjs` dan `TEST_PAGE=http://localhost:<port>/tests/fixture/harness.html node tests/e2e.mjs`.
`tests/fixture/harness.html` memuat bundle asli + `tests/shim.js` (shim `chrome.storage`/`runtime`),
sehingga jalur kode yang diuji identik dengan yang dijalankan ekstensi.
Chrome stable 158 menolak `--load-extension` (flag dihapus), jadi uji lewat harness halaman.

## Model OCR

`vendor/tessdata/`: `eng`, `jpn`, `kor`, `chi_sim`, `chi_tra` (tessdata_fast). Lisensi Apache-2.0.
`vendor/core/`: tesseract.js-core SIMD + non-SIMD LSTM (Apache-2.0).

## Risiko

- Google Translate `gtx` endpoint tidak resmi; bisa berubah/di-rate-limit kapan saja.
- Tesseract lemah pada huruf vertikal (`tategaki` manga Jepang asli), teks bergaya/SFX, serta teks kontras rendah; preprocessing strip border + PSM 11 + pengelompokan baris spasial memberi hasil 5/5 pada teks horizontal berbalon.
- `overflow` elemen gambar dipaksa `visible` agar overlay tidak terpotong.
