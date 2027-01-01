# Y11 — Pantauan saat tab situs ditutup

[Panduan Y11.8–Y11.12](yomichi-y11-8-12-validation.md) mencakup MangaKatana, MangaOni, RSS WEBTOON, sumber cadangan dan indikator Sites.

[Audit Y11.7](yomichi-y11-7-audit.md) membandingkan 16 situs bawaan dan 7 situs tambahan, termasuk hasil pemeriksaan API dan RSS.

## Cara menggunakan

1. Tambahkan `v8.kiryuu.to` di Sites, izinkan akses dan nyalakan Yomichi. Terjemahan boleh mati.
2. Baca satu chapter sampai tercatat. Jika berpindah situs, pastikan sumber tertaut dan padanan chapter untuk edisi tersebut sudah sah. Nama seri saja tidak cukup.
3. Di Kiryuu, buka daftar seri dan pilih Chapters. Jika kartu lintas situs menawarkan **Pantau di situs ini**, klik untuk mulai pantauan saat kunjungan. Alternatifnya, di Riwayat → Lanjut baca, buka detail seri, pilih Kiryuu dan mulai pantauan. Bila perlu buka kembali Chapters pada tab aktif untuk memverifikasi alamat.
4. Pilih **Aktifkan cek otomatis** di kartu atau detail sesudah daftar terverifikasi. Pantauan lama tetap memakai pilihan sebelumnya. Chrome menjadwalkan cek sekitar 12 jam sekali (±15 menit) selama browser bisa menjalankan alarm. Izin notifikasi desktop terpisah. Gunakan Jeda, Matikan cek otomatis atau Berhenti untuk mengubah pilihan.

## Keputusan per sumber

Pengujian 30 Desember 2026 di profil Chrome terisolasi. Perintah `npm run test:yomichi:scheduled-public` mengakses situs publik secara eksplisit. Salinan manifest uji menyertakan akses Kiryuu untuk meniru pemberian izin Add Site. Manifest produk tidak berubah. Terjemahan dimatikan. Worker mengambil HTML publik tanpa cookie sesudah tab ditutup, tanpa mengikuti redirect. Perbandingan memakai urutan semua URL chapter yang terpasang di DOM, termasuk panel Chapters yang belum aktif.

| Sumber dan sampel | DOM dan worker | Ulang setelah restart | Keputusan |
| --- | --- | --- | --- |
| Kiryuu · Dandadan | 260 URL sama, 1.371.158 byte, 1.321 ms | 260 sama, 965 ms | Satu GET berkala setelah persetujuan |
| Kiryuu · Solo Leveling | 188 URL sama, 1.035.257 byte, 2.076 ms | 188 sama, 567 ms | Satu GET berkala setelah persetujuan |
| Weeb Central · Dandadan dan One Piece | HTTP 403 pada tab dan worker | HTTP 403 | Saat kunjungan bila daftar tersedia |
| WEBTOON · Tower of God | 9 URL sama, 44.722 byte, 1.153 ms | 9 sama, 1.687 ms | Kontrol halaman pertama, adaptor Y9 tetap berlaku |
| MangaFire | Tidak diuji ulang pada tahap ini | — | Saat kunjungan, pilih bahasa dan edisi bila nomor berulang |

Kiryuu memakai alamat HTTPS yang pernah dibuka dengan pola `/manga/<slug>/`. Bukti mengikat URL acuan lengkap termasuk ID, sumber, bahasa dan edisi. Adaptor versi 1 menerima hanya edisi bawaan tanpa parameter. Perubahan host, jumlah entri yang tidak cocok dengan Chapters, tautan terkunci, nomor ganda atau identitas meragukan tidak boleh mengirim notifikasi. Ketika struktur berubah, pantauan dapat dilanjutkan lewat kunjungan dan persetujuan ulang. Data tetap di IndexedDB v8.

Uji alarm nyata dengan riwayat uji Dandadan 254 dan tab situs tertutup memberi **lanjut 255** dan **terbaru 257** tanpa notifikasi awal. Waktu alarm dipercepat di profil uji. Perubahan dari 256 ke 257 diuji dengan respons terkontrol karena rilis baru tidak terjadi selama pengamatan. Pengujian Weeb Central tidak membuktikan dukungan daftar terpotong di worker. Tidak ada pengambilan halaman tambahan atau percobaan melewati verifikasi.


## Regresi dan performa

Build, unit test, chapter-language, reader-drawer dan 26 skrip test:yomichi lulus. Pada satu pengulangan publik, pemajuan alarm bertabrakan dengan pemasangan jadwal awal. Setelah tes menunggu jadwal asli dan memeriksa perubahan revisi serta kedua URL hasil alarm, pengulangan publik lulus. Pengujian tidak menunggu 12 jam atau menguji pengiriman desktop pada profil pengguna.

Tiga pasangan profil baru secara bergantian dengan salinan setara Y10.6 dan Y11 pada 1.000 seri dan 10.000 chapter. Waktu siap dalam ms (median dan rentang). Kolom heap memakai median KiB.

| Tampilan | Y10.6 | Y11 | Heap Y10.6 → Y11 | Transaksi keduanya |
| --- | --- | --- | --- | --- |
| Popup | 302 (279,2–516,8) | 339,7 (336,1–398,1) | 2312 → 2318 | 1 |
| Lanjut baca | 249,4 (186,4–278,5) | 196,7 (170–257,4) | 3295 → 3298 | 1 |
| Riwayat | 340,2 (283,3–448) | 328,7 (235,9–416,7) | 3241 → 3242 | 2 |

Median popup naik 37,7 ms, termasuk selisih 23,4 ms sebelum transaksi pertama. Rentang tumpang tindih. Sampel ini belum cukup untuk menentukan penyebab. Total 11 bundle bertambah 12.534 byte, termasuk 6.780 byte pada worker. Tes kunjungan memeriksa bahwa scroll tidak mengubah revisi pantauan.

Benchmark sinkronisasi badge 100 grup pada satu, dua dan tiga sumber menghasilkan median 9,2 ms (6,7–13,4), 9,5 ms (8,9–11,3) dan 14,3 ms (13,9–19,4). Pengujian ini mengukur indeks badge secara terpisah dari antrean jaringan.

Antrean WEBTOON terkontrol untuk 100 pantauan dalam 300 putaran menghasilkan 600 GET, 2.703 transaksi, nol pembacaan massal chapter dan 100 pemberitahuan pada kedua versi. Tanpa pantauan ada nol GET. Restart tidak memicu lonjakan atau duplikasi. Adaptor Kiryuu diuji terpisah dengan satu GET per pemeriksaan.

Waktu kumulatif antrean Y11 pada pengukuran awal 14.125 ms. Pengukuran berpasangan Y10.6 lalu Y11 menghasilkan 6.465 dan 10.747 ms. Urutan dibalik menghasilkan 11.058 ms pada Y11 dan 11.557 ms pada Y10.6. Selisih berubah arah sehingga belum dapat disimpulkan ada perlambatan konsisten atau jaminan kesetaraan.
