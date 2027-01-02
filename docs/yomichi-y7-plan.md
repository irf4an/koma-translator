# Yomichi Y7 — Smart Continue Reading

**Implementasi extension · 29 Desember 2026.** Y7.1 sampai Y7.4 tersedia di Riwayat baca. Deteksi akhir bersifat eksperimental dan mati secara default. Hasil pengujian Y7.5 dicatat di bawah. Lihat juga [backlog Lanjut baca](yomichi-continue-backlog.md) dan [dukungan situs Y6](yomichi-y6-plan.md).

## Cara memakai Lanjut baca

Dari popup Yomichi, buka **Riwayat baca → Lanjut baca**. Setiap seri punya satu kartu dengan judul, situs, waktu aktivitas terakhir, posisi utama dan satu tindakan yang jelas. Satu klik cukup untuk melanjutkan posisi yang valid. Jika Yomichi masih perlu memeriksa daftar atau pengguna perlu memilih edisi, gunakan dialog **Cari lanjutan** yang sudah ada.

| Contoh kondisi saat kembali | Isi kartu | Tindakan utama |
| --- | --- | --- |
| Ch. 67 punya posisi halaman 18 dari 32 | Ch. 67 · Hal. 18/32 · MangaFire | Lanjut Ch. 67 |
| Ada posisi strip yang dapat dipulihkan | Episode 67 · Posisi tersimpan · WEBTOON | Lanjut Episode 67 |
| Hanya ada kunjungan Y1 | Terakhir dibuka · Ch. 67 | Buka Ch. 67 |
| Akhir Ch. 67 terlihat cukup lama, urutan belum diketahui | Sampai akhir Ch. 67 | Cari lanjutan |
| Hasil yang masih berlaku menunjukkan 67 → 67.5 → 68 | Berikutnya Ch. 67.5 · sumber dan waktu cek | Buka Ch. 67.5 setelah verifikasi ulang |
| Sumber membuktikan acuan berada di ujung terbaru | Belum ada lanjutan saat dicek · waktu cek | Cek lagi |
| Sempat baca ulang Ch. 12 setelah Ch. 67 | Acuan Ch. 67 · alternatif Ch. 12 | Lanjut dari acuan dengan opsi baca ulang |
| A Ch. 67 dan B Ch. 65 sudah dihubungkan, posisi setara belum dikonfirmasi | Dua sumber beserta chapter masing-masing | Pilih posisi |

**Batas rilis.** Fokus pada extension dan riwayat lokal. Yomichi tetap berfungsi saat bahasa asli situs dipertahankan dan terjemahan mati. Tidak ada akun, izin baru, OCR, AI, pemantauan rilis, pengambilan gambar oleh Yomichi atau pemindaian daftar ketika membuka rak. Pengingat lintas situs saat membuka halaman masuk Y8. Pemeriksaan berkala dan notifikasi rilis masuk Y9. Pengguna tetap bisa membuka chapter acuan meski sudah sampai akhir.

Buka detail kartu untuk memilih acuan, mencari lanjutan, atau mengaktifkan deteksi akhir per situs. Muat ulang tab komik yang sudah terbuka setelah mengubah opsi ini. Di situs yang tidak memberikan bukti akhir, hasil lanjutan terverifikasi tetap bisa dipilih sebagai tombol tambahan. Tombol utama tetap mengarah ke chapter acuan. Memilih acuan dari **Semua riwayat** juga tersedia untuk chapter di luar dua pilihan pada kartu.

## Y7.1 — Aturan memilih bacaan utama

**Hasil** berupa fungsi keputusan murni di `src/shared/yomichi-continue.js` dengan tes tabel di `tests/yomichi-continue.test.mjs`. Tahap ini bisa diuji tanpa Chrome, perubahan skema atau UI.

