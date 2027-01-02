# Yomichi Y10 — validasi 30 Desember 2026

## Menggunakan pantauan

1. Aktifkan Yomichi di situs yang ingin digunakan. Terjemahan bisa tetap mati.
2. Di Riwayat → Lanjut baca, buka detail seri dan mulai pantauan. Kunjungan berikutnya ke daftar chapter yang dikenali memakai hasil pemindaian di tab aktif. Tidak perlu membuka popup. Pemuatan terlambat dipantau hingga 15 detik dengan maksimum tiga percobaan tambahan. Jika situs menyembunyikan daftar di balik tab Chapters, buka tab tersebut.
3. Untuk sumber tambahan, tautkan sumber seri dan simpan padanan chapter utama yang sama. Pilih situs dari detail pantauan lalu pilih Tambah sumber. Maksimum tiga sumber. Nomor, season, volume, bagian, bahasa dan edisi harus konsisten. Ganti ke sumber ini menggantikan pilihan yang ada. Jeda dan hapus sumber berlaku untuk situs yang dipilih. Berhenti memantau berlaku untuk seluruh seri.
4. Saat pertama diperiksa, daftar menetapkan titik awal tanpa pemberitahuan. Lanjut 255 dan Rilis baru 257 dapat muncul bersama. Kunjungan ke 255 tetap menyisakan tanda rilis 257. Kunjungan sah ke URL rilis atau Tandai dilihat menghapus tanda itu. Bila padanan berubah, periksa ulang pilihan sumber.
5. Izin pemeriksaan latar belakang dan notifikasi desktop tetap terpisah. Jalur kunjungan tidak memakai GET tambahan, OCR atau AI. Alarm tetap memproses maksimal tiga pekerjaan per putaran.

## Batas dukungan

Pengulangan sampel publik tanpa penerjemahan di browser privat menemukan 20 URL chapter lokal MangaFire, 9 Weeb Central, 260 Kiryuu dan 10 tautan episode WEBTOON termasuk pintasan. Lihat [audit](yomichi-y10-compatibility.md). Ini observasi DOM, bukan bukti ekstensi mengirim notifikasi di situs produksi. Skenario lintas waktu memakai profil Chrome terisolasi dan data uji.

- MangaFire membutuhkan daftar yang dirender. Rilis memerlukan penanda bahasa dan edisi eksplisit. Daftar campuran dapat membuat pemeriksaan tidak pasti.
- Weeb Central memakai ID chapter opak. Kunci berbasis judul saja tidak cukup untuk menautkan dua sumber lewat Y3. Daftar ringkas yang terputus tidak membuktikan rilis.
- Kiryuu memerlukan daftar terlihat dan padanan URL tepat. Nomor desimal dipertahankan.
- WEBTOON dan ManhuaPlus mempertahankan izin terjadwal Y9. ManhuaPlus hanya membuktikan tetangga. Tidak ada adaptor terjadwal tambahan. Jendela terbaru yang tidak lengkap tetap dibatasi sampai urutan dan ujung bisa dibuktikan.

## Pengujian

- `npm run test:yomichi:watch` mencakup migrasi dan tes kunjungan tertunda. Fixture v7 memeriksa bahwa status jeda dan belum dilihat bertahan tanpa mengaktifkan penjadwalan. Fixture dua situs memakai URL dengan bahasa dan edisi eksplisit, dua hasil paralel, progres antara, pembacaan rilis dan pemisahan grup.
- `npm run bench:yomichi:watch` pada 100 pantauan dengan 1.000 seri dan 10.000 chapter mencatat 600 GET terkontrol, 2.703 transaksi, 0 pemindaian massal chapter dan 100 pemberitahuan dalam 300 putaran. Total waktu drain 8.620 ms sebelum dan 7.395 ms sesudah. Tanpa pantauan ada 0 GET. Pemeriksaan pemulihan alarm yang gagal pada pengukuran awal lulus sesudah alarm kedaluwarsa dijadwalkan ulang. Tidak ada ledakan GET atau pengiriman ulang setelah restart.
- `npm run bench:yomichi:groups` menguji khusus indeks belum dilihat dengan 100 seri dan 1, 2, 3 sumber per seri. Ketiga skenario memberi badge 100. Median lima sinkronisasi masing-masing 50,9 ms (9,9–53,9), 6,7 ms (5,4–9,5), 9 ms (7,6–17,4). Ini tes agregasi lokal. Jadwal jaringan tidak diperluas menjadi 300 pekerjaan.

