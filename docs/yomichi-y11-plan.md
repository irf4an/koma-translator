# Yomichi Y11 — Pantau rilis tanpa membuka situs

**Status implementasi.** [Hasil validasi Y11](yomichi-y11-validation.md) mencatat Kiryuu sebagai adaptor baru yang lolos. Weeb Central tetap diperiksa saat kunjungan karena HTTP 403. Daftar berikut menyimpan kriteria awal.

**Usulan.** Perluas pemeriksaan terjadwal ke situs yang memuat bukti chapter dalam HTML publik. Mulai dengan Kiryuu, lalu Weeb Central. Pertahankan pemeriksaan saat kunjungan untuk MangaFire. Dasar keputusan ada di [audit Y10](yomichi-y10-compatibility.md) dan [hasil validasi](yomichi-y10-validation.md).

## Alur penerimaan

Pengguna menyelesaikan Dandadan 254 di MangaFire lalu membuka daftar seri di Kiryuu. Jika sumber tertaut dan padanan Y3 sah untuk edisi pilihan, kartu Y8 menawarkan **Pantau di situs ini**. Jika bahasa berbeda atau identitas belum pasti, tampilkan sumber dan minta pilihan. Pengguna bisa memantau Kiryuu secara terpisah setelah kunjungan baca yang sah. Jangan menyamakan dua edisi hanya karena nomor chapter sama.

Setelah persetujuan, pemeriksaan pertama menemukan 255 dan 256. Simpan 256 sebagai titik awal tanpa alarm. Pengguna menutup tab situs. Pada pemeriksaan berikutnya, 257 muncul dengan bukti urutan yang cukup. Rak menampilkan **Lanjut 255** dan **Rilis baru 257**. Badge bertambah satu. Jika notifikasi desktop diizinkan, kirim sekali. Saat sumber lain menyusul dalam edisi yang sama, jumlah tetap satu. Jika 254 belum selesai, prioritaskan posisi Y4.

Pemeriksaan mengikuti alarm extension saat browser bisa menjalankannya. Tidak menjanjikan pemberitahuan seketika atau saat browser tertutup. Semua pilihan tetap lokal. Terjemahan, API key, OCR dan akun tidak diperlukan.

## Y11.1 — Verifikasi jalur pemeriksaan tanpa tab

- [ ] Buat pengujian publik yang dijalankan secara eksplisit dari worker extension di profil terisolasi. Gunakan alamat seri yang benar-benar dikunjungi, Dandadan dan satu seri pembanding per kandidat, serta WEBTOON sebagai kontrol. Terjemahan mati. Tutup tab situs sebelum pemeriksaan worker.
- [ ] Bandingkan hasil GET tanpa kredensial dengan daftar di tab aktif pada sesi yang sama. Ukur status, ukuran, waktu, tujuan akhir, ID seri, urutan, cakupan bahasa/edisi, tautan terkunci, pecahan, duplikat dan kelengkapan. Ulangi setelah restart. Simpan hanya pola tautan dan hasil ringkas dalam laporan.
- [ ] Pisahkan kemampuan mengambil halaman, membuktikan tetangga dan membuktikan rilis. Jika respons memerlukan login, verifikasi interaktif, JavaScript atau melampaui batas Y9, pertahankan mode kunjungan. Jangan mencoba endpoint privat atau membuka tab tersembunyi.

**Lulus bila** setiap sampel memiliki hasil dan alasan keputusan. HTML dari browser biasa belum cukup untuk mengaktifkan pemeriksaan terjadwal. Jika kedua kandidat gagal, lanjutkan kontrol mode kunjungan dan pengujian tanpa mengaktifkan GET baru.

## Y11.2 — Persetujuan dan alamat seri terverifikasi

- [ ] Di kartu kedatangan dan detail Lanjut baca, tawarkan **Pantau di situs ini** atau **Aktifkan cek berkala** sesuai status. Tampilkan domain, bahasa/edisi, perkiraan interval Y9 dan beda izin notifikasi desktop. Sediakan teks Indonesia dan Inggris. Jangan tambah sidebar.
- [ ] Di src/background/yomichi-arrival.js validasi tab utama aktif nonprivat, pengirim, URL, akses situs, revisi dan chapter acuan. Cocokkan tautan acuan pada daftar dengan kunjungan atau padanan Y3 yang sah. Situs yang ditambahkan manual tetap perlu persetujuan eksplisit.
- [ ] Simpan alamat seri yang lolos aturan adaptor, identitas sumber, varian dan versi adaptor sebagai metadata opsional pada watch Y10. Hanya HTTPS pada host dan pola jalur yang didukung, tanpa kredensial, parameter pelacakan atau pengalihan lintas asal. Jangan membentuk URL dari judul. Pisahkan titik awal jalur terjadwal dari bukti tab bila cakupannya berbeda.
- [ ] Gunakan penyimpanan v8 selama indeks yang ada cukup. Pantauan lama tidak mendapat izin baru. Tombol jeda, berhenti, penghapusan riwayat, pemisahan grup, perubahan padanan dan pencabutan izin membatalkan hasil yang belum selesai.

**Lulus bila** nol GET sebelum persetujuan, termasuk setelah restart. Mengaktifkan Yomichi atau menambahkan situs saja tidak mengaktifkan pemeriksaan terjadwal.

## Y11.3 — Kiryuu sebagai kandidat pertama

