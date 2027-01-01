# Yomichi Y3 — Lanjut baca lintas situs

**Y3.5 selesai untuk verifikasi lokal.** Cari lanjutan dari popup atau entri tertentu di Riwayat baca. Padanan manual tersimpan lokal untuk dua sumber yang sudah terhubung. MangaFire dan WEBTOON lulus dengan halaman simulasi. Verifikasi situs publik masih terbuka.

## Pengalaman yang dituju

1. Pengguna terakhir membaca *Solo Leveling* Ch. 67 di MangaFire. Sebulan kemudian ia membuka halaman seri di situs B, mengaktifkan Yomichi dan membiarkan terjemahan mati.
2. Dari kartu Yomichi di popup, ia memilih **Cari lanjutan**. Koma membaca daftar chapter yang sudah dimuat di tab B. Halaman seri tidak perlu dibaca lima detik dan tidak masuk riwayat.
3. Jika B sudah terhubung, Koma menampilkan posisi terakhir dari situs lain. Jika B baru, pengguna memilih seri dari riwayat lokal. Judul yang cocok boleh disarankan. Pengguna bisa mencari judul asli atau domain untuk kasus lintas bahasa. Pilihan sekali pakai ini tidak membuat hubungan permanen.
4. Pengguna melihat **Terakhir di MangaFire · Ch. 67**. Jika ia baru membaca sebagian, pilih **Buka Ch. 67 di B**. Jika ia sudah selesai, pilih **Lanjut Ch. 68 di B**. Tampilkan domain asli, bahasa dan edisi yang diketahui sebelum membuka tautan.
5. Setelah ia benar-benar membaca di B, aturan lima detik Y1 berlaku. Jika B belum terhubung, gunakan **Tinjau kecocokan** atau **Hubungkan seri** milik Y2. Kunjungan berikutnya ikut grup setelah konfirmasi.

**Keputusan produk utama.** Riwayat Y1 membuktikan kunjungan. Pengguna sendiri yang tahu apakah ia selesai membaca. Jangan menganggap lima detik berarti tamat atau menggunakan nomor tertinggi sebagai posisi terakhir. Jika pengguna membaca ulang Ch. 12, tawarkan posisi itu dan izinkan ia memilih entri lain.

## Letak fitur dan batas rilis pertama

- **Popup → Yomichi** menjadi pintu masuk. **Riwayat baca** dan petunjuk Y2 tetap tersedia. Untuk pilihan yang panjang, gunakan tampilan kedua di popup dengan tombol **Kembali**. Pertahankan tombol tutup, fokus keyboard, dua bahasa dan tema. Hindari sidebar baru atau overlay di halaman komik.
- **Riwayat baca → detail seri** menyediakan **Cari lanjutan** dari entri tertentu. Pilih tab tujuan yang sudah terbuka dan didukung. Jika belum ada, arahkan pengguna ke Sites untuk membuka halaman seri, lalu jalankan pencarian dari popup di sana. Jangan membuat URL seri dari slug atau membuka chapter lama diam-diam.
- **Tujuan awal** adalah halaman seri dengan daftar tautan nyata. Reader hanya didukung bila ia menyediakan daftar atau tautan navigasi yang dapat diverifikasi. Situs B bisa merupakan situs yang baru pertama kali dikunjungi. Pencarian judul ke seluruh internet, pengambilan katalog di latar, sinkronisasi akun dan aplikasi desktop berada di luar tahap ini.
- **Syarat sumber** tetap mengikuti izin Koma, aktivasi Yomichi dan pengecualian incognito. Tidak ada izin tambahan, OCR, AI, unduhan gambar, pengamat DOM baru atau pemindaian saat scroll. Y3 hanya bekerja atas tindakan pengguna.

## Y3.1 — Aturan menentukan posisi dan kandidat

**Tujuan** — Buat fungsi murni di `src/shared/yomichi-resume.js` dan tes di `tests/yomichi-resume.test.mjs`. Mulai di sini sebelum mengubah pembaca situs.

