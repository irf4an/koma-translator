# Uji pengenalan teks di empat chapter

**Pertahankan pengenal v5 di Koma sambil menguji Small pada chapter Mandarin kedua.** Koma memakai detektor teks dan pengenal huruf terpisah. Pada percobaan ini detektor produksi tetap dipakai, termasuk v5 untuk Mandarin. Model pengenalan di ekstensi belum diganti.

## Lima kandidat utama

Setiap sel menunjukkan baris yang terbaca persis setelah normalisasi dan tingkat kesalahan karakter (CER). Lebih banyak baris tepat dan CER lebih rendah lebih baik.

| Pengenal | Korea | Jepang | Mandarin | Inggris |
| --- | ---: | ---: | ---: | ---: |
| v5 Koma | 90/92 · 0,81% | 81/97 · 4,49% | 44/53 · 3,97% | 84/85 · 0,19% |
| v6 Tiny | 0/92 · 105,14% | 1/97 · 84,94% | 45/53 · 5,05% | 79/85 · 1,73% |
| v6 Small | 0/92 · 101,08% | 82/97 · 4,04% | 50/53 · 2,17% | 85/85 · 0,00% |
| Qota INT8 | 89/92 · 1,08% | 78/97 · 5,39% | 41/53 · 6,14% | 84/85 · 0,19% |
| Qota FP16 | 89/92 · 1,08% | 78/97 · 5,39% | 40/53 · 6,86% | 84/85 · 0,19% |

Median waktu inferensi per baris dalam milidetik. Lebih rendah lebih cepat.

| Pengenal | Korea | Jepang | Mandarin | Inggris |
| --- | ---: | ---: | ---: | ---: |
| v5 Koma | 105,8 | 168,4 | 157,5 | 110,1 |
| v6 Tiny | 29,9 | 45,7 | 41,9 | 31,4 |
| v6 Small | 142,5 | 215,5 | 212,8 | 148,9 |
| Qota INT8 | 148,0 | 221,3 | 212,5 | 139,3 |
| Qota FP16 | 169,7 | 235,8 | 239,7 | 151,2 |

### Keputusan per bahasa

- **Korea.** Pengenal khusus Korea v5 paling akurat dan paling cepat di antara kandidat yang dapat membaca Hangul. Kedua varian Qota memperbaiki satu baris yang gagal pada v5 tetapi kehilangan dua baris lain. Tidak ada keuntungan akurasi dari FP16 pada sampel ini.
- **Jepang.** Pada 97 kolom vertikal, Small memperbaiki tujuh kolom dan kehilangan enam yang terbaca benar dengan v5. Selisih bersih satu kolom belum cukup untuk memilih Small. Beberapa kesalahan sama pada semua model, termasuk kana yang hilang dalam kolom rapat. Segmentasi dan pengemasan ulang kolom perlu diuji terpisah untuk menentukan penyebabnya.
- **Mandarin.** Small memperbaiki tujuh baris dan kehilangan satu. Dari 36 baris pada gambar 1–33, v5 membaca 32 dengan tepat dan Small 34. Dari 17 baris di gambar 34–48 yang juga memuat judul dan promosi, v5 membaca 12 dengan tepat dan Small 16. Sebagian besar kenaikan berasal dari bagian akhir. Tiny unggul satu baris atas v5 tetapi membuat 14 kesalahan karakter dibanding 11 pada v5.
- **Inggris.** Small memperbaiki satu baris dan mempertahankan 84 baris yang benar dengan v5. Tiny memerlukan sekitar 28% waktu v5 pada baris yang sama, dengan lima baris tepat lebih sedikit. Contoh masalah Tiny adalah huruf O yang terbaca sebagai angka nol. Jika prioritasnya kecepatan, uji lagi Tiny dengan font komik yang berbeda.

### Ukuran dan biaya inferensi

