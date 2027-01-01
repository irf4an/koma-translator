# Y9.5 — Validasi pemantauan chapter · 30 Desember 2026

## Cakupan yang direkomendasikan

Pertahankan pemantauan sebagai pilihan pengguna per seri. Tidak ada situs baru yang diaktifkan. Pada pengujian publik terbatas dengan `npm run test:yomichi:watch:public`, WEBTOON Inggris memverifikasi Tower of God episode 234 → 235 dan posisi terakhir 235. ManhuaPlus memverifikasi Tales of Demons and Gods 361.1 → 361.5. Ini hasil sampel pada waktu uji. Tidak ada polling berulang di situs publik.

- WEBTOON dapat menunjukkan lanjutan pada daftar paginasi. Pengumuman rilis perlu bukti ujung sebelumnya dan urutan lengkap yang terhubung. Halaman paginasi yang hanya membuktikan tetangga tidak memicu alarm rilis.
- ManhuaPlus hanya membuktikan Next. Setelah ditemukan, cek berkala menunggu progres berubah. Tidak ada jaminan notifikasi rilis.
- Sumber lain tetap memerlukan tab dan pemeriksaan manual. Kecepatan pemuatan tampilan dan kegagalan live reader perlu ditinjau sebelum memperluas rilis.

## Beban terjadwal

Jalankan `bun run build` lalu `npm run bench:yomichi:watch`. Skrip membuat extension uji sementara dengan modul worker dari sumber proyek. Chrome memakai profil terpisah untuk setiap ukuran, IndexedDB asli, 1.000 sumber dan 10.000 chapter. Resolusi domain publik diblokir. Jam, alarm, HTML dan API notifikasi disimulasikan. Uji alarm Chrome yang sebenarnya ada di `npm run test:yomichi:watch`.

Setiap hari simulasi dimulai dengan lompatan 24 jam sehingga semua pantauan terlambat. Satu putaran per seri, berjarak 61 detik simulasi pada domain yang sama. Hari pertama menetapkan ujung episode 10, hari kedua menambahkan 11, hari ketiga mengulang daftar yang sama. Tabel menjumlahkan tiga gelombang ini. Beban nyata dengan interval 12 jam dapat menghasilkan lebih banyak pemeriksaan.

| Pantauan | GET | Byte HTML | Transaksi worker termasuk verifikasi tes | Putaran | Waktu putaran total (ms) | Pemberitahuan |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 0 | 0 | 12 | 3 | 45 | 0 |
| 1 | 6 | 3.328 | 30 | 3 | 359 | 1 |
| 20 | 120 | 66.945 | 543 | 60 | 3.003 | 20 |
| 100 | 600 | 336.020 | 2.703 | 300 | 18.308 | 100 |

Tidak ada pemindaian massal tabel chapter atau pemberitahuan berulang. Pada 0 pantauan tes sengaja memanggil tiga putaran kosong dan memeriksa alarm tetap kosong. Pada 100 pantauan rata-rata 61 ms waktu berlalu per putaran termasuk operasi asinkron lokal. Angka ini tidak mengukur CPU, RAM seluruh browser atau latensi internet. Setelah profil 100 pantauan dibuka kembali dengan jam maju satu minggu, badge kembali ke 100 tanpa GET atau notifikasi tambahan. Jadwal pertama dipulihkan satu menit kemudian.

Worker memproses paling banyak satu entri per domain dalam satu putaran. Penjadwalan dan pembaruan badge untuk hasil terjadwal dilakukan sekali di akhir putaran. Filter rak hanya memuat kunci pantauan yang diminta dalam transaksi yang sama dengan ringkasan.

## Perbandingan lokal dengan catatan Y7

Median dari `npm run bench:yomichi` dibandingkan dengan [hasil Y7](yomichi-y7-plan.md) dari sesi sebelumnya. Kondisi mesin antarwaktu tidak dikontrol. Hasil ini tidak memisahkan pengaruh perubahan kode dan beban mesin.

| Pengukuran | Y7 | Y9.5 |
| --- | ---: | ---: |
| Skrip replay scroll aktif | 190,32 ms | 249,33 ms |
| Heap pembaca setelah GC | 2.603 KiB | 2.657 KiB |
| Simpan kunjungan | 7,7 ms | 14,1 ms |
| Semua riwayat | 344,6 ms | 884,7 ms |
| Saran popup | 554,6 ms | 1.291,1 ms |
| Lanjut baca | 281,9 ms | 828 ms |
| Heap rak setelah GC | 3.416 KiB | 3.447 KiB |
| Cari lanjutan | 61,3 ms | 69,5 ms |
| Periksa ulang | 48,8 ms | 45,2 ms |

Tiga pasang replay masing-masing 250 langkah scroll dan 11 rute menghasilkan nol request jaringan worker, pesan tambahan, scan daftar dan pekerjaan terjemahan. Di koleksi 1.000 sumber, rak membuka 50 kartu dalam dua transaksi tanpa membaca nilai chapter. Popup siap menerima input pada median 506,7 ms, saran siap 1.291,1 ms. Pencarian dan pemeriksaan ulang masing-masing menggunakan dua GET lokal, 1.045 byte dan empat pembacaan chapter per kunci. Scan template 261, 435 dan 1.000 chapter memerlukan median 136,1, 125,9 dan 301,8 ms.

## Regresi

Build, tes unit, bahasa chapter, paritas OCR dan drawer lulus. Seluruh skrip Yomichi lulus dalam rangkaian gabungan. Tes Sites sempat kehabisan waktu menunggu penyimpanan kunjungan saat tes lain berjalan dan lulus ketika diulang. Tes Watch menggunakan API desktop tiruan. Tampilan Windows belum diverifikasi.

Tes standar `node tests/live-google-reader.mjs` berhenti dua kali di skenario BYOK pertama dengan dua prefetch dari tiga yang diharapkan. Untuk melihat seluruh hasil, skrip dijalankan di memori dengan pelaporan kegagalan per skenario, tanpa mengubah assertion. Sebanyak 37 dari 40 skenario lulus, termasuk seluruh skenario Google. Kegagalan muncul di `byok`, `llm:rebind` dan `llm:lateCache`. Pada uji ulang terpisah ketiganya lulus di Y9.5. Sumber commit 595dbb2 gagal pada `byok` dan lulus pada dua kasus lain. Ini menunjukkan variasi waktu, belum membuktikan penyebab dua kegagalan lainnya. Masalah prefetch Google yang tercatat pada Y7 tidak muncul pada putaran ini. Tidak ada perubahan pada penjadwalan OCR atau penerjemahan.