- [x] Terima entri acuan, daftar tujuan, bukti identitas seri, bahasa, edisi, urutan dan kelengkapan daftar. Gunakan `buildReadingIdentity` dan `compareReadingVisits` milik Y2 untuk memilih acuan. Prioritaskan pilihan eksplisit, lalu kunjungan terbaru di host lain dalam grup. Jika hanya ada riwayat pada host aktif, pakai entri terbaru di sana untuk alur satu situs.
- [x] Pisahkan nomor, jenis label, volume, musim, bagian dan spesial. Simpan label mentah untuk ditampilkan. Hindari `parseFloat` sebagai identitas karena 67.10 dan 67.1 bisa berbeda. Jangan menyamakan episode dengan chapter atau nomor yang diulang di volume lain tanpa konfirmasi.
- [x] Kembalikan pilihan untuk membuka posisi yang sama dan melanjutkan secara terpisah. Gunakan status tetap seperti `ready`, `choose_series`, `choose_edition`, `confirm_position`, `incomplete`, `no_next_visible` dan `unsupported`. Sertakan alasan yang bisa diterjemahkan. Semua hasil harus menunjuk ke tautan yang ditemukan.
- [x] Nomor sama di dua situs merupakan kandidat. Untuk perpindahan pertama, minta pengguna memastikan padanannya. Hubungan seri Y2 saja belum membuktikan kesamaan penomoran. Sesudah posisi dipastikan, pilih tetangga berikut dalam urutan baca edisi yang dipilih bila arah dan kesinambungannya jelas. Jangan membuat URL atau memilih otomatis dari urutan hasil pencarian.

| Bukti dari situs tujuan | Hasil yang diharapkan |
| --- | --- |
| 69, 68, 67 dalam daftar menurun yang jelas | Setelah acuan 67 dipastikan, tawarkan 67 dan 68 |
| 67, 67.5, 68 | Tawarkan 67.5 sebagai entri berikut jika urutan itu terverifikasi |
| 67, Special, 68 | Tampilkan pilihan spesial dan 68 dengan label asli, tanpa melompati diam-diam |
| Dua tautan 68 dalam bahasa atau edisi berbeda | Minta pilihan dan pertahankan URL masing-masing |
| 67 lalu 70, ada pagination atau arah urutan meragukan | Beri tahu daftar belum cukup. Izinkan pemilihan manual |
| Di B hanya ada 68 | Boleh buka 68 secara manual. Jangan mengklaim itu kelanjutan yang sudah dipastikan |
| Tidak ada entri setelah 67 dalam daftar yang terlihat | Tampilkan **Belum ada lanjutan yang terlihat** dan opsi buka kembali |
| A memakai 67, B memakai 65 | Pengguna memilih 65 sebagai padanan. Ambil tetangga nyata setelah 65 |
| Judul sekuel atau pasangan pernah ditolak | Jangan menyarankan otomatis. Tetap sediakan pencarian manual |

**Lulus bila** semua kasus memiliki tes deterministik, termasuk data kosong, urutan waktu sama, baca ulang dan URL tak aman. Tidak ada akses DOM, IndexedDB atau jaringan di fungsi pemilihan.

### Catatan implementasi Y3.1

- `chooseResumeReference(snapshot, { origin, sourceKey, title, chapterKey })` memakai snapshot Y2. Sertakan kunjungan yang dipilih dalam `rows` jika pengguna memilih chapter lama. Kunci yang sudah hilang mengharuskan pemilihan ulang. Isi `sourceKey` hanya untuk identitas tujuan yang terverifikasi. Judul saja menghasilkan pilihan manual. Status `selected` memberi `reference`.
- `resolveResume({ reference, origin, entries, order, complete, confirmedUrl, language, edition })` menerima daftar satu seri dalam urutan asli. Setiap entri membawa `url`, `label` asli, serta `language`, `edition` dan `locked` bila diketahui. Gunakan `ascending` atau `descending` hanya saat ada bukti arah. Isi `complete: true` hanya jika daftar utuh. Pertahankan penanda tautan yang terhalang atau tandai daftar tidak lengkap.
- Kecocokan nomor memberi `candidate` untuk dikonfirmasi. Hanya URL acuan yang sama persis setelah normalisasi atau `confirmedUrl` pilihan pengguna yang bisa menjadi `same`. Kirim ulang dengan URL padanan yang masih ada di daftar. Hanya `ready` menghasilkan `next`. Pakai `choices` untuk pilihan manual dan `reason` untuk pesan lokal. Ketika daftar terpotong, mengandung tautan terkunci atau urutannya bertentangan, pengguna tetap bisa melihat tautan aman tanpa rekomendasi otomatis.
- `parseResumeLabel` mempertahankan teks asli dan komponen angka sebagai string. Format yang tidak dikenal perlu pemeriksaan manual. Jalankan `node tests/yomichi-resume.test.mjs` untuk memeriksa aturan tanpa browser.