- [x] Pisahkan aktivitas terakhir yang mengurutkan kartu dari acuan yang menentukan tombol utama. Gunakan ringkasan Y1 per sumber, grup Y2, padanan Y3, posisi Y4, bukti akhir, hasil Y5/Y6, status akses dan waktu yang disuntikkan. Keluarkan acuan, alternatif, aksi, alasan dan sumber tujuan. Input yang sama selalu menghasilkan keputusan yang sama.
- [x] Untuk sumber baru atau riwayat lama tanpa acuan, gunakan kunjungan valid terbaru. Jangan menandai chapter lama selesai hanya karena nomor halaman sama dengan total. Ikuti aturan pengurutan Y2 saat waktu sama.
- [x] Kunjungan sah ke URL lanjutan yang telah diverifikasi memajukan acuan, termasuk chapter desimal. Klik tautan, membuka dialog atau tab latar belakang belum memajukan progres. Jika pengguna mengikuti Next di situs tanpa hasil Y6, gunakan bukti navigasi langsung yang tersedia dari interaksi pengguna dan cocokkan lagi dengan kunjungan tujuan. Batasi pembacaan pada tautan yang diklik, tanpa memindai katalog.
- [x] Saat kunjungan baru terbukti lebih awal, pertahankan acuan dan tampilkan kunjungan itu sebagai alternatif. Jika urutan tidak terbukti, misalnya pengguna mengetik URL lain, berpindah musim atau melompat ke edisi lain, tampilkan kedua pilihan. Sediakan **Jadikan bacaan utama** untuk koreksi. Jangan menentukan urutan lewat angka terbesar atau memaksa koreksi setiap kunjungan.
- [x] Satu kartu per grup terkonfirmasi. Saat dua sumber digabung, pertahankan acuan per sumber. Tampilkan pilihan jika keduanya berbeda tanpa padanan. Hanya gunakan padanan persis yang masih sah. Jangan mengubah A 67 ↔ B 65 menjadi aturan selisih dua chapter. Setelah grup dipisah, masing-masing sumber kembali ke acuannya sendiri.
- [x] Pada chapter acuan, gerakan baca baru yang stabil ke tengah mengalahkan bukti akhir sebelumnya. Membuka ulang sebentar tanpa berpindah posisi tidak membatalkannya.

**Lulus bila** tes mencakup semua baris tabel, 67 → 68 melalui situs, 67 → 12 tanpa bukti urutan, tautan 67.5, nomor ganda, chapter khusus, sumber dinonaktifkan, grup dipecah, waktu sama dan hasil kedaluwarsa. Tidak ada aksi yang memindahkan posisi halaman lintas URL.

## Y7.2 — Deteksi akhir yang bisa dipercaya

Gunakan sesi, pengukuran viewport dan pemeriksaan ulang di `src/content/yomichi-position.js`, `src/shared/yomichi-position.js` dan `src/background/yomichi-position.js`. Uji sinyal terlebih dahulu, lalu hubungkan ke penyimpanan pada Y7.3.

- [x] **MangaFire** memerlukan kontrol total halaman yang konsisten, indeks halaman aktif terakhir, gambar siap dan bagian akhir halaman terlihat. Slot virtual, placeholder atau tombol halaman terakhir saja tidak cukup.
- [x] **WEBTOON** memerlukan bukti khusus situs bahwa daftar gambar lengkap, identitas gambar terakhir stabil dan batas bawahnya terlihat di area baca. Jika bukti kelengkapan tidak tersedia, pertahankan posisi strip Y4. Ujung dokumen dan footer tidak membuktikan akhir chapter.
- [x] Mulai dengan ambang dua detik stabil setelah kunjungan Y1 sah, dengan gerakan baca dari bagian sebelumnya, tab aktif dan jendela fokus. Ukur ulang saat timer berakhir. Abaikan lompatan langsung ke akhir, pemulihan otomatis, unduhan, perubahan tata letak dan gambar yang belum siap. Satu timer sementara per sesi saat kandidat terlihat.
- [x] Batalkan saat fokus hilang, rute SPA berganti, izin berubah, Yomichi mati, unduhan mulai atau pembaca menjauh. Hindari observer permanen tambahan. Satu bukti akhir untuk posisi yang sama meskipun tab diam lama.
- [x] Uji publik terpisah untuk setiap adaptor sebelum mengaktifkan deteksi akhir secara default. Dukungan daftar chapter Y6 pada 16 host tidak menjamin dukungan posisi atau akhir. Situs lain tetap mendapat kartu kunjungan dan **Cari lanjutan** di detail.

**Lulus bila** perjalanan baca normal menghasilkan **Sampai akhir** satu kali pada adaptor yang lolos. Footer, scroll cepat, tab latar, reload, daftar virtual tanpa total dan pemulihan otomatis ke halaman akhir tidak menghasilkan status palsu. Istilah ini hanya menyatakan bagian akhir terlihat.

## Y7.3 — Penyimpanan acuan dan hasil pencarian

