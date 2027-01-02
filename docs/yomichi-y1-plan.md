# Yomichi Y1 — Riwayat baca online

**Y1.1–Y1.5 selesai.** Aktifkan Yomichi di popup Koma dan baca chapter selama lima detik di tab aktif. Terjemahan boleh tetap mati. Buka **Riwayat baca** di popup, cari judul atau situs, lalu pilih **Buka chapter** untuk melanjutkan bacaan di tab baru. Klik judul seri untuk melihat chapter lain yang pernah tercatat.

Tahap berikutnya dibahas di [Y2 — Riwayat satu seri di beberapa situs](yomichi-y2-plan.md).

## Skenario rilis

1. Di beranda MangaFire, pengguna membuka popup Koma, mematikan **Terjemahan** dan mengaktifkan **Yomichi** untuk situs itu.
2. Pengguna membuka *Solo Leveling* Ch. 67. Setelah pembaca aktif dan halaman komik terlihat, Yomichi menyimpan judul, chapter, sumber, dan waktu secara lokal. Tampilan situs tetap utuh.
3. Sebulan kemudian, di profil browser yang sama, pengguna membuka **Popup → Riwayat baca**. Baris *Solo Leveling · Ch. 67 · MangaFire* menampilkan kapan terakhir dibaca. **Buka chapter** membuka kembali URL Ch. 67.
4. Saat pengguna membaca Ch. 68, entri terbaru seri itu berubah ke Ch. 68. Jika ia sengaja membaca ulang Ch. 12, posisi terakhir menjadi Ch. 12. Riwayat Ch. 67 dan 68 tetap ada.

**Batas Y1** adalah chapter terakhir di sumber yang sama. Y1 tidak menjanjikan posisi scroll atau halaman persis, tidak menandai chapter selesai, dan tidak menyimpulkan chapter sebelumnya sudah dibaca. Menghubungkan judul lintas situs masuk Y2. OCR, indeks dialog, rekap, AI, pengenalan wajah, sinkronisasi perangkat, dan perubahan nama Offline Library ditunda.

## Y1.1 — Pisahkan kontrol terjemahan dan riwayat

Sebelum Y1.1, `boot()` di `src/content/main.js` mengaktifkan terjemahan berdasarkan `isKnownComicHost`. Shortcut dan menu konteks di `src/background/main.js` memakai `ALLOW_LIST`, yang juga bisa berubah saat membuka situs melalui Sites. Memilih tampilan Original tidak menjamin proses terjemahan berhenti.

- [x] Tambahkan dua sakelar per host di popup. Simpan pilihan eksplisit di `chrome.storage.local` melalui `LOCAL_ONLY_KEYS` dan gunakan `normalizeHostKey`. Untuk host terdaftar tanpa pilihan tersimpan, pertahankan perilaku terjemahan lama dan biarkan Yomichi mati. Sediakan akses ke riwayat dari popup meskipun tab aktif bukan situs manga.
- [x] Gunakan satu fungsi untuk membaca status efektif pada startup, popup, menu konteks, dan `Alt+T`. Shortcut hanya mengubah terjemahan. `prepareSiteOpen` dan perubahan bahasa tidak boleh menimpa pilihan eksplisit. Tetap wajibkan `isKnownComicHost` serta izin host untuk kedua fitur. Jangan jadikan `ALLOW_LIST` jalur alternatif untuk mengaktifkan situs.
- [x] Pisahkan siklus hidup tracker, terjemahan live, dan ketersediaan download. Saat terjemahan mati, jangan mulai `pumpWindow`, prefetch gambar, OCR, inpainting, permintaan terjemahan, atau overlay live. Jika dimatikan di tengah proses, batalkan pekerjaan yang bisa dibatalkan dan abaikan hasil yang terlambat. Pertahankan akses download yang dipicu pengguna. Jangan hubungkan tracker ke `ensureReady()`, badge, atau drawer terjemahan.
- [x] Terapkan perubahan ke tab yang sudah terbuka, termasuk saat situs kustom dihapus. Sediakan label Indonesia dan Inggris. Jangan menambah izin, sidebar baru, atau kode tracker di `sites-rail.js`.

**Verifikasi Y1.1** mencakup empat kombinasi sakelar, reload, navigasi, pembukaan ulang melalui Sites, dan pembatalan OCR. Kolom perilaku di bawah menggambarkan target akhir Y1.

| Terjemahan | Yomichi | Perilaku di reader |
| --- | --- | --- |
| Mati | Mati | Tidak ada terjemahan live atau pencatatan |
| Mati | Aktif | Teks dan gambar situs tetap asli, riwayat tersimpan |
| Aktif | Mati | Terjemahan berjalan seperti sebelumnya, tanpa riwayat |
| Aktif | Aktif | Terjemahan normal dan satu catatan per chapter yang dibaca |

