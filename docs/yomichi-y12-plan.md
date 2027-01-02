# Yomichi Y12 — Daftar, Rak dan Fokus

**Status** · Y12.1–Y12.8 sudah diimplementasikan. Lihat [hasil validasi](yomichi-y12-validation.md). [Prototipe pembanding](yomichi-y12-concepts.html) memperlihatkan tiga konsep dengan data simulasi. Sampul dan gambar promosi di demo tidak masuk paket extension.

## Keputusan desain

Satu halaman di `src/reader/reader.html#history` dengan dua cara melihat koleksi dan satu panel detail bersama. Pertahankan identitas Koma, maskot Sumi, empat tema, bahasa Indonesia dan Inggris, serta akses ke Offline Library.

- **Daftar** menjadi tampilan awal Lanjut baca untuk pengguna yang belum memilih tata letak. Tampilkan judul, situs, posisi, waktu terakhir dan satu aksi utama yang sejajar.
- **Rak** menampilkan seri yang sama lewat sampul. Simpan pilihan Daftar atau Rak secara lokal, terpisah dari `yomichi.historyView` yang sudah menyimpan pilihan Lanjut baca atau Riwayat. Hormati pilihan lama.
- **Fokus** terbuka dari judul, sampul, tombol detail atau Pilih posisi. Di desktop, tampilkan daftar seri ringkas dan detail berdampingan. Pada layar sempit gunakan satu panel dengan tombol kembali. Kembali mengembalikan tata letak, pencarian, filter, jumlah seri yang sudah dimuat, posisi gulir dan fokus keyboard.
- **Lanjut baca**, **Dipantau** dan **Chapter baru** berbagi Daftar dan Rak. **Riwayat** mempertahankan daftar kronologis beserta pencarian, pengelolaan sumber, padanan, hapus dan urungkan. Sembunyikan sakelar tata letak di Riwayat. Pertahankan jalur popup ke seri terkait dan notifikasi ke `#history-updates`.

## Skenario penerimaan utama

1. Dandadan punya dua posisi yang belum dapat dipastikan setara, Weeb Central 254 dan MangaFire 253. **Pilih posisi** membuka Fokus langsung pada dua pilihan, lengkap dengan situs, bahasa dan edisi jika tersedia. Memilih 254 menetapkan acuan utama. Riwayat 253 tetap ada. Menutup sebelum memilih tidak mengubah apa pun. Dua sumber yang sudah terbukti setara tetap mengikuti hasil Y3–Y8.
2. Pengguna berhenti di halaman 10 dari 26. Daftar, Rak dan Fokus menampilkan **Lanjut dari halaman 10**, termasuk ketika ada rilis baru. Jika hanya ada catatan kunjungan, tampilkan **Buka chapter** tanpa mengarang persentase.
3. Setelah chapter 254 selesai, chapter 255 terverifikasi sebagai lanjutan dan 257 sebagai rilis terbaru. Tampilkan **Lanjut 255** dan **Rilis baru 257** secara terpisah. Dua situs yang melaporkan rilis yang sama hanya menambah satu seri pada hitungan. Jika hasil kedaluwarsa, periksa lagi sebelum navigasi.
4. Pengguna mencari seri di Rak, membuka Fokus, lalu menerima pembaruan progres. Pilihan seri dan kontrol aktif bertahan. Saat kembali ke Rak, pengguna masih berada di hasil pencarian yang sama. Jika seri hilang dari filter, pindahkan fokus ke seri terdekat atau pesan kosong.

## Tahapan

### Y12.1 — Kerangka halaman dan navigasi