- [x] Gunakan IndexedDB `koma-yomichi` v5 → v6 dengan satu store `continuations` berkunci `sourceSeriesKey`. Pisahkan dari `summaries`, karena `sourceSummary()` membangun ulang ringkasan pada setiap kunjungan. Simpan referensi acuan, satu alternatif, revisi dan paling banyak satu hasil terkait acuan. Simpan bukti akhir pada revisi posisi di store `positions` agar ikut hilang saat posisi dilupakan. Tanpa HTML, gambar, isi panel atau salinan katalog.
- [x] Buat store kosong saat upgrade. Gunakan `summaries.latest` sebagai acuan awal bila data belum tersedia. Isi bertahap saat kunjungan, koreksi atau pemeriksaan yang relevan. Jangan membaca semua chapter saat migrasi v5 atau menulis seluruh koleksi saat rak dibuka.
- [x] Integrasikan `yomichi-store.js`, `yomichi-db.js`, `yomichi-position-db.js`, `yomichi-links.js` dan `yomichi-matches.js`. Validasi URL, kunci sumber, sesi, waktu kunjungan, revisi posisi dan revisi acuan di worker serta transaksi. Penulisan terlambat dari tab lain harus ditolak. Pembaruan bukti, pilihan dan hasil pencarian tidak mengubah `lastReadAt`.
- [x] Simpan hasil `ready` hanya setelah verifikasi acuan, edisi dan URL. Untuk lintas situs, wajib ada hubungan dan padanan tersimpan. Simpan domain, pasangan URL, bahasa, edisi, alasan dan waktu cek. Untuk status terbaru, izinkan hanya hasil ujung daftar yang benar-benar terbukti. Daftar generik Y6, daftar parsial tanpa bukti, hasil terkunci dan pilihan sekali pakai tidak memberi status terbaru.
- [x] Gunakan masa berlaku maksimal 24 jam sejak pemeriksaan. Tampilkan waktu cek. Setelah kedaluwarsa gunakan **Cari lanjutan** atau **Cek lagi** tanpa pemeriksaan latar. Batalkan hasil saat acuan berubah, posisi kembali ke tengah, tautan/padanan berubah, atau akses dicabut. Hilangkan bukti terkait saat lupa posisi. Bersihkan data turunan saat koreksi identitas, hapus sumber, pisah grup dan hapus semua.
- [x] Uji upgrade profil v5 asli, migrasi versi lama, upgrade terblokir, restart worker, dua tab dan penghapusan saat hasil masih diproses. Sesuaikan fixture yang mengunci versi, khususnya `tests/yomichi-discovery-release.mjs`, sambil mempertahankan pengujian data v5.

**Lulus bila** riwayat, posisi, padanan dan grup lama tetap utuh. Restart mempertahankan acuan. Tidak ada data terhapus yang muncul kembali atau progres yang maju hanya karena melakukan pencarian.

## Y7.4 — Rak Lanjut baca dan pembukaan aman

- [x] Tambahkan dua tampilan di `src/reader/history.js` dan komponen rak di `src/reader/history-continue.js`. Pertahankan URL internal `reader.html#history` karena worker discovery memeriksanya. Ingat tab tampilan terakhir secara lokal. Pengguna lama tetap masuk ke **Semua riwayat** saat pertama kali membuka setelah upgrade. Tautan langsung dari popup tetap memfokuskan seri tujuan.
- [x] Gunakan pencarian dan pengelompokan yang sama di kedua tampilan. Render per 50 kartu. Baca acuan dan posisi untuk kelompok terlihat dalam transaksi bersama. Pertahankan posisi scroll, fokus, pencarian dan kartu terbuka saat data berubah di tab lain. Perbarui kartu ketika revisi berubah meskipun waktu kunjungan tetap.
- [x] Gunakan `openAt(url, "manual")` Y4 untuk tindakan lanjut yang eksplisit. Jika pemulihan gagal, tetap buka chapter asli dan beri tahu pengguna. Pertahankan pengaturan pemulihan otomatis masing-masing situs. Tampilkan sumber, baca ulang, **Jadikan bacaan utama**, **Cari lanjutan** dan **Cek sumber lain** di detail sesuai kebutuhan.
- [x] Klik kandidat yang tersimpan harus menjalankan ulang pemeriksaan Y5/Y6 terhadap acuan dan sumber yang sama. Buka langsung hanya jika URL, bahasa, edisi, padanan dan keputusan masih cocok. Jika hasil berubah, akses hilang atau diperlukan tab bantuan, tampilkan dialog yang sudah ada. Jangan membuka hasil lama atau dua tab dari satu klik.
- [x] Pertahankan tombol batal, navigasi keyboard, tema, tampilan sempit dan terjemahan antarmuka Indonesia/Inggris. Tangani koleksi kosong, data tidak lengkap, kegagalan penyimpanan dan kondisi offline dengan jalur kembali ke riwayat.