## Koleksi besar dan keputusan rilis

Pengukuran terpisah dengan `npm run bench:yomichi:scale`. Tiap putaran memakai tiga profil untuk 1.000 seri, 10.000 chapter dan pantauan kosong. Format waktu adalah median (minimum–maksimum) dalam ms. Heap setelah pengumpulan sampah dalam KiB.

| Putaran | Popup | Rak | Heap popup | Heap rak |
| --- | --- | --- | --- | --- |
| Sebelum | 298,4 (283,2–299,4) | 185 (138,4–205,1) | 2303 (2298–2308) | 3434 (3419–3443) |
| Sesudah | 578,9 (255,8–1405) | 314,6 (142,1–337,4) | 2304 (2298–2309) | 3440 (3420–3442) |
| Setelah membatasi transaksi baca | 944,2 (883,3–1029,3) | 288,5 (245,1–416) | 2303 (2303–2308) | 3428 (3421–3443) |
| Pengulangan | 553,3 (394,5–1137) | 338,3 (287,3–426,9) | 2304 (2298–2309) | 3441 (3434–3441) |

Popup tetap satu transaksi dan satu nilai chapter. Rak tetap dua transaksi, nol baris chapter dan satu pemeriksaan kunci saat pantauan kosong. Detail kartu tetap dimuat saat dibuka. Transaksi baca kini hanya membuka watchGroups bila diminta. Waktu siap tetap lebih tinggi. Pada pengulangan, 10 seri juga membutuhkan 724,4 ms untuk popup dan 332,5 ms untuk rak. Pengukuran mencakup navigasi halaman. Data belum mengisolasi penyebab perlambatan atau membuktikan kesetaraan performa. Pertahankan cakupan pemeriksaan terjadwal saat ini. Sebelum memperluas dukungan, bandingkan build lama dan baru secara berselang pada mesin yang sama.

Build, unit, chapter-language, live reader termasuk fixture BYOK, OCR dan drawer lulus. Tidak ada panggilan model BYOK sungguhan. Suite Yomichi dijalankan bertahap. Tes popup yang sempat timeout lulus ketika diulang. Jalur impor kartu sempat memuat parser HTML dan listener Chrome. Pemisahan konteks pantauan dan kelas kesalahan memperbaiki kedua kegagalan tersebut.

## Optimasi pembukaan Y10

Perbandingan berpasangan memakai salinan build Y10 sebelum optimasi pada sesi yang sama. Tetapkan `YOMICHI_BASELINE` ke direktori ekstensi lama yang berisi manifest, dist, src dan img. Jalankan `bun run build` lalu `npm run bench:yomichi:scale`. Tanpa variabel ini benchmark tetap mengukur build aktif untuk 10 dan 1.000 seri. Secara default kedua build harus memakai satu transaksi saat membuka rak. Tetapkan `YOMICHI_LEGACY_SHELF=1` hanya jika build pembanding masih memakai dua transaksi sebelum optimasi rak.

Tiga pasang profil Chrome bersih, 1.000 seri, 10.000 chapter dan daftar pantauan kosong. Urutan lama–baru, baru–lama, lama–baru. Pasangan terakhir memiliki 10.000 posisi. Pengukuran dimulai saat navigasi dan berakhir pada frame dengan konten yang diminta. Waktu migrasi terpisah. Tab aktif dan respons pembaca popup memakai fixture.

| Tampilan | Median lama (rentang), ms | Median baru (rentang), ms | Heap median lama → baru, KiB |
| --- | --- | --- | --- |
| Popup | 1021,3 (978,8–1402,4) | 880,5 (866,4–1035,2) | 2314 → 2319 |
| Lanjut baca | 693,4 (319,8–893,6) | 286,8 (284,1–296,3) | 3436 → 3295 |
| Semua riwayat | 711,8 (530,5–764,3) | 603,5 (411,2–795,8) | 3246 → 3237 |

