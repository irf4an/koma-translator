# Y11.8–Y11.12 — Pantauan situs dan sumber cadangan

Hasil 1 Januari 2027 di Windows. Pengujian ini melanjutkan [audit Y11.7](yomichi-y11-7-audit.md).

## Cara memakai

1. Di **Sites**, tambahkan `mangakatana.com` atau `manga-oni.com` jika belum ada. Izinkan akses dan aktifkan Yomichi. Terjemahan boleh tetap mati.
2. Baca satu chapter sampai masuk riwayat. Di **Riwayat → Lanjut baca**, buka detail seri dan mulai pantauan di sumber tersebut.
3. Buka daftar chapter seri di tab aktif agar Yomichi bisa memeriksa alamat daftar dan chapter acuan. Setelah terverifikasi, pilih **Aktifkan cek otomatis** di detail seri. Pantauan lama tidak berubah otomatis.
4. Tab situs boleh ditutup. Selama Chrome bisa menjalankan alarm, cek dijadwalkan sekitar 12 jam sekali (±15 menit). Hasil pertama menjadi acuan. Notifikasi rilis memerlukan rilis baru yang terverifikasi dan pengaturan notifikasi yang sesuai.

## Hasil dan batasan

- **Y11.8 MangaKatana** membaca tabel chapter seri. Nomor pada label harus sama dengan nomor di URL. Rekomendasi di luar tabel diabaikan.
- **Y11.9 MangaOni** memeriksa slug seri, label Capítulo, atribut nomor dan tautan reader. ID reader berbeda dari nomor chapter. Label Reciente pada tab dan judul tambahan sesudah nomor dapat dibaca. Edisi berwarna tetap memiliki slug sendiri.
- **Y11.10 WEBTOON** memakai RSS yang ditautkan oleh daftar seri tanpa filter. Pada Tower of God, saat episode 235 yang sudah diverifikasi masih terbaru, cek ulang memakai satu GET RSS. Dengan acuan 234, pengujian memakai RSS dan daftar HTML untuk memeriksa 235. Hasil HTML diverifikasi lagi setelah 24 jam. Jika RSS dan HTML bertentangan, Yomichi menunda pemberitahuan dan mencoba lagi tanpa feed tersimpan.
- **Y11.11 Sumber cadangan** menggunakan hasil pemeriksaan kurang dari 24 jam dari pantauan sekunder dalam grup yang sama. Padanan langsung untuk chapter acuan, izin sumber dan edisi harus masih berlaku. Jika sumber utama dijeda, gagal atau belum memberikan lanjutan, Lanjut baca dapat menampilkan chapter dari sumber cadangan beserta nama situsnya. Membuka lanjutan memeriksa ulang hasil. Progres dan sumber utama tidak dipindah otomatis.
- **Y11.12 Sites** menampilkan kemampuan tiap domain. **Cek otomatis** masih perlu diaktifkan per seri. **Hanya chapter berikutnya** berlaku untuk rute tertentu di ManhuaPlus. **Saat dikunjungi** mengandalkan halaman yang dibuka pengguna, termasuk MangaFire dan Weeb Central. **Belum terverifikasi** berarti belum ada kepastian dukungan pantauan untuk domain itu. Pemindai umum masih dapat bekerja saat situs dibuka.

## Validasi

| Situs | Sampel | Jumlah URL yang cocok antara tab dan pemeriksa HTML |
| --- | --- | ---: |
| MangaKatana | [Dandadan](https://mangakatana.com/manga/dandadan.25818) | 259 |
| MangaKatana | [Chainsaw Man](https://mangakatana.com/manga/chainsaw-man.21890) | 232 |
| MangaOni | [Dandadan](https://manga-oni.com/manga/dandadan/) | 261 |
| MangaOni | [Chainsaw Man Oficial Colored](https://manga-oni.com/manga/chainsaw-man-oficial-colored/) | 97 |

Uji situs publik memakai profil Chrome terisolasi dengan izin domain uji dan diulang setelah Chrome dibuka kembali. Tab seri ditutup sebelum pemeriksaan HTML. Untuk Dandadan, alarm dipercepat dengan riwayat uji chapter 254. Kedua situs menghasilkan lanjutan 255 dan chapter terbaru 257. Angka dapat berubah seiring pembaruan situs. Perubahan rilis dan pencegahan notifikasi ganda diuji memakai data terkontrol, tanpa menunggu publikasi chapter baru.

Sesudah `bun run build`, jalankan `npm run test:yomichi:katana-public` dan `npm run test:yomichi:oni-public` untuk mengecek situs publik. Untuk mengulang uji RSS WEBTOON dan cek tetangga ManhuaPlus, jalankan `npm run test:yomichi:watch:public`. Uji lokal ada di `node tests/yomichi-monitoring.test.mjs`, `node tests/yomichi-multi-watch.mjs` dan `node tests/sites.test.mjs`.
