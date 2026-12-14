<p align="center">
  <img src="img/icon128.png" width="96" height="96" alt="Ikon Koma Translator: dua balon dialog komik yang saling tumpang tindih" />
</p>

<h1 align="center">Koma Translator</h1>

<p align="center"><strong>Baca manga lintas bahasa tanpa sistem kredit dan tanpa setup ribet.</strong></p>

<p align="center">Ekstensi Chrome lokal-pertama yang menerjemahkan balon dialog manga langsung di atas halaman menggunakan <strong>PaddleOCR (PP-OCRv5) ONNX</strong> di perangkat dan terjemahan kontekstual 1 halaman sekaligus. Tanpa batas kredit, tanpa langganan, tanpa wajib API key, tanpa analitik.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4" alt="Chrome Manifest V3" />
  <img src="https://img.shields.io/badge/OCR-PaddleOCR%20PP--OCRv5%20ONNX-00A86B" alt="PaddleOCR PP-OCRv5 ONNX" />
  <img src="https://img.shields.io/badge/runtime-onnxruntime--web-5C4EE5" alt="ONNX Runtime Web" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-orange" alt="PolyForm Noncommercial 1.0.0" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>Bahasa Indonesia</strong>
</p>

<p align="center">
  <a href="#showcase">Showcase</a> ·
  <a href="#kenapa-koma-translator">Kenapa Koma Translator</a> ·
  <a href="#tampilan">Tampilan</a> ·
  <a href="#fitur">Fitur</a> ·
  <a href="#instalasi-dari-source">Instalasi</a> ·
  <a href="#lisensi">Lisensi</a>
</p>

---

## Showcase

https://github.com/user-attachments/assets/6555099a-501a-4134-bef3-d14a8af311f7

---

## Kenapa Koma Translator

Kebanyakan ekstensi penerjemah manga membatasi pembacaan lewat kuota kredit mingguan atau API key berbayar bahkan sebelum satu chapter selesai dibaca. Koma Translator membalik model tersebut agar membaca tetap gratis dan praktis:

- **Tanpa kredit, tanpa paywall.** Mode lokal berjalan tanpa server dan tanpa kuota pemakaian. Baca satu chapter atau seratus chapter.
- **Tanpa setup rumit.** Pasang ekstensi, aktifkan situs, lalu klik **Translate**. API key sepenuhnya opsional.
- **PaddleOCR (`PP-OCRv5`) di perangkat.** Menggantikan OCR lawas yang sering meleset dengan deteksi dan pengenalan baris teks berbasis neural langsung di offscreen runtime Chrome.
- **Konteks satu halaman penuh.** Mengirim seluruh balon dialog di satu halaman secara berurutan alih-alih per baris terpisah, sehingga kata ganti dan nada percakapan tetap nyambung antar panel.
- **Nyaman untuk baca santai.** Aturan dialog bahasa Indonesia yang natural, font komik bawaan, serta penyaringan efek suara (SFX) otomatis agar gambar panel tetap bersih.
- **Privat.** Tanpa akun, tanpa pelacakan, tanpa telemetri, dan kunci BYOK tersimpan lokal hanya di storage browser kamu.
- **Gratis untuk penggunaan pribadi,** di bawah [PolyForm Noncommercial License 1.0.0](LICENSE).

---

## Tampilan

<p align="center">
  <img src="docs/ui-translate.png" width="320" alt="Tab Translate Koma Translator menampilkan toggle situs, Bahasa Sumber, Bahasa Tujuan, Ukuran Font, dan Hapus Cache" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="docs/ui-settings.png" width="320" alt="Tab Settings Koma Translator menampilkan pilihan Tema, Teks, Reader Tools, AI Engine (BYOK), dan Bahasa Sistem" />
</p>

---

## Fitur

Ringkasan lengkap apa yang dilakukan Koma Translator di tiap bagian dan di mana pengaturannya berada.

### OCR & Deteksi

- **Deteksi neural per halaman.** Memindai halaman manga satu kali menggunakan `PP-OCRv5` (`det.onnx`) melalui `onnxruntime-web` untuk menemukan baris dialog di dalam balon bicara. *Otomatis*
- **Rute pengenalan ganda.** Menggunakan `en_rec.onnx` untuk spasi bahasa Inggris yang akurat dan `rec_multi.onnx` untuk teks multibahasa/CJK, lengkap dengan pemulihan karakter tunggal (seperti `"I"` atau `"!"`) serta fallback Tesseract WASM untuk kolom vertikal CJK. *Otomatis*
- **Filter SFX & teks latar.** Mengabaikan efek suara melayang dan teks poster agar gambar panel tetap rapi, ditambah opsi mode **Speech Bubbles Only**. *Settings › Reader Tools*

