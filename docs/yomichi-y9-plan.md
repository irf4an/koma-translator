# Yomichi Y9 — Pantau chapter baru

**Status rencana · 29 Desember 2026.** Melanjutkan [rak Lanjut baca Y7](yomichi-y7-plan.md). Rilis awal untuk extension, penyimpanan lokal, terjemahan boleh mati. Semua angka interval dan batas kerja di bawah adalah usulan awal untuk diuji.

## Alur pengguna

1. Di **Riwayat baca → Lanjut baca**, buka detail kartu lalu pilih **Pantau chapter baru**. Pilih satu sumber dan edisi jika seri terhubung. Tampilkan domain, kemampuan situs, frekuensi, serta informasi bahwa situs akan menerima permintaan meski tab ditutup.
2. Klik **Mulai pantau** untuk memeriksa kondisi awal. Tampilkan hasil yang sudah tersedia tanpa mengirim notifikasi rilis lama. Jika pemeriksaan gagal, tampilkan alasan dan **Coba lagi**. Jangan menetapkan kondisi awal dari kegagalan.
3. Saat lanjutan baru terverifikasi, tampilkan **Ada lanjutan** pada kartu dan jumlah seri di popup. Klik jumlah untuk membuka rak dengan filter **Ada lanjutan**. Notifikasi sistem bersifat opsional.
4. Klik **Lanjut** untuk memeriksa ulang tujuan melalui Y7. Jika sedang di tengah chapter, tombol utama tetap melanjutkan posisi itu. Klik **Tandai dilihat** hanya menghapus penanda. Hanya kunjungan Y1 yang sah dapat memajukan bacaan.
5. **Jeda**, **Cek sekarang** dan **Berhenti pantau** tersedia di detail. Berhenti menghapus data pemantauan dan mempertahankan riwayat.

Contoh pengguna sudah membaca Solo Leveling Ch. 67. Jika sumber membuktikan 67 berada di ujung daftar, simpan kondisi awal itu. Ketika daftar berubah menjadi 67 → 67.5 → 68, tawarkan 67.5. Pemeriksaan ulang dengan hasil sama tidak mengulang notifikasi. Jika sumber hanya mampu membuktikan tetangga chapter, jangan mengklaim 68 adalah rilis terbaru.

## Y9.1 — Aturan perubahan dan dukungan situs

- [x] Buat fungsi keputusan murni di `src/shared/yomichi-watch.js` dan tes tabel di `tests/yomichi-watch.test.mjs`. Masukan mencakup sumber, bahasa, edisi, acuan Y7, hasil pemeriksaan terakhir yang sah, bukti baru dan waktu. Keluaran memisahkan status ketersediaan, perubahan, alasan dan kelayakan notifikasi.
- [x] Bedakan **rilis baru** dari **lanjutan tersedia**. Rilis baru perlu bukti ujung daftar sebelumnya dan urutan baru yang terhubung. Jika hanya ada tautan Next, tampilkan lanjutan terverifikasi. Perubahan URL, label, akses atau acuan saja tidak membuktikan rilis. Hasil pertama, pemulihan akses dan pergantian edisi membentuk kondisi awal tanpa alarm.
- [x] Batasi pemantauan otomatis pada adaptor yang lulus uji HTML publik. Mulai dengan WEBTOON untuk daftar dan ManhuaPlus untuk lanjutan langsung. Uji keduanya secara terpisah. Pada sumber yang hanya dapat membaca Next, jelaskan bahwa pembaruan lebih jauh belum bisa diketahui sampai acuan maju. Hentikan pemeriksaan berulang saat Next sudah diketahui hingga acuan berubah atau pengguna meminta cek.
- [x] MangaFire memerlukan daftar yang dirender. Situs lain di Sites Bar serta situs kustom memakai **Cek saat tab terbuka** lewat tindakan pengguna Y6 selama belum punya adaptor yang lolos. Jangan menjadwalkan sumber ini, membuka tab tersembunyi atau menganggap HTML kosong berarti belum ada rilis.
- [x] Satu sumber pantauan aktif per seri terhubung. Wajib ada padanan Y3 persis saat menggunakan acuan dari sumber berbeda. Jika padanan hilang, minta pilihan ulang. Jangan memindahkan posisi Y4 antar-URL.