## Y3.2 — Baca daftar tujuan saat diminta

- [x] Tambahkan permintaan khusus di `src/shared/consts.js` dan handler terbatas di `src/content/main.js`. Implementasikan pembacaan DOM sekali jalan di `src/content/yomichi-resume.js`. Pisahkan dari `GET_STATE` dan timer pencatatan Y1 supaya halaman seri bisa digunakan tanpa membuat kunjungan palsu.
- [x] Audit `scanSeriesChaptersFromDocument` di `src/content/series-scanner.js`. Gunakan kembali ekstraksi yang murni bila sesuai. Pertahankan urutan asli, tautan edisi, label, penanda terkunci dan bukti pagination sebelum penyortiran. Abaikan rekomendasi seri lain, iklan dan tautan navigasi halaman. Jangan memakai label buatan atau tebakan edisi downloader sebagai bukti.
- [x] Mulai dengan fixture MangaFire serta satu situs kedua yang punya daftar tautan langsung. Pilih situs kedua berdasarkan struktur yang lolos uji. Jangan memanggil `scanAllSeriesChapters`, menekan **Load more**, memulai unduhan, mengambil HTML atau membuka tab worker. Jika data kurang, minta pengguna memuat bagian yang dibutuhkan lalu **Periksa lagi**.
- [x] Batasi hasil dan ukuran respons. Tandai saat hasil terpotong. Normalisasi lewat `readingUrl`, periksa origin terhadap tab tujuan dan kaitan dengan seri yang dipilih. Tolak URL berisi kredensial, skema lain, tautan terkunci dan URL yang mengubah identitas edisi. Gabungkan hanya duplikat URL yang benar-benar sama.
- [x] Kirim ke extension hanya metadata tujuan yang perlu ditampilkan. Jangan kirim isi riwayat atau identitas sumber A ke halaman B. Tolak frame lain, mode privat, tab unduhan, izin hilang dan situs nonaktif. Verifikasi ulang tab, dokumen, URL dan versi permintaan saat respons tiba.

**Lulus bila** dua fixture menghasilkan kandidat yang bisa dibuka dari URL asli. Membuka popup biasa dan membaca tanpa memilih **Cari lanjutan** menghasilkan nol permintaan pemindaian Y3.

### Catatan implementasi Y3.2

- Dari popup atau Riwayat baca, kirim `{ target: "background", type: MESSAGE.YOMICHI_SCAN_LIST, payload: { tabId, url, version } }` hanya setelah tindakan pengguna. Gunakan URL lengkap tab tujuan dan nomor versi permintaan. Jangan sertakan data acuan. Worker memeriksa akses, status unduhan, dokumen utama dan URL sebelum dan sesudah pemindaian. Pemanggil Y3.3 tetap wajib memeriksa versi, tab aktif dan URL sebelum menampilkan hasil.
- `src/content/yomichi-resume.js` menerima halaman seri MangaFire dengan jalur `/title/` atau `/manga/` dan WEBTOON dengan jalur `/list` serta `title_no`. Hanya tautan pada daftar yang sudah dimuat dan cocok dengan identitas tujuan yang dipertimbangkan. Kode menggunakan kembali ekstraksi judul dan pemeriksaan visibilitas dari `series-scanner.js`. Urutan dan label diperiksa sebelum penyortiran atau penambahan label oleh downloader.
- Hasil `scanned` membawa `origin`, `title`, `sourceKey` bila tersedia, `entries`, `order` dan `complete`. Teruskan ke Y3.1 dengan acuan lokal. Periksa `paginated`, `truncated`, `hasLocks`, `lockedCount` dan `skipped` untuk menjelaskan daftar parsial. Batas respons 1.000 entri atau 256 KiB, dengan maksimum 3.000 tautan diperiksa. Tidak ada pemuatan halaman tambahan.
- Untuk `incomplete`, minta pengguna memuat daftar di situs lalu **Periksa lagi**. Untuk `unsupported` atau `unavailable`, pertahankan akses ke riwayat biasa. Abaikan `stale`. Saat pengguna memilih tautan, Y3.3 harus memvalidasi ulang hasilnya sebelum navigasi.
- Tes `node tests/yomichi-scan.mjs` setelah build memakai Chrome dengan profil sementara. Uji situs publik masih diperlukan sebelum menyatakan dukungan langsung.

