# Yomichi Y13 — Notifikasi saat membaca

**Status** · Y13.1–Y13.5 sudah diimplementasikan. Hasil Y13.6 tercatat di bawah. Ruang lingkupnya kartu yang muncul di halaman manga. Popup toolbar, notifikasi rilis, badge, Rak dan cara menyimpan progres tetap mengikuti perilaku yang ada.

## Hasil yang dituju

Di halaman seri, bantu pembaca memilih chapter. Setelah pembaca masuk ke chapter, utamakan bacaan yang sedang terbuka. Tampilkan satu pesan singkat jika ada perubahan penting. Saat tidak ada tindakan yang diperlukan, biarkan panel manga terlihat.

Contoh utama berasal dari Dandadan. Pembaca pernah membaca Chapter 254 di WeebCentral, kemudian Chapter 255 di MangaFire. Saat melanjutkan ke Chapter 256 di MangaFire, Yomichi menyimpan kunjungan tanpa menampilkan kartu WeebCentral. Jika 256 merupakan kunjungan pertama setelah pindah situs, pesan hanya menyebut **Dandadan · Chapter 256** dan **Riwayat tersimpan**. Angka 254 dan 256 saja tidak membuktikan bahwa 255 terlewat.

## Kenapa kartu lama muncul

`recordReading()` di `src/background/yomichi.js` meminta `arrivalHint()` sesudah menyimpan kunjungan. Fungsi tersebut di `src/background/yomichi-arrival.js` menyaring sumber dari domain lain. Hasilnya bisa lebih lama dari kunjungan sebelumnya di situs aktif. `src/content/yomichi-arrival.js` memakai tampilan yang sama untuk rekomendasi di halaman seri dan informasi di dalam chapter. Kartu biasa juga tidak punya batas waktu tampil.

## Aturan tampilan

| Situasi | Tampilan | Kapan ditutup |
| --- | --- | --- |
| Halaman seri, ada lanjutan yang terverifikasi | Judul, posisi acuan, tombol **Lanjut Chapter 255**. Situs asal tampil sebagai keterangan sekunder jika relevan. | Ditutup pengguna atau saat navigasi |
| Halaman seri, ada dua posisi yang perlu dipilih | **Pilih posisi** dengan pilihan chapter dan sumber yang bisa dibedakan. Gunakan Fokus jika perlu rincian. | Sesudah dipilih, ditutup atau navigasi |
| Halaman seri, kemungkinan cocok hanya dari judul | Pertahankan alur tinjauan Y8 jika ada bukti yang bisa diperiksa. Jangan menjanjikan lanjutan pasti. | Ditutup atau navigasi |
| Halaman seri, belum ada rekomendasi atau tindakan | Diam. Deteksi sampul dan pemantauan tetap jalan. | — |
| Chapter pertama yang berhasil dicatat untuk seri atau sumber baru | Pesan kecil berisi judul, chapter aktif dan **Riwayat tersimpan**. | 3 detik |
| Pindah ke sumber lain dalam seri yang sudah ditautkan dan membuka chapter baru | Tampilkan pesan kecil satu kali saat berpindah, tanpa nama situs lama. | 3 detik |
| Lanjut di situs yang sama, reload, baca ulang, kembali ke tab, atau scroll | Diam. Pembaruan progres tetap jalan. | — |
| Penggabungan otomatis benar-benar berhasil | **Sumber Dandadan digabung** dengan **Batalkan**. Jangan tampilkan pesan penyimpanan kedua. | 10 detik, tunduk pada masa berlaku Undo |
| Kembali setelah jeda panjang dengan posisi yang bisa dipulihkan | Tawarkan **Lanjut halaman 10** hanya pada chapter dan edisi yang sama, sebelum pembaca mulai berinteraksi. | Saat dipilih, ditutup, mulai membaca atau navigasi |
| Proses simpan gagal atau kunjungan diabaikan | Jangan tampilkan sukses. Pertahankan penanganan kegagalan yang sudah ada. | Sesuai alur kesalahan yang ada |

