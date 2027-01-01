# Yomichi Y4 — Lanjut otomatis dari halaman terakhir

**Y4.1–Y4.4 diimplementasikan. Tes lokal Y4.5 lulus secara terpisah. Verifikasi situs publik masih terbuka.** Yomichi menyimpan posisi pada reader yang didukung setelah kunjungan valid. Pemulihan dari Riwayat baca tersedia lewat **Lanjut baca**. Untuk pembukaan biasa, aktifkan **Lanjut otomatis** di popup pada situs tersebut. Pengaturan ini belum aktif secara bawaan karena pengujian menggunakan halaman simulasi.

## Pengalaman yang dituju

1. Pengguna membaca *Solo Leveling* Ch. 67 di MangaFire. Ia berhenti cukup lama di halaman 18 dari 32, lalu menutup tab.
2. Sebulan kemudian, **Riwayat baca** menampilkan *Ch. 67 · Hal. 18/32*. Tombol **Lanjut baca** membuka URL asli. Setelah reader siap, Yomichi mengembalikan halaman 18 satu kali. Hal yang sama berlaku jika URL chapter biasa dibuka dari bookmark dan situs belum menentukan posisi sendiri.
3. Untuk manhwa berbentuk strip panjang, pengguna kembali ke bagian gambar tempat ia berhenti, meski lebar jendela berubah. Jika posisi tidak bisa diverifikasi, Yomichi membiarkan situs di posisi semula.
4. Jika pengguna ingin membaca ulang, tersedia **Buka dari awal** di Riwayat baca. Jika ia menggulir sendiri saat halaman dimuat, pilihan pengguna menang. Setelah berhenti membaca di halaman 9, yang disimpan adalah halaman 9, walau sebelumnya pernah mencapai halaman 18.
5. Jika pengguna berpindah ke situs B, **Cari lanjutan** Y3 tetap menawarkan chapter yang sesuai. Bila B punya posisi tersimpan sendiri, gunakan posisi B. Jika belum, buka chapter tujuan seperti biasa. Padanan A 67 ↔ B 65 tidak membuktikan bahwa halaman atau panjang strip kedua versi sama.

**Mengapa ini berguna sekarang?** [Y1](yomichi-y1-plan.md) mencatat kunjungan, [Y2](yomichi-y2-plan.md) menghubungkan sumber dan [Y3](yomichi-y3-plan.md) menemukan chapter. Y4 mengurangi kebutuhan menggulir ulang setiap kali pembaca berhenti di tengah chapter panjang. Riwayat lama tetap dapat dibuka, posisi baru tersedia setelah pengguna membaca lagi di reader yang didukung.

## Aturan produk dan batas rilis

- **Otomatis secara default** pada situs yang Yomichi-nya aktif dan adaptornya sudah teruji. Gunakan popup yang ada untuk status dan opsi **Pulihkan posisi otomatis** per situs. Jika opsi pemulihan dimatikan, posisi tetap disimpan untuk **Lanjut baca**. Mematikan Yomichi menghentikan pencatatan dan pemulihan di situs tersebut.
- **Hormati maksud pembaca.** Dahulukan **Buka dari awal**, tautan halaman spesifik, tindakan pengguna, dan pemulihan situs atau browser yang sudah terjadi. Jangan memindahkan layar dua kali. Jangan membuka tab, memulai chapter berikutnya atau menandai chapter selesai secara otomatis.
- **Ketepatan lebih penting dari cakupan.** Mulai dengan reader bernomor MangaFire, lalu uji strip WEBTOON. Situs lain tetap mendapat riwayat tingkat chapter. Jangan menampilkan nomor halaman dari urutan DOM yang berubah, persentase dokumen yang mencakup iklan dan komentar, atau estimasi lintas situs.
- **Tetap ringan.** Gunakan metadata tata letak yang sudah ada. Tidak ada OCR, AI, unduhan gambar oleh extension, pemindaian katalog, izin baru, sidebar baru atau sinkronisasi akun. Navigasi normal ke halaman tujuan bisa membuat situs memuat gambarnya sendiri.
- **Di luar Y4** — Rekap cerita, catatan manual, pencarian dialog, pelacakan tamat dan pemetaan visual posisi antarversi. Progres Offline Library tetap terpisah.