## Y3.3 — Alur pertama yang bisa dicoba dari popup

- [x] Buat `src/popup/yomichi-resume.js` yang dimuat saat tombol ditekan. Gunakan `loadSite()`, `siteVersion`, pengaturan situs dan mekanisme terjemahan yang ada. Hindari memuat daftar lengkap chapter riwayat ke popup. Ambil ringkasan per sumber atau hanya anggota grup yang diperlukan.
- [x] Tentukan identitas tujuan lewat ID lokal yang bisa diverifikasi atau kunjungan tersimpan pada URL tujuan. Untuk host yang hanya memberi judul atau ID buram, minta pengguna memilih seri. Jika judul berbeda bahasa, sediakan pencarian manual. Jika belum ada riwayat, jelaskan cara mengaktifkan Yomichi dan membaca chapter pertama.
- [x] Tampilkan acuan dan tujuan berdampingan atau bertumpuk sesuai ruang. Jika pengguna sudah membuka B Ch. 1 selama lima detik, saran lintas situs tetap memakai A Ch. 67. Izinkan memilih acuan berbeda. Jangan menampilkan judul chapter mendatang yang bisa membocorkan cerita.
- [x] Tampilkan **Buka Ch. 67**, **Lanjut Ch. 68**, pilihan edisi atau alasan kenapa perlu dicocokkan. Periksa ulang izin, hubungan, posisi acuan dan keberadaan tautan tujuan sebelum navigasi. Bila berubah, batalkan hasil lama dan minta tinjauan ulang. Buka di tab baru hanya setelah klik. Jangan menulis progres saat tombol diklik.
- [x] Tangani layar pendek, lebar 320 piksel, bahasa Indonesia dan Inggris, judul panjang, keyboard, Escape, serta fokus saat kembali. Kesalahan pencarian tetap menyisakan akses ke Riwayat baca.

**Lulus bila** pengguna bisa mulai dari A Ch. 67, membuka halaman seri B yang belum pernah dicatat, memilih padanan dan membaca 68 dengan terjemahan mati. Riwayat B baru muncul setelah kunjungan Y1 yang valid.

### Catatan implementasi Y3.3

- Aktifkan Yomichi di situs tujuan lalu buka **halaman daftar chapter**. Klik **Cari lanjutan** di kartu Yomichi. Terjemahan boleh mati. Jika situs tujuan belum terhubung, pilih acuan berdasarkan judul atau domain dari ringkasan terakhir tiap sumber. Pencarian manual hanya berlaku untuk sesi ini.
- Periksa label dan edisi tujuan. **Gunakan posisi ini** mengonfirmasi padanan untuk pencarian sekarang. **Buka** menuju posisi yang dipilih. **Lanjut** muncul untuk tetangga yang terverifikasi. Saat daftar belum lengkap, muat bagian yang diperlukan di situs lalu pilih **Periksa lagi**. Pengguna dapat memilih tautan aman secara manual.
- `src/popup/yomichi-resume.js` dimuat saat tombol ditekan. Sebelum membuka tab, popup mengulang pemindaian dan membandingkan daftar serta snapshot ringkasan Y2, termasuk keanggotaan dan penolakan. Perubahan riwayat lain juga dapat memerlukan pemeriksaan ulang. Navigasi tidak membuat catatan kunjungan. Timer Y1 tetap berlaku.
- Jalankan `node tests/yomichi-resume-popup.mjs` setelah build. Fixture memakai popup native Chrome untuk alur MangaDex ke MangaFire dan dokumen popup pada lebar 320 piksel untuk menguji keyboard, bahasa dan navigasi.

