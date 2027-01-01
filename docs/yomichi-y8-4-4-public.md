# Y8.4.4 — Uji kompatibilitas situs publik

29 Desember 2026 · Chrome headless di Windows · build Y8.4.3

## Hasil tes ulang Y8.4.4a

Bagian berikut mencatat perubahan setelah perbaikan. Data Y8.4.4 di bawahnya dipertahankan sebagai acuan awal.

| Situs | Hasil pada halaman asli |
| --- | --- |
| MangaOni | 261 chapter Dandadan terdeteksi. Pratinjau Teach menunjukkan 261. Chapter 255 tersimpan di IndexedDB. |
| Kiryuu | 260 chapter sesudah tab Chapters dibuka. Muncul tombol lanjut ke 256 dari riwayat MangaOni. |
| MangaKatana | 259 chapter. Muncul tombol lanjut ke 256 dari riwayat MangaOni. |
| Aqua Manga | 435 chapter Eleceed sesudah Show all. Sebelum daftar dibuka, pemindaian belum lengkap. |
| Fire Force | 305 chapter dari tabel utama. Tautan berulang di luar tabel tidak ikut dihitung. Dukungan beranda ini khusus w1.fireforcemanga.org. |
| XComic | Pratinjau Teach pada halaman sumber menunjukkan 71 chapter, termasuk baris dengan volume. Deteksi tanpa Teach masih belum lengkap. |

Arah balik juga lolos. Dengan `node tests/yomichi-compat-public.mjs --kiryuu`, riwayat chapter 254 tersimpan dari Kiryuu. Di MangaOni dan MangaKatana muncul “Continue to Chapter 255” serta “Open Chapter 254”. Kedua arah memakai profil terpisah dan tidak mengisi basis data secara manual.

Perintah `node tests/yomichi-compat-public.mjs --oni` mengunjungi chapter 255 MangaOni, kemudian daftar Kiryuu dan MangaKatana. Skrip menunggu gambar potret berstatus complete dan memeriksa riwayat sebenarnya. Ukuran gambar dapat tersedia sebelum selesai dimuat. Pengujian ini memeriksa tombol yang muncul tanpa menekan tombol lanjut atau menyimpan pola Teach di situs publik. Pengujian klik, simpan pola, dan Undo memakai fixture lokal.

Untuk diagnosis tambahan, beberapa sesi Chrome terpisah memblokir aset media dan skrip pihak ketiga pada halaman daftar. Angka di tabel tes ulang diperiksa kembali dengan pemuatan biasa. Tidak ada pengambilan halaman latar atau perluasan izin pada manifest produk.

## Metode

25 host dicoba, termasuk 4 bawaan dan 21 tambahan. Chrome memakai profil sementara, build lokal dan dokumen jaringan asli. Salinan manifest mendapat izin untuk domain uji. Daftar situs tambahan dan fitur disiapkan lewat storage, jadi alur Add Site dan dialog izin tidak diuji. Yomichi aktif, terjemahan mati. Tidak ada riwayat buatan atau respons situs tiruan. Setiap proses menggunakan riwayat baru.

Pemindaian memakai pesan extension YOMICHI_SCAN_LIST. Jumlah tautan di DOM hanya indikator diagnostik. Tautan bisa tersembunyi atau berulang. Riwayat diperiksa di IndexedDB sesudah halaman mendapat fokus dan gambar dimuat. Tombol lanjutan diperiksa melalui accessibility tree. Uji Teach berhenti sebelum menyimpan pola.

## Halaman daftar

| Host | Sampel | Hasil |
| --- | --- | --- |
| mangakatana.com | Dandadan | 274–289 tautan berlabel, 0 entri |
| v8.kiryuu.to | Dandadan | 0 entri saat awal, 260 entri lengkap setelah klik Chapters. Teratas chapter 257 |
| manga-oni.com | Dandadan | 261 tautan berlabel, 0 entri |
| aquamanga.io | Eleceed | 0 entri, termasuk setelah membuka 435 tautan |
| rinkocomics.com | I Didn’t Particularly Want To Farm! | Chapter 1–4 terbaca, 3 terkunci, daftar parsial |
| xcomic.me | Tonari no Kurokawa-san | 71 tautan berlabel pada halaman sumber, 0 entri |
| w1.fireforcemanga.org | Fire Force | 312 tautan berlabel di beranda, status unsupported |
| www.webtoons.com | Tower of God | 9 entri, daftar parsial |
| www.viz.com | Dandadan | Tidak ada link bernomor yang terdeteksi, 0 entri |
| mangafire.to | Katabami to Ougon | Judul halaman generik tanpa tautan chapter terdeteksi. URL sampel belum dapat digunakan untuk menilai adapter |

