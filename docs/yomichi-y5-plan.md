# Yomichi Y5 — Automatic Chapter Discovery

[Y6](yomichi-y6-plan.md) memperluas pencarian ke situs dalam Sites Bar dan situs custom, termasuk pemeriksaan HTML publik ManhuaPlus. Catatan di bawah mendokumentasikan cakupan rilis Y5.

**Y5.1–Y5.5 diimplementasikan.** Dari Riwayat baca, klik **Cari lanjutan** untuk memeriksa sumber chapter yang dipilih. WEBTOON dapat diperiksa tanpa tab jika HTML publiknya memuat daftar. MangaFire masih memerlukan tab daftar yang sudah terbuka. Hasil menunggu pilihan pengguna sebelum membuka reader. [Rak Lanjut baca](yomichi-y7-plan.md) direncanakan untuk Y7.

## Pengalaman yang dituju

1. Pengguna memilih **HORIZON · Chapter 1 → Find next chapter**. Semua tab komik boleh tertutup. Terjemahan boleh mati.
2. Dialog yang sama menampilkan judul, chapter acuan, domain dan **Memeriksa daftar chapter…** dengan tombol **Batal**. Yomichi mencari di sumber asli terlebih dahulu.
3. Jika situs memang menampilkan Chapter 2 tepat setelah Chapter 1 dalam edisi yang sama, tampilkan **Buka Chapter 2**, domain, bahasa dan edisi yang diketahui. Jika ada Chapter 1.5 di antaranya, ikuti urutan yang terverifikasi. Contoh ini tidak mengasumsikan situs asal HORIZON atau ketersediaan Chapter 2.
4. **Lanjut Chapter 1** tetap tersedia melalui [Y4](yomichi-y4-plan.md). Riwayat membuktikan kunjungan, bukan bahwa chapter selesai. Mencari atau melihat hasil tidak mengubah progres.
5. Jika sumber asli gagal, tawarkan **Cek sumber lain** dari seri yang sudah dihubungkan lewat [Y2](yomichi-y2-plan.md). Tampilkan domain sebelum menghubunginya. Pengguna tetap bisa mencari dari tab lain lewat alur [Y3](yomichi-y3-plan.md).

## Batas rilis pertama

- Extension dengan adaptor awal MangaFire dan WEBTOON. Verifikasi keduanya secara terpisah. Situs yang mendukung riwayat belum tentu mendukung pencarian otomatis.
- Pencarian berjalan atas klik pengguna. Tidak ada pengecekan berkala, pencarian judul ke layanan eksternal, permintaan saat scroll, tab tersembunyi, izin baru, OCR, AI atau pengunduhan gambar. Situs yang diperiksa menerima permintaan ketika data lokal tidak cukup. Sebutkan domain di aksi dan dialog.
- Pertahankan popup Y3 saat pengguna berada di halaman seri. Utamakan dialog Riwayat baca yang sekarang menampilkan **Open a MangaFire or WEBTOON chapter list…** ketika tidak ada tab. Tidak perlu sidebar baru.
- Gunakan IndexedDB v5 yang ada untuk riwayat. Mulai tanpa migrasi, tanpa menyimpan HTML dan tanpa menambah metadata di jalur baca Y1. Hasil pemeriksaan hanya berlaku untuk sesi dialog dan perlu dicek ulang sebelum membuka.

## Y5.1 — Tentukan sumber dan bukti yang diperlukan

**Implementasi** [pemilihan sumber](../src/shared/yomichi-discovery.js) dan [tes keputusan](../tests/yomichi-discovery.test.mjs).

- [x] Uji kelayakan lebih dulu untuk setiap adaptor. Bandingkan tautan yang tersedia di HTML awal reader dengan daftar seri yang sudah dirender. Catat apakah ada URL daftar, identitas seri, bahasa, edisi, navigasi resmi dan pagination yang dapat diverifikasi tanpa menjalankan JavaScript situs. Catat hasil per domain tanpa menyimpan isi komik. Jika hanya DOM hidup yang memadai, prioritaskan jalur **Buka daftar & periksa** untuk adaptor itu.
- [x] Buat fungsi murni yang menerima kunjungan terpilih, sumber terhubung, padanan tersimpan dan tab yang memenuhi syarat. Hasilnya menentukan satu sumber, cara mengecek dan alasan bila tidak tersedia. Gunakan `chapterKey` yang diklik, termasuk kunjungan lama, walau ada chapter yang lebih baru.
- [x] Validasi ulang `readingRecord`, `readingUrl` dan `sourceSeriesKey`. Cocokkan ID MangaFire pada format `/read/…` dan `/title/…/chapter/…`, atau `title_no` beserta jalur bahasa WEBTOON. Kemiripan judul saja tidak cukup. Pisahkan URL reader dari URL seri.
- [x] Prioritaskan satu tab daftar yang cocok persis dan lolos pemeriksaan Y3. Jika tidak ada, rencanakan pembacaan HTML dari URL chapter asli untuk menemukan tautan seri yang ditampilkan situs. Jangan menebak URL daftar dari slug, menambah angka di URL atau mencoba semua domain. Sediakan alasan terpisah untuk akses mati, adaptor belum tersedia dan identitas ambigu.