## Y3.4 — Padanan manual dan akses dari Riwayat baca

- [x] Tambahkan pilihan **Cocokkan chapter** dan **Lupakan padanan** di detail grup. Pengguna bisa menyamakan A 67 dengan B 65. Simpan hanya pasangan eksplisit pada dua sumber terhubung yang memiliki identitas stabil. Untuk situs baru, pilihan berlaku selama pencarian itu saja.
- [x] Usulkan migrasi IndexedDB v2 → v3 di `src/shared/yomichi-store.js` dengan store padanan terpisah. Identitas mencakup dua kunci sumber, URL chapter yang dinormalisasi dan edisi. Jangan membuat baris kunjungan untuk chapter yang belum dibaca. Jangan menerapkan selisih nomor secara global atau berantai ke situs ketiga.
- [x] Periksa ulang kedua sumber dan tautan saat menggunakan padanan. Bersihkan pasangan terkait secara atomik saat pisah, penghapusan sumber, koreksi identitas dan hapus semua. Pertahankan pasangan yang masih sah saat grup digabung atau diurungkan. Jika transaksi gagal, keputusan dan riwayat sebelumnya harus tetap utuh.
- [x] Hubungkan pilihan entri di `src/reader/history.js` dengan tab tujuan yang dipilih pengguna. Gunakan tab yang diizinkan saja, tanpa izin membaca semua tab. Simpan konteks pencarian di memori tampilan. Jangan masukkan judul, URL manga atau kunci sumber ke alamat extension.

### Catatan implementasi Y3.4

- Di detail grup, pilih **Cocokkan chapter** untuk memasangkan dua kunjungan atau **Lupakan padanan** untuk menghapus pasangan. Hapus padanan lama sebelum mengganti pasangannya di situs yang sama.
- Dari entri riwayat, pilih **Cari lanjutan**, pilih tab daftar chapter, lalu konfirmasi chapter tujuan. **Simpan padanan** juga bisa dipakai untuk tautan yang belum dibaca bila kedua sumber sudah terhubung dan identitasnya stabil. Pada situs baru pilihan hanya berlaku untuk pencarian itu.
- IndexedDB v3 menyimpan pasangan di `matches`. Pencarian memeriksa URL, bahasa, edisi dan keanggotaan grup. Popup dan Riwayat baca memakai padanan yang sama. Menyimpan atau menghapus padanan tidak mengubah waktu baca.

**Lulus bila** padanan eksplisit tetap berlaku setelah restart, bisa dibatalkan, tidak mengubah posisi baca dan tidak tertinggal setelah sumber dipisah.

## Y3.5 — Verifikasi dan kriteria rilis

