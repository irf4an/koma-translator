# Backlog Yomichi — Rak Lanjut baca

**Diangkat menjadi [Y7 — Smart Continue Reading](yomichi-y7-plan.md).** Dokumen ini menyimpan usulan awal. Gunakan rencana Y7 untuk urutan implementasi, integrasi Y5/Y6 dan kriteria rilis.

## Alur pengguna

1. Buka **Riwayat baca → Lanjut baca**. Rak otomatis menampilkan satu kartu per seri, diurutkan berdasarkan kunjungan terakhir. **Semua riwayat** tetap tersedia. Popup Yomichi memakai tautan riwayat yang sudah ada.
2. *Solo Leveling · Ch. 67 · Hal. 18/32 · MangaFire* menawarkan **Lanjut Ch. 67** melalui [Y4](yomichi-y4-plan.md). Pada strip, tampilkan **Posisi tersimpan** tanpa persentase jika panjang total belum diketahui.
3. Setelah pengguna membaca hingga akhir dengan bukti yang cukup, kartu menampilkan **Sampai akhir Ch. 67**. Jika [Y3](yomichi-y3-plan.md) sudah memverifikasi tetangga langsung, tawarkan **Buka Ch. 68** disertai sumber dan waktu pengecekan. Chapter 67 tetap bisa dibuka. Jika belum ada tautan terverifikasi, tawarkan **Cari lanjutan**.
4. Membaca ulang Ch. 12 memberi pilihan **Baca ulang Ch. 12** tanpa menghilangkan jalur utama Ch. 67. Jika maksud pembaca ambigu, tampilkan dua pilihan dan izinkan **Jadikan bacaan utama**. Penggunaan normal tidak membutuhkan penandaan manual.
5. Saat pindah situs, gabungkan hanya sumber yang telah terhubung melalui [Y2](yomichi-y2-plan.md). Tampilkan domain tujuan. Posisi di halaman 18 pada situs A tidak dipindahkan ke situs B.

## Batas rilis

- Fokus pada extension, pembacaan online dalam bahasa asli dan data lokal. Yomichi berfungsi ketika terjemahan mati. Tidak ada akun, izin baru, OCR, AI, unduhan gambar, pemantauan katalog berkala atau notifikasi rilis.
- **Sampai akhir** berarti bagian akhir terlihat cukup lama. Ini tidak membuktikan semua halaman dibaca. Kunjungan lima detik, nomor terbesar, perpindahan URL dan scroll sampai footer saja tidak cukup.
- Gunakan data lama segera untuk menampilkan posisi terakhir. Jangan menyimpulkan akhir chapter secara retroaktif. Jangan membuka tab, menggulir, memindai daftar atau pindah chapter tanpa tindakan pengguna.

## 1 — Aturan memilih bacaan utama

- [ ] Buat fungsi murni di `src/shared/yomichi-continue.js` dan kasus tabel di `tests/yomichi-continue.test.mjs`. Input berupa ringkasan kunjungan, posisi Y4 yang valid, bukti akhir, hubungan Y2 dan hasil Y3 bila tersedia. Keluaran berupa alasan, aksi utama dan alternatif, tanpa akses DOM atau IndexedDB.
- [ ] Bedakan **Pernah dibuka**, **Sedang dibaca**, **Sampai akhir** dan **Belum bisa dipastikan**. Posisi terbaru di tengah chapter setelah kembali membaca mengalahkan bukti akhir lama untuk aksi utama. Membuka ulang tanpa gerakan tidak menghapus bukti tersebut.
- [ ] Bacaan pertama menjadi acuan. Kunjungan valid ke tetangga berikutnya yang terverifikasi memajukan acuan. Pembacaan ulang chapter lebih awal dalam urutan yang diketahui mempertahankan acuan dan memperbarui alternatif. Lompatan jauh, edisi lain, chapter khusus atau urutan lintas situs yang belum jelas mempertahankan kedua pilihan. Jangan mengurutkan berdasarkan angka saja atau menerapkan selisih nomor A dan B ke seluruh seri.
- [ ] Untuk data lama, gunakan kunjungan terbaru sebagai titik awal. Jika sumber digabung dan acuan berbeda, tampilkan asal kedua acuan untuk dipilih. Pemisahan kembali memakai data masing-masing sumber.

**Lulus bila** kasus 67 → 12, 67 → 68, 67 → 67.5, A 67 ↔ B 65, nomor ganda, chapter terkunci, seri tanpa posisi dan data kedaluwarsa menghasilkan pilihan yang aman dan deterministik.

## 2 — Deteksi akhir otomatis

- [ ] Gunakan sesi dan pengukuran Y4 di `src/content/yomichi-position.js`. MangaFire memerlukan halaman aktif terakhir dengan total terverifikasi dan gambar siap. WEBTOON memerlukan bukti daftar gambar lengkap serta batas bawah gambar terakhir terlihat. Jika adaptor belum dapat membuktikan kelengkapan, pertahankan status Y4.
- [ ] Uji ambang awal dua detik stabil setelah gerakan baca pengguna, kunjungan Y1 sah, tab aktif dan jendela fokus. Saat timer selesai, ukur kembali identitas, geometri, halaman dan status sesi. Abaikan pemulihan otomatis, lompatan langsung ke akhir tanpa perjalanan baca, iklan dan placeholder.
- [ ] Batalkan kandidat saat pengguna menjauh, tab kehilangan fokus, terjadi perubahan rute, izin dicabut atau unduhan dimulai. Gunakan satu timer sementara hanya jika kandidat akhir terlihat. Jangan menambah listener scroll atau observer permanen.