**Lulus bila** tes mencakup hasil awal dengan backlog, 67 → 67.5 → 68, duplikat, urutan terbalik, nomor musiman, edisi berbeda, perubahan URL, terkunci, daftar parsial, kedaluwarsa dan dua sumber. Tidak ada notifikasi palsu saat baseline belum terbentuk.

### Hasil Y9.1 · 29 Desember 2026

Modul `src/shared/yomichi-watch.js` menyediakan `resolveWatch` untuk satu sumber pilihan, `watchCapability` untuk kemampuan adaptor, `watchEvidence` untuk memeriksa hasil Y5/Y6 dan `evaluateWatch` untuk membandingkannya. Pemanggil harus memasangkan hasil dengan permintaan asal. Y9.2 bertanggung jawab atas keunikan pantauan per seri dan pengecekan revisi ketika menyimpan. Nilai `automatic` hanya menandai kelayakan adaptor. Penjadwalan belum aktif.

- `node tests/yomichi-watch.test.mjs` menguji perubahan dua waktu secara offline dan masuk ke suite unit.
- `npm run test:yomichi:watch:public` memeriksa HTML publik tanpa cookie. Sampel Tower of God bahasa Inggris membuktikan episode 234 → 235 dan posisi terakhir 235. Sampel Tales of Demons and Gods membuktikan 361.1 → 361.5. Permintaan sempat timeout pada pengujian adaptor terpisah. Sampel hanya menggambarkan waktu uji.
- Hanya daftar WEBTOON lengkap dengan urutan terhubung dari ujung sebelumnya yang menghasilkan `new-release`. Bukti `verified_latest` dapat menetapkan ujung awal. Daftar paginasi dengan Next terverifikasi dapat menawarkan lanjutan tanpa alarm rilis. ManhuaPlus berhenti mengecek setelah Next diketahui sampai acuan berubah atau pengguna mengecek manual.
- Perubahan terverifikasi diuji dengan data dua waktu buatan. Pengujian publik tidak menunggu rilis sungguhan. Y9.1 belum mengubah UI, penyimpanan, izin atau lalu lintas jaringan extension.

### Urutan implementasi Y9.1

1. **Y9.1a — Acuan baca.** Gunakan `chooseContinuation` dari Y7. Validasi sumber pilihan, bahasa, edisi dan padanan Y3. Jika padanan lintas situs hilang, kembalikan `needs-selection`. Nomor sama saja tidak cukup.
2. **Y9.1b — Kemampuan sumber.** Buat `watchCapability` dengan mode `list`, `next` dan `manual`. Pisahkan kemampuan membaca halaman dari izin menjadwalkan cek. Default manual. Catat hasil uji HTML publik WEBTOON dan ManhuaPlus per adaptor sebelum mengizinkan mode otomatis.
3. **Y9.1c — Bukti.** Petakan hasil `verifyDiscovery` ke acuan, tetangga langsung, ujung daftar dan waktu cek. Audit apakah perlu meneruskan bukti urutan tambahan. Gunakan `listOrder` untuk arah daftar. Ketiadaan Next tidak membuktikan ujung daftar.
4. **Y9.1d — Perbandingan.** Usulan fungsi murni `evaluateWatch({ source, anchor, previous, evidence, now })` menghasilkan `availability`, `change`, `reason`, `notifyEligible`, `nextBaseline` dan `checkPolicy`. Bandingkan hanya dalam sumber, edisi, bahasa dan acuan yang sama. Tolak bukti masuk yang kedaluwarsa atau lebih lama. Pertahankan bukti sah saat gagal. Identitas perubahan memakai seri, sumber, edisi, bahasa dan identitas chapter terverifikasi tanpa waktu cek atau URL mentah.
5. **Y9.1e — Validasi.** Tambahkan tes tabel ke suite unit. Pastikan keputusan deterministik dan masukan tidak berubah. Jalankan build dan tes unit. Belum ada penulisan database, permintaan terjadwal atau notifikasi sistem.