- [x] Tambahkan tes aturan ke `test:unit` dan `test`. Tambahkan tes Chrome dengan fixture lokal ke `test:yomichi`. Uji alur Y3.3 dan Y3.4, dua tab bersaing, navigasi SPA, tab ditutup, izin dicabut, situs nonaktif, penghapusan saat dialog terbuka, migrasi tertahan dan rollback.
- [x] Pastikan pilihan URL sama persis dengan edisi tujuan, satu klik membuka satu tab, dan menutup dialog tidak membuat kunjungan. Uji daftar pendek, 1.000 tautan, daftar terpotong, versi terkunci, spesial dan judul lintas bahasa.
- [x] Bandingkan sedikitnya tiga pasang replay dengan [baseline Y2.5](yomichi-y2-plan.md#hasil-y25--28-desember-2026). Tanpa tindakan Y3, target tetap nol pemindaian daftar, nol observer atau pesan tambahan, nol jaringan/OCR/AI tambahan dan satu penulisan per kunjungan valid. Ukur terpisah waktu klik sampai pilihan terlihat, jumlah entri, ukuran respons dan heap. Catat hanya angka dan kategori tetap.
- [x] Jalankan `bun run build`, `npm run test:unit`, `npm run test:yomichi`, tes popup, bahasa, reader dan unduhan yang terdampak, lalu benchmark terpisah. Dokumentasikan situs yang lolos fixture dan situs yang benar-benar diverifikasi secara langsung.

### Hasil Y3.5 — 28 Desember 2026

`bun run build`, `npm run test:unit` dan `npm run test:yomichi` lulus. Pengujian tambahan yang lulus mencakup `popup-performance`, `chapter-language`, `reader-drawer`, `reader-page-rail` dan `batch-hover` di folder `tests`. Tes unit juga mencakup unduhan satu chapter, batch dan headless.

| Lingkungan | Yang sudah diperiksa |
| --- | --- |
| MangaFire lokal | Popup, pilihan tab dari riwayat, edisi, navigasi SPA, padanan, tautan terkunci, spesial, batas entri dan ukuran |
| WEBTOON lokal | Pemindaian daftar, identitas seri, urutan episode dan URL lanjutan dengan parameter asli setelah normalisasi |
| Situs publik | Belum ada situs yang diverifikasi langsung. DOM, akses akun dan perilaku daftar dinamis di situs publik masih perlu diperiksa. |

Dua tampilan Riwayat baca memilih edisi berbeda tanpa saling menimpa. Satu klik membuka satu tab pada URL edisi yang dipilih. Menutup dialog atau langsung menutup tab tidak mencatat kunjungan baru. Perubahan URL, penutupan tab tujuan dan penghapusan acuan membatalkan navigasi. Tes worker menyimulasikan pencabutan izin di tengah permintaan. Tes migrasi menahan koneksi v2 saat operasi hapus diminta dan memastikan data tetap ada sesudah koneksi dilepas. Kegagalan transaksi pisah juga mempertahankan padanan dan grup.

#### Membaca tanpa menggunakan Cari lanjutan

Tiga pasang replay memakai 250 langkah scroll, 11 perpindahan chapter dan sekitar 25 detik per sesi sesudah pemanasan. Dalam mode aktif hanya Yomichi yang menyala. Pembanding berasal dari [catatan Y2.5](yomichi-y2-plan.md#hasil-y25--28-desember-2026).

| Ukuran | Y2.5 mati | Y2.5 aktif | Y3.5 mati | Y3.5 aktif |
| --- | ---: | ---: | ---: | ---: |
| Median waktu skrip tab (ms) | 19,87 | 150,25 | 20,82 | 153,98 |
| Rentang waktu skrip (ms) | 19,08–25,93 | 146,23–158,19 | 18,35–20,86 | 138,78–193,79 |
| Median heap akhir setelah GC (KiB) | 2.176 | 2.488 | 2.206 | 2.518 |
| Median perubahan heap (KiB) | +191 | +288 | +191 | +300 |

Semua sesi mencatat 0 pemindaian Y3, 0 permintaan jaringan tambahan, 0 pekerjaan gambar/OCR/AI, 22 pemeriksaan status offline, 88 pembacaan ikon lokal dan 0 pesan lain. Setiap sesi aktif mencatat 3 kunjungan valid termasuk baca ulang, 3 konfirmasi dan 3 penulisan. Puncak satu IntersectionObserver dan satu MutationObserver, keduanya berhenti di akhir sesi. Median waktu simpan worker 5,2 ms (1,7–7,6 ms) untuk sembilan penulisan, dibanding 5,0 ms di Y2.5. Sampel ini terlalu kecil untuk memastikan penyebab perubahan waktu.

#### Pencarian dari Riwayat baca

`npm run bench:yomichi:resume` memakai tiga profil Chrome baru per ukuran. Waktu dimulai saat memilih tab tujuan dan berakhir pada frame pertama saat pilihan chapter memiliki ukuran. Setiap pencarian menghasilkan satu pemindaian dan menampilkan seluruh entri. Ukuran respons dihitung dari JSON UTF-8. Perubahan heap JS diukur setelah GC sebelum klik dan ketika pilihan terlihat.

| Ukuran | 2 tautan | 1.000 tautan |
| --- | ---: | ---: |
| Median waktu klik sampai pilihan terlihat (ms) | 36,6 | 309,6 |
| Rentang (ms) | 36,5–45,5 | 240,9–373,1 |
| Respons (byte) | 466 | 115.030 |
| Median perubahan heap Riwayat baca (KiB) | +91,84 | +369,81 |
| Median perubahan heap tab tujuan (KiB) | +24,96 | +181,17 |

#### Batas performa koleksi besar

Pada 1.000 sumber dan 10.000 chapter, median waktu buka Riwayat baca mencapai 1.353,7 ms dalam `npm run bench:yomichi` dan 1.108,8 ms saat `npm run bench:yomichi:scale` diulang terpisah. Catatan Y2.5 sebesar 500,7 ms. Median waktu saran popup juga meningkat dari 359,4 ms menjadi 874,8 dan 851,6 ms. Riwayat masih memuat semua 10.000 kunjungan. Popup membaca 1.001 nilai dan 1.000 kunci, sama dengan Y2.5. Selisih waktu ini perlu ditelusuri dengan membandingkan kedua build pada kondisi mesin yang sama. Pengukuran pencarian di atas dimulai setelah riwayat terbuka.

**Urutan rilis** — Y3.1 dan Y3.2 menyiapkan aturan dan pembacaan daftar. Y3.3 menjadi titik uji pengguna pertama. Validasi pilihan chapter dan edisi di tahap itu sebelum menambah penyimpanan padanan di Y3.4. Y3.5 menutup pengujian rilis.

## Optimasi koleksi besar setelah Y3.5 — 28 Desember 2026

IndexedDB v4 menyimpan jumlah kunjungan unik dan chapter terbaru per sumber di `summaries`. Migrasi satu kali membaca maksimal 512 kunjungan per kelompok. Setiap kunjungan valid tetap menulis satu baris chapter dan memperbarui satu ringkasan dalam transaksi yang sama. Koreksi yang memindahkan chapter juga memperbarui sumber asal. Baca ulang tidak menambah jumlah chapter.

Riwayat baca menampilkan 50 seri pertama dan tombol **Tampilkan lagi**. Pencarian meliputi semua seri dan alias. Saat detail dibuka, riwayat membaca chapter dari sumber di grup tersebut dan menampilkan 50 chapter per tahap. Padanan dibaca ketika dialog dibuka. Konfirmasi hapus tetap memeriksa semua entri yang terdampak, termasuk halaman yang belum ditampilkan.

### Hasil lokal

Median tiga profil Chrome per ukuran di `npm run bench:yomichi:scale`. Koleksi besar berisi 1.000 sumber dan 10.000 chapter. Waktu di bawah diukur sesudah migrasi. Pengukuran awal dan akhir dilakukan terpisah di mesin yang sama.

| Metrik | Sebelum | Sesudah |
| --- | ---: | ---: |
| Riwayat baca sampai daftar awal terlihat | 928,0 ms | 200,2 ms |
| Heap JS riwayat setelah GC | 5.629 KiB | 3.058 KiB |
| Saran popup sampai terlihat | 814,0 ms | 260,3 ms |
| Baris chapter yang dibaca saat membuka riwayat | 10.000 | 0 ditambah 1.000 ringkasan |
| Data yang dibaca popup untuk contoh dua judul cocok | 1.001 chapter dan 1.000 kunci | 1 chapter dan 3 pembacaan ringkasan |

Waktu membuka tampilan dipengaruhi beban Chrome. Dalam percobaan antara, median riwayat sempat mencapai 676,9 ms dan popup 985,5 ms. Untuk memisahkan waktu pencarian dari waktu membuka tampilan, benchmark juga menguji kueri lama dan baru dalam dokumen dan profil yang sama, bergantian urutan. Dengan 1.000 sumber median turun dari 280,4 ms menjadi 3,5 ms. Dengan 10 sumber median turun dari 7,9 ms menjadi 4,6 ms. Kedua kueri wajib menghasilkan saran identik. Jumlah ringkasan yang dibaca popup bergantung pada banyaknya judul cocok dan anggota grup.

Fixture besar menguji migrasi v3 ke v4, pencarian seri terakhir, penambahan halaman dan pemuatan khusus satu seri. `tests/yomichi-collection.mjs` mencakup urutan baca ulang, kunjungan yang terlambat, alias yang ditolak, 54 chapter dan pembatalan hapus saat data berubah. Angka di atas berasal dari fixture lokal, dengan metadata tab aktif simulasi dan IndexedDB asli.
