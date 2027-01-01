# Yomichi Y6 — Cari chapter di situs dari Sites Bar

Tahap berikutnya adalah [Y7 — Smart Continue Reading](yomichi-y7-plan.md) untuk memilih posisi baca utama dan memakai kembali hasil pencarian yang masih berlaku.

**Implementasi 29 Desember 2026.** Buka **Riwayat baca → pilih seri → Cari lanjutan**. Terjemahan boleh mati. Situs tujuan harus terdaftar, mendapat izin browser dan memiliki Yomichi aktif. Dari popup halaman seri, pengguna juga bisa memilih acuan di riwayat lewat alur Y3.

## Alur pengguna

1. Yomichi memakai kunjungan yang diklik. Untuk pindah situs, pilih **Cek sumber lain** pada seri yang sudah dihubungkan. Jika belum ada padanan, konfirmasi posisi di sumber tujuan.
2. Yomichi mengutamakan tab seri yang cocok. Pada situs dengan ID chapter yang tidak memuat identitas seri, tab chapter yang persis sama lebih diutamakan. Jika ada beberapa pilihan, pengguna memilih satu tab.
3. Bila tidak ada tab yang cocok, WEBTOON dan ManhuaPlus punya jalur HTML publik untuk format URL yang didukung. MangaFire memakai tab daftar seri. Adaptor umum menawarkan **Buka chapter tersimpan & periksa**. Setelah diklik, halaman asli dimuat di tab latar belakang yang terlihat di bilah tab. Situs dapat memuat gambar dan menjalankan skrip seperti saat dibuka biasa. Tab tetap tersedia untuk pemeriksaan manual.
4. Jika reader hanya memuat satu tautan seri yang cocok di navigasinya, pengguna bisa memilih **Buka daftar & periksa**. Yomichi tidak menyusun alamat daftar dari nama komik.
5. Pilih chapter yang ditawarkan untuk membukanya. Yomichi memeriksa ulang izin, kunjungan, dokumen dan tautan. Perubahan daftar membatalkan pembukaan hasil lama. Memeriksa hasil sendiri tidak menambah progres.

## Cakupan Sites Bar

Contoh pola berikut berasal dari [tes rute](../tests/yomichi-routes.test.mjs). Jalur tab bergantung pada struktur halaman yang dimuat. Tes Chrome menggunakan halaman lokal di origin terkait untuk memeriksa izin, pengiriman pesan dan pemilihan chapter. HTML publik diuji terpisah.

| Situs | Contoh pola atau bukti | Jalur yang tersedia |
| --- | --- | --- |
| WEBTOON | `title_no`, bahasa, episode dan navigasi reader | HTML publik dan tab seri Y5 |
| ManhuaPlus | `/manga/seri/chapter-361-1/`, opsi terpilih dan tombol Next | HTML publik, tab seri atau reader |
| MangaFire | `/read/` dan `/title/` dengan ID seri | Tab seri Y3 |
| MANGA Plus | `/titles/…` dan `/viewer/…` | Tab dengan URL chapter persis |
| MangaDex | `/title/…/slug` dan `/chapter/…/1` | Tab dengan ID chapter yang tersimpan |
| WeebCentral | `/series/…/slug` dan `/chapters/…` | Tab dengan URL chapter persis |
| Batoto | `/series/…` dan `/chapter/…` | Tab dengan URL chapter persis |
| Tapas | `/series/…/info` dan `/episode/…` | Tab dengan URL episode persis |
| Asura Scans | `/series/seri/chapter/…` | Tab dengan slug seri yang cocok |
| Naver Webtoon | `/webtoon/detail` dengan `titleId` dan `no` | Tab dengan ID seri dan label episode |
| KakaoPage | `/content/…/viewer/…` | Tab dengan ID seri dan label episode |
| Kuaikan Manhua | `/web/topic/…` dan `/webs/comic-next/…` | Tab dengan URL chapter persis |
| Colamanga | `/manga-…/…html` | Pola simulasi, situs publik belum terverifikasi |
| Pixiv Comic | `/works/…` dan `/episodes/…` | Tab dengan URL episode persis |
| Rawkuma | `/manga/seri` dan `/seri-chapter-67` | Tab dengan slug seri yang cocok |
| Comic Walker | `/detail/…/episodes/…` | Tab dengan ID seri dan label, termasuk bagian terpisah |
| Situs custom | Contoh `/manga/seri/chapter-67` atau `/read/seri/en/chapter-67` | Tab dengan pola yang dikenali, tanpa GET dari worker |

