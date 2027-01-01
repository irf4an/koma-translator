# Y10.1 — Bukti rilis lintas situs

Audit publik 30 Desember 2026. Prioritaskan pembaruan saat kunjungan di Y10.2. Weeb Central dan Kiryuu layak diuji lebih lanjut untuk HTML terjadwal. Belum ada perubahan izin, jadwal atau notifikasi.

## Pengukuran langsung

Satu tab privat browser, tanpa login. Untuk setiap URL seri di bawah, bandingkan DOM setelah render dengan GET terpisah dari halaman yang sama memakai fetch(location.href, { credentials: "omit", cache: "no-store" }) dan DOMParser tanpa menjalankan skrip respons. Keempat GET memberi HTTP 200. Ini sampel dari browser, belum membuktikan respons yang sama dari worker extension. Hitung tautan chapter pada seri terkait, tanpa menyimpan HTML, gambar atau isi chapter. Ulangi setelah tindakan di kolom terakhir.

| Sampel | HTML tanpa cookie | DOM awal | Setelah interaksi |
| --- | --- | --- | --- |
| [MangaFire · Dandadan](https://mangafire.to/title/3r5x9-dandadann) | 0, judul generik | 20 URL lokal setelah render, 257–252 lintas bahasa, abaikan tautan VIZ | English memberi 20 baris hingga 242, termasuk dua 257 dan dua 256. English + Official memberi 20 nomor unik 257–238. Ada tombol halaman 2. |
| [Weeb Central · Dandadan](https://weebcentral.com/series/01J76XYEMWA55C7XTZHP1HNARM/Dandadan) | 9 | 9, urutan 257–252 lalu 3–1 | Show All Chapters memberi 259 URL unik, 257–1 termasuk 40.5 dan 32.5, tanpa nomor ganda atau lompatan lebih dari satu. |
| [Kiryuu · Dandadan](https://v8.kiryuu.to/manga/dandadan/) | 262 tautan, termasuk pintasan 1.1 | 260 URL unik setelah normalisasi, hanya 1 tautan memiliki kotak tampilan | Chapters (260) memberi 261 tautan dengan kotak tampilan termasuk pintasan. Daftar 257–1.1 memiliki 260 baris, termasuk 19.5, 2.2, 2.1 dan 1.2. Tidak perlu pindah halaman. |
| [WEBTOON · Tower of God](https://www.webtoons.com/en/fantasy/tower-of-god/list?title_no=95) | 10 termasuk Read Episode 1 | 9 baris episode_no 653–645 dan pintasan 1 | Klik 2 memberi 9 baris 644–636 dan pintasan 1. Kontrol Next Page menuju halaman 11 dari halaman pertama. |

Tidak tampak indikator kunci pada tautan yang diperiksa. Akses reader tidak diuji. Nomor pecahan tidak terlihat pada sampel MangaFire dan WEBTOON. Jangan menganggap seluruh katalog mengikuti satu sampel.

## Identitas dan batas kemampuan

| Jalur | Kapan cek | Tujuan lanjut | Ujung dan rilis |
| --- | --- | --- | --- |
| MangaFire | Saat dikunjungi setelah render, manual bila varian belum jelas | ID seri 3r5x9, ID chapter opak. Pada English + Official, 254 (4n0z6mj) → 255 (k36jeok). Periksa filter bahasa dan tipe aktif karena URL chapter saja tidak membedakannya. | 257 (r0612m2) kandidat untuk filter tersebut saja. Jangan pakai daftar campuran atau HTML kosong. |
| Weeb Central | Saat dikunjungi, manual untuk membuka daftar penuh bila perlu | Ikat ID opak /chapters/ ke kontainer seri 01J76XYEMWA55C7XTZHP1HNARM. 254 → 255 ada di cuplikan. Jangan sambungkan 3 → 252. | 257 terlihat pada kedua tampilan. Enam baris teratas kandidat jendela terbaru bila batas blok dapat dibuktikan. Halaman berbahasa Inggris, edisi per baris belum terbukti. |
| Kiryuu | Saat dikunjungi setelah Chapters siap | Gunakan kontainer data-chapter-number. Pada chapter-254.845692, 845692 adalah ID. Pada chapter-1.1.147610, nomor tetap 1.1. 254 → 255 terlihat. | 257 di atas daftar. Judul menyebut Bahasa Indonesia meski html lang=en. Verifikasi bahasa dan edisi secara terpisah. Abaikan pintasan di luar daftar. |
| WEBTOON | Terjadwal pada jalur Y9 yang memenuhi syarat, juga saat dibuka manual | Ikat en dan title_no=95. Season 3 Ep. 234 → 235 memakai ID 652 → 653. Tampilan #652 pada Ep. 235 berbeda dari ID. | Halaman 1 menunjukkan kandidat 653. Halaman 2 tidak membuktikan ujung. Pertahankan batas Y9 untuk daftar parsial. |

[Audit Y8](yomichi-y8-4-4-public.md) melaporkan 0 entri awal Kiryuu dan 260 setelah klik. Tautan tersembunyi menjelaskan mengapa jumlah HTML dan hasil pemindaian tampilan bisa berbeda. Kali ini URL seri MangaFire berhasil dirender. Sesuai [validasi Y9](yomichi-y9-validation.md), bukti tetangga cukup untuk lanjut, belum cukup untuk alarm. Belum ada adapter terjadwal baru. Uji ukuran respons, izin dan kesetaraan parser worker sebelum mempertimbangkannya.

## Eksperimen dua waktu

Jalankan `node tests/yomichi-release-audit.test.mjs` atau `npm run test:unit`. Fixture memakai pola URL dan label minimal. Waktu pertama dan kedua sintetis, bukan dua rilis yang disaksikan langsung. Uji memanggil parseListEntry, listOrder, adjacent dan evaluateWatch. Pembentukan rantai hanya ada di tes, dengan asumsi sumber, varian dan posisi teratas sudah diverifikasi sebelumnya.

- T0 memakai 256–254, T1 memakai 257–255. WEBTOON memakai Ep. 234–232 lalu 235–233. Ujung lama harus tetap ada dengan ID dan posisi sama dalam urutan yang terhubung. T0 senyap, T1 layak diumumkan sekali, cek ulang senyap.
- Tolak versi ganda MangaFire, potongan 1–3 Weeb Central yang tercampur, pintasan Kiryuu, dan baris halaman kedua WEBTOON yang menyela daftar. Tolak juga kunci akses, URL ganda, lompatan, ID lama yang hilang dan halaman tanpa bukti posisi teratas.
- Tumpang tindih memungkinkan pembuktian perubahan tanpa seluruh arsip **jika** sumber menjamin urutan terbaru, tidak ada sisipan terlewat, dan varian konsisten. Satu kunjungan tidak membuktikan semua prasyarat itu. Jangan memotong daftar secara sembarang agar lolos. Jika ragu pertahankan titik pembanding terakhir dan hanya tawarkan tetangga terverifikasi.