- [x] Catat kondisi awal performa dan tangkapan layar sebelum perubahan. Audit mencatat tiga prioritas utama, yaitu fokus keyboard saat data berubah, penanda aktif yang hanya mengandalkan warna, dan pemilih posisi yang tertutup pengaturan.
- [x] Di `src/reader/history.js`, `reader.css` dan `src/shared/i18n.js`, rapikan header, pencarian dan navigasi. Pindahkan pengaturan notifikasi ke tombol lonceng berlabel. Pertahankan persetujuan dan pilihan privasi yang sudah ada.
- [x] Pisahkan bagian aktif, kueri, seri terpilih dan titik kembali. Gunakan ID karya atau kunci sumber stabil. Biarkan kueri dan detail bersifat sementara.
- [x] Pakai garis aktif dan status semantik, susunan 2×2 bila sempit, serta indikator fokus yang terlihat. Tunda kontrol yang belum memiliki fungsi sampai tahap terkait.

**Lulus bila** pengguna lama kembali ke bagian pilihannya, pengguna baru dengan seri tersimpan bisa langsung melanjutkan bacaan, dan tautan dari popup maupun notifikasi tetap tepat sasaran.

### Y12.2 — Daftar dan keputusan baca bersama

- [x] Pisahkan pengambilan data dan penentuan aksi di `src/reader/history-continue.js` dari pembuatan elemen. Pakai `readShelf`, `chooseContinuation`, pengecekan izin dan validasi ulang yang ada untuk semua tampilan.
- [x] Buat baris responsif. Urutkan informasi dari judul, situs dan edisi, lalu chapter, progres, waktu dan aksi. Pada layar sempit pindahkan waktu ke metadata. Pertahankan urutan yang konsisten untuk judul panjang.
- [x] Pertahankan perbedaan **Buka**, **Lanjut**, **Pilih posisi**, **Cari chapter berikutnya**, **Periksa lagi** dan lanjutan terverifikasi. Tampilkan nama sumber cadangan jika ditawarkan. Bedakan kunjungan alternatif yang bernomor sama bila tersedia bukti pembeda.

**Lulus bila** semua keputusan Y4–Y11 tetap menghasilkan target yang sama. Pengguna bisa melanjutkan langsung dari Daftar tanpa membuka detail.

### Y12.3 — Fokus dan pemilih posisi

- [x] Buat panel detail bersama, misalnya `src/reader/history-focus.js`. Tampilkan satu seri aktif. Dalam alur Pilih posisi, dahulukan pilihan chapter dan pindahkan fokus ke pilihan yang relevan. Pisahkan tindakan menetapkan posisi utama dari membuka chapter.
- [x] Sambungkan `selectPrimary`, `openAt` dan `findNext` dengan validasi revisi. Pertahankan riwayat, padanan, posisi dan izin. Memilih posisi tidak memberi persetujuan gabung sumber atau pantauan.
- [x] Kembalikan fokus berdasarkan ID seri, sumber dan jenis kontrol, termasuk `select`, setelah pembaruan data. Escape menutup lapisan teratas lebih dulu. Jika pilihan hilang atau data berubah, tawarkan hasil terbaru tanpa membuka tujuan lama.

**Lulus bila** skenario 1 dan 4 berjalan menggunakan keyboard maupun mouse. Tidak ada pembaruan yang membuang fokus ke badan halaman.

### Y12.4 — Dipantau, Chapter baru dan notifikasi

- [x] Gunakan kunci pantauan dan indeks `unseen` dari `src/shared/yomichi-db.js`. Hitung seri unik menggunakan pengelompokan yang sama dengan filter, termasuk seri di luar 50 baris awal. Bedakan jumlah global dari jumlah hasil pencarian.
- [x] Perbarui hitungan setelah tandai dilihat, baca, tambah atau hentikan pantauan, gabung atau pisah sumber dan pembaruan worker. Jangan menandai dilihat hanya karena pengguna mengganti tampilan.
- [x] Sediakan kondisi khusus untuk belum ada pantauan, belum ada rilis, hasil pencarian kosong, izin dicabut dan pemeriksaan gagal. Hapus pencarian hanya membersihkan kueri. Tombol kembali ke koleksi diberi label terpisah.

**Lulus bila** skenario 3 konsisten dengan badge extension dan tidak ada alarm, pemeriksaan situs atau notifikasi tambahan akibat membuka halaman.