**Lulus bila** pengguna bisa melanjutkan posisi dari rak sesudah restart, membaca ulang tanpa kehilangan acuan, dan memilih situs lain tanpa menyalakan terjemahan. Membuka rak tidak membuka tab komik atau menghubungi situs.

## Y7.5 — Validasi publik dan performa

- [x] Ambil baseline Y6 sebelum perubahan runtime. Jalankan `bun run build`, `npm run test:unit`, `npm run test:yomichi` dan `node tests/chapter-language.mjs`. Sertakan tes keputusan, migrasi, UI dan Chrome Y7 dalam suite terkait.
- [x] Jalankan `node tests/live-google-reader.mjs` untuk kedua engine, `node tests/live-ocr-resources.mjs` dan `node tests/reader-drawer.mjs`. Uji popup, unduhan dan empat kombinasi status Yomichi serta terjemahan.
- [x] Jalankan `npm run bench:yomichi` saat mesin tidak menjalankan suite lain. Bandingkan tiga pasang replay scroll dan koleksi 1.000 sumber / 10.000 chapter terhadap Y6 pada mesin yang sama. Catat median waktu tampil rak, waktu skrip, heap setelah GC, pesan, transaksi, penulisan dan pembacaan data. Pisahkan biaya migrasi, pembukaan rak dan klik pemeriksaan.
- [x] Targetkan nol permintaan situs saat idle, pencatatan dan pembukaan rak, nol pemindaian pasif daftar, nol pesan per event scroll, nol penulisan berulang ketika diam di akhir, serta nol pemindaian seluruh tabel chapter untuk tampilan awal.
- [x] Catat hasil simulasi dan situs publik secara terpisah. Uji awal, tengah, akhir, baca ulang dan perubahan rute untuk setiap adaptor akhir yang akan diaktifkan. Uji hasil lanjutan publik WEBTOON dan ManhuaPlus pada sampel tetap. Catat kegagalan dan jalur cadangan per situs.

**Kriteria rilis** satu seri terhubung menghasilkan satu kartu, pilihan utama dapat dijelaskan oleh data lokal, dan pengguna selalu bisa kembali ke chapter acuan. Jika dukungan akhir belum lolos untuk suatu situs, rilis kartu dengan kemampuan yang terbukti untuk situs itu.

### Hasil pengujian

**Profil Chrome lokal** menggunakan halaman simulasi dengan jaringan situs diblokir. Pengujian mencakup kunjungan yang sah setelah klik Next, baca ulang, koreksi, daftar berubah saat pengguna akan membuka chapter, reload, lebar 360 piksel, perubahan dari tab lain dan penghapusan. Profil IndexedDB v5 mempertahankan grup, padanan, riwayat dan halaman 18/32 saat naik ke v6. Store acuan masih kosong setelah pembacaan awal. Jika dua koreksi memakai revisi yang sama, hanya satu yang berhasil.

**Deteksi akhir** menunggu pengukuran stabil 800 ms di gambar sebelum akhir, interaksi baru, lalu bagian bawah gambar terakhir yang tetap terlihat selama dua detik setelah stabil. Lompatan ke bawah dan gerakan keluar saat menunggu tidak menghasilkan bukti. Saat kembali ke tengah, posisi baru menghapus status akhir. Saat diam, revisi posisi tidak terus bertambah. Deteksi ini tidak membuktikan pengguna membaca seluruh isi chapter.

**Sampel publik** diperiksa terpisah dari simulasi pada 29 Desember 2026.

- `npm run test:yomichi:public` berhasil memeriksa lanjutan WEBTOON episode 234 ke 235 untuk sampel Inggris dan Indonesia serta ujung daftar. Percobaan awal mencapai batas waktu. HTML MangaFire tidak menyediakan tautan yang cukup untuk menentukan urutan.
- `npm run test:yomichi:manhua` memeriksa ManhuaPlus 361.1 ke 361.5 dan 365.1 ke 365.5. Pemeriksaan ini hanya menguji tautan lanjutan.
- `npm run test:yomichi:end:public` melaporkan batas waktu pada MangaFire dan tidak menemukan `data-image-count` atau `data-image-index` di sampel WEBTOON. Keduanya belum memenuhi syarat untuk deteksi akhir bawaan. Pertahankan akses ke chapter acuan dan pakai posisi Y4 hanya jika tersedia. Ulangi pengujian awal, tengah, akhir, baca ulang serta pergantian rute sebelum mengaktifkan adaptor secara default.