## Y1.2 — Kenali sesi membaca secara pasif

- [x] Buat `src/content/yomichi-tracker.js` dengan fungsi mulai dan berhenti yang aman dipanggil berulang. Dahulukan MangaFire sebagai kasus uji. Untuk situs terdaftar lain, gunakan deteksi umum jika identitasnya cukup jelas.
- [x] Pakai klasifikasi di `chapter-gate.js` dan pemeriksaan struktur di `detect.js`. Tunggu sampai ada halaman komik yang terlihat. Pada MangaFire, periksa slot reader yang sedang terlihat. Jangan menebak halaman dari jumlah gambar yang terpasang karena reader bisa mengganti elemen saat scroll.
- [x] Gunakan ulang fungsi murni `extractChapterMetadata` di `chapter-downloader.js` untuk judul dan label chapter dari judul dokumen, heading, breadcrumb, dan URL. Jangan memulai downloader. Jika metadata sementara, bertentangan, atau hanya berupa nama host, tunggu pembaruan DOM. Lewati catatan bila identitas tetap meragukan.
- [x] Mulai dengan ambang uji **5 detik** reader terlihat di tab aktif pada jendela yang fokus. Hitung selama chapter yang sama terlihat, walau pengguna berganti halaman. Batalkan hitungan saat tab tersembunyi, fokus hilang, URL chapter berubah, atau Yomichi dimatikan. Uji juga chapter pendek untuk menilai apakah ambang perlu disesuaikan.
- [x] Gunakan perubahan rute dan visibilitas, serta pengamatan elemen reader yang terbatas. Saat kedua fitur aktif, bagikan sinyal navigasi yang sudah ada. Hindari polling tambahan dan pemindaian seluruh DOM pada setiap scroll. Bersihkan pengamat dan timer saat sesi berakhir. Cek ulang identitas chapter setelah setiap penantian, termasuk saat perpindahan chapter tanpa reload.
- [x] Abaikan halaman katalog, hasil pencarian, tab incognito, pramuat, dan tab pekerja download. Periksa kepemilikan tab pekerja di background juga, termasuk sebelum pesan `BATCH_RUN_CHAPTER` diterima. Download satu chapter atau batch tidak menghasilkan peristiwa baca.

**Lulus bila** membuka banyak tab di latar belakang, melewati chapter dengan cepat, atau mengunduh satu seri tidak mengubah posisi baca. Navigasi cepat 67 → 68 saat metadata 67 masih tertinggal tidak boleh menyimpan judul atau chapter yang salah.

**Perilaku pratinjau Y1.2**

Hitungan lima detik dimulai ulang ketika jendela kehilangan fokus. Pergantian slot gambar atau nomor halaman dalam chapter yang sama tetap melanjutkan hitungan. Untuk URL dengan ID chapter acak, Yomichi menunggu metadata yang berbeda dari chapter sebelumnya. Jika download dimulai sebelum lima detik, Yomichi melewati kunjungan itu untuk mencegah scroll otomatis dihitung sebagai aktivitas membaca.

## Y1.3 — Simpan riwayat lokal

- [x] Gunakan pesan khusus dari tracker ke service worker. Validasi tab pengirim, dokumen utama, host, URL chapter saat ini, pengaturan dan status tab sebelum menulis. Tolak peristiwa kedaluwarsa. Kirim satu kali per kunjungan yang memenuhi syarat, tanpa penulisan berkala saat scroll.
- [x] Simpan di IndexedDB milik extension melalui modul terpisah, misalnya `src/shared/yomichi-db.js`. Jangan mengubah database download, `buildChapterStorageId`, `normalizeSeriesKey`, atau progres Offline Reader. Riwayat harus tetap tersedia setelah browser ditutup dan cache terjemahan dibersihkan.

| Data | Aturan |
| --- | --- |
| `sourceSeriesKey` | Host dan ID atau slug seri yang stabil di situs itu. Jika tidak ada, gunakan judul yang dinormalisasi dalam host yang sama hanya saat cukup jelas. |
| `chapterKey`, `readerUrl` | URL reader yang aman untuk dibuka ulang. Pertahankan pembeda chapter, bahasa dan edisi, termasuk parameter yang dibutuhkan situs. Buang pelacak dan kredensial. Lewati URL yang tidak bisa disimpan dengan aman. |
| `title`, `chapterLabel` | Teks tampilan dari metadata. Pertahankan label desimal, spesial, dan volume. Nomor chapter saja tidak unik. |
| `lastReadAt` | Waktu kunjungan terakhir yang memenuhi syarat. Gunakan untuk mengurutkan seri dan chapter. |