## Y4.1 — Aturan memilih, menyimpan dan memulihkan posisi

**Tujuan** — Buat fungsi murni di `src/shared/yomichi-position.js` dan tes di `tests/yomichi-position.test.mjs`. Gunakan data geometri buatan tanpa DOM atau IndexedDB.

- [x] Gunakan `sourceSeriesKey` dan `chapterKey` Y1 untuk membedakan sumber, chapter dan edisi. Periksa maksud URL mentah terlebih dahulu karena `readingUrl` membuang parameter halaman, fragmen tertentu dan nomor halaman MangaDex. Jangan menyimpan URL mentah kedua.
- [x] Pisahkan posisi bernomor dan posisi strip. Untuk halaman bernomor, simpan nomor berbasis satu dan jumlah halaman jika terverifikasi. Untuk strip, simpan identitas stabil gambar dalam chapter dan rasio vertikal titik baca di dalam gambar. Tandai versi adaptor dan informasi geometri minimum untuk memeriksa kecocokan. Jangan menyimpan piksel, URL CDN, parameter akses atau isi komik.
- [x] Untuk strip, usulkan garis baca di 35% tinggi area reader yang terlihat. Pilih gambar yang memotong garis itu. Bila garis jatuh di celah, pilih gambar valid dengan area terlihat terbesar. Hitung rasio dari batas gambar dan pulihkan terhadap ukuran aktual. Uji elemen scroll internal, perubahan lebar, zoom dan batas atas atau bawah. Jangan memakai nilai `scrollY` absolut.
- [x] Hanya perubahan stabil yang dapat menggantikan posisi lama. Bedakan pembacaan ulang yang disengaja dari posisi awal sementara ketika situs memuat halaman. Jangan memilih nilai tertinggi, menyimpan halaman kosong, atau membiarkan gerakan dari pemulihan otomatis menimpa posisi.
- [x] Tetapkan hasil keputusan yang dapat diuji untuk pemulihan otomatis, pemulihan atas permintaan, pembatalan, dan tetap di chapter. Jika bukti saling bertentangan, jangan melompat. Jangan menganggap halaman terakhir berarti selesai.

| Kasus | Hasil yang diharapkan |
| --- | --- |
| A 67, halaman 18/32, edisi dan struktur cocok | Pulihkan 18 sekali |
| Halaman 1 muncul sementara sebelum halaman 18 siap | Pertahankan 18, hindari penulisan sementara |
| Pengguna membuka tautan langsung halaman 7 atau mulai menggulir | Hormati tujuan atau tindakan pengguna |
| Pengguna membaca ulang dan berhenti di halaman 9 | Simpan 9 setelah stabil |
| Slot virtual nomor 18 mengganti elemen gambar | Gunakan identitas slot yang diverifikasi ulang |
| Jumlah halaman berubah, gambar hilang atau identitas ambigu | Jangan pindahkan layar secara otomatis |
| Strip yang sama berubah lebar | Kembali ke bagian relatif yang sama |
| A 67 ↔ B 65, B belum punya posisi | Hanya buka B 65 melalui Y3 |
| Dua edisi Ch. 67 atau dua sumber berjudul sama | Masing-masing memiliki posisi sendiri |
| Membuka sebentar lalu menutup sebelum kunjungan Y1 valid | Tidak ada kunjungan atau posisi baru |

**Lulus bila** seluruh skenario memiliki tes deterministik, termasuk data rusak, rasio di luar rentang, tab bersaing dan pemulihan yang dibatalkan.

### Catatan implementasi Y4.1