Tiga berkas v5 saat ini berjumlah 37,86 MB. Qota INT8 (15,33 MB) atau FP16 (13,42 MB) dapat memperkecil total berkas jika menggantikan ketiganya. Pada input Koma, Qota INT8 membutuhkan waktu sekitar 27–33% lebih lama per baris dibanding v5 dan FP16 sekitar 42–45% lebih lama, berdasarkan median rasio waktu berpasangan tiap bahasa. Hasil ini berlaku pada WASM CPU di mesin uji. Koma memuat pengenal sesuai kebutuhan sehingga penghematan ukuran berkas tidak langsung menjadi penghematan memori.

Small (21,16 MB) berpotensi menggantikan model multibahasa v5 (16,56 MB) untuk Jepang dan Mandarin dengan tambahan 4,60 MB. Jika hanya Mandarin beralih dan Jepang tetap memakai v5, kedua berkas perlu tersedia. Tiny (4,46 MB) dapat menghemat sekitar 3,39 MB jika menggantikan berkas khusus Inggris (7,86 MB).

## Uji tambahan Qota dengan lebar minimum 320

[Panduan Qota](https://huggingface.co/atonlee/Qota-OCR#onnx) menyarankan lebar minimal 320 piksel. Semua 239 tensor Koma yang lebih sempit diuji ulang dengan tambahan nol di sisi kanan hingga lebar 320. Sebanyak 88 tensor lain sudah cukup lebar dan hasilnya dipakai kembali. Pengemasan teks vertikal tetap mengikuti Koma. Uji ini hanya mengisolasi perubahan lebar, tanpa mencoba rotasi alternatif. Perbandingan waktu dengan dan tanpa tambahan lebar melibatkan sesi berbeda.

| Konfigurasi | Korea | Jepang | Mandarin | Inggris | Tepat | Kesalahan karakter |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v5 Koma | 90 | 81 | 44 | 84 | 299/327 | 35 |
| Qota INT8 · lebar Koma | 89 | 78 | 41 | 84 | 292/327 | 46 |
| Qota INT8 · min. 320 | 90 | 81 | 42 | 84 | 297/327 | 39 |
| Qota FP16 · lebar Koma | 89 | 78 | 40 | 84 | 291/327 | 48 |
| Qota FP16 · min. 320 | 90 | 81 | 42 | 84 | 297/327 | 38 |

Tambahan lebar membuat Qota menyamai jumlah baris tepat v5 pada tiga bahasa. Dua baris selisih bersih berasal dari Mandarin. Median waktu untuk seluruh sampel dengan lebar minimum 320 mencapai 240,1 ms pada INT8 dan 271,3 ms pada FP16. Jika prioritasnya mengurangi ukuran unduhan, Qota layak diuji lagi pada chapter lain. Untuk pembaca langsung, pertahankan v5 dahulu.

## Uji tambahan v6 Medium

Medium (76,55 MB) membaca 52 dari 53 baris Mandarin dengan tepat. Pada 36 baris pertama di gambar 1–33, Medium mencapai 35 baris tepat. Pada bagian akhir, seluruh 17 baris tepat. Beban inferensinya tinggi untuk pembaca langsung.

| Bahasa | v5 tepat | Medium tepat | CER Medium | Median v5 | Median Medium | Median rasio Medium / v5 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Korea · kontrol tanpa dukungan Hangul | 90/92 | 0/92 | 100,81% | 59,6 ms | 374,6 ms | 6,32× |
| Jepang | 81/97 | 81/97 | 4,04% | 90,4 ms | 548,4 ms | 6,10× |
| Mandarin | 44/53 | 52/53 | 0,36% | 82,9 ms | 509,7 ms | 6,13× |
| Inggris | 84/85 | 85/85 | 0,00% | 54,1 ms | 388,1 ms | 6,93× |

Medium diuji terpisah bersama v5 pada seluruh 327 baris. Keluaran v5 setelah normalisasi sama dengan uji utama di semua baris. Waktu absolut v5 berbeda antarsesi. Gunakan rasio berpasangan di tabel ini saat membandingkan kecepatan Medium dengan v5.

Empat sesi masing-masing memproses 16, 33, 24 dan 254 baris. Medium mengalami enam lonjakan di atas 3 detik, dengan maksimum 28,13 detik. Satu sesi dihentikan ketika inferensi berikutnya macet dan dilanjutkan dari baris yang belum selesai. Waktu dari pasangan yang sudah selesai tetap dihitung. Mulai pertengahan sesi ketiga, proses uji dibatasi ke empat prosesor logis pertama. Pembatasan hanya berlaku pada proses benchmark. Pada sesi keempat saja, median rasio Medium terhadap v5 berada di rentang 6,10–6,87×.

## Sampel

| Sumber | Gambar diproses | Gambar dinilai | Baris dinilai | Detektor |
| --- | ---: | ---: | ---: | --- |
| [Naver 632](https://comic.naver.com/webtoon/detail?titleId=641253&no=632&week=fri) · Korea | 149 | 92 | 92 | v6 Tiny |
| [Rawkuma 1](https://rawkuma.net/series/zeikin-de-katta-hon/chapter/1) · Jepang | 26 | 25 | 97 | v6 Tiny |
| [Kuaikan 682699](https://www.kuaikanmanhua.com/webs/comic-next/682699) · Mandarin | 48 | 30 | 53 | v5 Mobile |
| [MangaDex 64](https://mangadex.org/chapter/dd02876d-43eb-4c3b-a557-5c2aada4de17/1) · Inggris | 10 | 8 | 85 | v6 Tiny |

Jumlah kotak per gambar cocok dengan hasil uji deteksi sebelumnya pada 233 gambar. Karena uji lama hanya menyimpan angka, acuan teks ditranskripsi ulang dari potongan gambar. Sampel ini mengukur kemampuan membaca baris yang sudah ditemukan. Baris yang hilang saat deteksi tidak masuk perhitungan. Skor ini tidak bisa dibandingkan langsung dengan skor frasa utuh atau balon pada uji detektor.

Kandidat diambil dari kotak deteksi dengan skor minimal 0,73. Untuk Korea dan Inggris dipilih baris horizontal, untuk Jepang kolom vertikal, untuk Mandarin keduanya. Urutan kandidat diacak per gambar dengan generator Python yang dimulai dari seed 632. Batas awal per gambar adalah satu baris Korea, empat kolom Jepang, empat baris Mandarin atau sebelas baris Inggris. Kandidat tanpa teks yang terbaca, label Jepang di halaman Korea, kredit Inggris, dan potongan yang ambigu dikeluarkan secara manual. Sebagian sampel mencakup efek suara, teks promosi, angka dan huruf bergaya. Acuan diperiksa lagi pada gambar asli saat ada keraguan, termasuk setelah melihat perbedaan keluaran. Ini sampel terbatas dari satu judul per bahasa. Teks Mandarin didominasi aksara sederhana.

## Cara uji

- Intel Core i3-1215U, Chrome 155.0.8059.40 headless, ONNX Runtime Web 1.31.1, WASM satu thread. Model [PP-OCRv6 ONNX](https://huggingface.co/snowfluke/ppu-paddle-ocr-models/tree/b703cc4d45acb2fd6efa0f1de1abc2c6d2938730/recognition) dan [Qota-OCR](https://huggingface.co/atonlee/Qota-OCR/tree/b3e644a61b307b55d82839016576cbee03670d58) dipakai di luar bundel Koma. V5 memakai berkas lokal Korea (13,44 MB), multibahasa Jepang dan Mandarin (16,56 MB), serta Inggris (7,86 MB). Masing-masing memakai kamus pasangannya.
- Semua model menerima tensor yang sama untuk tiap baris. Kode Koma menyiapkan masukan BGR tinggi 48 piksel, lebar dinamis hingga 640 piksel, dengan nilai di rentang −1 hingga 1. Kolom vertikal ditata ulang menjadi baris horizontal oleh Koma. Polaritas ditentukan secara manual untuk semua model. Hasil dibaca dengan CTC greedy. Setiap baris diproses sekali per model, tanpa percobaan ulang, pemilihan hasil alternatif, Tesseract, atau terjemahan.
- Satu pemanasan per sesi model pada lebar 224 piksel. Urutan model digilir antarbaris dan bahasa diselingi. Pengujian utama dilanjutkan dalam sesi kedua setelah 206 baris. Waktu hanya mengukur `session.run` pada sesi hangat, tanpa persiapan gambar, dekode CTC, pemuatan model atau jaringan. Median mengukur nilai tengah waktu per baris. P90 memakai peringkat terdekat. Beban CPU berubah antarsesi sehingga rasio waktu pada baris yang sama lebih informatif daripada angka absolut.
- Kecocokan persis mengabaikan kapitalisasi, spasi, simbol dan tanda baca setelah normalisasi Unicode NFKC. CER adalah jumlah operasi sisip, hapus dan ganti minimum dibagi jumlah karakter acuan. CER bisa melebihi 100% jika keluaran memuat banyak karakter tambahan. Skor batas kata Inggris mempertahankan pemisah kata dan mengabaikan apostrof. Kolom kosong pada bahasa lain berarti batas kata tidak dinilai.
- Kamus Tiny tidak memiliki kana. Kamus Tiny dan Small tidak memiliki suku kata Hangul. Keduanya tetap diuji pada bahasa yang tidak didukung sebagai kontrol. [Dokumentasi PaddleOCR](https://www.paddleocr.ai/latest/en/version3.x/algorithm/PP-OCRv6/PP-OCRv6.html) menjelaskan cakupan bahasa tiap varian. Ukuran berkas memakai MB desimal dan tidak menunjukkan pemakaian RAM.

## Data untuk pemeriksaan

- [Ringkasan utama](./scores.csv) dan [data per baris](./lines.csv) memuat hasil lima model pada lebar input Koma. Kolom `run` menandai sesi, `page` dimulai dari 1 dan `box` dimulai dari 0 dalam urutan keluaran detektor. Koordinat dalam piksel. `vertical` menandai kolom yang ditata ulang dan `invert` menandai pembalikan polaritas.
- [Uji lebar Qota](./padding.csv) memuat 239 baris dengan lebar awal di bawah 320. Kolom bersufiks `_pad` pada nama model berisi hasil setelah penambahan nol. Kolom `pad_run` memisahkan 72 sampel pertama dari 167 sisanya.
- [Uji Medium](./medium.csv) dan [ringkasannya](./medium-scores.csv) memuat pembacaan berpasangan dengan v5. Kolom `run` menandai empat sesi. Hanya hasil dari pasangan yang selesai yang disertakan.
- `exact` menghitung baris dengan nol kesalahan, `edits` menghitung operasi edit, `blank` menghitung hasil kosong setelah normalisasi. `paired_ratio` adalah median waktu model dibagi waktu v5 yang dihitung per baris. `gains` dan `losses` menghitung baris yang berubah dari salah menjadi benar atau sebaliknya dibanding v5. `sum_ms` menjumlahkan waktu inferensi untuk sampel.
- Berkas yang disimpan hanya berisi angka, kode bahasa, serta nama model dan kolom. Gambar, transkripsi acuan dan hasil teks tidak disertakan. Data memungkinkan penghitungan ulang statistik dan pencarian kotak pada sumber asli. Evaluasi ulang dari nol memerlukan transkripsi ulang acuan.

## Uji lanjutan

Gunakan empat chapter baru dari judul dan pembuat huruf berbeda di bahasa yang sama. Pertahankan detektor dan beri semua kandidat potongan yang sama. Tandai dialog, judul dan efek suara secara terpisah sebelum melihat prediksi. Utamakan dialog Mandarin dengan huruf kecil atau teks terang, Jepang vertikal dengan furigana, Korea dengan spasi dan latar gelap, serta Inggris dengan tulisan tangan dan angka. Jalankan juga alur lengkap Koma untuk kandidat yang lolos, termasuk pengenalan ulang dan filter balon, sebelum mengganti model bawaan.