- [x] Perbarui catatan berdasarkan identitas chapter. Pesan duplikat tidak menambah baris dan pesan lama tidak mengalahkan sesi terbaru. Saat menghapus riwayat, cegah timer atau pesan yang tertunda menulis ulang entri yang baru dihapus.
- [x] Simpan hanya metadata yang diperlukan. Tidak ada gambar, isi dialog, API katalog, atau sinkronisasi akun. Jangan kirim judul atau URL ke laporan diagnostik. Kegagalan simpan tidak boleh mengganggu reader atau penerjemah.

**Lulus bila** dua edisi bernomor sama tetap terpisah, dua domain berjudul sama tetap terpisah, dan progres masih ada setelah service worker serta browser dimulai ulang.

**Catatan implementasi Y1.3**

- Tracker mengirim waktu mulai dan waktu baca. Service worker meminta konfirmasi ke dokumen asal sebelum menyimpan metadata. Timer lama yang melewati satu menit dari waktu mulai diabaikan.
- `src/shared/yomichi-history.js` menyaring URL dan menentukan identitas seri. URL dengan kredensial atau parameter yang tidak dikenali dilewati untuk menghindari penyimpanan tautan pribadi atau penggabungan edisi.
- `src/shared/yomichi-db.js` menyimpan satu baris per URL chapter di IndexedDB `koma-yomichi`. Gunakan `listReadingSeries()` untuk posisi terakhir tiap seri dan `listReadingHistory(sourceSeriesKey)` untuk chapter-nya. Keduanya mengurutkan berdasarkan waktu baca terbaru.
- `deleteReadingSeries(sourceSeriesKey)` dan `clearReadingHistory()` menghapus entri dan mencatat batas waktu dalam transaksi yang sama. Batas per seri menggunakan hash kunci seri dan dibersihkan saat ada penulisan berikutnya setelah masa berlaku habis.

## Y1.4 — Tampilkan riwayat dan kontrol pengguna

- [x] Tambahkan rute `#history` pada halaman extension `src/reader/reader.html` melalui `src/reader/main.js`. Muat daftar lokal secara mandiri tanpa mengambil metadata eksternal atau membuat chapter offline palsu. Tampilkan riwayat walau pengguna belum pernah download.
- [x] Tampilkan satu baris per seri dan situs, diurutkan dari yang terbaru. Sertakan judul, chapter, situs, waktu, **Buka chapter**, dan akses ke daftar chapter yang pernah tercatat. Buka tautan hanya atas klik pengguna. Jika sumber sudah tidak tersedia, tetap tampilkan informasi terakhir.
- [x] Sediakan status kosong, kegagalan simpan, hapus per seri, dan hapus seluruh riwayat dengan konfirmasi. Mematikan Yomichi menghentikan pencatatan dan mempertahankan data lama. Menghapus riwayat tidak memengaruhi koleksi offline.

**Catatan implementasi Y1.4**

- Halaman `#history` membaca metadata lokal saat dibuka dan saat tab kembali terlihat. Tampilan mengikuti pilihan bahasa serta tema Koma. Pencarian hanya menyaring daftar yang sudah dimuat.
- Setiap judul dikelompokkan per sumber. Riwayat menampilkan waktu baca, bahasa dan edisi bila tersedia. Tautan diperiksa sebelum ditampilkan. Jika alamat tidak aman dibuka, judul dan chapter tetap terlihat.
- Hapus satu seri lewat ikon tempat sampah di barisnya. Untuk menghapus semua seri, kosongkan pencarian lalu pilih **Hapus riwayat**. Keduanya memerlukan konfirmasi. Menonaktifkan Yomichi tidak menghapus data.
- Jika penyimpanan gagal, popup menandai chapter terkait dan halaman riwayat menampilkan pemberitahuan yang bisa ditutup. Penanda sesi hanya berisi nilai boolean.

## Y1.5 — Verifikasi sebelum rilis

- [x] Tambahkan tes kebijakan aktivasi, parser metadata, pengatur waktu, deduplikasi, dan penghapusan ke `npm run test:unit`. Buat fixture browser untuk MangaFire, reader strip, halaman non-reader, dua tab, dan perpindahan chapter tanpa reload.
- [x] Bandingkan sesi scroll yang sama dengan kedua fitur mati dan dengan Yomichi saja. Periksa waktu eksekusi skrip, memori setelah pindah chapter berulang, jumlah observer, pesan dan penulisan. Target awal Yomichi saja adalah **0 permintaan jaringan tambahan dari tracker, 0 pekerjaan OCR/AI dan 1 pembaruan logis per kunjungan yang valid**. Catat hasil pengukuran sebelum mengklaim dampak performa.
- [x] Verifikasi riwayat setelah restart, variasi URL, penghapusan situs kustom, buka ulang melalui Sites, dan pembersihan cache. Pastikan Google, BYOK, Original, batch, dan Offline Reader tetap bekerja.