- Jalankan `node tests/yomichi-position.test.mjs`. Tes juga masuk `test:unit` dan `test`. Modul `src/shared/yomichi-position.js` tidak memanggil DOM, jaringan atau penyimpanan.
- `positionIntent(rawUrl)` membedakan tautan chapter, halaman eksplisit dan alamat yang tidak valid. Kirim URL navigasi asli saat memutuskan pemulihan. `samplePosition(visit, layout)` menerima kunjungan Y1 dan geometri yang sudah stabil dari adaptor. Nomor halaman mulai dari 1, indeks slot mulai dari 0 dan total yang tidak diketahui dinyatakan dengan `null`. Untuk strip, adaptor memasok ID stabil tanpa URL serta persegi panjang gambar dan viewport dalam koordinat yang sama. Dua gambar yang sama-sama memotong garis baca dianggap ambigu.
- `positionUpdate` menghasilkan kandidat atau `null`. Syarat awal adalah kunjungan tersimpan, kandidat stabil selama 800 ms, sesi dan revisi cocok, serta waktu pengamatan lebih baru. Gerakan kecil pada gambar yang sama di bawah 10% tinggi viewport diabaikan. Gunakan `initial` hanya untuk posisi pertama tanpa data lama dan `reader` untuk gerakan pembaca. Y4.2 harus memeriksa ulang sesi dan revisi saat transaksi. Y4.3 bertanggung jawab mereset waktu stabil saat tata letak berubah dan membatasi frekuensi simpan.
- `restorePosition` mengembalikan `restore`, `chapter` atau `cancel`. Mode `manual` dapat dipakai ketika pemulihan otomatis nonaktif. Mode `start` membatalkan pemulihan. Pemanggil wajib menandai percobaan sebagai `consumed` sebelum memindahkan layar, serta membatalkan saat pengguna berinteraksi, situs sudah memulihkan posisi, dokumen berubah atau tenggat terlewati. Nilai scroll hasil perhitungan hanya untuk tindakan saat itu.

## Y4.2 — Penyimpanan lokal yang tidak mengubah urutan riwayat

- [x] Usulkan migrasi IndexedDB `koma-yomichi` v4 → v5 di `src/shared/yomichi-store.js`. Buat store `positions` berkunci `[sourceSeriesKey, chapterKey]` dengan indeks per sumber. Tidak perlu membuat posisi kosong atau membaca ulang seluruh kunjungan v4. Pertahankan migrasi v1–v3, ringkasan, tautan, penolakan dan padanan Y3.
- [x] Buat `src/shared/yomichi-position-db.js` untuk membaca satu posisi, membaca posisi sekumpulan baris yang terlihat, menyimpan perubahan dan melupakan posisi. Simpan waktu pengamatan dan revisi terpisah dari `lastReadAt`. Jangan menulis ulang `chapters` atau `summaries` setiap kali pembaca bergerak.
- [x] Pisahkan izin membaca posisi lama dari izin menyimpan posisi baru. Pembacaan untuk pemulihan boleh dilakukan sebelum lima detik jika chapter lama dan konteks sudah terverifikasi. Penulisan hanya boleh setelah kunjungan Y1 pada dokumen saat ini berhasil dikonfirmasi dan tersimpan. Tidak ada posisi untuk tautan hasil scan Y3 yang belum dikunjungi.
- [x] Validasi kepemilikan chapter di dalam transaksi. Ikat penulisan ke kunjungan dan sesi foreground yang sah. Gunakan urutan pengamatan, revisi dan penanda pembatalan agar pesan lama, dua tab, restart worker atau penghapusan tidak menghidupkan posisi yang sudah dibuang. Uji kasus tab pertama kembali aktif setelah tab kedua membaca chapter yang sama.
- [x] Pada hapus sumber, hapus grup, koreksi identitas dan hapus seluruh riwayat, bersihkan posisi terkait secara atomik melalui `src/shared/yomichi-db.js`. Gabung, pisah dan lupakan padanan tidak memindahkan atau menghapus posisi sumber asli. **Lupakan posisi** hanya menghapus posisi yang dipilih dan menunggu interaksi baca baru sebelum menyimpan lagi.
- [x] Gagal menyimpan posisi tidak boleh menghalangi Y1 mencatat kunjungan atau Y3 membuka chapter. Pertahankan posisi terakhir yang sah saat kuota habis, transaksi dibatalkan atau upgrade tertahan. Jangan mencatat judul atau URL ke diagnostik.