## Keputusan teknis

- **Y6.1** memetakan [pola URL](../src/shared/yomichi-routes.js) untuk seluruh katalog bawaan dan situs custom. Pemeriksaan dari Riwayat memerlukan HTTPS pada port standar. Registrasi, izin dan aktivasi tetap diperiksa oleh worker. Tidak ada izin baru atau migrasi IndexedDB.
- **Y6.2** menambahkan [pemindaian DOM](../src/content/yomichi-generic.js) saat diminta. Pemindai membaca daftar, opsi dropdown yang memuat URL, navigasi Next dan Previous serta tautan seri di breadcrumb. Label Bab, 話, 话 dan 화 dapat dinormalisasi untuk pencocokan. ID internal seperti `/episode/99999` tidak menyatakan nomor episode. Batas hasil tetap 1.000 entri dan 256 KiB.
- **Y6.3** menghubungkan alur [Riwayat](../src/reader/history-resume.js) ke tab yang diperiksa. Situs custom memakai tab normal. Pencarian tidak menjalankan OCR, penerjemahan, pemantauan berkala atau pemindaian daftar selama scroll. Tab reader yang baru dibuka diperiksa paling banyak tiga kali setelah dimuat, dengan batas waktu delapan detik.
- **Y6.4** menambah [pemeriksaan ManhuaPlus](../src/background/yomichi-manhua.js). Untuk pola yang dikenali pada host persis `manhuaplus.com`, worker mengembalikan garis miring akhir yang dinormalisasi Y1 dan membaca satu dokumen publik per pemeriksaan. Semua dropdown yang terlihat harus sepakat dengan tombol Next. Hanya pasangan lokal yang diperiksa. URL lain, pengalihan dan akses yang memerlukan login tidak diikuti. Tidak ada cookie, referrer, eksekusi skrip atau unduhan gambar lewat jalur ini.
- **Y6.5** memeriksa kecocokan URL acuan, asal, urutan, nomor, bagian, bahasa dan edisi. Daftar tidak lengkap, pilihan ganda, tautan terkunci atau penomoran yang meragukan memerlukan pemeriksaan manual. Daftar dari adaptor umum tidak membuktikan bahwa pengguna sudah mencapai chapter terbaru. Situs yang memakai tombol tanpa URL, tautan sementara atau format lain mungkin memerlukan adaptor khusus.

## Verifikasi

- `bun run build`, `npm run test:unit` dan `npm run test:yomichi` mencakup jalur lama, [tes Chrome Y6](../tests/yomichi-universal.mjs) dan [tes parser ManhuaPlus](../tests/yomichi-manhua.test.mjs). Chrome memakai profil sementara dan halaman simulasi. Tes memeriksa mode original, alur persetujuan tab, perubahan halaman, situs custom, varian, pencabutan akses dan jalur tanpa tab.
- `npm run test:yomichi:manhua` menggunakan dua halaman publik tetap. Pada 29 Desember 2026, [361.1](https://manhuaplus.com/manga/tales-of-demons-and-gods01/chapter-361-1/) menunjuk 361.5 dan [365.1](https://manhuaplus.com/manga/tales-of-demons-and-gods01/chapter-365-1/) menunjuk 365.5. Hasil ini berlaku untuk sampel tersebut. Pengujian publik WEBTOON dan MangaFire tercatat di [Y5](yomichi-y5-plan.md).
- Pemeriksaan struktur pada [Comic Walker](https://comic-walker.com/detail/KC_001014_S) menemukan chapter yang terbagi menjadi beberapa bagian. HTML awal [Kuaikan](https://www.kuaikanmanhua.com/web/topic/22941/) dan [Naver](https://comic.naver.com/webtoon/list?titleId=183559) pada sampel tidak cukup untuk jalur tanpa tab. Pemeriksaan struktur tidak menjamin alur baca lengkap di situs publik.