### Pengukuran di mesin yang sama

Median `npm run bench:yomichi` pada dua sesi terpisah, tanpa suite lain saat pengukuran. Profil Y7 memakai pengaturan bawaan. Tiga pasang replay masing-masing memakai 250 langkah scroll, 11 rute dan sekitar 25 detik waktu berjalan. Tiga profil untuk setiap ukuran koleksi dibuka setelah migrasi.

| Pengukuran | Y6 | Y7 |
| --- | ---: | ---: |
| Waktu skrip saat Yomichi aktif | 146,03 ms | 190,32 ms |
| Heap pembaca setelah GC | 2.597 KiB | 2.603 KiB |
| Simpan kunjungan dari buka DB sampai commit | 3,3 ms | 7,7 ms |
| Semua riwayat, 1.000 sumber | 175,4 ms | 344,6 ms |
| Saran popup, 1.000 sumber | 232,7 ms | 554,6 ms |
| Lanjut baca, 1.000 sumber | Belum ada | 281,9 ms |
| Pencarian atas permintaan | 43,8 ms | 61,3 ms |
| Periksa ulang sebelum membuka | 19,9 ms | 48,8 ms |

Dalam setiap replay aktif ada tiga pesan kunjungan, tiga konfirmasi, tiga penulisan chapter dan sebelas pesan posisi. Y7 memperbarui acuan dalam transaksi penyimpanan kunjungan yang sama. Tidak ada penulisan posisi selama replay scroll tanpa jeda stabil, pekerjaan OCR, permintaan jaringan, pemindaian daftar atau pesan tambahan per langkah scroll. Pengujian akhir dan posisi diam memakai skenario Chrome terpisah.

Untuk 1.000 sumber dan 10.000 chapter, migrasi v5 beserta pembacaan ringkasan pertama memerlukan 44,4 ms pada satu profil. Rak tampil dalam dua transaksi dengan heap 3.416 KiB setelah GC. Rak membaca 1.000 ringkasan, 50 acuan dan 50 posisi. Contoh ini memakai acuan awal yang tersedia di ringkasan sehingga tidak perlu membaca chapter. Acuan lama atau alternatif di luar ringkasan dibaca satu per satu lewat kunci untuk kartu yang ditampilkan. Setiap pencarian dan pemeriksaan ulang memakai dua GET simulasi, 1.045 byte respons dan empat pembacaan chapter berdasarkan kunci.

Waktu buka riwayat dan popup meningkat di sesi Y7. Waktu sampai kontrol popup siap juga naik dari 123 ke 279 ms walaupun popup tidak membaca store acuan. Pengukuran ini tidak memisahkan pengaruh kondisi mesin dari perubahan kode. Angka tersebut merupakan hasil lokal, bukan jaminan waktu muat situs. Benchmark dilakukan sebelum pengetatan akhir untuk perbedaan edisi, penggantian gambar dan penanganan pesan progres oleh dialog popup. Ketiga kondisi tersebut tidak muncul dalam replay.

### Verifikasi build

- Build, unit test, bahasa chapter, drawer, navigasi halaman dan paritas OCR lulus. Semua skenario suite Yomichi lulus dalam dua rangkaian. Pengujian awal menemukan pembaruan progres otomatis menutup dialog Cari lanjutan. Setelah perbaikan, popup dan rangkaian dari `yomichi-resume-popup.mjs` sampai `yomichi-continue-db.mjs` diuji ulang dan lulus.
- `node tests/live-google-reader.mjs` belum lulus penuh. Skenario LLM lulus. Uji Google kadang mencatat prefetch halaman 2 dan 4 tanpa halaman 3. Saat skenario dijalankan terpisah dengan sumber dari commit `595dbb2` dan dari worktree Y7, keduanya memperlihatkan kegagalan ini pada `extended` dan `lateCache`. Skenario lain juga bervariasi antarpercobaan. Penjadwalan live reader dan assertion prefetch tetap dipertahankan.
