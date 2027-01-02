# Benchmark deteksi teks Koma di Naver 632

Pengujian ini membandingkan penggantian detektor teks saja. Semua model membaca gambar yang sama dengan pengaturan Koma. Saat pengujian, Koma memakai v5 Mobile. Setelah pengujian, Koma beralih ke v6 Tiny untuk bahasa Korea.

## Hasil

**PP-OCRv6 Tiny paling ringan dan paling cepat di [episode 632](https://comic.naver.com/webtoon/detail?titleId=641253&no=632&week=fri).** Tiny lebih cepat daripada dua detektor lain pada 149 dari 149 gambar. Dibanding v5 Mobile, median waktunya turun 47,3% dan jumlah waktu deteksi turun 79,7 detik (51,6%). Penghematan ini berlaku untuk deteksi awal. Pengujian tidak mengukur waktu terjemahan satu chapter atau penggunaan RAM.

| Detektor | Ukuran ONNX | Median per gambar | P90 | Total 149 gambar |
| --- | ---: | ---: | ---: | ---: |
| v5 Mobile | 4,75 MB | 835,9 ms | 1.334,1 ms | 154,64 dtk |
| v6 Tiny | 1,78 MB | 440,2 ms | 731,3 ms | 74,90 dtk |
| v6 Small | 9,88 MB | 1.101,7 ms | 1.524,5 ms | 181,67 dtk |

| Detektor | Terdeteksi | OCR awal cocok | CER awal | OCR akhir cocok |
| --- | ---: | ---: | ---: | ---: |
| v5 Mobile | 272/274 | 259/274 | 1,64% | 255/274 |
| v6 Tiny | 273/274 | 268/274 | 0,77% | 264/274 |
| v6 Small | 274/274 | 266/274 | 0,86% | 262/274 |

Pada 24 baris teks terang di latar gelap, keluaran akhir v5 cocok pada 15 baris, Tiny dan Small masing-masing 17 baris. Pada 250 baris lainnya jumlah yang cocok adalah 240, 247 dan 245. Keluaran lain di luar kecocokan persis berjumlah 33, 24 dan 27 baris. Angka ini mencakup salah baca dan teks di luar acuan, misalnya efek suara.

Small menangkap satu baris lebih banyak daripada Tiny. Di gambar 119, kotak Tiny terlalu lebar sehingga muncul satu huruf tambahan. Di gambar 91, v5 memecah dua baris berhuruf besar dan keduanya hilang dari keluaran Koma. Di gambar 49, ketiganya mendeteksi dan bisa membaca narasi putih paling bawah secara langsung, tetapi hanya v5 yang mempertahankannya di keluaran akhir. Di gambar 38, ketiganya salah membaca satu suku kata yang sama. Selisih beberapa baris dalam satu episode belum cukup untuk menentukan pemenang akurasi secara umum.

Pada 39 gambar kontrol tanpa dialog, v5 menghasilkan 207 kotak awal, Tiny 95 dan Small 150. Setelah filter Koma, ketiga model tidak menyisakan teks pada gambar kontrol tersebut. Di seluruh episode, jumlah inferensi pengenalan huruf mencapai 609 untuk v5, 519 untuk Tiny dan 503 untuk Small. Jumlah inferensi ini tidak mengukur durasi.

## Mengapa balon di tangkapan layar menjadi “BAHASA JEPANG”?

Teks abu-abu 日本語 memang tercetak di bawah dialog Korea pada gambar 3. Ketika parameter OCR dipaksa ke `auto` tanpa pemilihan bahasa berdasarkan situs, v5 menghasilkan persis potongan yang terlihat di tangkapan layar dan kehilangan dialog Korea. Mengganti detektor saja juga gagal pada dua model v6.

Pada gambar 2–4, ketiga detektor masing-masing menghasilkan **0 dari 13 baris** yang cocok dengan acuan dalam mode tersebut. Dengan `sourceLang=ko`, v5 dan Tiny mencapai 13/13 dan Small mencapai 12/13. Ini pengujian langsung di modul OCR. Pada kode saat diuji, pembaca Naver sudah memetakan pilihan Auto ke Korea sebelum memanggil modul ini.

Pengenal Korea PP-OCRv5 Korean Mobile berukuran 13,44 MB dengan kamus 47,45 kB. Kamusnya memuat 11.172 suku kata Hangul, sedangkan kamus multibahasa memuat dua. Detektor teks dipakai lintas bahasa. Untuk pengenalan huruf, mode Jepang memakai model multibahasa 16,56 MB dan mode Inggris memakai model Inggris 7,86 MB. Ukuran memakai MB desimal dan tidak termasuk komponen lain seperti deteksi balon.

## Metode

- Pengukuran waktu meliputi semua 149 gambar asli episode 632, termasuk panel tanpa dialog. JPEG didekode secara lokal sebelum pengukuran.
- Intel Core i3-1215U, Chrome 155.0.8059.40 headless, ONNX Runtime Web, WASM satu thread. Ketiga model aktif di sesi yang sama. Setiap model menjalani satu pemanasan di gambar 3. Pengujian dilanjutkan pada gambar 100 dengan sesi dan pemanasan baru. Urutan eksekusi bergilir melalui enam permutasi. Setiap pasangan gambar dan model diukur sekali.
- Waktu mencakup pemanggilan `detectPageLines` di Koma, termasuk pembagian gambar, penskalaan, persiapan tensor, inferensi dan penggabungan hasil. Batas sisi input 800 piksel. Pemuatan model, jaringan, pengenalan huruf, deteksi balon, deteksi ulang lokal, penghapusan teks dan penerjemahan berada di luar waktu ini. Median dan P90 menggunakan peringkat terdekat. Beban sistem bisa berubah selama pengukuran. Median untuk gambar 1–99 dan 100–149 berturut-turut sebesar 911,8 dan 773,7 ms untuk v5, 476,1 dan 415,0 ms untuk Tiny, serta 1.148,6 dan 1.021,7 ms untuk Small.
- Ambang probabilitas 0,30 dan pemrosesan kotak mengikuti Koma untuk ketiga detektor. Konfigurasi asli [Tiny](https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_det/blob/main/inference.yml) dan [Small](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det/blob/main/inference.yml) menggunakan ambang 0,20. Keduanya bisa memberi hasil berbeda jika disetel khusus. [Sumber ONNX v6](https://huggingface.co/snowfluke/ppu-paddle-ocr-models/tree/b703cc4d45acb2fd6efa0f1de1abc2c6d2938730/detection).
- Acuan manual berisi 274 baris dialog dan narasi dengan 1.162 karakter setelah normalisasi di 105 gambar. Kotak ditandai pada tampilan gambar yang diperkecil dan diperiksa dengan potongan resolusi asli. Sejumlah koordinat dan transkripsi dikoreksi saat pemeriksaan, termasuk pemeriksaan ulang terhadap gambar asli setelah melihat perbedaan dengan hasil OCR. Efek suara, label bahasa, judul dan teks yang terpotong di batas gambar tidak menjadi sasaran. Acuan ini berupa sampel satu episode dan tidak mencakup setiap objek teks. Kotak tambahan tidak otomatis dianggap salah.
- Deteksi dihitung dengan memasangkan satu kotak per baris berdasarkan IoU terbesar terlebih dahulu. IoU adalah luas irisan dibagi luas gabungan. Baris lolos jika IoU minimal 0,50. Kotak yang lolos dibaca langsung oleh PP-OCRv5 Korean Mobile. Untuk pembacaan langsung, 24 baris teks terang ditandai manual untuk dibalik warnanya pada semua model. Untuk keluaran akhir, Koma menentukan sendiri polaritas teks. Teks dinormalisasi ke NFC dan spasi, tanda baca serta simbol diabaikan. Baris tanpa pasangan dihitung salah dan menambah jarak edit sepanjang teks acuan. CER adalah jumlah jarak edit dibagi jumlah karakter acuan. Makin kecil makin baik.
- Pengujian keluaran akhir pada seluruh 149 gambar menggunakan hasil deteksi awal tersimpan, hasil RT-DETR yang sama per gambar, dan alur pengelompokan, deteksi ulang lokal, OCR Korea serta filter Koma. Pengujian dijalankan dalam dua kelompok, 26 gambar terpilih lalu 123 gambar sisanya. Baris akhir dinilai dengan mencocokkan teks satu per satu di gambar yang sama tanpa memeriksa posisi atau urutan. Skor ini mengukur berapa baris acuan yang ditemukan. Baris keluaran tambahan dicatat terpisah dan tidak mengurangi skor.

## Data

Berkas [metrics.csv](./metrics.csv) memuat satu baris per gambar. Kolom `lines` dan `chars` berisi jumlah baris dan karakter acuan. `visual_no_dialogue` menandai subset kontrol visual tanpa dialog. Kolom per model memuat waktu dalam milidetik, jumlah potongan, jumlah kotak mentah, baris yang lolos IoU, baris yang terbaca persis, dan jumlah operasi edit. Kolom penilaian teks dikosongkan bila tidak ada acuan.

Berkas [replay.csv](./replay.csv) memuat jumlah baris yang cocok, baris keluaran lain, balon, inferensi deteksi ulang, inferensi pengenalan dan panggilan Tesseract. Baris lain dapat mencakup kesalahan baca atau teks di luar acuan. Berkas [control.csv](./control.csv) membandingkan jumlah kecocokan pada gambar 2–4 saat modul OCR menerima `auto` atau `ko`. Ketiga berkas hanya memuat angka dan nama kolom.