**Lulus bila** profil v4 dengan 10.000 kunjungan tetap utuh setelah upgrade. Uji baca ulang, restart, konflik dua tab, koreksi sumber, penghapusan saat penulisan tertunda, rollback serta isolasi Offline Library. Urutan seri tidak berubah hanya karena posisi diperbarui.

## Y4.3 — Simpan otomatis dan lanjut di MangaFire

**Versi pertama yang bisa dicoba.** Baca Ch. 67 sampai halaman 18, tunggu posisi stabil, tutup tab dan buka lagi URL chapter yang sama dengan terjemahan mati.

- [x] Baca `docs/ocr-and-sites-notes.md` sebelum mengubah reader. Buat modul sesi di `src/content/yomichi-position.js` dan adaptor MangaFire. Sambungkan lewat `src/content/main.js` dan `src/content/yomichi-tracker.js`. Tracker Y1 melepas observer setelah kunjungan sukses. Jangan memperpanjang pemindaian Y1 atau menjalankan `pumpWindow` untuk memperoleh posisi.
- [x] Periksa slot `.reader-page[data-index]`, nomor gambar dan indikator halaman aktif bila ada. Validasi indeks berbasis nol terhadap label berbasis satu. Pertimbangkan mode satu halaman, dua halaman dan strip. Jangan mengandalkan banyaknya gambar aktif di DOM. Jangan memanggil downloader atau mengaktifkan kontrol yang belum dapat diidentifikasi dengan aman.
- [x] Pantau hanya reader yang didukung dan sedang terlihat. Utamakan perubahan indikator aktif atau event scroll pasif dengan pekerjaan terjadwal paling banyak satu per frame. Jika perlu observer, batasi pada area reader. Jangan melakukan `querySelectorAll` seluruh dokumen setiap scroll. Lepaskan listener, observer dan timer saat sesi berakhir.
- [x] Simpan kandidat terbaru setelah 800 ms stabil, paling sering sekali tiap lima detik. Abaikan perubahan strip di bawah 10% tinggi viewport pada gambar yang sama. Batalkan kandidat yang belum dikirim saat kehilangan fokus untuk menghindari penulisan dari tab latar.
- [x] Tambahkan pesan terbatas di `src/shared/consts.js` dan handler worker khusus Y4. Ikuti pemeriksaan `src/background/yomichi.js` untuk akses situs, status Yomichi, frame utama, tab dan dokumen, fokus, URL chapter, incognito serta tab unduhan. Batalkan hasil usang ketika navigasi SPA, reload, URL edisi berubah, akses dicabut atau sesi diganti.
- [x] Saat chapter lama dibuka, tunggu metadata dan tata letak siap dengan tenggat terbatas. Verifikasi target sebelum bertindak. Bila browser atau situs sudah memulihkan posisi, tautan menunjuk halaman tertentu, atau pengguna mulai berinteraksi lewat roda, sentuhan, keyboard atau scrollbar, batalkan pemulihan otomatis. Periksa lagi sesudah setiap operasi asinkron.
- [x] Lakukan satu lompatan melalui slot atau kontrol halaman yang telah diverifikasi. Cek hasil tanpa melakukan serangkaian klik atau scroll ulang. Jika posisi tidak tersedia dalam tenggat, biarkan pengguna membaca dari posisi situs. Jangan menimpa posisi lama dengan halaman pembuka karena pemulihan gagal.

