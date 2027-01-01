# Benchmark OCR Inggris di MangaDex

[Chapter 64, A Summer Beach Trip!! (Prep Arc)](https://mangadex.org/chapter/dd02876d-43eb-4c3b-a557-5c2aada4de17/1) memuat 10 gambar kualitas asli. Sembilan gambar berukuran 1125 × 1600 piksel dan gambar terakhir 949 × 798 piksel. Koma memakai pengenal bahasa Inggris PP-OCRv5 Mobile (7,86 MB) dengan bahasa sumber `en` pada semua pengujian. Hanya detektor teks yang diganti selama pengujian.

## Kecepatan deteksi awal

| Detektor | ONNX | Median per halaman | P90 | Putaran 1 | Putaran 2 | Putaran 3 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v5 Mobile | 4,75 MB | 1777,3 ms | 1842,1 ms | 17,04 dtk | 18,66 dtk | 17,78 dtk |
| v6 Tiny | 1,78 MB | 496,0 ms | 537,3 ms | 4,79 dtk | 5,59 dtk | 5,05 dtk |
| v6 Small | 9,88 MB | 1372,2 ms | 1427,7 ms | 12,96 dtk | 15,65 dtk | 13,67 dtk |

Tiny tercepat di 10 halaman. Dibandingkan v5, median waktu deteksinya turun 72,1%. Jika waktu median tiap halaman dijumlahkan, v5 membutuhkan 17,98 detik, Tiny 5,10 detik dan Small 13,84 detik. Angka ini tidak mencakup penerjemahan atau durasi seluruh alur OCR.

## Hasil pada teks Inggris

| Detektor | Kotak cocok | Frasa utuh | Dengan batas kata | Balon persis |
| --- | ---: | ---: | ---: | ---: |
| v5 Mobile | 388/409 | 95/102 | 91/102 | 91/102 |
| v6 Tiny | 376/409 | 97/102 | 92/102 | 89/102 |
| v6 Small | 380/409 | 99/102 | 95/102 | 94/102 |

Small menghasilkan frasa dan balon persis terbanyak. Tiny mempertahankan dua frasa lebih banyak daripada v5 dan satu frasa lebih banyak jika batas kata ikut diperiksa. Namun, pada ukuran balon persis, Tiny tertinggal dua balon dari v5. Tiny cocok jika prioritasnya kecepatan deteksi. Small lebih cocok jika prioritasnya ketepatan teks di chapter ini.

Pada halaman 2, kedua model v6 mempertahankan satu balon pendek yang hilang saat memakai v5. Di halaman 4, v5 mencampur tulisan di sebelah balon dengan dialog tentang barang diskon. Di halaman 3, ketiga model menggabungkan sebagian kata yang seharusnya terpisah. Pada halaman 8, ketiganya melewatkan angka total belanja di balon.

Sampel mencakup 409 baris dan 102 frasa pilihan dari halaman 1–8. Halaman 9 dan 10 berisi ilustrasi tambahan dan kredit sehingga hanya ikut pengukuran waktu dan pemrosesan OCR. Teks miring pada layar ponsel, judul, tulisan latar, efek suara, dan catatan kecil di luar balon tidak menjadi sasaran utama. Hasil satu chapter ini belum mewakili semua gaya huruf. Selisih beberapa frasa bisa berubah pada komik lain.

## Metode

- Chrome 155.0.8059.40 headless, Intel Core i3-1215U, ONNX Runtime Web dengan WASM satu thread. Model v5 lokal dan [model v6](https://huggingface.co/snowfluke/ppu-paddle-ocr-models/tree/b703cc4d45acb2fd6efa0f1de1abc2c6d2938730/detection) memakai ambang Koma 0,30 dan batas sisi input 800 piksel. Tidak ada penyetelan per model.
- Setelah satu pemanasan pada gambar pertama per model, setiap halaman diukur tiga kali. Urutan bergilir sehingga setiap model mendapat giliran pertama, kedua dan ketiga untuk tiap halaman. Durasi `detectPageLines` mencakup persiapan tensor, inferensi dan pengolahan kotak. Unduhan, dekode gambar, pemuatan model dan pemrosesan lanjutan berada di luar waktu tersebut. Median dan P90 menggunakan peringkat terdekat dari 10 median per halaman. Waktu absolut antarsesi bisa berubah mengikuti beban dan kondisi CPU. Perbandingan kecepatan dengan chapter sebelumnya perlu mempertimbangkan perbedaan ini.
- Kotak deteksi identik pada ketiga putaran untuk setiap pasangan model dan halaman. Kotak acuan ditandai manual pada tampilan selebar 850 piksel. Pencocokan satu lawan satu mendahulukan rasio luas irisan terhadap gabungan (IoU) paling tinggi. Angka utama memakai IoU minimal 0,50. Pada 0,40 hasil v5, Tiny dan Small masing-masing 398, 397 dan 405. Kotak tambahan tidak otomatis salah.
- Untuk tiap gambar, hasil deteksi awal tersimpan dan hasil RT-DETR yang sama dipakai kembali di `ocrImage` untuk semua detektor. Pengelompokan balon, deteksi ulang lokal dengan detektor yang diuji, pengenalan huruf, penggabungan baris dan filter mengikuti Koma.
- Frasa utuh berarti huruf dan angka acuan muncul berurutan dalam satu keluaran balon pada gambar yang sama. Pencocokan mengabaikan kapitalisasi, spasi dan tanda baca, mengutamakan frasa panjang dan tidak memakai ulang karakter yang sudah cocok. Skor dengan batas kata membandingkan urutan kata setelah menghapus apostrof dan menganggap pemisah lain sebagai spasi. Balon persis mensyaratkan seluruh isi balon sama dengan frasa acuan setelah mengabaikan kapitalisasi, spasi dan tanda baca. Posisi dan urutan antarbalon tidak diperiksa.
- [Data numerik per halaman](./metrics.csv) mencantumkan tiga waktu dalam milidetik dan mediannya, kotak mentah, kecocokan pada tiga ambang IoU, frasa dengan batas kata (`words`), frasa utuh (`exact`), balon persis (`standalone`), jumlah jarak edit minimum ke potongan teks terdekat (`edit`), jumlah balon, inferensi pengenalan, deteksi ulang lokal dan panggilan Tesseract. Kolom `edit` menilai frasa secara independen dan tidak menghukum teks tambahan di luar potongan yang cocok.
