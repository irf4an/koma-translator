# Yomichi Y10 — Pantau chapter lintas situs

**Implementasi 30 Desember 2026.** Lihat [hasil validasi dan batas dukungan](yomichi-y10-validation.md). Fokus pertama adalah Dandadan di MangaFire, Weeb Central dan Kiryuu. Targetnya satu pantauan per seri, satu tombol lanjut yang tepat dan paling banyak satu pemberitahuan untuk rilis yang sama. Cakupan per situs diputuskan dari pengujian. Terjemahan boleh mati.

## Alur penerimaan

1. Pengguna sudah membaca 254 di MangaFire. Di Lanjut baca, pengguna memilih sumber yang sudah ditautkan dan memiliki padanan persis untuk edisi yang dipilih. Situs yang baru dikenali Y8 boleh memberi saran, tanpa otomatis mendapat izin pantau.
2. Pada pemeriksaan pertama sumber A sudah punya 255 dan 256. Tampilkan **Lanjut 255** tanpa alarm. Simpan ujung 256 untuk A. Sumber B yang baru ditambahkan membentuk kondisi awal sendiri.
3. Sumber A kemudian membuktikan 257. Jika pengguna masih di 254, tampilkan **Rilis baru 257** dan **Lanjut 255**. Jika masih di tengah 254, utamakan posisi Y4. B yang menyusul 257 dalam edisi yang sama tidak mengirim pemberitahuan kedua.
4. Jika Kiryuu baru menampilkan tautan setelah klik Chapters, perbarui pantauan setelah daftar siap. Jika hanya tetangga yang terbukti, tampilkan tombol lanjut tanpa klaim rilis. Pengguna tidak perlu membuka popup atau menekan Cek sekarang.
5. Klik lanjut memeriksa ulang tujuan. Jika terkunci, berubah, atau izin hilang, tampilkan alternatif terverifikasi melalui Y7. Hanya kunjungan Y1 yang sah memajukan progres. Tandai dilihat tetap terpisah dari membaca.

## Y10.1 — Audit situs dan bukti rilis

- [x] Jalankan sampel publik terbatas pada tiga situs prioritas dan WEBTOON sebagai pembanding. Amati HTML awal tanpa cookie, DOM saat tab aktif dan kondisi setelah interaksi biasa. Catat identitas seri, bahasa, edisi, nomor pecahan, ID chapter, pagination, duplikat dan kunci akses. Jangan menyimpan isi komik.
- [x] Pisahkan dua pertanyaan per jalur. Kapan bisa memeriksa (terjadwal, saat dikunjungi, manual) dan apa yang bisa dibuktikan (tujuan lanjut, ujung daftar, rilis baru). Bandingkan dengan batas [Y9](yomichi-y9-validation.md) dan [temuan Y8](yomichi-y8-4-4-public.md).
- [x] Tulis matriks di [laporan kompatibilitas](yomichi-y10-compatibility.md). Buat fixture minimal dari pola tautan, termasuk dua waktu dan satu hasil ambigu untuk tiap jalur. Periksa kemungkinan membuktikan perubahan pada halaman terbaru yang tumpang tindih meski daftar penuh tidak tersedia. Tanpa bukti urutan dan ujung yang kuat, pertahankan mode terbatas.

**Lulus bila** setiap situs memiliki hasil terukur atau alasan gagal yang jelas. Dukungan tanpa tab belum dijanjikan. Jika tidak ada kandidat baru yang lolos HTML, lanjutkan jalur tab aktif.

## Y10.2 — Pembaruan otomatis saat dikunjungi

- [x] Gunakan satu sumber pilihan Y9 dulu. Hubungkan pemeriksaan awal dan hasil scan di src/content/yomichi-arrival.js dengan src/background/yomichi-arrival.js. Pastikan sumber pantauan di situs yang sama tetap bisa diperiksa saat tidak ada saran lintas situs.
- [x] Gunakan kembali hasil scan Y8 yang sudah ada. Jika daftar belum dirender, amati perubahan kontainer chapter secara terbatas, gabungkan perubahan beruntun dan hentikan saat berhasil, timeout, pindah halaman, tab tersembunyi atau Yomichi dimatikan. Jangan membaca ulang daftar pada setiap scroll.
- [x] Validasi pengirim, tab utama aktif nonprivat, URL terkini, izin, revisi dan identitas sumber di worker. Gunakan satu jalur keputusan untuk cek manual dan saat dikunjungi. Pertahankan validasi ulang saat klik. Hindari kartu Y8 dan notifikasi desktop ganda untuk peristiwa di tab yang sedang terlihat.

**Lulus bila** daftar yang muncul terlambat bisa memperbarui pantauan tanpa klik extension. Nol GET tambahan dari jalur ini, nol perubahan riwayat dari halaman seri dan nol pesan pemantauan per scroll.