**Usulan awal** · Jeda panjang berarti minimal tujuh hari sejak kunjungan terakhir ke seri terkait. Uji angka ini sebelum rilis. Kehadiran sumber berbeda, selisih nomor chapter dan judul yang mirip tidak cukup untuk memunculkan peringatan konflik.

## Tahapan implementasi

### Y13.1 — Tentukan konteks sebelum riwayat berubah

- [x] Pisahkan keputusan untuk halaman seri dari keputusan sesudah kunjungan chapter. Buat fungsi murni di `src/shared/yomichi-reader-notice.js` beserta pengujian berbasis tabel.
- [x] Ambil keberadaan chapter dan ringkasan sumber sebelum penulisan di `saveReadingVisit()`. Untuk seri tertaut, gunakan kunjungan terbaru dari anggota grup yang sah, termasuk situs aktif. Bedakan riwayat terbaru dari posisi utama yang dipilih pengguna.
- [x] Kembalikan fakta minimum ke `recordReading()` hanya untuk kunjungan yang berhasil disimpan. Pertahankan kontrak boolean pemanggil lama. Jalankan keputusan akhir setelah hasil `completeArrival()` diketahui.
- [x] Jangan gunakan perbandingan angka untuk mengubah posisi utama, membuat padanan atau menggabungkan sumber. Jika konteks tidak pasti, simpan kunjungan tanpa pesan sukses tambahan.

**Lulus bila** kasus 254 → 255 → 256 menghasilkan keputusan diam saat 255 dan 256 dibaca di MangaFire, termasuk ketika 254 masih dipilih sebagai posisi utama di WeebCentral.

### Y13.2 — Pisahkan komponen dan siklus hidup

- [x] Pisahkan tampilan rekomendasi seri, pesan singkat dan tindakan Undo di `src/content/yomichi-arrival.js`. Pertahankan isolasi Shadow DOM. Gunakan satu area tampilan per dokumen.
- [x] Pisahkan timer pemindaian daftar chapter dari timer penutupan pesan. Bersihkan elemen, timer dan callback lama saat navigasi SPA, ganti dokumen, kehilangan fokus atau menonaktifkan Yomichi.
- [x] Hindari pesan ganda untuk satu kunjungan. Periksa ulang URL, identitas kunjungan dan status tab aktif sebelum menampilkan hasil asinkron. Jangan antrekan pesan yang sudah kedaluwarsa.
- [x] Jika beberapa peristiwa bersamaan, utamakan kegagalan yang perlu tindakan, Undo, pemulihan posisi, lalu konfirmasi biasa. Jangan menimpa Undo yang masih berlaku dengan pesan sukses. Koordinasikan dengan pemberitahuan Y4.

**Lulus bila** pergantian chapter cepat, dua tab, kembali dari tab lain dan penekanan tombol tutup tidak memunculkan ulang pesan lama.

### Y13.3 — Ringkas tampilan di dalam chapter

- [x] Sambungkan keputusan Y13.1 ke `src/content/yomichi-tracker.js`. Pertahankan konfirmasi baca Y1 selama lima detik dan seluruh pemeriksaan akses. Hilangkan permintaan `arrivalHint()` khusus untuk kartu pembaca biasa.
- [x] Tampilkan pesan selebar 260–300 px di kanan bawah dengan lebar responsif. Baris pertama menonjolkan judul dan chapter aktif. Baris kedua mengonfirmasi penyimpanan riwayat. Pangkas judul panjang lebih dulu agar nomor chapter tetap terlihat.
- [x] Hilangkan tanggal, sumber lama dan **Lihat riwayat** dari pesan ini. Gunakan `role="status"`, tanpa mengambil fokus atau menangkap klik pada panel manga. Sediakan teks Indonesia dan Inggris, empat tema dan dukungan pengurangan gerak.
- [x] Tampilkan hanya setelah penyimpanan berhasil. Durasi tiga detik dihitung sejak tampil. Jangan mengklaim posisi halaman tersimpan tanpa konfirmasi Y4.

**Lulus bila** pengguna cukup melihat chapter aktif sekali saat mulai membaca, lalu bisa lanjut beberapa chapter tanpa gangguan.