**Lulus bila** scroll cepat ke footer, gambar terlambat, daftar virtual tanpa total, pemulihan ke halaman terakhir dan tab latar tidak memberikan status akhir palsu.

## 3 — Penyimpanan dan konsistensi

- [ ] Rancang migrasi IndexedDB v5 ke v6 dengan satu ringkasan kecil per sumber, berisi referensi acuan dan alternatif terakhir, bukti akhir yang terkait dengan chapter serta revisi. Buat secara bertahap tanpa membaca semua chapter saat upgrade. Jangan duplikasi gambar, teks atau isi halaman.
- [ ] Simpan bukti akhir dengan validasi worker dan transaksi yang memeriksa sumber, URL, waktu kunjungan serta revisi posisi Y4. Gabungkan dengan penulisan yang sudah ada bila memungkinkan. Bukti yang datang sesudah penulisan posisi boleh memperbarui ringkasan satu kali tanpa mengubah waktu kunjungan.
- [ ] Simpan kandidat berikutnya hanya dari hasil Y3 yang berstatus `ready` untuk acuan terkonfirmasi. Catat asal, edisi, waktu pengecekan dan pasangan sumber. Pilihan lintas situs sekali pakai tetap sementara. Abaikan kandidat setelah 24 jam sebagai batas awal, saat padanan berubah, atau saat izin tujuan hilang. Validasi ulang URL dan akses sebelum membuka. Jika ragu, kembali ke **Cari lanjutan**.
- [ ] Tangani dua tab, restart worker, koreksi identitas, lupa posisi, hapus chapter/sumber, pisahkan grup dan bersihkan seluruh riwayat. Hapus bukti turunan saat posisi dilupakan. Cegah hasil lama menghidupkan data yang sudah dihapus.

**Lulus bila** profil v5 tetap dapat dibuka tanpa kehilangan posisi, hubungan atau padanan. Pembaruan rak tidak menggeser waktu kunjungan Y1.

## 4 — Rak dan integrasi

- [ ] Tambahkan pilihan **Lanjut baca** dan **Semua riwayat** di `src/reader/history.js`. Pertahankan pencarian, tautan langsung ke detail seri, fokus keyboard, tema dan bahasa Indonesia/Inggris. Ingat tampilan terakhir. Pengguna lama tetap masuk ke tampilan sebelumnya pada kunjungan pertama.
- [ ] Tampilkan judul, chapter, situs, waktu terakhir, posisi dan satu aksi utama. Alternatif baca ulang dan koreksi acuan tersedia di detail. Gunakan ulang pembukaan aman Y4 dan dialog Y3. Satu klik membuka paling banyak satu tab.
- [ ] Baca ringkasan secara berkelompok, maksimal 50 kartu per halaman. Hindari permintaan per kartu. Bila posisi atau kandidat gagal dibaca, pertahankan tautan chapter asli yang valid. Jangan mereset daftar ketika data dari tab lain masuk.

**Lulus bila** pengguna bisa melanjutkan dari riwayat setelah restart, mempertahankan acuan saat membaca ulang dan memilih sumber lain tanpa mengaktifkan terjemahan.

## 5 — Verifikasi dan anggaran performa

- [ ] Jalankan build dan unit test, seluruh `npm run test:yomichi`, tes migrasi dan `node tests/chapter-language.mjs`. Untuk perubahan reader, jalankan `tests/live-google-reader.mjs` pada kedua engine, `tests/live-ocr-resources.mjs`, `tests/reader-drawer.mjs` serta tes popup dan unduhan terkait.
- [ ] Tambahkan fixture Chrome untuk akhir sah, akhir palsu, baca ulang, perpindahan situs, perubahan edisi, dua tab dan penghapusan. Verifikasi langsung per adaptor sebelum mengaktifkan deteksi akhir secara default. Adaptor yang belum lulus tetap menampilkan posisi Y4.
- [ ] Ulangi tiga pasang replay scroll dan pengujian 1.000 sumber / 10.000 chapter terhadap Y4 pada mesin yang sama. Ukur waktu skrip, heap setelah GC, waktu tampil rak, jumlah pesan, transaksi dan pembacaan chapter. Pisahkan migrasi dari pemakaian rutin.
- [ ] Target nol jaringan tambahan untuk pencatatan, nol pemindaian pasif daftar chapter, nol pesan per event scroll, nol penulisan berulang selama diam di akhir dan nol pembacaan seluruh tabel chapter saat membuka rak. Uji empat kombinasi Yomichi dan terjemahan.

**Urutan implementasi** dimulai dari aturan keputusan, dilanjutkan deteksi akhir, penyimpanan, antarmuka dan verifikasi.