**Lulus bila** halaman 18/32 kembali tepat satu kali di fixture MangaFire setelah tab dan browser dibuka ulang. Pengguna yang mulai membaca sendiri tidak mengalami lompatan terlambat. Tidak ada rekaman dari worker unduhan, tab privat, tab latar atau chapter yang dilewati cepat.

## Y4.4 — Strip panjang, Riwayat baca dan integrasi Y3

- [x] Tambahkan adaptor strip WEBTOON untuk gambar yang memiliki identitas stabil dalam episode. Verifikasi ulang gambar dan ukuran setelah lazy loading. Gunakan posisi relatif dari Y4.1. Jangan memaksa semua gambar di atas target dimuat, menebak dari tinggi dokumen atau menggulir seluruh episode. Jika situs tidak menyediakan identitas yang aman, pertahankan dukungan tingkat chapter saja.
- [x] Di `src/reader/history.js`, tampilkan nomor dan total jika diketahui atau label **Posisi tersimpan** untuk strip. Gunakan **Lanjut baca** saat posisi aman tersedia dan tetap sediakan **Buka chapter**, **Buka dari awal** serta **Lupakan posisi**. Pertahankan pencarian seluruh koleksi, 50 baris per tahap dan pemuatan detail per seri. Ambil posisi hanya untuk baris yang dirender tanpa menunda tampilan awal.
- [x] Di popup Yomichi, tampilkan posisi chapter aktif bila valid dan kontrol pemulihan otomatis per situs. Gunakan teks Indonesia dan Inggris, tema serta navigasi keyboard yang ada. Tidak perlu menyuntikkan panel permanen ke halaman komik. Jika pemulihan gagal, tampilkan pilihan **Coba lanjutkan** hanya ketika target bisa diverifikasi kembali.
- [x] Untuk tindakan eksplisit dari extension, buat maksud pembukaan sekali pakai yang terikat ke tab tujuan, URL chapter, edisi dan tenggat. Pastikan maksud tersedia sebelum reader melakukan pemulihan default. Bersihkan saat digunakan, navigasi, tab ditutup atau kedaluwarsa. Jangan masukkan data pribadi atau parameter buatan ke URL.
- [x] **Buka dari awal** melewati pemulihan Y4 satu kali. Gunakan awal reader hanya jika dapat diverifikasi. Bila situs memaksakan posisi sendiri dan awalnya tidak dapat dipastikan, beri label **Buka tanpa memulihkan**. Jangan menghapus progres hanya karena tautan dibuka.
- [x] Di `src/popup/yomichi-resume.js` dan `src/reader/history-resume.js`, pertahankan perbedaan **Lanjut baca** pada chapter yang sama dan **Cari lanjutan** untuk memilih chapter tujuan. Jika B punya posisi sendiri, sebutkan posisi B. Jangan mengubah label kandidat, memindahkan offset A ke B atau menyamakan edisi hanya dari nomor.
- [ ] Uji pembacaan ulang, perubahan ukuran jendela, zoom, tautan eksplisit, navigasi back/forward, dua tab dengan URL sama, pemulihan asli situs dan pembatalan oleh pengguna. Pertahankan perilaku tautan biasa dan pastikan satu klik tidak membuka dua tab.

**Lulus bila** pengguna dapat kembali ke bagian strip yang sama setelah perubahan lebar, memilih mulai dari awal, melupakan posisi atau berpindah situs tanpa salah edisi. Di situs yang belum didukung, semua fitur Y1–Y3 tetap dapat digunakan.

## Y4.5 — Verifikasi dan anggaran performa