| Sebelumnya | Bukti sekarang | Keputusan |
| --- | --- | --- |
| Belum ada | 254 → 255 → 256 | Tawarkan 255, catat ujung 256, tanpa alarm |
| Ujung 256, masih membaca 254 | Urutan terhubung sampai 257 | Rilis 257, tujuan baca tetap 255 |
| Ujung 67 | 67 → 67.5 → 68 | Satu perubahan, tawarkan 67.5 |
| Hasil sama | Tampilan dibalik atau URL berganti | Tanpa alarm |
| Hanya Next | Next sah menuju 255 | Lanjutan tersedia, hentikan cek berkala sampai acuan maju |
| Ujung 254 | Hanya 256 terlihat tanpa hubungan ke 254 | Bukti kurang, pertahankan acuan |
| Akses pulih atau edisi berganti | Daftar sah | Bentuk kondisi awal tanpa alarm |

## Y9.2 — Penyimpanan lokal dan kontrol pantauan

- [x] Naikkan IndexedDB `koma-yomichi` v6 ke v7. Tambahkan store `watches` berkunci sumber terpilih, indeks waktu cek berikutnya dan indeks status belum dilihat. Buat kosong tanpa membaca seluruh koleksi. Tidak ada judul yang diikuti otomatis.
- [x] Simpan revisi, referensi acuan, edisi, bukti pembanding minimum, waktu berhasil, jadwal, kategori kegagalan, identitas perubahan dan status dilihat. Jangan menyimpan HTML, gambar, dialog atau katalog. Pisahkan baseline dari cache Y7 yang berlaku 24 jam. Baseline lama hanya untuk perbandingan.
- [x] Hubungkan perubahan acuan, pilihan manual, grup, padanan dan penghapusan dengan transaksi Y2–Y7. Jika dua pantauan digabung, jeda konflik sampai pengguna memilih satu. Saat dipisah, pertahankan hanya sumber yang dipilih jika acuannya masih sah. Hapus pantauan saat sumber atau seluruh riwayat dihapus.
- [x] Validasi ulang revisi dan izin sebelum commit. Abaikan hasil terlambat setelah jeda, penghapusan atau pergantian acuan. Membaca ulang alternatif tidak mengubah pantauan. Pemantauan tidak menulis kunjungan, posisi, bukti akhir atau waktu aktivitas.
- [x] Tambahkan kontrol kartu dan **Cek sekarang** dahulu. Uji migrasi v6, restart, dua tab, penghapusan selama cek dan konflik tautan.

**Lulus bila** pengguna dapat mengelola pantauan secara manual dan semua data Y7 tetap utuh setelah upgrade.

### Hasil Y9.2 · 29 Desember 2026

Buka **Riwayat baca → Lanjut baca**, klik judul untuk membuka detail, lalu pilih sumber di **Pantau chapter baru**. Bahasa dan edisi mengikuti acuan tersimpan. Bila Y7 meminta pilihan, tentukan chapter utama. Untuk pindah sumber, pastikan padanan Y3 sudah tepat. Pilih **Mulai pantau** untuk mengecek sekali dan **Cek sekarang** untuk mengulang. **Lanjutkan pantauan** setelah jeda juga memeriksa sekali. **Berhenti pantau** menghapus pantauan, sedangkan riwayat dan posisi tetap ada.

- WEBTOON dan ManhuaPlus dapat diperiksa lewat HTML pada jalur yang didukung. MangaFire dan sumber manual memerlukan satu tab yang sesuai. Daftar yang tidak lengkap bisa memerlukan tindakan pengguna. Belum ada pemeriksaan berkala atau notifikasi desktop.
- IndexedDB v7 membuat store kosong `watches` dengan indeks `due` dan `unseen`. Kunci pantauan adalah sumber. Revisi acak mencegah hasil lama menimpa perubahan di tab lain. Perubahan acuan membatalkan bukti sebelumnya. Saat dua pantauan bergabung, keduanya dijeda sampai pengguna memilih satu atau berhenti.
- `npm run test:yomichi:watch` menjalankan tes keputusan dan Chrome dengan profil sementara serta halaman lokal. Cakupan meliputi migrasi v6, hasil HTML setelah reload, daftar MangaFire di tab, dua tab bersamaan, jeda, penggabungan, pemisahan, penghapusan dan penolakan hasil terlambat. Pengujian publik adaptor tetap terpisah lewat `npm run test:yomichi:watch:public`.

