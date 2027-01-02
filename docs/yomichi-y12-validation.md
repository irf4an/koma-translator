# Yomichi Y12 — Validasi Daftar, Rak dan Fokus

1 Januari 2027 · Chrome terisolasi di Windows · [Rencana implementasi](yomichi-y12-plan.md)

## Cakupan Y12.1–Y12.3

Jalur masuk tetap `src/reader/reader.html#history`. Jika belum ada preferensi dan sudah ada seri, Lanjut baca terbuka lebih dulu. Pilihan Semua riwayat tetap dihormati. Popup dapat menyorot seri tertentu, dan notifikasi membuka filter pembaruan. Pengaturan desktop dan privasi tersedia lewat lonceng. Pada fase pertama, skema IndexedDB masih v8.

## Uji interaksi

Jalankan `bun run build`, lalu `node tests/yomichi-shelf-ui.mjs`. Untuk menyimpan tangkapan layar, arahkan variabel lingkungan `YOMICHI_SHOTS` ke folder uji. Tes memakai enam seri contoh, data IndexedDB lokal dan navigasi extension yang sebenarnya, tanpa memerlukan situs manga aktif.

- Dandadan di MangaFire 254 dan Kiryuu 253. Enter membuka pilihan sumber, Escape mengembalikan fokus. Menetapkan 253 mempertahankan kedua sumber.
- Chainsaw Man menyimpan halaman 10/26. Tombol melanjutkan bacaan menyebut halaman 10.
- Peristiwa pembaruan progres saat kontrol situs aktif mempertahankan sumber yang dipilih dan fokus. Pencarian, posisi gulir dan tombol asal dipertahankan ketika kembali dari Fokus.
- Tidak ada luapan horizontal pada sampel Daftar dan Fokus di lebar 320, 390, 768, 1024 dan 1440 CSS px. Ini pengujian viewport Chromium, belum mencakup perangkat sentuh fisik atau pembaca layar.
- Tes Riwayat lama memilih Semua riwayat secara eksplisit. Uji terkait mencakup popup, penyimpanan, tautan sumber, padanan, pemilihan chapter, penemuan, pemulihan posisi, pantauan dan notifikasi.

## Pengukuran lokal

`npm run bench:yomichi:scale` mengukur waktu dari navigasi sampai frame pertama berisi daftar. Tiga profil per ukuran dengan versi data awal dan isi posisi yang berbeda. Angka di bawah adalah median pada pengukuran awal dan pengukuran akhir. Beban komputer dan waktu pembukaan Chrome berubah antarsesi. Jangan menafsirkan selisih waktu sebagai jaminan percepatan.

| Sumber | Chapter | Awal | Akhir | Heap JS awal / akhir |
| --- | --- | --- | --- | --- |
| 10 | 100 | 187,3 ms | 80,6 ms | 2.598 / 2.610 KiB |
| 1.000 | 10.000 | 188,6 ms | 109,9 ms | 3.309 / 3.339 KiB |

Pada kedua ukuran, pengujian Lanjut baca mengonfirmasi satu transaksi awal, paling banyak 50 seri yang ditampilkan, tanpa pembacaan isi chapter secara massal. Kontrol pantauan dibuat saat membuka detail. Tidak ada pengujian jaringan publik dalam fase ini.

## Cakupan Y12.4–Y12.6

Jumlah pada Dipantau dan Chapter baru memakai kunci sumber dari pantauan dan indeks `unseen`. Setiap grup riwayat hanya dihitung sekali. Pencarian menampilkan jumlah hasil sendiri dan tidak mengubah hitungan tab. Membuka Rak, Daftar atau Fokus tidak menandai rilis sebagai dilihat dan tidak memberi persetujuan cek otomatis.

Di Fokus, pilih sumber pantauan untuk melihat kemampuan situs, status, kendala dan pemeriksaan terakhir yang berhasil. Pilihan ini tidak menetapkan posisi utama. Pengaturan seri menyediakan pemilih sampul lokal, opsi deteksi akhir jika tersedia, serta padanan chapter dan pengelolaan sumber pada seri gabungan. Akses Semua riwayat tetap tersedia.