### Y12.5 — Detail sumber dan pengaturan seri

- [x] Di Fokus, susun posisi utama, alternatif dan sumber cadangan, lalu kontrol pantauan per situs dan akses menuju Riwayat lengkap. Tempatkan pengaturan lanjutan di bagian yang dibuka sesuai kebutuhan.
- [x] Pakai kembali `history-watch.js`, alur padanan chapter dan pengelolaan sumber. Tampilkan kemampuan situs, status aktual, waktu pemeriksaan terakhir dan langkah pemulihan jika tersedia. Bedakan pemeriksaan otomatis, saat berkunjung dan hanya chapter berikutnya.
- [x] Beri tiap tindakan nama aksesibel yang mencakup aksi, chapter dan sumber. Pertahankan batasan akses, bahasa, edisi, serta persetujuan pengguna.

**Lulus bila** pengguna dapat memahami sumber mana yang menyediakan lanjutan dan mengubah pantauan tanpa kehilangan posisi. Memilih sumber cadangan tidak otomatis memindahkan progres.

### Y12.6 — Rak dan sampul lokal

- [x] Tambahkan sakelar Daftar/Rak, preferensi tata letak lokal terpisah dari pilihan bagian, susunan sampul responsif, label rilis dan progres yang konsisten. Buka Fokus dari sampul. Gunakan judul dan monogram bertema saat sampul tidak tersedia.
- [x] Mulai dari sampul lokal dengan kecocokan sumber yang dapat dibuktikan. Evaluasi metadata dari halaman seri yang sudah dikunjungi dengan Yomichi aktif. Jangan menebak sampul dari kesamaan judul, menyimpan panel bacaan, atau memanggil pencarian eksternal Offline Library otomatis.
- [x] Muat gambar mendekati area terlihat, tetapkan rasio 2:3, batasi cache dan lepaskan URL objek yang selesai dipakai. Bila menyimpan thumbnail baru, uji migrasi, kuota, penghapusan, pemisahan sumber dan pemulihan. Hapus hanya salinan milik Yomichi.
- [x] Uji seri lama tanpa sampul dan sampel situs asli sebelum mengaktifkan pengambilan metadata. Jika bukti tidak cukup, pertahankan monogram. Gambar lebar di Fokus bersifat opsional.

**Lulus bila** Rak berfungsi saat offline, tidak memuat seluruh koleksi sekaligus, dan berpindah tampilan tidak menyebabkan permintaan jaringan ke situs manga atau penyedia katalog.

#### Pencarian sampul untuk riwayat lama

- [x] Buka **Rak → Cari sampul** untuk meninjau hingga delapan seri tanpa sampul dari hasil yang tampil. Untuk satu seri, buka pengaturan seri di Fokus. Ubah kata pencarian atau kosongkan kolom untuk melewati seri.
- [x] Hanya tombol **Cari di AniList** yang mengirim judul ke katalog. Pratinjau berasal dari CDN AniList. Judul identik memakai satu pencarian dan tetap memiliki pilihan penyimpanan terpisah. Tinjau hasil lalu simpan sampul yang dicentang.
- [x] Simpan WebP lokal pada sumber bacaan yang dipilih jika posisinya masih berlaku dan slot sampul masih kosong. Pencarian tidak mengubah judul, progres atau penggabungan seri. Jika hasil kosong, gunakan judul alternatif atau berkas lokal.

### Y12.7 — Interaksi dan aksesibilitas

- [x] Uji urutan Tab, Enter, Space dan Escape, fokus setelah menyimpan atau menghapus, penanda aktif selain warna dan pembacaan status baru. Hindari pengumuman berulang saat mencari.
- [x] Batasi hover pada pointer presisi. Pertahankan efek tekan khas Koma. Gunakan umpan balik singkat sekitar 120–160 ms untuk pointer. Perpindahan lewat keyboard langsung dan hormati pengurangan gerak.
- [x] Verifikasi tema Matcha, Koma Pop, Taro dan Tangerine, teks Indonesia dan Inggris, judul panjang, pembesaran 200% serta target sentuh. Targetkan kontras teks biasa minimal 4,5 banding 1 dan penanda kontrol 3 banding 1.