## Y9.3 — Pemeriksaan otomatis yang dibatasi

- [x] Pisahkan fungsi pemeriksaan HTML dari validasi port Riwayat di `src/background/yomichi-discovery.js`. Pertahankan pemeriksaan pengirim Y5. Jalur terjadwal hanya menerima ID pantauan dari antrean lokal, membaca ulang URL terverifikasi dan memeriksa akses, pengaturan situs serta edisi sebelum setiap permintaan dan sebelum menyimpan.
- [x] Tambahkan izin `alarms` di manifest dan satu alarm untuk pekerjaan terdekat. Pulihkan jadwal saat startup dan setelah pembaruan. Tidak ada alarm aktif saat antrean kosong. Setelah browser tertutup atau tidur, proses antrean bertahap saat aktif kembali. Tidak menjanjikan cek tepat waktu ketika browser ditutup.
- [x] Usulan awal setiap 12 jam per seri dengan variasi waktu kecil. Maksimal tiga seri per putaran, satu permintaan aktif, jeda minimal satu menit antarseri pada domain sama. Gunakan batas jumlah GET, ukuran, timeout, redirect dan cooldown milik Y5/Y6. Gabungkan cek manual dan otomatis yang identik. Utamakan permintaan pengguna.
- [x] Jangan memuat gambar, menjalankan OCR, AI atau unduhan. Jangan mengirim cookie login. Tunda saat offline, hormati 429 dan Retry-After, beri jeda bertambah untuk kegagalan sementara. Jeda dan tampilkan alasan jika login, CAPTCHA, izin dicabut atau struktur halaman tidak dikenali.
- [x] Simpan hasil valid untuk Y7 lewat pemeriksaan revisi yang sama. Ketika hasil gagal atau kedaluwarsa, tampilkan waktu sukses terakhir dan minta cek ulang. Jangan menyimpulkan pengguna sudah membaca chapter.

**Lulus bila** tidak ada permintaan tambahan tanpa pantauan aktif, tidak ada lonjakan setelah restart, serta jeda dan pencabutan akses menghentikan pekerjaan tertunda.

### Hasil Y9.3 · 29 Desember 2026

Di detail **Lanjut baca**, mulai pantau lalu pilih **Aktifkan cek otomatis** pada sumber yang memenuhi syarat. Pantauan lama dan baru tetap manual sampai pengguna memilih opsi ini. **Matikan cek otomatis** mempertahankan pantauan manual. **Jeda** menangguhkan cek sampai dilanjutkan. WEBTOON mendukung daftar dan ManhuaPlus hanya tetangga berikutnya. Setelah Next terverifikasi, ManhuaPlus menunggu acuan baca berubah. Situs yang memerlukan tab tetap manual.

Satu alarm `yomichi.watch` mengikuti indeks `due`. Interval normal 12 jam dengan variasi hingga 15 menit. Worker memproses maksimal tiga entri secara berurutan dan memberi jarak minimal satu menit untuk pemeriksaan terjadwal per domain. Waktu aktual dapat mundur saat browser tidur atau ditutup. Kegagalan sementara menunda cek mulai 10 menit dan bertambah hingga 640 menit, atau lebih lama jika Retry-After memintanya. Akses dibatasi dan daftar yang tidak bisa diverifikasi menjeda pantauan. Tidak ada notifikasi sistem pada tahap ini.

Tes `npm run test:yomichi:watch` memakai Chrome terisolasi, alarm dipercepat dan HTML lokal. Tes mencakup pilihan manual, alarm aktif dan kosong, jeda domain, offline, HTTP 429, jeda dan penonaktifan Yomichi. Tes HTML unit memeriksa penggunaan bersama permintaan identik. Uji beban banyak seri dan beberapa hari tetap bagian Y9.5.

## Y9.4 — Penanda rak, popup dan notifikasi