**Verifikasi tahap pertama** · `tests/yomichi-reader-notice.mjs` menguji keputusan dan transaksi riwayat dengan dua sumber tertaut. `tests/yomichi-arrival.mjs` memeriksa kunjungan manual, penutupan pesan, penggabungan otomatis dan Undo dalam profil Chrome terisolasi. Pengujian situs publik dijadwalkan pada Y13.6.

### Y13.4 — Pertajam rekomendasi di halaman seri

- [x] Pertahankan pemeriksaan daftar terpasang, izin, bahasa, edisi, dan validasi ulang tujuan sebelum dibuka. Saat sumber aktif sudah tertaut, pertimbangkan posisi aktif dan pilihan utama sebelum menawarkan chapter berdasarkan situs lain.
- [x] Gunakan keputusan lanjutan Y7 dan bukti kecocokan Y8. Pilih satu tindakan utama. Hindari rekomendasi mundur dari riwayat lama bila ada progres yang lebih relevan. Jika pilihan utama bertentangan dengan catatan baru, sediakan **Pilih posisi** tanpa mengubah pilihan pengguna.
- [x] Pertahankan alur **Lihat riwayat**, tinjauan kecocokan dan opsi pantau pada konteks yang memerlukannya. Menyembunyikan kartu tidak boleh menghentikan pengambilan sampul Y12.9 atau pembaruan daftar Y10.

**Lulus bila** halaman seri tetap membantu pindah situs dan melanjutkan bacaan, sementara membuka chapter secara manual tetap aman tanpa penggabungan otomatis yang tidak sah.

### Y13.5 — Pemulihan posisi dan Undo

- [x] Evaluasi jeda dari data sebelum kunjungan baru memperbarui waktu baca. Gunakan pemeriksaan pemulihan Y4 untuk URL, edisi, posisi, tata letak dan interaksi. Tawarkan satu kali jika posisi valid dan pemulihan otomatis belum dilakukan oleh situs atau extension.
- [x] Jangan menampilkan tawaran setelah pembaca mulai scroll, pada tautan halaman eksplisit atau ketika target belum bisa divalidasi. Batalkan jika kondisi berubah. Pemulihan manual memerlukan klik.
- [x] Pertahankan bukti penggabungan Y8, Undo pada tab dan dokumen yang benar, serta batas 30 detik di worker. Jeda penutupan otomatis selama interaksi keyboard atau pointer tanpa memperpanjang izin Undo. Pastikan **Batalkan** tidak aktif sesudah kedaluwarsa.
- [x] Jika Undo berhasil, sumber terpisah kembali, progres dan sampul masing-masing tetap ada. Jangan mengulang saran gabung yang sudah ditolak.

**Lulus bila** pengguna bisa membatalkan penggabungan dan melanjutkan posisi lama tanpa dua kartu bertumpuk atau perpindahan halaman tiba-tiba.

### Y13.6 — Regresi, situs asli dan performa

- [x] Perbarui `tests/yomichi-arrival.mjs` untuk mengganti ekspektasi kartu lama pada kunjungan manual. Tetap periksa status grup, tujuan, penolakan, Undo dan progres. Tambahkan tes untuk pesan yang hilang otomatis, deduplikasi, kegagalan penyimpanan, jeda tujuh hari dan navigasi cepat.
- [ ] Uji Dandadan di MangaFire dan WeebCentral, lalu satu situs manual seperti Kiryuu. Gunakan profil uji, Yomichi aktif dan translator mati. Catat terpisah hasil extension pada situs asli, pemeriksaan DOM publik, simulasi lokal dan situs yang terblokir.
- [x] Uji layar sempit, zoom 200%, judul panjang, tombol keyboard dan pengurangan gerak. Pastikan pesan tidak menghalangi tombol navigasi situs atau mengambil fokus.
- [ ] Jalankan `bun run build`, `npm run test:unit`, `npm run test:yomichi` serta `node tests/chapter-language.mjs` untuk perubahan penyimpanan atau bahasa. Jika jalur live reader berubah, jalankan juga `node tests/live-google-reader.mjs`, `node tests/live-ocr-resources.mjs` dan `node tests/reader-drawer.mjs`. Jalankan `npm run bench:yomichi` terpisah saat mesin idle.
- [x] Bandingkan dengan baseline sebelum Y13. Targetnya nol permintaan jaringan tambahan dari kartu, nol pemindaian daftar di reader untuk notifikasi, nol listener scroll tambahan dan maksimal satu pesan per kunjungan terkonfirmasi.