- [x] Daftarkan tes murni di `test:unit` dan `test`, lalu tambahkan tes Chrome ke `test:yomichi`. Sertakan fixture MangaFire bernomor, strip WEBTOON, situs tanpa adaptor, gambar lambat, DOM virtual, header tetap, navigasi SPA, konflik dua tab, restart, penghapusan dan pencabutan akses.
- [ ] Uji empat kombinasi Yomichi dan terjemahan. Saat Yomichi mati atau situs tidak didukung Y4, targetnya nol pekerjaan posisi. Saat aktif tanpa terjemahan, targetnya nol OCR, AI, overlay terjemahan, unduhan gambar oleh extension dan permintaan jaringan tambahan untuk pencatatan posisi.
- [x] Perbarui `tests/yomichi-benchmark.mjs` agar pesan dan transaksi posisi dihitung terpisah dari Y1. Pertahankan satu penulisan kunjungan per kunjungan valid. Y4 memang menambah pekerjaan ringan di situs yang didukung. Ukur jumlah observer, pesan, kandidat dibuang, penulisan posisi, waktu skrip, heap setelah GC dan waktu simpan worker. Targetnya tidak ada penulisan saat posisi tidak berubah, tidak ada pesan per event scroll dan tidak ada listener tertinggal setelah sesi selesai.
- [x] Bandingkan minimal tiga pasang replay pada mesin yang sama dengan [baseline sesudah optimasi koleksi besar](yomichi-y3-plan.md#optimasi-koleksi-besar-setelah-y35--28-desember-2026). Uji 1.000 sumber dan 10.000 chapter dengan dan tanpa posisi. Pastikan daftar awal tetap memakai ringkasan v4, kueri popup tetap terindeks dan pembacaan posisi dibatasi ke baris yang terlihat. Ukur migrasi terpisah dari penggunaan rutin.
- [ ] Ukur ketepatan setelah tata letak stabil. Halaman bernomor harus tepat di semua kasus fixture yang didukung. Untuk strip, usulkan toleransi maksimal 15% tinggi viewport dari titik baca yang disimpan. Ketika target ambigu atau pengguna sudah bergerak, targetnya nol lompatan otomatis. Laporkan kasus yang tidak dapat dipulihkan secara terpisah. Log hanya angka dan kategori tetap.
- [x] Jalankan `bun run build`, `npm run test:unit`, `npm run test:yomichi`, `node tests/chapter-language.mjs`, `node tests/live-google-reader.mjs` untuk kedua engine, `node tests/live-ocr-resources.mjs`, `node tests/reader-drawer.mjs`, `node tests/reader-page-rail.mjs`, tes popup dan unduhan terkait. Jalankan benchmark ketika tes lain selesai.
- [x] Dokumentasikan hasil fixture dan hasil verifikasi langsung secara terpisah. Sebelum mengaktifkan pemulihan otomatis secara default pada adaptor tertentu, verifikasi bahwa situs asli menghormati pilihan halaman, tidak mengalami lompatan ganda dan tidak memuat seluruh chapter. Bila belum terverifikasi, pertahankan **Lanjut baca** atas permintaan pada target aman atau gunakan **Buka chapter**.

**Lulus bila** pengguna tidak perlu menekan simpan selama membaca, pemulihan dapat dibatalkan, data lama tetap utuh, dan biaya tambahan terukur tanpa mengganggu terjemahan atau unduhan.

## Catatan implementasi Y4.2–Y4.5

- `src/shared/yomichi-position-db.js` menyimpan posisi di IndexedDB v5. Penulisan memeriksa waktu kunjungan Y1 dan revisi posisi. Melupakan posisi menyisakan revisi tanpa nomor atau rasio agar penulisan lama ditolak. Penghapusan riwayat dan koreksi identitas membersihkan entri terkait.
- `src/content/yomichi-position.js` mengukur slot MangaFire dan gambar WEBTOON dengan ID atau indeks gambar yang disediakan situs. Dibutuhkan target yang dapat diverifikasi. Posisi strip disimpan relatif terhadap tinggi gambar. Pencatatan menunggu 800 ms setelah gerakan terakhir dan membatasi penyimpanan ke satu kali tiap lima detik. Menutup tab sebelum waktu itu dapat menyisakan posisi sebelumnya. Tidak ada penulisan paksa dari tab latar.
- `src/background/yomichi-position.js` memeriksa tab, dokumen, izin, fokus, aktivitas unduhan dan konteks sesi. Pemulihan memiliki tenggat 4,5 detik dan berhenti saat pengguna berinteraksi. Tombol **Buka tanpa memulihkan** melewati lompatan Y4 sekali. Situs atau browser tetap dapat memulihkan posisinya sendiri.
- `src/reader/history-position.js` membaca posisi per kelompok baris yang ditampilkan. Tombol **Lanjut baca** membuka chapter dan meminta pemulihan. **Lupakan posisi** hanya menghapus lokasi baca. Popup menampilkan status bila sudah tersimpan. Di daftar Y3, label posisi pada chapter yang sepadan berasal dari URL tujuan sendiri.
- **Coba lanjutkan** di popup memeriksa kesiapan target sebelum tampil dan ketika diklik. Setelah fokus kembali, worker membaca ulang posisi. Jika pengguna sudah bergeser atau tautan menunjuk halaman tertentu, Yomichi mempertahankan pilihan itu. Tanpa identitas gambar yang stabil atau halaman yang siap, pembaca tetap berada di posisi yang ditentukan situs.

### Hasil verifikasi lokal Y4.5

Tiga pasang replay scroll lolos dengan 250 langkah dan 11 chapter per sesi. Median waktu simpan kunjungan worker 11,1 ms dari sembilan sampel, rentang 5,3–93,6 ms. Setiap sesi aktif mencatat tiga kunjungan. Pekerjaan posisi dihitung terpisah, termasuk satu penulisan posisi pada sesi aktif terakhir. Tidak ada pekerjaan terjemahan, permintaan jaringan tambahan atau observer tersisa sesudah sesi. Angka ini berasal dari fixture lokal dan bergantung pada beban mesin.

Fixture MangaFire memulihkan halaman 18 dan menyimpan pembacaan ulang di halaman 9. Fixture WEBTOON memeriksa selisih kurang dari dua piksel setelah perubahan ukuran viewport dan pembatalan saat pengguna menggulir. Tes dijalankan terpisah setelah beberapa timeout pada rangkaian gabungan. Pemeriksaan zoom, navigasi browser dan pemulihan bawaan di situs publik masih diperlukan sebelum mengubah pengaturan awal.

### Pengukuran koleksi lokal

`npm run bench:yomichi:scale` menguji tiga profil untuk tiap ukuran, termasuk migrasi v3, migrasi v4 serta profil dengan posisi terisi setelah migrasi. Untuk 1.000 sumber dan 10.000 chapter, migrasi v4 beserta pembacaan ringkasan pertama berlangsung 56,2 dan 56,4 ms. Tampilan riwayat membaca 1.000 ringkasan, 50 posisi dan nol nilai chapter sebelum membuka detail. Popup membaca satu posisi, satu chapter dan tiga ringkasan pada contoh dua judul yang cocok. Median tampil riwayat 491,1 ms dan saran popup 548,8 ms, lebih lambat dari hasil Y3 sebelumnya. Pengukuran dilakukan pada sesi berbeda dan tidak memisahkan pengaruh beban mesin. Heap riwayat setelah GC sebesar 3.092 KiB.

## Urutan pengerjaan

Mulai dari **Y4.1** untuk memastikan kapan aman memindahkan posisi. **Y4.2** menambahkan penyimpanan tanpa mengubah riwayat. **Y4.3** menjadi uji pertama dari baca sampai buka ulang di MangaFire. **Y4.4** memperluas dukungan ke strip dan kontrol pengguna. **Y4.5** menentukan adaptor yang siap diaktifkan berdasarkan hasil uji.