### Sampul dan privasi

- Preferensi `yomichi.shelfLayout` disimpan terpisah dari `yomichi.historyView`. Rak dan Daftar berbagi kontrol. Rak memakai sampul 2:3 atau monogram dan judul. Gambar dimuat dekat viewport dan URL objek dilepas setelah pemuatan atau ketika elemen dilepas.
- Migrasi v8 ke v9 menambahkan `covers` di IndexedDB Yomichi. Setiap gambar terkait kunci sumber tempat sampul disimpan. Rak mengutamakan gambar dari sumber posisi aktif. Setelah pemisahan, setiap sumber tetap memiliki sampulnya sendiri. Menghapus sumber atau seluruh riwayat menghapus salinan terkait dari Yomichi. Offline Library tidak dibuka.
- Batas thumbnail WebP 240 × 360 piksel dan 64 KiB. Maksimum 120 gambar atau 7,5 MiB isi berkas. Saat penuh, sampul otomatis tertua diganti lebih dulu. Jika semuanya pilihan pengguna, hapus satu sampul sebelum menambahkan yang baru. Pemilih menerima JPEG, PNG atau WebP di bawah 10 MiB. Penghapusan sampul mengosongkan slot sehingga kunjungan berikutnya bisa mengisinya lagi.
- Y12.9 mengisi slot kosong dari halaman seri aktif. Riwayat lama diperiksa ulang saat pengguna mengunjungi halaman seri. Jika seri belum dibaca, service worker menahan maksimal 12 kandidat dalam memori selama paling lama 10 menit. Jika worker berhenti sebelum pembacaan terkonfirmasi, kunjungi halaman seri lagi. Membuka chapter secara langsung tanpa halaman seri tidak memicu pencarian halaman atau pengunduhan panel.
- Kecocokan memerlukan judul dan bukti seri dari ID, rute atau tautan chapter aktual. Untuk WeebCentral, URL chapter yang dibaca harus muncul di daftar yang dimuat. Bila tersembunyi, buka daftar lengkap. Situs manual perlu terdaftar, diberi izin dan mengaktifkan Yomichi. Struktur yang tidak dikenal, gambar ambigu dan CDN yang belum didukung bisa tetap menampilkan monogram.
- Rak dapat menampilkan sampul milik sumber lain dari seri yang sudah digabungkan jika sumber aktif belum memiliki sampul. Thumbnail tetap disimpan satu kali pada sumber asal. Pemisahan mengakhiri peminjaman. Penautan sumber dan posisi baca tidak berubah.
- Gambar yang bisa dibaca oleh kanvas menggunakan piksel lokal. Tiga izin HTTPS tambahan berlaku untuk `s.mfcdn.nl`, `temp.compsci88.com` dan `oni.ntr-files.online`. Worker hanya menerima pola URL poster situs terkait. Ukuran unduhan dibatasi 4 MiB dengan waktu tunggu 6,5 detik, tanpa cookie, pengalihan, atau referrer. Tidak ada pemanggilan otomatis ke katalog dari Rak.
- **Cari sampul** mengirim judul yang terisi ke AniList setelah konfirmasi pencarian. Batas delapan entri per dialog. Gambar pratinjau hanya berasal dari CDN AniList dengan batas unduh 4 MiB per gambar. Menyimpan hasil memeriksa ulang waktu kunjungan dan ketersediaan slot sampul pada transaksi yang sama.

### Uji Y12.9

Pengujian publik dilakukan dengan kode ekstraksi pada halaman asli. Untuk tiga gambar lintas domain, URL dari halaman dibuka langsung di browser uji dan diproses dengan fungsi unduh serta konversi yang sama. Data hasilnya kemudian diuji di profil Chrome terisolasi dengan enam catatan riwayat uji. Seluruh thumbnail tampil di Rak. Pengujian terpisah ini belum membuktikan alur ekstensi penuh pada setiap situs publik atau pada profil Helium pengguna.

