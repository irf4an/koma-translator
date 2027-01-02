# Yomichi Y2 — Riwayat satu seri di beberapa situs

Tahap berikutnya dibahas di [Y3 — Lanjut baca lintas situs](yomichi-y3-plan.md).

**Y2.5 selesai.** Pengujian lokal dan benchmark lintas situs sudah dijalankan. Lihat [hasil dan keterbatasan pengukuran](#hasil-y25--28-desember-2026).

[Y1](yomichi-y1-plan.md) sudah mencatat chapter per situs. Y2 menghubungkan catatan dari beberapa situs dalam satu tampilan. Pengguna cukup mengonfirmasi pasangan sumber sekali. Semua chapter lama dan kunjungan berikutnya dari sumber yang sudah terhubung ikut tampil.

## Pengalaman yang dituju

1. Pengguna membaca *Solo Leveling* Ch. 67 di MangaFire dengan Yomichi aktif dan terjemahan mati.
2. Sebulan kemudian, pengguna mengaktifkan Yomichi di situs B dan membaca Ch. 67 di sana. Setelah kunjungan valid tersimpan, popup Koma menampilkan petunjuk saat dibuka.

   > **Solo Leveling · Ch. 67**
   >
   > Mungkin seri yang sama — MangaFire · Ch. 67 · 28 hari lalu
   >
   > **Tinjau di Riwayat baca**
3. Di **Riwayat baca**, pengguna membandingkan kedua judul, domain, chapter terakhir, tanggal, bahasa dan edisi bila tersedia. Pilihan **Hubungkan** menyatukan tampilan. **Tetap terpisah** menghentikan saran untuk pasangan itu. Menutup dialog menunda keputusan.
4. Setelah pengguna membaca Ch. 68 di situs B, satu baris *Solo Leveling · 2 situs* menampilkan Ch. 68 dari B. Daftar detail tetap berisi kedua entri Ch. 67 dan masing-masing membuka URL asalnya.
5. Pengguna membaca ulang Ch. 12 di MangaFire. Posisi terakhir berpindah ke Ch. 12, sementara Ch. 68 dari B masih bisa dibuka. **Pisahkan sumber** mengembalikan dua baris dengan posisi terakhir masing-masing tanpa menghapus chapter.

**Kapan Yomichi bisa mengenali seri?** Versi pertama memakai riwayat yang sudah tersimpan di profil browser yang sama. Di situs baru, syarat Y1 tetap berlaku, termasuk lima detik membaca dengan tab aktif dan jendela fokus. Beranda, katalog dan halaman pencarian tidak memicu pengenalan. Saran juga tersedia untuk dua sumber yang sudah tercatat sebelum pembaruan.

**Batas Y2.** Fitur ini menjawab pertanyaan “pernah baca seri ini di mana dan sampai chapter berapa?”. **Buka chapter** selalu membuka tautan yang sudah tercatat. Pemetaan antarpenomoran, pencarian chapter berikutnya di situs lain dan tombol “Lanjut Ch. 68” masuk Y3. Dua label Ch. 67 belum membuktikan isi yang sama. Tidak ada penandaan tamat, sinkronisasi akun, OCR, AI, pengambilan cover atau permintaan ke katalog luar.

## Y2.1 — Aturan identitas dan saran lokal

**Tujuan** — Putuskan kapan dua sumber layak dibandingkan. Mulai dari fungsi murni dan data uji, tanpa mengubah penyimpanan Y1.

- [x] Buat `src/shared/yomichi-identity.js` untuk membentuk ringkasan per `sourceSeriesKey`, menormalisasi judul, memilih kandidat dan menyusun grup dari keputusan yang tersimpan. Gunakan judul asli untuk tampilan.
- [x] Normalisasi Unicode NFKC, kapitalisasi dan spasi. Samakan varian tanda kutip atau tanda hubung secara terbatas. Pertahankan angka, aksara asli, subjudul, penanda musim, sekuel dan simbol bermakna. Hindari pencocokan berdasarkan potongan judul, jarak ejaan atau nomor chapter saja.
- [x] Gunakan `Map` dari judul normal ke kumpulan sumber. Bandingkan hanya sumber dari host berbeda dalam kumpulan yang relevan. Jangan membuat semua pasangan dari seluruh koleksi. Satukan kandidat yang sudah berada dalam grup yang sama.
- [x] Sediakan hasil deterministik dengan alasan yang bisa diterjemahkan, misalnya “Judul sama” dan “Sudah terhubung”. Jika ada beberapa kandidat, tampilkan pilihan yang diurutkan menurut waktu baca. Jangan memilih pemenang dari urutan itu.

| Bukti atau keputusan | Perilaku |
| --- | --- |
| Kunci sumber sama | Gunakan identitas Y1 yang sudah ada |
| Dua sumber sudah dihubungkan pengguna | Tampilkan bersama otomatis, termasuk kunjungan baru |
| Pengguna pernah menolak atau memisahkan pasangan | Sembunyikan saran otomatis. Pengguna bisa meninjau ulang secara manual |
| *Solo Leveling* dan *SOLO   LEVELING* di dua situs | Sarankan dan minta konfirmasi |
| *Solo Leveling* dan *Solo Leveling: Ragnarok*, atau *Season 1* dan *Season 2* | Tetap terpisah, tanpa saran berdasarkan awalan |
| *Solo Leveling* dan *나 혼자만 레벨업* | Cari dan hubungkan secara manual. Kedua judul dapat dipakai untuk mencari grup setelah terhubung |
| Dua situs memakai ID lokal atau slug yang sama | Abaikan kecocokan ID lintas domain |

**Batas identitas Y1.** Sebagian situs hanya menyediakan judul sebagai pembeda seri. Jika dua karya di satu host sudah berbagi satu `sourceSeriesKey`, Y2 tidak bisa memisahkan chapter lama secara andal. Tandai kasus ini sebagai keterbatasan dan jangan menebak dari urutan chapter.

**Keputusan otomatis.** Y1 belum menyimpan ID karya global yang dapat diverifikasi. Pada rilis pertama, hanya hubungan yang sudah dikonfirmasi yang berlaku otomatis. Jika kelak ada ID katalog tepercaya, evaluasi penyedia, jenis karya, konflik dan pilihan pengguna sebelum mengizinkan hubungan otomatis baru.

**Lulus bila** dua karya berbeda dengan judul persis sama selalu membutuhkan persetujuan. Kecocokan A dengan B dan B dengan C tidak pernah menambahkan C ke grup tanpa konfirmasi yang mencantumkan semua sumber terdampak.

### Catatan implementasi Y2.1

- `summarizeReadingSources(rows)` dipakai halaman Riwayat baca untuk mengelompokkan data Y1. Posisi dan judul sumber mengikuti kunjungan terbaru. Jika waktunya sama, urutan `chapterKey` menurun mengikuti indeks `recent` Y1.
- `buildReadingIdentity(rows, { works, dismissals })` bisa menerima seluruh riwayat atau hanya baris terbaru per sumber. Tiap elemen `works` berisi `{ workId, members }` dengan sumber utama di urutan pertama. Elemen `dismissals` berupa pasangan `[sourceA, sourceB]`. Kedua arah berlaku sama.
- `groupFor(sourceSeriesKey)` mengembalikan grup yang sudah dikonfirmasi (`linked`) atau sumber tunggal (`single_source`). Keanggotaan yang tumpang tindih atau tidak lengkap dibiarkan terpisah. Judul utama grup tetap stabil saat pengguna membaca di sumber lain.
- `candidatesFor(sourceSeriesKey)` mencari kecocokan saat dipanggil. Setiap hasil berisi grup tujuan, alasan `same_title` dan pasangan sumber `from` serta `to` yang judulnya cocok. Semua judul anggota dapat memicu saran. Judul lama yang sudah dikoreksi di sumber yang sama tidak digunakan. Satu penolakan antarsumber menahan saran untuk kedua grup.
- Tes aturan bisa dijalankan lewat `node tests/yomichi-identity.test.mjs`. Build, unit test, tes UI riwayat, IndexedDB dan navigasi Offline Reader lulus.

## Y2.2 — Simpan hubungan dan lindungi riwayat Y1

**Tujuan** — Simpan keputusan terpisah dari data chapter. Pengguna bisa mengoreksi hubungan kapan saja.

- [x] Naikkan versi IndexedDB `koma-yomichi` dari 1 ke 2 di `src/shared/yomichi-db.js`. Ubah `withHistory` agar migrasi bertahap memakai `oldVersion` dan transaksi hanya membuka store yang dibutuhkan. Pertahankan `chapters`, `deletions`, indeks Y1 serta semua URL, waktu dan kunci yang sudah ada.
- [x] Tambahkan store dan indeks di bawah. Instalasi baru membuat seluruh skema. Upgrade Y1 memulai semua sumber dalam keadaan terpisah. Hindari penyalinan riwayat ke database kedua.
- [x] Tutup koneksi pada `versionchange`. Tangani upgrade yang diblokir tab versi lama dengan petunjuk menutup atau memuat ulang tab tersebut dan tombol coba lagi. Jika transaksi gagal, batalkan seluruh operasi dan pertahankan data lama. Jangan mereset database untuk memulihkan kegagalan.
- [x] Pertahankan `saveReadingVisit`, `listReadingHistory` dan `listReadingSeries` dengan arti Y1. Tambahkan operasi baca gabungan untuk UI serta operasi hubungkan, tolak, pisahkan dan hapus. Pembacaan untuk tampilan mengambil chapter dan keputusan dari satu transaksi konsisten.

| Struktur | Isi dan fungsi |
| --- | --- |
| `works` | `workId` lokal acak dan `members` berupa daftar unik `sourceSeriesKey`. Indeks `multiEntry` unik pada `members` memastikan satu sumber hanya berada dalam satu grup. Sumber tunggal tidak perlu baris grup |
| `dismissals` | Kunci gabungan berisi dua kunci sumber yang diurutkan secara konsisten. Gunakan indeks pada masing-masing sisi agar keputusan bisa dibersihkan saat sumber dihapus. Tidak menyimpan salinan judul atau URL chapter |
| `chapters.bySourceTime` | Indeks gabungan `[sourceSeriesKey, lastReadAt]` untuk mengambil chapter terbaru per sumber. Pakai `openKeyCursor` dengan arah `nextunique` pada indeks `series` Y1 untuk membaca kunci sumber unik tanpa memuat semua chapter di popup |

**Aturan perubahan**

- [x] Hubungkan sumber tunggal atau grup yang sudah ada dalam satu transaksi `readwrite`. Baca ulang anggota dan keberadaan sumber saat konfirmasi. Jika tab lain mengubah cakupan, tampilkan ulang pratinjau. Operasi identik yang diulang aman. Pertahankan sumber yang memulai tindakan sebagai sumber utama, atau sumber utama grup asal bila sudah ada. Jika sumber utama keluar, pilih anggota pertama yang tersisa.
- [x] Jika satu pasangan lintas dua grup pernah ditolak, tahan saran seluruh penggabungan itu. Untuk menghubungkan secara manual, tunjukkan konflik dan minta persetujuan eksplisit sebelum membatalkan penolakan terkait. Judul alternatif hanya berlaku dalam grup yang dipilih.
- [x] Saat memisahkan satu sumber, simpan penolakan dengan setiap anggota yang ditinggalkan agar saran tidak langsung kembali. Bila tinggal satu sumber, bubarkan grup. Saat mengurungkan penggabungan, pulihkan hanya keputusan yang berubah. Pertahankan kunjungan yang terjadi setelah penggabungan.
- [x] Bedakan **Pisahkan sumber**, **Hapus riwayat sumber ini**, **Hapus riwayat seri di semua situs** dan **Hapus seluruh riwayat**. Tampilkan nama situs dan jumlah chapter yang terdampak sebelum penghapusan. Untuk tindakan grup, hitung penanda penghapusan Y1 sebelum membuka transaksi, lalu validasi ulang anggota di dalam transaksi.
- [x] Hapus data sumber, bersihkan keanggotaan dan penolakan terkait, serta tulis batas waktu per sumber secara atomik. Hapus semua juga membersihkan kedua store baru dan mempertahankan batas waktu global Y1. Timer lama tidak boleh menghidupkan kembali data. Menonaktifkan Yomichi atau menghapus situs kustom tetap mempertahankan riwayat.
- [x] Jika metadata berubah sehingga sebuah `chapterKey` berpindah `sourceSeriesKey`, cek apakah sumber lama masih punya chapter. Bersihkan relasi yatim bila sumbernya kosong. Hindari mewariskan keputusan secara diam-diam ke identitas baru.

**Lulus bila** upgrade dari profil Y1 yang sudah berisi dua edisi, dua host, pembacaan ulang dan penanda penghapusan mempertahankan semua data. Hubungkan → baca chapter baru → pisahkan mempertahankan seluruh URL beserta waktu terbarunya. Kegagalan transaksi dan dua tab yang berlomba tidak menghasilkan keanggotaan ganda.

### Catatan implementasi Y2.2

- `src/shared/yomichi-store.js` membuka IndexedDB versi 2 dan membuat indeks tanpa menulis ulang chapter Y1. Jika tab lama menahan koneksi, tutup atau muat ulang tab Koma lama lalu pilih **Coba lagi**. Pembaruan skema bisa selesai setelah tab itu ditutup. Operasi pengguna yang sudah gagal tidak dijalankan ulang secara diam-diam.
- `src/shared/yomichi-db.js` menyediakan `readReadingSnapshot()` untuk Riwayat baca dan `readReadingSnapshot({ latestOnly: true })` untuk ringkasan per sumber. Hasilnya berisi `rows`, `works` dan `dismissals` dari satu transaksi. Panggil `buildReadingIdentity(snapshot.rows, snapshot)` untuk menyusun tampilan. Gunakan data lengkap saat menghapus agar pengguna mengetahui jumlah chapter terdampak.
- `previewReadingLink(snapshot, from, to)` menerima dua kunci sumber. Tampilkan semua anggota `left` dan `right` serta pasangan `conflicts` sebelum keputusan. Panggil `dismissReadingLink(preview)` untuk menolak atau `linkReadingSources(preview)` untuk menyetujui. Bila ada konflik, minta persetujuan terpisah sebelum menyetel `overrideDismissals: true`. Konflik baru sejak pratinjau selalu memerlukan tinjauan ulang.
- `linkReadingSources` mengembalikan `{ work, undo }`. Simpan fungsi `undo` di memori halaman selama tindakan masih bisa diurungkan. Jika permintaan identik sudah berhasil di tab lain, nilai `undo` adalah `null`. Setiap penggabungan baru menghasilkan ID baru. Memanggil `undo()` mengembalikan grup dan penolakan sebelumnya tanpa mengubah chapter.
- `splitReadingSource(work, key)` menyimpan penolakan dengan semua anggota yang ditinggalkan. `deleteReadingSeries(key, rows, work)` menerima chapter sumber itu saja dan `null` untuk sumber tunggal. `deleteReadingWork(work, rows)` menerima semua chapter grup. `clearReadingHistory(rows)` menerima seluruh daftar. Dialog menampilkan situs dan jumlah chapter sebelum menghapus. Jika cakupan berubah, `YomichiStalePreview` meminta tampilan dimuat ulang. `YomichiDismissalConflict` menandai penolakan yang perlu dikonfirmasi.
- Tes Chrome menggunakan profil sementara. `tests/yomichi-db.mjs` mencakup upgrade Y1, dua tab, pembatalan transaksi dan penghapusan. `tests/yomichi-reader.mjs` memeriksa pemisahan setelah restart.

## Y2.3 — Pengelolaan di Riwayat baca

**Tujuan** — Pengguna dapat menyelesaikan seluruh alur dari **Popup → Riwayat baca**, termasuk untuk judul lama yang berbeda bahasa.

- [x] Perbarui `src/reader/history.js`, `src/reader/reader.css` dan `src/shared/i18n.js`. Pertahankan rute `#history`, tema, keyboard, bahasa Indonesia dan Inggris. Hindari sidebar baru.
- [x] Tampilkan **Tinjau kecocokan** pada baris yang punya kandidat. Sediakan **Hubungkan seri** lewat menu baris untuk mencari judul atau domain lain secara manual, termasuk pasangan yang pernah ditolak. Tampilkan semua anggota kedua sisi sebelum menyimpan.
- [x] Setelah terhubung, tampilkan satu baris per karya. Ambil judul dari sumber utama, posisi terakhir dari `lastReadAt` terbaru di seluruh anggota, dan nama situs dari chapter itu. Gunakan `chapterKey` sebagai pembeda urutan yang konsisten saat waktu sama. Membaca ulang chapter sebelumnya tetap memperbarui posisi.
- [x] Buka detail untuk melihat semua entri menurut waktu, filter per situs dan kelola sumber. Pertahankan bahasa, versi, chapter desimal dan spesial. Cari berdasarkan semua judul anggota dan host. Hitung entri berdasarkan URL tersimpan tanpa menyimpulkan jumlah chapter cerita yang unik.
- [x] Pertahankan validasi `readingUrl` dan host terhadap **sumber masing-masing baris chapter**. Saat tautan tidak aman, metadata tetap terlihat. Buka situs hanya saat pengguna memilih tautan. Jangan mengganti URL dengan URL anggota lain.
- [x] Perbarui pemeriksaan `previous` yang saat ini hanya membandingkan kunci chapter dan waktu. Perubahan keanggotaan dan penolakan harus terlihat meskipun chapter sama. Muat ulang setelah tindakan dan ketika tab aktif kembali, pertahankan filter, fokus dan daftar terbuka bila memungkinkan.
- [x] Sediakan **Urungkan** segera setelah menghubungkan. Simpan susunan anggota dan penolakan sebelumnya di memori tampilan sampai tindakan berikutnya atau tab ditutup. Validasi ulang sebelum memulihkan. **Pisahkan sumber** tetap tersedia setelah restart.

**Lulus bila** pengguna bisa menggabungkan dua sumber lama dari Y1 tanpa membaca ulang, menemukan grup lewat kedua nama, membuka edisi yang benar, mengoreksi kesalahan, serta menghapus satu sumber tanpa menghilangkan sumber lain atau koleksi offline.

### Catatan implementasi Y2.3

- Dari popup, buka **Riwayat baca**. Tombol **Tinjau kecocokan** muncul di samping seri dengan judul yang cocok di situs lain. Untuk beberapa kandidat, pilih satu dulu. Untuk judul lintas bahasa atau pasangan yang pernah ditolak, pilih **⋯ → Hubungkan seri** di baris yang judulnya ingin dipertahankan. Cari berdasarkan judul atau domain.
- `history-link.js` menampilkan sumber utama, sumber yang sudah terhubung dan seluruh sumber yang akan ditambahkan. Konfirmasikan ulang jika pernah memilih **Tetap terpisah**. Menekan Escape menutup dialog dan tidak menyimpan keputusan.
- `history.js` menyusun daftar dari satu snapshot lokal. Judul berasal dari sumber utama. **Buka chapter** mengarah ke URL kunjungan terbaru, termasuk saat membaca ulang. Klik judul untuk menyaring entri menurut situs dan membuka edisi tertentu. Setiap URL diperiksa terhadap host sumber aslinya.
- **Urungkan** memulihkan susunan dan penolakan sebelumnya tanpa menghapus kunjungan baru. Pilihan ini disimpan di memori sampai keputusan berikutnya atau sampai halaman ditutup maupun dimuat ulang. Setelah itu pilih **Kelola sumber → Pisahkan sumber**. Dialog di `history-manage.js` juga menangani penghapusan satu sumber, seluruh seri atau seluruh riwayat.
- `tests/yomichi-history-ui.mjs` menguji kontrol, bahasa, tema, keyboard, URL dan kegagalan penyimpanan. `tests/yomichi-cross-site.mjs` menguji empat situs dengan data lokal, judul Korea dan Inggris, perubahan di tab lain, filter, baca ulang dan pembatalan penggabungan. Petunjuk di popup masuk Y2.4.

## Y2.4 — Petunjuk kontekstual di popup

**Tujuan** — Saat pengguna membaca di situs kedua, tampilkan jejak bacaan di situs pertama tanpa menyela halaman manga.

- [x] Gunakan `loadSite()`, `siteVersion` dan `GET_STATE` di `src/popup/main.js`. Pertahankan izin situs, Yomichi aktif, pengecualian incognito dan status gagal simpan. Tunggu hasil `reading` Y1 yang valid. Jika popup dibuka terlalu dini, pengguna tetap bisa mengakses riwayat biasa.
- [x] Di popup extension, cari chapter tersimpan berdasarkan `readingUrl(tab.url)` lalu validasi judul dan label dengan hasil tab aktif. Untuk grup yang sudah dikenal, ambil entri terbaru dari **sumber lain**. Untuk sumber yang belum terkait, bandingkan ringkasan terbaru per sumber dengan aturan Y2.1. Abaikan hasil lama bila tab, URL, versi permintaan atau pengaturan berubah.
- [x] Bedakan “Mungkin seri yang sama” dari “Terakhir di situs lain”. Tampilkan domain, chapter dan waktu. Jika kandidat lebih dari satu, tampilkan jumlah yang perlu ditinjau. Gunakan tautan ke **Riwayat baca** dan tombol tinjau di baris terkait. Jangan menyertakan judul, URL bacaan atau kunci sumber pada alamat halaman extension.
- [x] Sesuaikan `src/popup/popup.html` dan `src/popup/popup.css` agar petunjuk ringkas tidak menutup sakelar atau tombol riwayat. Gunakan kembali area bacaan aktif. Kesalahan pencocokan tidak boleh memblokir popup atau pencatatan Y1.
- [x] Jalankan pencocokan saat popup atau riwayat dibuka dan setelah keputusan pengguna. Tidak ada pengamat baru di reader, pemindaian tiap scroll, pencatatan kedua, pengiriman riwayat ke halaman situs, izin tambahan atau layanan eksternal. Muat daftar saran setelah kontrol utama popup siap.

**Lulus bila** setelah berkunjung ke B, popup tetap bisa menunjukkan Ch. 67 di A meski entri terbaru sekarang dari B. Sesudah konfirmasi dan restart, chapter berikutnya langsung muncul pada grup yang sama. Ketika dinonaktifkan di B, Yomichi tidak memberi petunjuk kontekstual di sana.

### Catatan implementasi Y2.4

- Aktifkan Yomichi di kedua situs pada profil browser yang sama. Setelah lima detik membaca di tab aktif, buka popup Koma. Jika bacaan belum terkonfirmasi, tutup popup, lanjutkan membaca lalu buka kembali. **Riwayat baca** tetap tersedia.
- **Mungkin seri yang sama** menampilkan situs, chapter dan waktu baca untuk satu kecocokan judul. Jika ada beberapa grup, popup menampilkan jumlahnya. Pilih **Tinjau** untuk membuka tombol **Tinjau kecocokan** pada baris terkait. Tidak ada penggabungan otomatis.
- **Terakhir di situs lain** mengambil kunjungan terbaru dari anggota grup di host lain, termasuk jika pengguna membaca ulang chapter lama. Tombol **Riwayat baca** menuju judul grup. Keduanya membuka `reader.html#history` dan memakai `openerTabId` untuk menemukan baris. Kalau tab awal sudah tidak tersedia, daftar tetap bisa dibuka.
- `loadSite()` menunggu `GET_STATE` Y1. Popup memuat `popup-yomichi.bundle.js` hanya untuk bacaan yang berhasil disimpan. `readPopupReading()` mencocokkan URL edisi, judul, label dan identitas sumber di satu transaksi lokal. Grup yang sudah terhubung cukup membaca entri terbaru tiap anggota. Untuk sumber tunggal, popup membaca satu entri terbaru per sumber dan keputusan yang tersimpan.
- Popup membuang hasil yang terlambat saat tab, URL, akses atau pengaturan situs berubah. Perubahan hubungan di Riwayat baca mengirim sinyal kosong antarhalaman extension lewat `BroadcastChannel`. Tidak ada pengamat baru di halaman komik atau permintaan data ke katalog.
- Jalankan `node tests/yomichi-popup.mjs` setelah build untuk menguji popup Chrome, akses ke baris terkait, penolakan, penggabungan, dua bahasa, layar pendek dan kondisi saat permintaan masih berlangsung. `tests/yomichi-reader.mjs` juga membuka chapter berikutnya dan memeriksa petunjuk setelah restart Chrome.

## Y2.5 — Verifikasi dan kriteria rilis

- [x] Tambahkan `tests/yomichi-identity.test.mjs` ke `test:unit` dan `test`. Uji Unicode, judul pendek, angka, sekuel, judul lintas aksara, beberapa kandidat, urutan waktu sama, pembacaan ulang, penolakan, penambahan sumber ketiga dan konflik antarkelompok.
- [x] Perluas `tests/yomichi-db.mjs` dengan database v1 nyata, instalasi baru, upgrade tertahan, transaksi gagal, dua tab menghubungkan sumber yang sama, pisah setelah restart, hapus saat timer aktif dan pembersihan relasi. Bandingkan isi chapter dan data offline sebelum dan sesudah operasi.
- [x] Tambahkan `tests/yomichi-cross-site.mjs` dan `tests/yomichi-popup.mjs` ke `test:yomichi`. Gunakan profil sementara dan fixture lokal untuk skenario rilis, saran yang ditolak, hubungan manual lintas bahasa, dua edisi bernomor sama, perubahan tab saat popup memuat, penonaktifan situs dan penghapusan sumber.
- [x] Perluas `tests/yomichi-history-ui.mjs` dan tes popup untuk dua tema, dua bahasa, layar 320 piksel, nama panjang, keyboard, Escape, fokus setelah dialog, URL berbahaya dan tampilan dua tab setelah keputusan berubah. Pertahankan pengujian Y1 yang mengharuskan dua situs tetap terpisah sebelum konfirmasi.
- [x] Bandingkan minimal tiga pasang pengukuran dengan [hasil Y1.5](yomichi-y1-plan.md#y15--verifikasi-sebelum-rilis) di mesin dan skenario yang sama. Syarat saat baca dengan Yomichi saja tetap **0 permintaan jaringan tambahan, 0 pekerjaan OCR/AI, 1 penulisan chapter per kunjungan valid**, tanpa pesan atau observer tambahan di reader. Ukur juga waktu simpan worker karena indeks baru berada di luar pengukuran tab.
- [x] Ukur terpisah waktu kontrol popup siap, saran muncul dan daftar riwayat tampil pada koleksi simulasi kecil serta 1.000 sumber dengan 10.000 chapter. Catat median dan rentang, jumlah baris yang dibaca serta memori. Pastikan popup tidak memuat semua chapter. Laporkan hanya angka dan kategori tetap, tanpa judul, URL atau isi bacaan.

Jalankan setelah implementasi, dengan benchmark terpisah dari pengujian lain.

```powershell
bun run build
npm run test:unit
npm run test:yomichi
node tests/popup-performance.mjs
node tests/chapter-language.mjs
node tests/reader-page-rail.mjs
node tests/live-google-reader.mjs
node tests/live-ocr-resources.mjs
node tests/reader-drawer.mjs
npm run bench:yomichi
git diff --cached --check
```

**Urutan pengerjaan** — Y2.1 menetapkan aturan. Y2.2 menyimpan keputusan. Y2.3 merupakan versi pertama yang bisa dicoba dari Riwayat baca. Y2.4 membawa petunjuk ke popup. Y2.5 menguji keseluruhan alur sebelum rilis.

### Hasil Y2.5 — 28 Desember 2026

Seluruh skenario pada daftar verifikasi lulus. Pada percobaan awal, tes reader Chrome sempat kehabisan waktu saat navigasi dan gagal mendeteksi bacaan di dua tahap berbeda. Saat diulang terpisah dengan batas waktu yang sama, semua tahap lulus, termasuk fokus ulang dan kunjungan setelah restart. Penyebab pastinya belum terisolasi. Tes lintas situs mencakup penghapusan satu sumber setelah pemisahan dan memastikan dua edisi chapter 67 tetap bisa ditemukan.

#### Membaca tanpa terjemahan

Mesin dan skenario sama dengan Y1.5, Windows x64, Chrome 155.0.8059.40 headless dan Playwright Core 1.66.1. Tiga pasang profil baru, fitur mati dahulu lalu Yomichi saja. Tiap sesi mengulang 250 langkah scroll, 11 perpindahan chapter dan 3 kunjungan valid selama sekitar 25 detik. Benchmark berjalan terpisah dari tes lain.

| Ukuran | Y1.5 mati | Y1.5 aktif | Y2.5 mati | Y2.5 aktif |
| --- | ---: | ---: | ---: | ---: |
| Median waktu skrip tab (ms) | 18,90 | 142,10 | 19,87 | 150,25 |
| Rentang waktu skrip (ms) | 15,80–19,21 | 133,29–143,43 | 19,08–25,93 | 146,23–158,19 |
| Median heap akhir setelah GC (KiB) | 2.170 | 2.482 | 2.176 | 2.488 |
| Median perubahan heap per sesi (KiB) | +191 | +300 | +191 | +288 |

Selisih median aktif dan mati naik dari 123,20 menjadi 130,38 ms per sesi. Tiga pasangan belum cukup untuk mengaitkan kenaikan 7,18 ms dengan fitur tertentu. Median selisih heap akhir antarmode tetap 312 KiB. Di worker, sembilan pengukuran dari pembukaan IndexedDB sampai transaksi chapter selesai menghasilkan median **5,0 ms** (2,5–7,1 ms). Angka ini mengecualikan waktu tunggu baca dan konfirmasi tab. Y1.5 belum mengukur waktu worker.

Semua sesi aktif mencatat 0 permintaan jaringan tambahan, 0 pekerjaan gambar/OCR/AI, 3 pesan pencatatan, 3 konfirmasi dan 3 penulisan termasuk baca ulang. Puncak satu IntersectionObserver dan satu MutationObserver, keduanya berhenti setelah kunjungan terakhir. Kedua mode mencatat 22 pemeriksaan status offline, 88 pembacaan ikon lokal dan 0 pesan lain.

#### Membuka popup dan Riwayat baca

Tiga profil baru per ukuran dengan satu kandidat judul dan sepuluh chapter per sumber. Angka berupa median (minimum–maksimum). Waktu dihitung dari awal navigasi, sehingga waktu kontrol dan saran tidak dijumlahkan.

| Ukuran | 10 sumber / 100 chapter | 1.000 sumber / 10.000 chapter |
| --- | ---: | ---: |
| Kontrol popup siap (ms) | 48,0 (45,6–137,2) | 47,6 (44,5–48,7) |
| Saran tampil (ms) | 222,1 (211,2–249,5) | 359,4 (315,0–522,1) |
| Daftar riwayat tampil (ms) | 131,7 (128,5–135,1) | 500,7 (457,2–542,9) |
| Nilai chapter / kunci indeks di popup | 11 / 10 | 1.001 / 1.000 |
| Nilai chapter di riwayat | 100 | 10.000 |
| Heap JS popup setelah GC (KiB) | 2.063 (2.063–2.064) | 2.183 (2.183–2.183) |
| Heap JS riwayat setelah GC (KiB) | 2.201 (2.201–2.201) | 5.455 (5.454–5.603) |

Popup memeriksa satu URL aktif dan membaca satu entri terbaru per sumber. Jumlah pembacaan selalu sama untuk ketiga profil. Halaman riwayat masih memuat seluruh chapter. Pengukuran memakai dokumen popup hasil build di tab dengan jawaban tab aktif simulasi dan IndexedDB asli. Kontrol memakai tanda `koma-popup-controls-ready` sebelum sinkronisasi preferensi. Saran dan daftar dihitung pada frame pertama saat elemen memiliki ukuran. Heap mencakup lingkungan JS renderer, bukan seluruh proses Chrome. Waktu buka popup asli diuji terpisah lewat `tests/popup-performance.mjs`. Hasil lokal belum mengukur kelancaran situs publik atau penggunaan berjam-jam.

Ulangi semua pengukuran dengan `npm run bench:yomichi` atau hanya pengujian ukuran koleksi dengan `npm run bench:yomichi:scale`.