- [x] Tambahkan filter **Dipantau** dan **Ada lanjutan**, hitungan seri unik di popup, waktu cek serta alasan jika perlu tindakan. Pertahankan pencarian, pemuatan per 50 kartu, keyboard, tema, tampilan sempit dan bahasa Indonesia/Inggris. Gunakan indeks untuk penghitung popup.
- [x] Sediakan pilihan terpisah **Notifikasi desktop** yang mati secara default. Minta izin opsional `notifications` hanya dari klik pengguna. Jika ditolak, penanda lokal tetap berfungsi. Sediakan opsi menyembunyikan judul di notifikasi.
- [x] Kirim satu pemberitahuan per perubahan yang terbukti, gabungkan beberapa seri dalam satu putaran. Identitas perubahan harus bertahan setelah restart. Klik notifikasi menuju rak terfilter, tanpa langsung membuka situs. Pertahankan `reader.html#history` dan jangan mengganggu dialog Cari lanjutan.
- [x] Hilangkan penanda untuk perubahan yang sudah dilihat atau tujuan yang sudah benar-benar dikunjungi. Jika tujuan berubah, terkunci atau akses hilang ketika diklik, tampilkan dialog Y7 dengan pilihan yang masih berlaku.

**Lulus bila** pemeriksaan identik, restart, dua tab dan cek manual bersamaan tidak menggandakan pemberitahuan. Seluruh alur tetap berfungsi tanpa izin notifikasi.

### Hasil Y9.4 · 29 Desember 2026

Buka **Riwayat baca → Notifikasi Yomichi** untuk mengaktifkan notifikasi desktop. Izin Chrome hanya diminta saat pengguna mengaktifkannya. Judul disembunyikan secara default. Jika izin ditolak, jumlah di ikon extension, tombol di popup dan filter **Ada lanjutan** tetap berfungsi. Filter **Dipantau** juga mencakup pantauan yang dijeda.

Penghitung mengambil entri indeks `unseen` untuk perubahan yang memenuhi syarat Y9.1. Satu seri hanya memiliki satu sumber pantauan aktif. Hasil pertama dan tautan Next tanpa bukti rilis tidak memicu pemberitahuan. Klik notifikasi atau tombol jumlah untuk membuka rak terfilter. URL kembali ke `reader.html#history` sebelum pemeriksaan lanjutan. **Tandai dilihat** hanya menghapus penanda untuk perubahan yang dipilih. Kunjungan sah ke tujuan baca juga menghapusnya.

Worker menggabungkan perubahan dalam satu putaran. Transaksi mengonsumsi status pengiriman sebelum memanggil API desktop agar pengulangan atau restart tidak mengirim dua kali. Jika sistem gagal menampilkan notifikasi, penanda lokal tetap tersedia tanpa pengiriman ulang.

Tes `npm run test:yomichi:watch` menggunakan Chrome dan halaman lokal dengan dua kondisi daftar. API notifikasi sistem disimulasikan untuk menguji penggabungan, penolakan izin, privasi, klik, serta pemuatan ulang modul. Tampilan notifikasi Windows tidak diuji langsung.

## Y9.5 — Validasi dan kriteria rilis

[Hasil uji 30 Desember 2026](yomichi-y9-validation.md). Pemeriksaan telah dijalankan. Pertahankan cakupan terbatas. Performa tampilan dan kestabilan prefetch BYOK masih perlu ditindaklanjuti.

- [x] Jalankan build, unit, suite Yomichi, bahasa chapter, kedua engine live reader, paritas OCR dan drawer mengikuti AGENTS.md. Catat kegagalan prefetch Google yang juga terlihat pada baseline Y7 secara terpisah.
- [x] Gunakan jam simulasi dan profil Chrome sementara untuk menguji 0, 1, 20 dan 100 pantauan di koleksi 1.000 sumber / 10.000 chapter. Simulasikan beberapa hari, antrean tertunda, restart worker, izin ditolak, 429, offline, perubahan sumber dan penghapusan saat berjalan.
- [x] Bandingkan `npm run bench:yomichi` dengan Y7 di mesin sama. Catat jumlah GET, byte HTML, waktu worker, transaksi, heap dan waktu tampil popup serta rak. Ukur kerja terjadwal terpisah dari replay scroll. Target nol GET terjadwal tanpa opt-in, nol pemindaian tabel chapter, nol pesan pemantauan per scroll dan nol notifikasi berulang.
- [x] Uji publik terbatas pada sampel tetap WEBTOON dan ManhuaPlus tanpa polling berulang. Validasi perubahan rilis dengan fixture dua waktu. Dokumentasikan batas setiap adaptor. Bila bukti tidak cukup, pertahankan cek manual.