**Lulus bila** kasus tanpa tab, tab salah seri, dua edisi, format URL lama, sumber dipisah dan situs tanpa adaptor menghasilkan keputusan yang bisa diuji tanpa DOM, jaringan atau perubahan riwayat.

### Hasil pemeriksaan awal Y5.1

Pemeriksaan 28 Desember 2026 memakai GET publik tanpa cookie, login, pengalihan atau eksekusi skrip situs. Hanya struktur tautan yang diperiksa. Sampel ini belum menjamin semua seri atau wilayah berperilaku sama.

- [Reader WEBTOON](https://www.webtoons.com/en/fantasy/tower-of-god/season-3-ep-234/viewer?episode_no=652&title_no=95) memuat tautan daftar, tautan seri lain dan navigasi episode. [Daftar seri](https://www.webtoons.com/en/fantasy/tower-of-god/list?title_no=95) memuat 10 tautan reader dan pagination. Cocokkan asal, jalur bahasa/kategori/seri dan `title_no`. Jangan memakai tautan daftar pertama tanpa validasi. Identitas edisi tambahan belum terbukti. Label musim dan nomor episode di URL perlu pemeriksaan terpisah di Y5.3.
- [Reader MangaFire](https://mangafire.to/title/qky25-katabami-to-ougon/chapter/p7xw5m) dan [halaman seri](https://mangafire.to/title/qky25-katabami-to-ougon) pada sampel mengembalikan HTML 200 tanpa elemen tautan. ID terlihat pada URL. Bahasa, edisi, navigasi dan pagination tidak dapat dipastikan dari HTML itu. Pertahankan jalur bantuan tanpa menebak URL daftar. Jika alamat belum terbukti, tawarkan pemilihan tab.
- Perbandingan dengan DOM yang sudah dimuat menggunakan [fixture Chrome Y3](../tests/yomichi-scan.mjs). Fixture menguji daftar kedua situs, termasuk tautan edisi MangaFire. Pemeriksaan DOM setelah JavaScript berjalan pada situs publik masih terbuka untuk Y5.5.

### Kontrak untuk Y5.2

Panggil `planDiscovery` dengan `chapterKey` pilihan pengguna, snapshot terbatas dari `snapshotFor`, `enabledOrigins` berupa Set asal yang diizinkan dan `eligibleTabs` hasil pemeriksaan worker. Isi `sourceKey` alternatif hanya atas pilihan pengguna. `readerUrl` harus berasal dari kunjungan asli. `anchor` lintas situs hanya petunjuk sampai `savedPosition` memeriksa daftar aktual. Jika kosong, minta konfirmasi posisi Y3.

| Keputusan | Tindakan berikutnya |
|---|---|
| `scan_tab` | Periksa ulang dokumen dan izin lewat Y3, lalu pindai satu tab. |
| `choose_tab` | Tampilkan pilihan daftar yang cocok bila URL berbeda. |
| `reader_html` | Rencanakan GET ke reader WEBTOON yang tersimpan. Saring tautan daftar dengan `isDiscoveryList` sebelum melanjutkan. |
| `assisted` | Minta daftar yang sudah dimuat untuk MangaFire. |
| `unavailable` | Gunakan alasan terstruktur untuk akses, identitas, adaptor, riwayat atau relasi yang tidak lagi berlaku. |

## Y5.2 — Ambil daftar tanpa membuka tab

**Implementasi** [worker](../src/background/yomichi-discovery.js), [pembaca HTML](../src/background/yomichi-discovery-html.js) dan [klien Riwayat baca](../src/reader/history-discovery.js).

- [x] Terima perintah dari halaman Riwayat baca extension yang sah. Worker membaca ulang entri dari database berdasarkan kunci. Jangan menerima URL bebas sebagai tujuan jaringan. Untuk tab yang sudah ada, pakai `requestResumeScan` dan pemeriksaan dokumen di `src/background/yomichi-resume.js`.
- [x] Untuk jalur tanpa tab, izinkan hanya HTTPS, host dan rute publik adaptor yang ditentukan, port standar, parameter yang dikenali serta asal yang sama dengan kunjungan terpilih. Tolak URL berkredensial, redirect dan target yang tidak bisa dicocokkan. Periksa izin host, Yomichi aktif dan mode non-incognito sebelum setiap permintaan dan sebelum mengembalikan hasil.
- [x] Ambil HTML dengan GET tanpa cookie atau referrer. Terima HTML saja. Batasi aliran respons sesudah dekompresi. Usulan awal per pemeriksaan satu sumber adalah maksimal tiga permintaan berurutan, 2 MiB per respons dan delapan detik total. Satu permintaan dapat dipakai untuk reader lama, satu untuk daftar dan satu untuk halaman daftar yang bersebelahan jika ada navigasi resmi. Hentikan lebih awal jika bukti cukup.
- [x] Batalkan melalui AbortController saat **Batal**, dialog ditutup atau pilihan berubah. Gabungkan klik ganda, abaikan respons dari sesi lama, hormati 429 dan jangan mencoba ulang otomatis. Jika worker restart, beri opsi cek ulang. Jangan mengaktifkan pipeline unduhan atau pemrosesan OCR.

**Lulus bila** pengujian Chrome dengan semua tab komik tertutup dapat memperoleh daftar dari fixture HTML publik. Permintaan tanpa izin, ke host asing, redirect dan respons berlebihan berhenti dengan aman. Tidak ada tab yang dibuat oleh langkah ini.

### Hasil lokal dan kontrak integrasi Y5.2

- Satu `createHistoryDiscovery()` per dialog. Gunakan `check(chapterKey, sourceKey?)` untuk memeriksa satu sumber. Klik ganda memakai Promise yang sama. Mengganti pilihan membatalkan pemeriksaan sebelumnya. Hubungkan `cancel()` ke tombol Batal, penutupan dialog dan perpindahan tampilan pada Y5.4. Jika port putus, hasil `retry` menunggu tindakan pengguna.
- Sejak Y5.3, kedua jalur mengembalikan `scanned` beserta keputusan terpisah. HTML mentah tidak disimpan atau dikirim ke UI.
- Parser lokal `htmlparser2` bekerja di worker. Pada WEBTOON, pembacaan berhenti setelah daftar pertama jika acuan ditemukan. Bila acuan belum terlihat, ikuti maksimal satu tautan halaman bersebelahan yang tersedia. Tidak ada pencarian HTML MangaFire ketika daftar belum dibuka. Masa tunggu 429 berlaku per asal selama worker hidup.
- [Tes worker Chrome](../tests/yomichi-discovery-worker.mjs) menggunakan profil sementara dan respons HTTP simulasi di worker. Alur tanpa tab komik melakukan dua GET untuk satu klik ganda dan tidak membuka tab. Tab daftar yang cocok menggunakan nol GET penemuan. Pembatalan, perubahan pilihan, perubahan akses, batas delapan detik dan penolakan di luar Riwayat baca lulus. [Tes HTML](../tests/yomichi-discovery-html.test.mjs) mencakup tautan asing, redirect, respons non-HTML, pagination, 429 dan penghentian stream di atas 2 MiB. Verifikasi publik tetap di Y5.5.

## Y5.3 — Verifikasi chapter berikutnya

- [x] Pisahkan aturan identitas seri, label, bahasa, edisi dan URL di `src/content/yomichi-resume.js` agar bisa dipakai bersama dengan pembaca HTML statis. Gunakan parser lokal yang tidak mengeksekusi skrip atau memuat subresource. Jangan menyisipkan HTML situs ke UI. Status tersembunyi atau aktif yang bergantung pada JavaScript/CSS dan tidak bisa dibuktikan dianggap ambigu.
- [x] Pertahankan batas Y3 sebesar 1.000 entri dan 256 KiB hasil. Gunakan `resolveResume` di `src/shared/yomichi-resume.js`. Cari URL chapter acuan yang tepat atau padanan Y3 yang dikonfirmasi. Untuk situs B tanpa padanan, minta konfirmasi posisi di B sebelum menawarkan lanjutan. Jangan menerapkan selisih nomor antarversi ke seluruh seri.
- [x] Daftar lengkap mengikuti aturan Y3. Untuk daftar bertingkat, hanya terima pasangan lokal jika adaptor bisa membuktikan urutan bersebelahan dari navigasi resmi dan identitas kedua entri. Uji aturan itu terpisah dan gunakan pemeriksaan edisi serta urutan yang sama. Jangan menandai daftar parsial sebagai lengkap. Bila belum ada bukti cukup, tampilkan **Daftar belum lengkap**.
- [x] Bedakan hasil terverifikasi, pilihan edisi, akses terkunci, daftar dinamis, koneksi gagal dan **Belum ada lanjutan di sumber ini**. Pesan terakhir hanya berlaku bila acuan ditemukan di ujung terbaru yang terbukti. Jangan mengartikan kegagalan sebagai seri tamat.

**Lulus bila** 1 → 1.5 → 2, urutan terbalik, nomor ganda, special, chapter terkunci, bahasa berubah, pagination dan padanan A 67 ↔ B 65 memberi hasil aman. Tidak ada tombol membuka chapter yang URL-nya tidak pernah muncul pada sumber yang diperiksa.

### Hasil Y5.3 dan kontrak untuk dialog

- [Aturan daftar](../src/shared/yomichi-list.js) memeriksa identitas seri, URL, bahasa, edisi dan label untuk DOM Y3 maupun [HTML statis](../src/background/yomichi-discovery-list.js). Label musim dipertahankan. Nomor pada URL WEBTOON mengidentifikasi episode dan bisa berbeda dari nomor pada label.
- [Verifikasi worker](../src/shared/yomichi-discovery.js) menghasilkan `status: "scanned"` serta `decision`. Hanya `decision.status === "ready"` yang mengizinkan tawaran lanjutan. Gunakan `scan.entries[decision.next]` dan `scan.entries[decision.same]` dari respons yang sama. Indeks nol sah. Periksa ulang pasangan URL sebelum membuka. Pertahankan batas 1.000 entri dan 256 KiB termasuk metadata respons.
- Tampilkan pilihan untuk `choose_edition` atau `confirm_position`. Bedakan `locked`, `assisted`, `incomplete` dan `unavailable` dari `no_next_visible`. Dua kondisi pertama juga dapat muncul langsung pada respons sebelum ada entri yang bisa dipindai. Saat daftar terpotong, pakai maksimal satu halaman yang memuat acuan. Pasangan harus muncul berdampingan pada halaman itu dan cocok dengan navigasi resmi reader yang tepat. Jangan sambung dua halaman atau simpulkan akhir seri dari daftar parsial.
- [Tes verifikasi](../tests/yomichi-verification.test.mjs) mencakup desimal, urutan terbalik, edisi ganda, edisi berubah, special, baris tersembunyi, akses terkunci, pagination, batas hasil dan padanan A 67 ↔ B 65. [Tes Chrome](../tests/yomichi-discovery-worker.mjs) membandingkan keputusan dari tab dan HTML dengan data yang sama.
- Pemeriksaan terbatas terhadap HTML publik [reader WEBTOON](https://www.webtoons.com/en/fantasy/tower-of-god/season-3-ep-234/viewer?episode_no=652&title_no=95) dan [daftar serinya](https://www.webtoons.com/en/fantasy/tower-of-god/list?title_no=95) menghasilkan pasangan terverifikasi pada daftar menurun dengan `complete: false`. Pengujian ini menjalankan pembaca HTML tanpa UI. Verifikasi menyeluruh di situs publik masih dijadwalkan pada Y5.5.

## Y5.4 — Integrasi dialog dan jalur alternatif

- [x] Ubah `findNext` di `src/reader/history-resume.js` agar mulai mengecek sumber saat diklik. Pisahkan tampilan hasil di `src/popup/yomichi-resume.js` dari asumsi bahwa setiap hasil memiliki tab tujuan. Pertahankan pemindaian ulang Y3 untuk hasil dari tab.
- [x] Tampilkan **Buka chapter berikutnya**, **Lanjut chapter ini**, **Pilih edisi**, **Cek sumber lain** atau **Coba lagi** sesuai hasil. Jika Yomichi mati, arahkan ke pengaturan situs. Jika daftar hanya muncul setelah situs dimuat dan URL seri terbukti, **Buka daftar & periksa** membuka satu tab biasa atas persetujuan pengguna, lalu menjalankan pemindaian Y3 setelah daftar siap dengan tenggat terbatas. Jika alamat seri tidak diketahui, tawarkan **Pilih tab** atau **Jelajahi situs**.
- [x] Sebelum membuka, periksa kembali riwayat, akses, relasi, padanan dan URL target. Untuk HTML statis, ulangi pemeriksaan terbatas pada sumber yang dipilih dan cocokkan pasangan. Jika hasil berubah, tampilkan pilihan terbaru untuk dikonfirmasi. Satu klik membuka maksimal satu tab. Jangan membawa posisi halaman antarwebsite.
- [x] Tambahkan teks Indonesia dan Inggris di `src/shared/i18n.js`. Uji keyboard, fokus, tema, dialog sempit, pembatalan dan pesan yang menjelaskan sumber masalah. Jangan mengubah pengaturan terjemahan.

**Lulus bila** skenario HORIZON dari riwayat lama menghasilkan pilihan nyata atau alasan spesifik beserta tindakan yang relevan meskipun tidak ada tab yang terbuka. **Check again** menjalankan pemeriksaan sumber lagi.

### Catatan implementasi Y5.4

- [Dialog Riwayat baca](../src/reader/history-resume.js) memeriksa sumber pilihan setelah klik. **Cek sumber lain** menampilkan sumber yang terhubung lewat Y2. **Pilih tab terbuka** mempertahankan pilihan manual Y3 untuk edisi atau situs lain. Popup pada halaman seri tetap memakai Y3.
- [Tampilan hasil](../src/reader/history-discovery-view.js) memakai label dan pemilih chapter yang sama dengan popup. Tombol lanjut memeriksa ulang daftar, kunjungan, padanan, pilihan sumber dan tujuan sebelum membuka. Perubahan hasil memerlukan konfirmasi baru. Tombol **Lanjut baca** memakai posisi Y4 milik URL tujuan.
- **Buka daftar & periksa** tersedia jika URL daftar berasal dari sumber yang terverifikasi. Setelah pemeriksaan ulang, satu tab biasa dibuka di latar atas klik pengguna. Pemindaian menunggu paling lama delapan detik dan dibatasi ke tab itu. Tab yang dibuka atas permintaan pengguna tetap tersedia jika pemeriksaan dibatalkan.
- [Tes dialog Chrome](../tests/yomichi-discovery-ui.mjs) memakai respons lokal dan jendela 360 × 520. Tes memeriksa bahasa Inggris dan Indonesia, tema taro, keyboard, pergantian URL tujuan, jalur bantuan, pemakaian ulang tab, pembatalan dan padanan lintas situs. Agar Chrome menunggu rute simulasi terpasang, tes menunda navigasi awal pada tab yang sama. Extension biasa membuka URL tujuan langsung.

## Y5.5 — Verifikasi dan peluncuran per adaptor

- [x] Tambahkan tes murni ke `test:unit` dan tes Chrome ke `test:yomichi`. Uji profil v5 lama, sumber sama, lintas situs, halaman yang butuh JavaScript, offline, login, 429, respons lambat, dua dialog, klik ganda, pencabutan izin, riwayat dihapus saat proses berjalan dan pembatalan sebelum hasil tiba.
- [x] Ukur jumlah permintaan, byte dan waktu dari klik sampai hasil serta biaya pengecekan ulang saat membuka. Verifikasi nol permintaan penemuan saat idle, saat membaca, saat membuka riwayat dan saat tab daftar yang cocok sudah cukup. Uji koleksi 1.000 sumber dan 10.000 chapter tanpa memindai seluruh tabel chapter.
- [x] Jalankan `bun run build`, `npm run test:unit`, `npm run test:yomichi`, pengujian popup dan benchmark scroll serta koleksi. Jalankan tes reader, OCR, bahasa dan unduhan sesuai modul yang tersentuh. Periksa regresi Y2, Y3 dan Y4 dengan terjemahan mati maupun aktif.
- [x] Catat terpisah hasil simulasi dan hasil situs publik untuk MangaFire serta WEBTOON. Uji seri dengan chapter lanjutan, seri di ujung daftar dan varian bahasa. Aktifkan jalur tanpa tab hanya pada adaptor yang lolos. Pertahankan jalur tab Y3 bila situs berubah atau tidak dapat diverifikasi.

**Kriteria rilis utama** pengguna dapat meminta pencarian dari riwayat lama tanpa menyiapkan tab. Pada sumber yang lolos pemeriksaan tanpa tab, satu klik menampilkan hasil dan satu klik berikutnya membuka chapter pilihan. Sumber yang memerlukan interaksi menjelaskan langkah berikutnya tanpa mengarang hasil.

### Hasil Y5.5 — 28 Desember 2026

**Pengujian lokal.** [Tes rilis](../tests/yomichi-discovery-release.mjs) membuka profil IndexedDB v5 berisi kunjungan tanpa metadata penemuan. Koneksi putus, respons 401/403, pembatasan 429, pembatalan, dua dialog dan penghapusan saat menunggu respons diuji dengan data lokal. Setelah penghapusan, hasil lama ditolak dan tidak ada permintaan lanjutan. Tidak ada permintaan penemuan saat membuka riwayat, memperluas seri, menunggu tanpa interaksi atau saat tab daftar Y3 sudah cukup.

- Tiga pasang replay masing-masing memakai 250 langkah gulir dan 11 pergantian chapter per sesi. Setiap sesi aktif mencatat tiga kunjungan, tanpa permintaan jaringan, pemindaian daftar, pekerjaan OCR/terjemahan atau observer tersisa. Median penyimpanan kunjungan worker 5,1 ms dari sembilan sampel.
- Pada 1.000 sumber dan 10.000 chapter, median tampilan awal riwayat 168,1 ms. Riwayat memuat 1.000 ringkasan, 50 posisi dan nol isi chapter sebelum detail dibuka. Median kesiapan popup 244,7 ms. Jalur manual Y3 dengan 1.000 tautan memerlukan satu pemindaian, median 211,3 ms.
- `npm run bench:yomichi:discovery` menggunakan tiga putaran pada koleksi v5 berisi 10.000 chapter dan daftar lokal berisi 10 episode. Median klik sampai hasil 41,1 ms. Median klik hasil sampai pemanggilan pembukaan tab 19,4 ms. Masing-masing tahap menggunakan dua GET simulasi, total 1.045 byte respons per tahap, empat pembacaan berdasarkan kunci dan nol pemindaian tabel chapter. Navigasi, waktu muat situs dan gambar tidak diukur.

**Pemeriksaan publik.** [Tes adaptor](../tests/yomichi-discovery-public.mjs) dijalankan terpisah lewat `npm run test:yomichi:public` untuk HTML dan `npm run test:yomichi:public -- --chrome` untuk worker WEBTOON yang dikemas dalam profil Chrome sementara. Hanya URL publik tetap yang digunakan. Perbarui sampel ujung daftar ketika ada episode baru.

- [WEBTOON Inggris](https://www.webtoons.com/en/fantasy/tower-of-god/list?title_no=95) dan [WEBTOON Indonesia](https://www.webtoons.com/id/fantasy/tower-of-god/list?title_no=749) berhasil memverifikasi Season 3 episode 234 → 235 dan posisi episode 235 di ujung terbaru pada waktu uji. Pada pengulangan terakhir, empat pemeriksaan worker tanpa tab komik memerlukan 1.219–1.677 ms. Uji HTML terpisah mencatat dua GET dan 952.329–979.390 byte setelah dekompresi per pemeriksaan. Pembukaan hasil mengulangi pemeriksaan. Waktu dan ukuran bergantung pada jaringan serta halaman yang diperiksa.
- Dukungan label musim mencakup kurung siku dan kurung biasa. Untuk daftar parsial, status paling baru memerlukan kontrol Next nonaktif di toolbar reader, tautan Previous yang cocok dengan baris kedua, acuan pada baris pertama halaman awal dan pasangan yang lolos verifikasi urutan serta edisi. Daftar tetap parsial. Tanpa bukti itu, tampilkan status belum pasti. Status paling baru tidak berarti seri tamat.
- [MangaFire](https://mangafire.to/title/qky25-katabami-to-ougon) tetap memakai jalur bantuan. Sampel HTML awal reader dan halaman seri masing-masing berukuran 4.753 byte dengan HTTP 200 dan nol tautan. Setelah halaman seri dirender di Chrome, pemindaian Y3 membaca 20 chapter berurutan menurun tanpa melewati entri. Daftar memiliki beberapa halaman sehingga tetap ditandai parsial. Pilihan manual tetap tersedia. Alamat daftar atau chapter tidak ditebak dari slug. Tidak ada izin baru atau pemantauan berkala.