**Lulus bila** skenario utama dan pemeriksaan regresi lulus, hasil situs asli terdokumentasi, serta setiap pembatasan yang tersisa disebutkan.

## Hasil pemeriksaan Y13.6 · 1 Januari 2027

### Regresi

Build, unit test, chapter-language dan benchmark lulus. Dari 34 skrip dalam `npm run test:yomichi`, 28 pertama lulus lalu `yomichi-watch-db.mjs` mengalami timeout delapan detik saat menunggu Start watching setelah Stop watching. Skrip tersebut dan lima sisanya lulus saat dijalankan terpisah tanpa perubahan kode. Penyebab timeout belum terkonfirmasi.

Chrome terisolasi memverifikasi pilihan utama dan posisi baru, pembukaan seri yang sesuai di Riwayat, jeda delapan hari, tautan halaman eksplisit, pembatalan lewat scroll, pemulihan dengan keyboard dan Undo setelah pointer bertahan lebih dari sepuluh detik. Pengujian pesan mencakup navigasi cepat, kunjungan ulang, viewport sempit, zoom 200% dan pengurangan gerak. Tes kegagalan penyimpanan yang sudah ada tetap digunakan.

### Dandadan di halaman publik

Pemindai `createSiteDetector().scan` dan `resolveResume` dijalankan pada DOM situs asli dengan acuan uji Chapter 256. Profil pratinjau tidak menyediakan pemasangan extension lokal. Pengujian worker, penyimpanan, klik dan Undo menggunakan extension terpasang di profil Chrome terisolasi dengan halaman lokal.

| Situs | Entri terdeteksi | Keputusan |
| --- | ---: | --- |
| WeebCentral | 9 | Lanjut ke Chapter 257 |
| Kiryuu | 0 lalu 260 | Setelah tab Chapters dibuka, lanjut ke Chapter 257 |
| MangaFire | 2 | Daftar parsial. Rekomendasi berikutnya ditahan. Beberapa URL per nomor chapter terlihat di DOM. |

### Performa

- Tiga putaran masing-masing 11 chapter dan 250 langkah menghasilkan nol permintaan jaringan dan nol pemindaian daftar di reader. Tiga konfirmasi menghasilkan tiga penulisan per putaran. Observer aktif kembali ke nol. Tawaran posisi memakai listener scroll Y4 yang sudah ada.
- Median penyimpanan worker 10,5 ms. Untuk daftar berisi 1.000 entri, median pemeriksaan klik 282,9 ms dengan satu pemindaian.
- Rak 1.000 seri dan 10.000 chapter siap dalam median 356,5 ms dengan satu transaksi. Catatan Y12.9 sebesar 462 ms memakai dua transaksi dan memuat sampul. Perbedaan beban dan sesi membuat angka ini hanya acuan. Browser pratinjau juga dipakai selama sebagian benchmark.
- Keputusan jeda dibaca bersama posisi sebelum konfirmasi kunjungan. Hanya posisi berusia minimal tujuh hari yang memicu pemeriksaan waktu baca seluruh anggota seri tertaut. Tidak ada perubahan skema.

## Urutan pengiriman

1. **Y13.1–Y13.3** menyelesaikan gangguan pada screenshot. Jalankan tes keputusan, alur baca dan Undo sebelum melanjutkan.
2. **Y13.4–Y13.5** menyempurnakan rekomendasi, pemulihan dan tindakan pengguna.
3. **Y13.6** memverifikasi seluruh alur. Tidak diperlukan izin host baru, API key, pekerjaan berkala atau migrasi basis data untuk rencana ini.