| Halaman seri | Bukti gambar | WebP lokal |
| --- | --- | --- |
| [MangaFire](https://mangafire.to/title/3r5x9-dandadann) | Poster utama berlabel dan CDN MangaFire | 240 × 360 |
| [WeebCentral](https://weebcentral.com/series/01J76XYEMWA55C7XTZHP1HNARM/Dandadan) | ID seri pada nama gambar dan tautan chapter | 240 × 360 |
| [Comix](https://comix.li/title/9lne5-50-ways-to-dump-the-psychopathic-mastermind) | Poster seri, gambar dari srcset | 220 × 330 |
| [Kiryuu](https://v8.kiryuu.to/manga/dandadan/) | Gambar berlabel sesuai og:image | 229 × 360 |
| [MangaKatana](https://mangakatana.com/manga/dandadan.25818) | Gambar AVIF dari picture sesuai og:image | 228 × 360 |
| [MangaOni](https://manga-oni.com/manga/dandadan/) | Slug seri dan CDN MangaOni | 229 × 360 |

`tests/yomichi-auto-covers.mjs` menjalankan extension dengan respons HTTP lokal untuk menguji izin CDN, pemrosesan di worker, pembacaan pertama, riwayat lama, JSON-LD situs manual dan kunjungan ulang tanpa unduhan tambahan. `tests/yomichi-shelf-layout.mjs` menguji peminjaman sampul lintas situs dan pemisahan.

Poster yang belum selesai dimuat diberi waktu hingga 6,5 detik. Yomichi memeriksa kembali kandidat setelah pemuatan dan mengabaikannya jika URL berubah. Pemeriksaan tidak memulai pemuatan gambar pada halaman. Tes mencakup gambar lambat, perubahan URL, dua gambar yang sama-sama memenuhi syarat dan gambar dalam daftar chapter.

Uji `npm run bench:yomichi:shelf` pada 1 Januari 2027 dengan profil terisolasi memberi hasil berikut. Waktu merupakan satu pengukuran per ukuran koleksi dan bergantung pada kondisi perangkat.

| Sumber | Thumbnail yang dibaca saat dibuka | Transaksi awal | Baris pertama siap | Thumbnail yang dibaca saat refresh tanpa perubahan |
| --- | --- | --- | --- | --- |
| 10 | 8 dari 10 | 2 | 319 ms | 0 |
| 1.000 | 8 dari 120 | 2 | 462 ms | 0 |

Perubahan satu posisi memperbarui satu baris dan membaca satu sampul. Pergeseran gulir saat kembali dari Fokus sebesar 0 piksel pada kedua ukuran.

### Bukti pengujian

- `tests/yomichi-shelf-covers.mjs` memakai respons katalog lokal untuk memeriksa pengiriman judul, pembatalan, judul alternatif, pratinjau, hasil ambigu, penolakan host gambar asing dan perlindungan pilihan lokal di tab lain.
- Uji terpisah di Chrome dengan profil sementara dan lima entri contoh menghubungi AniList langsung. Empat kueri unik menghasilkan tiga gambar untuk empat entri, termasuk dua entri dengan judul yang sama. Keempat thumbnail tampil setelah halaman dimuat ulang. Satu judul tanpa hasil mempertahankan monogram.
- `tests/yomichi-shelf-layout.mjs` memakai 53 sumber dan 52 seri. Dua sumber Dandadan di luar 50 baris awal dihitung sebagai satu pembaruan. Uji mencakup pencarian, ganti tampilan, muat ulang, sampul lokal, pemisahan, hapus, navigasi keyboard dan lima lebar viewport dari 320 sampai 1440 piksel tanpa permintaan HTTP dari koleksi.
- `tests/yomichi-covers-db.mjs` memeriksa migrasi, penolakan URL salah dan data usang, batas ukuran, penggantian saat penuh, perlindungan pilihan pengguna, simulasi kegagalan kuota, pemulihan dan penghapusan.
- `tests/yomichi-covers-public.mjs` dijalankan terpisah dengan profil Chrome sementara dan izin Kiryuu pada salinan manifest uji. Riwayat awal disiapkan untuk tes. Dokumen publik dan gambar lokal situs dimuat dengan skrip situs diblokir. Uji mengonfirmasi thumbnail dari halaman Kiryuu masuk ke penyimpanan melalui extension dan tampil di Rak. Judul berbeda dan rute chapter ditolak.
- Pengujian terkait meliputi Daftar dan Fokus, riwayat, padanan, perpindahan situs, pantauan multisitus, badge, pemeriksaan terjadwal dan pencabutan akses. Uji skala 10 dan 1.000 sumber tanpa sampul mempertahankan satu transaksi awal di Lanjut baca dan batas 50 seri. Pengukuran lengkap koleksi bergambar masuk Y12.8.
- Pemeriksaan Impeccable menandai bayangan tepi sampul sebagai aksen samping. Efek tersebut dipertahankan untuk meniru punggung buku pada monogram. Temuan lain mengenai font, palet dan prototipe berasal dari desain sebelumnya.

## Y12.7 · Interaksi dan aksesibilitas

Jalankan `node tests/yomichi-shelf-access.mjs` sesudah build. Pengujian memakai Chrome terisolasi, dua judul termasuk judul panjang tanpa spasi, serta riwayat lokal. Tes ini juga terdaftar dalam `npm run test:yomichi`.

- Dari awal halaman, Tab mencapai tautan pustaka, lonceng, pencarian, empat bagian dan sakelar tampilan. Space mengubah tata letak, Enter membuka Fokus dan Escape mengembalikan fokus ke tombol semula. Nama tombol kembali mengikuti Daftar atau Rak. Menu notifikasi dan dialog yang terbuka dapat ditutup lebih dulu.
- Hasil visual pencarian berubah langsung. Satu area status terpisah mengumumkan jumlah hasil setelah jeda 250 ms. Empat perubahan cepat menghasilkan satu pembaruan teks status. Pengujian ini memeriksa DOM dan fokus keyboard. Pembacaan suara oleh perangkat lunak pembaca layar belum diuji.
- Chrome dengan zoom 200% pada jendela 1280 × 800 menampilkan Rak dan Fokus tanpa luapan horizontal. Pada simulasi sentuh 320 px, kontrol navigasi, lonceng dan tombol seri yang terlihat di Rak berukuran minimal 44 × 44 CSS px. Belum ada pengujian di ponsel fisik.
- Keempat tema diperiksa dalam bahasa Indonesia dan Inggris di lebar 320, 390, 768, 1024 dan 1440 CSS px. Pengujian memeriksa Daftar, Rak, Fokus dengan pengaturan terbuka, teks kosong atau terpotong pada kontrol, serta pengurangan gerak. Tidak ada luapan horizontal pada sampel ini.
- Kontras dihitung dari token warna yang dimuat Chrome. Pasangan teks meliputi tinta utama, teks sekunder dan aksen pada kertas, permukaan, latar lembut dan latar pilihan. Kontrol membandingkan tinta dengan warna primer, kertas dan permukaan. Nilai ini mencakup kombinasi yang diuji saja.

| Tema | Kontras teks minimum | Kontras penanda minimum |
| --- | ---: | ---: |
| Matcha | 6,74:1 | 11,36:1 |
| Koma Pop | 6,78:1 | 11,69:1 |
| Taro | 7,40:1 | 7,56:1 |
| Tangerine | 6,51:1 | 8,09:1 |

## Y12.8 · Pembaruan koleksi

Daftar dan Rak mempertahankan baris berdasarkan identitas seri beserta data yang dipakai tindakannya. Perubahan posisi, padanan, izin, status pantauan, hasil pemeriksaan atau sampul menentukan kontrol mana yang diperbarui. Saat hanya sumber lain yang berubah, panel aktif beserta pilihan situsnya tetap terpasang. Data di luar hasil yang dimuat tidak dipertahankan dalam cache baris. Hasil pembacaan lama tidak boleh mengganti pencarian terbaru.

`npm run bench:yomichi:shelf` membuka Rak di 1024 × 620, dengan sepuluh chapter per sumber dan hingga 120 thumbnail WebP lokal. Gambar di sekitar viewport dibaca bersama dalam satu transaksi. Uji membandingkan pembaruan tanpa perubahan dengan perubahan satu posisi, menghitung elemen DOM yang dilepas, mengukur posisi gulir sebelum dan sesudah Fokus, lalu mengganti kueri dan filter dengan cepat. Setiap ukuran memakai satu profil baru.

### Pengukuran ulang

Pengukuran berikut memakai profil Chrome baru. Daftar memakai median dari tiga profil dengan skema awal v3, v4 dan v5 seperti pada fase pertama. Angka pembanding diambil dari catatan akhir Y12.1–Y12.3 di atas. Pengukuran pertama Y12.8 saat tes Chrome lain berjalan menghasilkan 232,8 dan 220,7 ms. Pengukuran ulang dilakukan sesudah proses tersebut selesai. Selisih kecil antarversi tidak cukup untuk menyimpulkan perubahan kecepatan.

| Sumber | Chapter | Median Daftar sebelumnya | Median Daftar Y12.8 | Heap JS sebelumnya / Y12.8 |
| --- | --- | ---: | ---: | ---: |
| 10 | 100 | 80,6 ms | 85,8 ms | 2.610 / 2.668 KiB |
| 1.000 | 10.000 | 109,9 ms | 109,0 ms | 3.339 / 3.456 KiB |

Daftar memakai satu transaksi awal dan merender maksimal 50 seri. Rak memakai satu transaksi ringkasan dan satu transaksi thumbnail. Tidak ada isi chapter yang diambil saat membuka koleksi. Waktu Rak diukur hingga frame pertama berisi seri, sebelum semua gambar selesai didekode.

| Sumber | Sampul dimuat / tersedia | Frame pertama Rak | Refresh tanpa perubahan | Satu posisi berubah | Pergeseran saat kembali |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10 | 8 / 10 | 151 ms | 16 ms | 22 ms | 0 px |
| 1.000 | 8 / 120 | 182 ms | 23 ms | 28 ms | 0 px |

Pada kedua ukuran, refresh tanpa perubahan memakai dua transaksi tanpa mengganti baris, melepas elemen atau membaca ulang sampul. Perubahan satu posisi memakai tiga transaksi, mengganti satu baris (23 elemen termasuk barisnya) dan membaca satu sampul. Uji `npm run bench:yomichi:groups` menghasilkan tepat 100 seri untuk satu, dua dan tiga sumber per seri, dengan median 2,7 ms, 3,0 ms dan 3,8 ms.

### Regresi dan audit akhir

- Lulus `bun run build`, `npm run test:unit`, `npm run test:yomichi` (31 skrip), `node tests/chapter-language.mjs` dan `node tests/reader-page-rail.mjs`. Pengujian mencakup riwayat kosong, satu dan banyak sumber, izin dicabut, kontrol pemulihan, perubahan judul, migrasi, penghapusan serta urungkan penggabungan.
- Beberapa percobaan awal berhenti di tes pembaca. Dalam satu pengukuran, timer menghasilkan kunjungan setelah 5.005 ms dan worker menerima pesannya 4.025 ms kemudian. Tes pembaca sekarang membandingkan stempel kunjungan dengan waktu penggantian slot untuk memeriksa tenggat asli 4.100 ms sesudah penggantian. Tes memberi maksimum 15 detik untuk konfirmasi dan 20 detik untuk operasi browser. Durasi minimum baca di extension tetap 5 detik. Seluruh rangkaian lulus dalam satu eksekusi setelah pengujian ulang.
- `impeccable detect --json --changed` melaporkan tujuh peringatan desain. Satu tentang jarak teks dalam prototipe, satu tentang font, satu tentang palet dan empat tentang aksen samping, termasuk efek punggung buku. Gaya Koma dipertahankan. Tinjauan tampilan menemukan tulisan `null` di Fokus pada bagian opsional yang kosong. Komponen kini mengabaikan bagian itu dan tes memeriksa teks yang ditampilkan.
- Tampilan desktop dan sempit diperiksa menggunakan fixture Chrome. Uji aksesibilitas mencakup simulasi perangkat dan pemeriksaan programatis. Belum ada uji pembaca layar, pengujian pada perangkat sentuh fisik atau sertifikasi WCAG.