## Uji baca dan pengingat

- Aqua Manga menyimpan Eleceed chapter 1 meski pemindaian daftar gagal.
- MangaKatana chapter 254 tidak tercatat. Saat pengulangan, hanya satu gambar berukuran 640 × 452 yang memenuhi batas awal. Belum bisa dipastikan halaman komik utama sudah dimuat. Skrip akhir menaikkan batas tinggi gambar menjadi 650 piksel.
- Kiryuu chapter 254 tidak tercatat meski jendela fokus, empat gambar besar terdeteksi dan gambar kedua berukuran 784 × 1145. MangaOni chapter 255 juga belum tercatat.
- Perpindahan MangaKatana → Kiryuu dan MangaOni, serta Kiryuu → MangaOni dan MangaKatana, tidak menghasilkan tombol lanjutan. Riwayat asal Dandadan kosong di kedua profil. Hasil ini belum mengisolasi perilaku pencocokan atau auto-merge. Uji ekspansi tab Kiryuu dilakukan terpisah.
- Fire Force chapter 303 dan XComic chapter 58 belum tercatat pada sesi ini. Pada Rinko chapter 3, skrip tidak merespons sehingga uji baca belum konklusif. Beberapa uji memakai Chrome bersamaan. Waktu pemuatan dan fokus dapat memengaruhi pengamatan.

## Uji Teach Yomichi

- MangaOni kembali ke pemilihan judul meski H1 berisi Dandadan. Parent memiliki kelas entry-header. Aturan elemen dekoratif di src/content/series-scanner.js mengecualikan header. Uji perbaikan pada heading seri tanpa menerima header navigasi.
- XComic menolak pola tautan. Semua 71 link memakai jalur chapter, tetapi 10 ID hanya berisi huruf. Aturan saat ini membutuhkan huruf dan angka sekaligus. Uji dukungan ID huruf dalam daftar satu edisi dengan nomor yang terlihat dan urutan terverifikasi.

## Kendala akses dan kesiapan halaman

- Timeout pada komiku.org, komiku.id, komikindo.ch, komikstation.co, westmanga.me, kiryuu.id, www.mangago.me, mangabuddy.com, www.mangaread.org, mangapill.com, mangadex.org dan mangakakalot.com.
- www.mangahere.cc mengembalikan 404 untuk URL sampel.
- komikcast.li dan mangaplus.shueisha.co.jp memberi HTTP 200 tetapi skrip tidak merespons selama masa tunggu.

Timeout awal 17 detik. Sebagian halaman dicoba ulang dengan timeout navigasi 26 detik dan menunggu aktivasi extension sampai 55 detik. Hasil tersebut berlaku untuk URL dan koneksi yang diuji. Tidak ada persentase kompatibilitas yang bisa digeneralisasi dari sampel ini.

## Cara mengulang

Jalankan dari akar repo. Skrip memakai Chrome lokal dan mengunjungi situs publik. Lihat daftar URL di tests/yomichi-compat-public.mjs. Set CHROME_PATH bila Chrome berada di lokasi lain.

```sh
bun run build
node tests/yomichi-compat-public.mjs --lists-only
node tests/yomichi-compat-public.mjs --lists-only --teach manga-oni.com xcomic.me
node tests/yomichi-compat-public.mjs --readers-only
node tests/yomichi-compat-public.mjs --kiryuu
```

Urutan data scan dan expanded adalah status, jumlah entri, kelengkapan, jumlah terkunci, dan label awal. Riwayat di log bersifat kumulatif dalam satu proses.