Perubahan paling konsisten ada di jumlah operasi. Halaman pertama Lanjut baca tanpa filter memakai satu transaksi untuk ringkasan dan kartu. Saat ketiga tabel opsional kosong, tiga pemeriksaan kunci menggantikan 50 pembacaan status lanjutan, 50 pembacaan posisi dan satu pemeriksaan kunci pantauan. Saat posisi terisi, hanya 50 posisi untuk kartu yang tampil diambil. Tindakan pengguna tetap memvalidasi ulang data. Detail dan indeks saran judul dibuat saat dibutuhkan.

Popup tetap memakai satu transaksi. Pemuatan modul pencocokan berjalan bersamaan dengan validasi tab setelah konfirmasi bacaan tersimpan. Dekode ilustrasi dan statistik pustaka menunggu hasil pembacaan awal atau 350 ms. Reader hanya mengambil preferensi tema dan bahasa saat dibuka. Kartu di luar layar dapat menunda layout dan paint.

Rentang waktu antarprofil lebar, terutama sebelum transaksi pertama. Hasil tiga pasangan tidak menjamin persentase peningkatan di mesin lain. Pada percobaan awal sebelum penggabungan transaksi, median popup justru berubah dari 611,6 menjadi 630,3 ms dan rak dari 335,2 menjadi 349,1 ms. Gunakan jumlah operasi dan pengukuran berpasangan berulang untuk memeriksa regresi.

## Y10.6 — Pembersihan kode dan kompatibilitas pantauan

1. Hasil discovery memakai `visitedAt` tanpa salinan `sourceVisitedAt`. Fungsi `watchCapability` tetap dipakai di dalam modul.
2. Snapshot produksi mengambil ringkasan tiap sumber dan chapter lama yang diminta. Tes yang memeriksa seluruh kunjungan dan keputusan penggabungan dalam satu transaksi memakai `tests/fixture/yomichi-history.js`. Dialog hapus seluruh riwayat tetap membaca semua kunjungan untuk memvalidasi perubahan.
3. Pantauan baru memakai `nextToRead.label`. Field `nextLabel`, `lastAttempt` dan `mode` lama dibuang saat rekaman ditulis ulang oleh kontrol atau hasil pemeriksaan.
4. IndexedDB tetap v8. Bila `nextToRead` belum ada, label lama bisa tampil tanpa membuat tautan baru. Nilai eksplisit `null` berarti tidak ada lanjutan dan mengalahkan label lama. Tes mencakup migrasi v7, reload v8, jeda dan penyimpanan ulang.
5. Total 11 bundle turun dari 1.507.498 ke 1.507.354 byte. Reader berkurang 159 byte, popup resume berkurang 30 byte dan background bertambah 45 byte. Benchmark 100 pantauan menyelesaikan 300 putaran dalam 7.067 ms dengan 600 GET terkontrol, 2.703 transaksi, nol pemindaian massal chapter dan 100 pemberitahuan. Restart tidak mengulang pemberitahuan.

Pada dua percobaan dengan build lama di folder sementara dan build baru di folder proyek, median popup naik dari 534 ke 785,8 ms dan dari 305,9 ke 827,8 ms. Pada percobaan kedua median waktu menuju transaksi pertama sudah berbeda 265 vs 811,8 ms. Untuk mengurangi perbedaan lingkungan, salin kedua build ke dua folder sementara terpisah dengan isi yang setara (manifest.json, dist, src, img). Jalankan skrip benchmark melalui path absolut dari folder salinan baru dengan YOMICHI_BASELINE menunjuk salinan lama.

Hasil tiga pasangan profil Chrome baru dengan 1.000 seri dan 10.000 chapter pada salinan setara, dalam ms (median dan rentang).

| Tampilan | Sebelum | Sesudah | Transaksi sebelum dan sesudah |
| --- | --- | --- | --- |
| Popup | 449,2 (180,8–535,6) | 456,4 (435,3–459,1) | 1 |
| Rak | 220,1 (219,3–230,8) | 228,3 (222,1–260,5) | 1 |
| Riwayat | 374,9 (337,7–420,3) | 339,1 (332,7–374,7) | 2 |

Selisih besar popup tidak terulang pada dua salinan setara. Sampel ini belum cukup untuk menyimpulkan penyebab atau peningkatan kecepatan. Build, unit test, chapter-language dan 25 skrip integrasi Yomichi lulus. Pengujian memakai profil terisolasi dan respons terkontrol.
