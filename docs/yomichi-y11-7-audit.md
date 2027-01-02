# Y11.7 — Audit kompatibilitas pantauan situs

1 Januari 2027 · 16 situs bawaan dan 7 situs tambahan · Chrome pada Windows

**Keputusan** — Pertahankan cek berkala untuk WEBTOON dan Kiryuu. ManhuaPlus tetap memeriksa tetangga chapter pada rute tertentu. Untuk perluasan berikutnya, prioritaskan MangaKatana. MangaOni masih memerlukan pemeriksaan kedua. Weeb Central dan MangaFire tetap mengandalkan kunjungan. Audit ini tidak mengaktifkan fitur, memberikan izin baru, atau mengubah data pengguna.

## Cara membaca hasil

Kolom tab menghitung entri yang dikembalikan pemindai Yomichi pada halaman yang sudah dirender. Kolom worker menghitung kandidat URL unik yang menyerupai chapter dalam HTML tanpa cookie, sesudah tab ditutup. Kandidat bisa mencakup pintasan dan rekomendasi. HTTP 200 saja tidak memastikan seri, edisi, urutan, akses baca atau rilis terbaru. Angka nol berarti tidak terdeteksi dalam sampel. Gagal berarti tes tidak mendapat respons yang bisa diukur. Tanda — berarti tidak ada halaman seri yang diuji.

Mode pada tabel mengacu pada [aturan pantauan](../src/shared/yomichi-watch.js) dan [validasi Y11](yomichi-y11-validation.md). Hanya label **berkala** atau **tetangga** yang menunjukkan kemampuan latar belakang saat ini. Hasil saat kunjungan juga bergantung pada edisi, tab aktif dan chapter acuan.

## Situs bawaan