## Y10.3 — Pisahkan tujuan baca dan rilis terbaru

- [x] Di src/shared/yomichi-watch.js pisahkan identitas episode WEBTOON dari aturan umum. Adaptor menyediakan identitas chapter stabil dan bukti urutan sesuai hasil Y10.1. Uji daftar terbaru dengan ujung lama yang masih terlihat, daftar terpotong tanpa tumpang tindih, urutan terbalik, ulang nomor season, 254.5, perpindahan URL dan perubahan akses.
- [x] Pisahkan nextToRead, latestVerified dan perubahan belum dilihat di penyimpanan serta tampilan. Hindari memakai label tujuan lanjut sebagai label rilis. Tentukan penanda dilihat berdasarkan rilis yang sudah dicapai atau tindakan eksplisit. Membuka 255 tidak otomatis menandai 257 sebagai dilihat.
- [x] Tambahkan pemeriksaan tanpa tab hanya untuk adaptor yang lolos audit. Gunakan batas HTML, izin dan antrean Y9.3. Tanpa login, tab tersembunyi, OCR, pemanggilan AI atau upaya melewati pembatasan akses.

**Lulus bila** contoh 254 → 255 dengan rilis 257 menghasilkan dua label yang benar. Sumber Next saja tidak mengirim alarm rilis.

## Y10.4 — Beberapa sumber untuk satu pantauan

- [x] Usulan awal maksimal tiga sumber pilihan per seri, satu edisi sasaran. Pertahankan satu sumber utama. Hanya izinkan sumber tambahan dari grup Y2 yang memiliki padanan Y3 sah. Saat padanan hilang, jeda sumber terkait dan sediakan pilihan ulang. Penamaan yang sama tidak cukup.
- [x] Rancang migrasi IndexedDB v7 ke v8. Pertahankan watches dan indeks due per sumber. Tambahkan catatan per seri untuk sumber utama, identitas rilis dan status dilihat. Migrasikan pantauan lama tanpa mengaktifkan sumber atau izin baru dan tanpa memindai chapters. Pertahankan status jeda dan belum dilihat. Uji gabung, pisah, Undo, hapus dan dua tab bersamaan.
- [x] Satukan keputusan secara transaksional di src/shared/yomichi-watch-db.js. Pisahkan kondisi awal per sumber dari identitas rilis lintas situs. Gabungkan hanya bukti ekuivalen dalam seri dan edisi yang sama. Tahan notifikasi jika nomor antarversi ambigu. Pastikan src/background/yomichi-notices.js, popup dan rak menghitung seri unik. Jangan menambah batas tiga pekerjaan per putaran atau memeriksa semua sumber sekaligus.
- [x] Di detail kartu tampilkan sumber, kemampuan aktual, waktu sukses terakhir, alasan gagal dan kontrol per sumber dalam bahasa Indonesia dan Inggris. Gunakan detail yang dimuat saat dibuka seperti Y9.6.

**Lulus bila** dua sumber yang melaporkan rilis sama dalam urutan berbeda menghasilkan satu badge dan satu notifikasi, termasuk setelah restart. Kegagalan satu sumber tidak menonaktifkan sumber lain.

## Y10.5 — Validasi dan keputusan rilis

- [x] Ulangi uji tab publik pada sampel tetap dengan terjemahan mati. Gunakan fixture lokal untuk dua waktu rilis, daftar kosong, 429, offline, izin dicabut, restart, tab paralel, penambahan situs manual, penghapusan saat cek dan klik tujuan basi.
- [x] Jalankan build, unit, suite Yomichi, chapter-language, live reader, OCR dan drawer. Catat kegagalan BYOK secara terpisah. Bandingkan bench:yomichi:scale dan bench:yomichi:watch sebelum/sesudah di sesi terpisah dari suite lain. Sertakan 1.000 seri, 10.000 chapter dan 100 pantauan dengan satu hingga tiga sumber.
- [x] Verifikasi nol GET tanpa persetujuan, nol scan tabel chapter untuk monitoring, nol notifikasi ganda, nol pesan monitoring per scroll serta nol pembacaan otomatis dari situs yang dijeda. Laporkan median popup dan rak, transaksi, heap dan rentang sampel. Selidiki perlambatan berulang sebelum memperluas cakupan.

**Urutan rilis.** Y10.2 sudah bisa diuji dengan satu sumber. Y10.3 menambah ketepatan informasi rilis. Aktifkan pilihan beberapa sumber setelah migrasi dan deduplikasi lolos. Publikasikan dukungan per situs sesuai bukti Y10.5. Sinkronisasi akun, rekap AI dan pencarian panel berada di luar cakupan ini.