- [ ] Implementasikan adaptor jika Y11.1 lulus. Gunakan parser HTML pasif dan batas respons Y9. Batasi ke kontainer daftar seri yang tepat. Bedakan panel Chapters yang belum aktif dari entri individual tersembunyi atau terkunci.
- [ ] Cocokkan data-chapter-number, label dan URL. Uji chapter-254.845692 dan chapter-1.1.147610. Abaikan pintasan di luar daftar. Tolak dua tujuan berbeda untuk posisi yang sama, urutan rusak, seri lain dan varian tidak pasti.
- [ ] Gunakan kembali watchEvidence, evaluateWatch dan finishWatch. Hanya tetapkan ujung ketika cakupan dan urutan terbukti. Saat HTML berubah, simpan titik terakhir yang valid, tampilkan alasan dan tawarkan pemeriksaan saat kunjungan.

**Lulus bila** hasil tanpa tab cocok dengan daftar aktif pada sampel yang didukung. Tes dua waktu membedakan lanjutan 255 dan rilis 257. Bukti parsial tidak menghasilkan alarm.

## Y11.4 — Weeb Central dan daftar terbaru yang terpotong

- [ ] Ikat ID seri dari halaman daftar ke URL chapter opak yang sudah diverifikasi. Kunci berbasis judul tidak boleh dipakai sebagai bukti tunggal untuk menautkan sumber. Jangan mengubah identitas historis secara massal.
- [ ] Pisahkan blok terbaru dari pintasan awal berdasarkan struktur halaman. Urutan 257–252 lalu 3–1 tidak membuktikan 3 → 252. Tanpa bukti posisi paling atas, batasi hasil ke tetangga terverifikasi.
- [ ] Jika blok terbaru terbukti, uji perubahan dengan ID dan posisi ujung lama yang masih muncul di blok baru, urutan tersambung dan edisi konsisten. Saat ujung lama hilang, jangan mengirim notifikasi tebakan. Tawarkan buka daftar lengkap untuk pemulihan. Jangan mengambil halaman tambahan otomatis.
- [ ] Untuk MangaFire, pertahankan mode saat dikunjungi sampai ada bukti HTML yang memadai. Jelaskan kebutuhan filter bahasa dan edisi bila ada nomor ganda.

**Lulus bila** daftar terpotong, ID berubah, chapter disematkan, season baru, pecahan dan edisi ganda tidak menghasilkan rilis palsu. Publikasikan kemampuan per sumber sesuai hasil.

## Y11.5 — Integrasi antrean, status dan pemulihan

- [ ] Hubungkan kemampuan adaptor ke src/shared/yomichi-watch.js dan src/background/yomichi-monitor.js. Pertahankan indeks due, maksimal tiga pekerjaan per putaran, jeda per domain, prioritas manual, timeout dan penundaan ulang Y9. Target satu GET daftar per pemeriksaan adaptor baru.
- [ ] Tampilkan mode aktual, waktu sukses terakhir, perkiraan cek berikutnya dan alasan gagal di detail yang dimuat saat dibuka. Bedakan offline, 429, akses dicabut, halaman berubah dan padanan hilang. Satu sumber gagal tidak menghentikan sumber sehat.
- [ ] Uji balapan tab aktif dan alarm, dua sumber dalam dua urutan, restart, jeda saat permintaan berjalan, hapus, pisah dan Undo. Gunakan satu keputusan transaksional Y10. Pertahankan validasi saat klik dan pisahkan Tandai dilihat dari progres baca.

**Lulus bila** satu rilis ekuivalen menghasilkan satu badge seri dan paling banyak satu notifikasi. Tidak ada GET baru setelah jeda, pencabutan izin atau berhenti. Pekerjaan yang selesai terlambat tidak menghidupkan kembali pantauan.

## Y11.6 — Validasi rilis dan performa

- [ ] Ulangi tes publik dengan tab situs tertutup. Laporkan mana yang benar-benar diukur di situs asli dan mana yang memakai fixture waktu rilis. Uji pemulihan browser tanpa lonjakan permintaan. Simpan matriks di docs/yomichi-y11-validation.md.
- [ ] Jalankan build, unit, suite Yomichi, chapter-language, reader drawer dan tes adaptor. Jalankan bench:yomichi:watch dan bench:yomichi:groups terpisah. Gunakan 1.000 seri, 10.000 chapter dan 100 pantauan dengan satu hingga tiga sumber.
- [ ] Bandingkan popup dan rak secara bergantian dengan build Y10 **setelah** optimasi. Jalankan `tests/yomichi-scale.mjs` dengan `YOMICHI_BASELINE` tanpa mengaktifkan `YOMICHI_LEGACY_SHELF`. Kedua build harus mempertahankan satu transaksi pada rak awal tanpa filter, detail malas dimuat, nol pemindaian massal chapter untuk monitoring dan nol pekerjaan per scroll.
- [ ] Laporkan median, rentang, heap, jumlah transaksi, GET dan notifikasi. Selidiki perlambatan berulang sebelum menambah situs. Bila adaptor gagal, matikan kemampuan terjadwal hanya untuk adaptor itu dan pertahankan pantauan serta pilihan saat kunjungan.

**Keputusan rilis** dibuat per situs. Satu adaptor yang terbukti bekerja sudah cukup untuk merilis tahap awal. Tidak ada perluasan izin menyeluruh, sinkronisasi cloud, unduhan panel atau pemanggilan AI dalam Y11.