| Sampel | Tab | Worker | Keputusan |
| --- | ---: | ---: | --- |
| [MANGA Plus](https://mangaplus.shueisha.co.jp/titles/100171) | 0 | 0 | HTML awal 2.350 byte. Belum terbukti. |
| [MangaDex](https://mangadex.org/title/68112dc1-2b80-4f20-beb8-2f2a8716a430/dandadan) | gagal | gagal | Uji ulang API sebelum membuat adaptor. |
| [MangaFire](https://mangafire.to/title/3r5x9-dandadann) | 0–2 | 0 | Saat kunjungan. HTML awal 5.120 byte. Tunggu daftar dan pilih bahasa serta edisi. |
| [Weeb Central](https://weebcentral.com/series/01J76XYEMWA55C7XTZHP1HNARM/Dandadan) | 403 | 403 | Saat kunjungan jika daftar tersedia. Belum ada bukti akses terjadwal. |
| [Batoto](https://bato.to/) | — | — | Beranda gagal. Tidak ada sampel seri yang dapat dipilih. |
| [WEBTOON](https://www.webtoons.com/en/fantasy/tower-of-god/list?title_no=95) | 9 | 10 | **Berkala** melalui HTML. Sembilan entri cocok, ada pintasan episode pertama. RSS layak diuji terpisah. |
| [Tapas](https://tapas.io/series/tbate-comic/info) | 0 | 20 | Episode awal. Halaman menyebut pembatasan akses episode terbaru. |
| [Asura](https://asuracomic.net/) | — | — | Beranda 403. Belum ada sampel seri. |
| [Naver Webtoon](https://comic.naver.com/webtoon/list?titleId=183559) | 0 | 0 | Belum terbukti. |
| [KakaoPage](https://page.kakao.com/content/50866481) | 0 | 0 | URL berubah sesudah pemuatan. Tidak ada entri pada pemindaian ulang. |
| [Kuaikan](https://www.kuaikanmanhua.com/web/topic/22941/) | 0 | 0 | Belum terbukti. |
| [ManhuaPlus](https://manhuaplus.com/manga/tales-of-demons-and-gods01/) | 528 | 548 | **Tetangga** melalui halaman reader. Daftar seri tidak lengkap menurut pemindai. |
| [ColaManga](https://www.colamanga.com/manga-dc94027/) | 521 | 521 | Tidak terukur akibat respons situs. |
| [pixiv Comic](https://comic.pixiv.net/works/11598) | 0 | 0 | Satu sampel seri berhasil dimuat. Tautannya tidak selalu muncul di beranda. |
| [Rawkuma](https://rawkuma.com/) | — | — | Beranda 200, tidak ada tautan seri yang lolos filter. |
| [Comic Walker](https://comic-walker.com/detail/KC_001014_S) | 0 | 10 | Perlu validasi bagian episode dan parameter URL. |

## Situs tambahan

| Sampel | Tab | Worker | Keputusan |
| --- | ---: | ---: | --- |
| [Kiryuu](https://v8.kiryuu.to/manga/dandadan/) | 260 | 260 | **Berkala** setelah verifikasi dan persetujuan. Buka Chapters di tab. |
| [MangaKatana](https://mangakatana.com/manga/dandadan.25818) | 259 | 274 | Saat kunjungan. Terdapat 15 kandidat di luar hasil pemindai. |
| [MangaOni](https://manga-oni.com/manga/dandadan/) | 261 | 261 | Saat kunjungan. Verifikasi URL reader setelah normalisasi halaman pertama. |
| [Komiku](https://komiku.org/manga/dandadan/) | gagal | gagal | Uji ulang host ini. Tidak mencakup domain lain. |
| [MangaRead](https://www.mangaread.org/manga/dandadan/) | gagal | gagal | Belum terbukti. |
| [MangaPill](https://mangapill.com/manga/5505/dandadan) | gagal | gagal | Belum terbukti. |
| [VIZ](https://www.viz.com/shonenjump/chapters/dandadan) | 0 | 20 | Pola daftar belum dikenali. Validasi chapter gratis dan berbayar diperlukan. |

## API dan RSS

- [RSS Tower of God](https://www.webtoons.com/en/fantasy/tower-of-god/rss?title_no=95) merespons XML 20.413 byte dengan 20 ID episode unik pada seri 95. Sembilan ID teratas cocok berurutan dengan halaman pertama. Ini kandidat untuk mengurangi jumlah GET pada WEBTOON. Belum diuji saat episode terkunci, rilis berubah atau acuan tidak ada pada 20 entri.
- [Feed Kiryuu](https://v8.kiryuu.to/manga/dandadan/feed/) memuat empat item dengan penanda komentar. [Feed ManhuaPlus](https://manhuaplus.com/manga/tales-of-demons-and-gods01/feed/) memberi HTTP 200 tanpa XML/JSON yang dapat dipakai pada satu percobaan, lalu gagal pada uji ulang. Jangan menganggap semua tautan feed sebagai rilis seri.
- [Dokumentasi MangaDex](https://api.mangadex.org/docs/) dan [feed chapter](https://api.mangadex.org/manga/68112dc1-2b80-4f20-beb8-2f2a8716a430/feed?limit=10&translatedLanguage%5B%5D=en&order%5Bchapter%5D=desc) tidak bisa diverifikasi dari jaringan pengujian. Izin host API yang sudah ada tidak membuktikan akses. Periksa lagi dokumentasi, ketentuan penggunaan, batas laju dan varian bahasa sebelum integrasi.
- [Kuaikan Open Platform](https://www.kuaikanmanhua.com/webs/open) menampilkan formulir kerja sama. [Kakao Developers](https://developers.kakao.com/docs/en/rest-api/getting-started) dan [Naver Search](https://developers.naver.com/docs/serviceapi/search/web/web.md) tidak membuktikan tersedianya feed chapter. Untuk situs lainnya, pencarian dokumentasi publik dan pemeriksaan tautan HTML belum menemukan feed per seri yang dapat dikonfirmasi. Ketersediaan layanan di luar sampel masih terbuka.

## Kandidat dan batas keputusan

1. **MangaKatana** layak untuk percobaan adaptor terjadwal. Pada Dandadan, 259 dari 259 tautan tab cocok berurutan dengan HTML. Pada [Chainsaw Man](https://mangakatana.com/manga/chainsaw-man.21890), hasilnya 232 dari 232. Waktu GET terakhir masing-masing 755 dan 1.761 ms. Terdapat 274 dan 252 kandidat mentah. Batasi parser ke tabel seri yang tepat, ikat URL acuan ke seri, periksa chapter pecahan, dan uji pergantian rilis serta ID sebelum meminta persetujuan cek otomatis.
2. **MangaOni** memberi 261 dari 261 tautan berurutan untuk Dandadan. Pada [Chainsaw Man Oficial Colored](https://manga-oni.com/manga/chainsaw-man-oficial-colored/), worker menemukan 97 kandidat tetapi pemindai tab memberi nol. Periksa struktur dan perbedaan edisi lebih dulu.
3. **ManhuaPlus** memberi 528 tautan berurutan. Pemindai menandai daftar belum lengkap. Pertahankan pembuktian chapter berikutnya pada reader sampai urutan dan ujung daftar dapat dibuktikan.
4. **Weeb Central** tetap memerlukan daftar yang berhasil dimuat saat kunjungan. Respons 403 pada profil uji tidak menyimpulkan akses pada profil pengguna. Sumber lain yang dipantau hanya membuktikan ketersediaan rilis pada sumber itu.

## Reproduksi

- `npm run test:yomichi:audit-public` menjalankan [audit jaringan opsional](../tests/yomichi-audit-public.mjs). Skrip memeriksa bahwa semua ID bawaan masih terwakili. Untuk sampel terpilih gunakan `npm run test:yomichi:audit-public -- katana katana-csm oni oni-color webtoon`.
- Chrome memakai profil sementara dan ekstensi MV3 khusus pengujian dengan akses terbatas ke host sampel. Skrip memanggil pemindai sumber Yomichi di tab tanpa pola ajaran tersimpan. Worker pengujian mengambil HTML publik saat tab ditutup dengan GET tanpa kredensial, batas 2 MiB dan sinyal timeout 8 detik. Hanya feed publik dalam daftar eksplisit yang diperiksa. HTML, isi komentar, token dan gambar tidak disimpan dalam laporan.
- Hasil menggabungkan audit awal dan pengulangan terarah. Gambar, iframe navigasi lintas situs, permintaan selain GET/HEAD dan unduhan dibatasi. Tab Chapters Kiryuu dibuka jika tersedia. Tampilan situs dinamis dapat berbeda pada sesi pengguna. Nilai `ordered` berarti semua URL tab ditemukan dalam urutan relatif yang sama. Tautan lain bisa terselip. Nilai `complete` berasal dari pemindai, bukan jaminan katalog lengkap.
- `npm run test:yomichi:watch:public` lulus untuk WEBTOON dengan dan tanpa lanjutan, serta ManhuaPlus dengan lanjutan. Pengujian itu memakai jalur discovery produksi dari Node. Pengujian alarm Kiryuu terdokumentasi di [Y11](yomichi-y11-validation.md). Audit Y11.7 sendiri tidak mengaktifkan alarm atau mengirim notifikasi.