## Y9.6 — Performance Hardening · 30 Desember 2026

Popup memeriksa izin host aktif sambil membaca pengaturan. Tombol dan saran Yomichi tidak menunggu daftar izin tambahan dari worker. Akses ke data bacaan tetap memerlukan situs aktif, izin host dan hasil pembacaan yang sah. Pengaturan posisi MangaFire dan WEBTOON ikut dibaca bersama pengaturan situs. Identitas tab tetap diperiksa ulang sebelum saran ditampilkan.

Halaman riwayat mulai memuat skrip lebih awal dan memeriksa tab asal bersama pengaturan. Rak membuat isi detail saat kartu pertama kali dibuka. Untuk 50 kartu dari 50 sumber tanpa pantauan, satu pemeriksaan kunci menggantikan 50 pembacaan store pantauan. Jika ada pantauan, data anggota kartu tetap dibaca di transaksi yang sama. Cek manual menghilangkan dua transaksi baca tambahan. Kedua transaksi tulis tetap memvalidasi grup, acuan dan revisi dengan izin yang diperbarui.

### Pengukuran ulang

Jalankan `bun run build` dan `npm run bench:yomichi:scale`. Tabel memakai median milidetik dari tiga profil Chrome sementara per putaran untuk 1.000 sumber, 10.000 chapter, 50 kartu awal dan daftar pantauan kosong. Kolom tengah diambil sebelum pengurangan dua transaksi cek manual. Kolom terakhir mengukur build akhir. Ketiganya memakai mesin yang sama dalam sesi ini.

| Tampilan | Sebelum Y9.6 | Sesudah optimasi tampilan | Uji ulang build akhir |
| --- | ---: | ---: | ---: |
| Saran popup | 204,3 | 187,6 | 145,9 |
| Kontrol popup | 51,0 | 47,2 | 79,3 |
| Semua riwayat | 134,8 | 127,7 | 118,6 |
| Lanjut baca | 166,3 | 106,6 | 101,4 |

Waktu tampilan dihitung hingga frame dengan konten siap. Kontrol popup memakai penanda kesiapan skrip. Waktu kontrol berfluktuasi dan memburuk pada putaran terakhir. Pada tes popup native terpisah, waktu hingga tampilan dan sinkronisasi kontrol adalah 456 ms saat pertama dibuka, median 108 ms dan P90 132 ms untuk 20 pembukaan berikutnya. Pengukuran popup skala memakai tab aktif dan respons reader simulasi.

Pada build akhir, rak memakai dua transaksi, nol pembacaan nilai chapter dan heap JavaScript 3.446 KiB setelah GC, dibandingkan 3.459 KiB sebelum perubahan. Pencarian popup memakai satu transaksi, satu chapter dan tiga ringkasan. Sampel kecil dan perbedaan besar dengan [sesi Y9.5](yomichi-y9-validation.md) membatasi kesimpulan tentang persentase percepatan. Tes regresi memeriksa kontrol kartu yang belum dibuka, penggunaan ulang kontrol dan respons popup saat pesan izin tambahan tertunda. Tidak ada perubahan pada OCR, BYOK atau penjadwalan cek otomatis.

**Urutan rilis** Y9.1 dan Y9.2 menghasilkan pantauan yang bisa diuji manual. Y9.3 mengaktifkan jadwal hanya untuk adaptor yang lolos. Y9.4 menambahkan pemberitahuan. Y9.5 menentukan cakupan situs yang layak diaktifkan. Sinkronisasi akun, rekap AI dan aplikasi desktop terpisah berada di luar tahap ini.