Build, unit test dan rangkaian tes Chrome di bawah lulus. Saat dua tab menampilkan edisi berbeda, hanya edisi yang terlihat selama lima detik di tab aktif yang tercatat. Menghapus situs kustom menghentikan timer di tab yang masih terbuka. Riwayat yang sudah tersimpan tetap ada setelah pembersihan cache dan restart Chrome.

**Cara menjalankan**

Gunakan Chrome dengan dukungan `Extensions.loadUnpacked` dan `playwright-core`. Setel `CHROME_PATH` bila letak Chrome berbeda. Jalankan pengukuran terpisah dari tes lain agar beban mesin lebih konsisten.

```powershell
bun run build
npm run test:unit
npm run test:yomichi
node tests/live-google-reader.mjs
node tests/live-ocr-resources.mjs
node tests/reader-drawer.mjs
node tests/chapter-language.mjs
node tests/reader-page-rail.mjs
npm run bench:yomichi
```

`test:yomichi` menjalankan `yomichi-activation.mjs`, `yomichi-reader.mjs`, `yomichi-sites.mjs`, `yomichi-db.mjs` dan `yomichi-history-ui.mjs` secara berurutan dari folder `tests/`. Semua tes memakai profil Chrome sementara. Sebelum commit, periksa `git diff --cached --check`.

**Pengukuran 28 Desember 2026**

Chrome 155.0.8059.40 headless di Windows x64, Playwright Core 1.66.1. Tiga pasang sesi lokal memakai profil baru untuk tiap mode. Setiap pasangan dimulai dengan kedua fitur mati, lalu hanya Yomichi aktif. Ekstensi tetap terpasang pada kedua mode.

- Satu strip simulasi MangaFire memuat 24 slot gambar dengan satu berkas SVG lokal. Sesudah pemanasan di chapter 1, simulasi menggulir 250 kali selama sekitar 25 detik dan berganti chapter 11 kali lewat `pushState`.
- Urutan baca dimulai di 67, melewati 69–76 masing-masing selama 800 ms, lalu membaca 68 dan mengulang 67. Tiga kunjungan berdurasi 6,2 detik seharusnya menghasilkan tiga penulisan untuk dua chapter unik. Posisi akhir harus kembali ke 67.
- Waktu skrip dihitung dari selisih `ScriptDuration` pada tab reader. Ukuran heap JS memakai `JSHeapUsedSize` setelah pemungutan sampah sebelum dan sesudah simulasi. Angka ini mencakup skrip halaman, konten extension dan alat ukur di tab. Waktu service worker, memori total browser, pemuatan awal dan biaya mengunduh gambar situs asli berada di luar pengukuran.

| Ukuran per sesi | Kedua fitur mati | Yomichi saja |
| --- | ---: | ---: |
| Waktu skrip, median (rentang) | 18,90 ms (15,80–19,21) | 142,10 ms (133,29–143,43) |
| Heap JS awal → akhir | 1.980 → 2.170 KiB | 2.183 → 2.482 KiB |
| Perubahan heap JS selama sesi | +191 KiB | +300 KiB |
| Permintaan jaringan tambahan | 0 | 0 |
| Permintaan gambar, OCR, inpainting, terjemahan atau AI dari extension | 0 | 0 |
| Puncak IntersectionObserver / MutationObserver | 0 / 0 | 1 / 1 |
| Observer aktif setelah kunjungan terakhir | 0 | 0 |
| Pesan pencatatan / konfirmasi | 0 / 0 | 3 / 3 |
| Penulisan chapter yang selesai di IndexedDB | 0 | 3 |
| Pengecekan status offline / pembacaan ikon lokal | 22 / 88 | 22 / 88 |

Selisih median waktu skrip sebesar **123,20 ms** tersebar sepanjang sesi. Heap akhir lebih besar **312 KiB** dengan Yomichi aktif. Tambahan pertumbuhan heap selama sesi sebesar **109 KiB**. Nilai awal, akhir dan perubahan dibulatkan sendiri-sendiri. Seluruh sesi melepaskan pengamat setelah kunjungan terakhir. Pengujian singkat ini belum mengukur pemakaian memori jangka panjang atau kelancaran scroll di situs asli.

Alat ukur berada di `tests/yomichi-benchmark.mjs` dan hanya dipasang di profil uji. Pengukuran menghitung penulisan saat transaksi selesai, termasuk pembacaan ulang yang memperbarui baris lama. Pemuatan ikon lokal oleh `chrome.action.setIcon` dihitung terpisah. Akses jaringan selain halaman dan gambar simulasi diblokir.