**Lulus bila** semua tindakan penting dapat dijangkau tanpa mouse dan tiga temuan prioritas utama dari audit awal tidak muncul kembali.

### Y12.8 — Performa, regresi dan validasi akhir

- [x] Bandingkan dengan pengukuran Y12.1 pada profil yang setara. Pertahankan batas awal 50 seri, pemuatan detail saat diminta dan pembacaan ringkasan. Hindari pemindaian seluruh chapter atau pengambilan semua sampul untuk menghitung badge.
- [x] Gunakan kembali baris dan kontrol yang tidak berubah. Abaikan hasil pencarian yang sudah usang. Ukur waktu tampil, jumlah transaksi, jumlah elemen yang diganti, pemuatan gambar dan stabilitas gulir pada 10 serta 1.000 sumber. Uji ketik cepat, berganti filter dan kembali dari Fokus.
- [x] Uji lebar 320, 390, 768, 1024 dan 1440 CSS px. Uji riwayat kosong, satu seri, multisitus, judul panjang, akses dicabut, data lama, penghapusan dan urungkan. Ulangi audit teknis dan pemeriksaan interaksi.
- [x] Jalankan `bun run build`, `npm run test:unit`, `npm run test:yomichi`, `node tests/chapter-language.mjs`, `npm run bench:yomichi:scale`, `npm run bench:yomichi:shelf` dan `npm run bench:yomichi:groups`. Tambahkan uji UI khusus Y12 di profil Chrome terisolasi dan dokumentasikan hasil di `docs/yomichi-y12-validation.md`.

**Lulus bila** tidak ada kegagalan pada alur utama, tidak ada luapan horizontal pada ukuran uji, serta batas pembacaan dan pemuatan awal tetap terjaga. Catat hasil yang belum bisa diverifikasi terpisah dari pengujian yang lulus.

### Y12.9 — Sampul otomatis

- [x] Y12.9.1 Periksa poster yang sudah dimuat, judul, Open Graph dan JSON-LD. Tolak logo, panel dan kecocokan ambigu.
- [x] Y12.9.2 Kenali pola MangaFire, WeebCentral, Comix dan Kiryuu. Periksa kembali daftar WeebCentral setelah pengguna membuka semua chapter.
- [x] Y12.9.3 Terapkan pemeriksaan umum pada situs manual berizin yang mengaktifkan Yomichi.
- [x] Y12.9.4 Gunakan sampul dari anggota seri yang telah digabung tanpa menyalin gambar saat sumber aktif tidak memiliki sampul.
- [x] Y12.9.5 Isi slot kosong pada kunjungan ulang ke halaman seri. Tahan kandidat sementara hingga pembacaan pertama dikonfirmasi.
- [x] Y12.9.6 Uji ekstraksi di enam situs publik, penyimpanan, kunjungan ulang dan pemisahan. [Hasil dan batasan](yomichi-y12-validation.md).

## Urutan pengiriman

1. **Y12.1–Y12.3** menyelesaikan alur harian dari Daftar ke Fokus dan kembali. Ini titik pertama untuk membandingkan langsung dengan halaman lama.
2. **Y12.4–Y12.6** menyambungkan pantauan, detail sumber dan Rak ke keputusan baca yang sama.
3. **Y12.7–Y12.8** menutup audit aksesibilitas, interaksi, performa dan regresi. Pemeriksaan keyboard, responsif dan kebenaran data tetap dilakukan di tiap tahap.

4. **Y12.9** menambahkan akses HTTPS untuk tiga domain gambar tempat poster ditampilkan, yaitu `s.mfcdn.nl`, `temp.compsci88.com` dan `oni.ntr-files.online`.

Y12 tidak menambahkan mesin baca internal, penyedia terjemahan, API key atau jadwal pantauan baru. Pengguna tetap membaca di website manga yang dipilih.