### Terjemahan & Konteks

- **Terjemahan kontekstual 1 halaman.** Menggabungkan semua balon `[0..N]` pada satu halaman dalam satu panggilan berindeks agar alur dialog antar panel terasa nyambung, dilengkapi fallback otomatis 3 lapis saat penyedia mengalami rate-limit. *Tab Translate*
- **Dialog Indonesia yang natural.** Menyesuaikan kalimat kaku hasil terjemahan mesin menjadi bahasa percakapan komik yang lebih luwes saat targetnya Bahasa Indonesia (`id`). *Translate › Target language*
- **Default otomatis.** Otomatis memilih Bahasa Indonesia (`id`) bagi pengguna Chrome/zona waktu Indonesia, serta mendukung bahasa Inggris, Jepang, Korea, Mandarin Sederhana/Tradisional, Indonesia, dan deteksi sumber `Auto`. *Tab Translate*

### Overlay Pembaca

- **Penggantian balon yang rapi.** Menutup teks asli di dalam tiap balon lalu menggambar ulang teks terjemahan dengan font komik yang menyesuaikan ukuran balon (`CC Wild Words`, `Bangers`, `Comic Neue`, `Komika Axis`, `Noto Sans`). *Settings › Text*
- **Klik untuk kembalikan & tooltip hover.** Klik balon terjemahan mana saja untuk mengembalikannya ke gambar/teks asli, atau arahkan kursor untuk melihat teks OCR asli pada tooltip gelap ringkas. *Settings › Reader Tools*
- **Kontrol tampilan & halaman.** Beralih cepat antara tampilan **Translated** dan **Original**, jalankan **Re-Translate** per halaman, atau **Download** gambar halaman yang sudah diterjemahkan. *Settings › Reader Tools*
- **Cache lokal 7 hari.** Membuka kembali chapter yang sudah diterjemahkan akan langsung dimuat dari cache lokal, dan bisa dibersihkan kapan saja dengan satu klik. *Translate › Clear translation cache*

### AI Engine (BYOK — Opsional)

- **1-shot Vision + Translate.** Beralih dari `Local (PaddleOCR + Context)` ke `BYOK AI (Vision + Translate)` untuk memakai kunci API milikmu sendiri dari **Gemini**, **OpenAI**, **OpenRouter**, atau endpoint custom yang kompatibel dengan OpenAI. *Settings › AI Engine (BYOK)*
- **Uji koneksi bawaan.** Periksa validitas API key dan latensi model langsung dari menu Settings sebelum menerjemahkan. *Settings › AI Engine (BYOK)*

### Tema & Bahasa Antarmuka

- **Tiga tema komik.** Pilih antara **Classic Paper**, **Shounen Cobalt**, dan **Shoujo Iris**. *Settings › Theme*
- **Antarmuka dwibahasa.** Tersedia dalam Bahasa Inggris dan Bahasa Indonesia (`Auto`, `English`, `Bahasa Indonesia`). *Settings › System Language*

---

## Instalasi dari source

Membutuhkan [Bun](https://bun.sh/) (atau Node.js 20+) dan Google Chrome / Chromium (v116+).

```bash
git clone https://github.com/irf4an/koma-translator.git
cd koma-translator
bun install
bun run setup
bun run build
```

1. Buka `chrome://extensions` di Chrome.
2. Aktifkan **Developer mode** (Mode pengembang).
3. Klik **Load unpacked** (Muat yang belum dibuka paketnya) lalu pilih folder `koma-translator`.

---

## Pengujian

```bash
bun run test:unit
```

---

## Lisensi

Kode sumber proyek ini dilisensikan di bawah **[PolyForm Noncommercial License 1.0.0](LICENSE)** — gratis untuk penggunaan pribadi, edukasi, dan non-komersial. Penggunaan komersial, penjualan ulang, sistem kredit berbayar, dan monetisasi tidak diperbolehkan.

Model pihak ketiga (`PP-OCRv5` Apache-2.0), runtime (`onnxruntime-web` MIT, `tesseract.js` Apache-2.0), dan font tetap tunduk pada lisensinya masing-masing; lihat [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
