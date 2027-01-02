# Uji detektor PP-OCR pada manga Jepang dan manhua Mandarin

Koma diuji dengan detektor v5 Mobile (4,75 MB), v6 Tiny (1,78 MB) dan v6 Small (9,88 MB). Ketiganya memakai pengenal multibahasa PP-OCRv5 Mobile yang sama (16,56 MB). Setelah pengujian, Koma beralih ke v6 Tiny untuk bahasa Jepang dan mempertahankan v5 Mobile untuk Mandarin.

**Tiny paling cepat di seluruh 74 gambar.** Median waktu deteksi awal turun 46,1% di Rawkuma dan 46,6% di Kuaikan dibanding v5. Hasil bacaan perlu dinilai per bahasa. Untuk dua chapter ini, pilihan yang disarankan adalah Tiny di Rawkuma dan v5 di Kuaikan. Mengganti semua bahasa sekaligus berisiko menurunkan kualitas Mandarin.

## Jepang · [Zeikin de Katta Hon, chapter 1](https://rawkuma.net/series/zeikin-de-katta-hon/chapter/1)

Semua 26 halaman berukuran 1127 × 1600. Acuan mencakup 226 kolom vertikal dan 141 frasa dari 25 halaman. Sampul di halaman 3 hanya ikut pengukuran waktu dan proses OCR.

| Detektor | Median | P90 | Total | Kotak cocok | Frasa utuh | Balon persis |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v5 Mobile | 419,5 ms | 469,0 ms | 11,35 dtk | 165/226 | 66/141 | 65/141 |
| v6 Tiny | 226,2 ms | 244,2 ms | 5,99 dtk | 206/226 | 80/141 | 79/141 |
| v6 Small | 546,6 ms | 604,1 ms | 14,58 dtk | 186/226 | 80/141 | 79/141 |

Tiny dan Small mempertahankan 14 frasa utuh lebih banyak daripada v5. Namun jumlah operasi edit minimum untuk 1.982 karakter acuan hampir sama antara v5 (155) dan Tiny (154), dengan Small sedikit lebih rendah (148). Ukuran ini mengabaikan teks tambahan di luar bagian yang paling cocok. Selisih jumlah frasa utuh tidak berarti tingkat kesalahan karakter turun sebanding.

Di halaman pertama, Tiny kehilangan beberapa karakter di narasi kanan atas yang terbaca benar oleh v5 dan Small. Di halaman 10, hanya Tiny yang mempertahankan seluruh frasa panjang mengenai riwayat kartu. Ketiga model kadang melewatkan kana seperti こ atau keliru membedakan ょ dan よ. Satu karakter yang hilang sudah membuat satu frasa gagal.

Kotak Jepang sempit sehingga pergeseran sedikit saja memengaruhi hasil. Jika ambang IoU diturunkan dari 0,50 ke 0,40, jumlah kotak yang cocok menjadi 219, 220, dan 216 untuk v5, Tiny, dan Small. Perbedaan jumlah kotak pada ambang 0,50 tidak dapat langsung ditafsirkan sebagai jumlah kolom yang hilang.

## Mandarin · [Kuaikan, episode 682699](https://www.kuaikanmanhua.com/webs/comic-next/682699)

Semua 48 gambar dari versi pembaca lebar 1280 piksel diproses. Acuan mencakup 48 baris atau kolom dan 33 frasa pada 25 gambar untuk tiap jenis acuan. Sampel meliputi dialog, narasi, teks berwarna dan materi promosi.

| Detektor | Median | P90 | Total | Kotak cocok | Frasa utuh | Balon persis |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v5 Mobile | 457,5 ms | 691,8 ms | 28,47 dtk | 47/48 | 24/33 | 20/33 |
| v6 Tiny | 244,4 ms | 281,8 ms | 12,60 dtk | 47/48 | 19/33 | 16/33 |
| v6 Small | 587,3 ms | 921,6 ms | 32,07 dtk | 48/48 | 22/33 | 18/33 |

Di gambar 1–33, sebelum judul besar, v5 mempertahankan 15/21 frasa, Tiny 12/21, dan Small 14/21. Di gambar 34–48, yang memuat promosi dan cuplikan dialog, hasilnya masing-masing 9/12, 7/12, dan 8/12. Jumlah operasi edit minimum pada 251 karakter acuan adalah 27 untuk v5, 31 untuk Tiny, dan 31 untuk Small. Pada gambar 1, hanya Tiny membaca seluruh perkenalan dengan tepat. Pada gambar 22 dan 32, kedua detektor v6 menghasilkan satu karakter yang keliru, masing-masing 甩 menjadi 用 dan 总 menjadi 心. Di gambar 41, Tiny menghasilkan 干 untuk 于.

## Cara membaca skor

- Kotak cocok menghitung baris atau kolom dengan IoU minimal 0,50 terhadap penandaan manual. IoU adalah luas irisan dibagi luas gabungan. Pasangan dipilih dari IoU terbesar, satu lawan satu. Kotak ditandai pada tampilan yang diperkecil, lalu dipetakan kembali ke koordinat input. Posisi sejumlah kotak diperiksa ulang secara visual setelah melihat perbedaan hasil. Ini pengukuran perkiraan, terutama untuk kolom sempit.
- Frasa utuh menghitung teks acuan yang muncul lengkap dan berurutan di satu keluaran balon pada gambar yang sama. Teks lain di awal atau akhir balon boleh ada. Balon persis mensyaratkan seluruh isi keluaran sama dengan frasa acuan. Keduanya memakai Unicode NFKC, mengabaikan spasi, simbol dan tanda baca, serta mempertahankan perbedaan huruf kecil kana. Posisi dan urutan antarbalon tidak dinilai.
- Sampel frasa dan sampel kotak ditandai terpisah. Tidak semua teks menjadi acuan. Efek suara, furigana, kredit, dan bagian baris yang terpotong di batas gambar tidak ditargetkan. Kotak tambahan tidak otomatis salah. Penilaian mengukur cakupan sampel satu chapter per bahasa dan tidak menilai mutu terjemahan. Skor frasa tidak sebanding langsung dengan skor per baris di [uji Naver](../naver-632/README.md).

## Lingkungan dan pengukuran

- Intel Core i3-1215U, Chrome 155.0.8059.40 headless, ONNX Runtime Web dengan WASM satu thread. Model ONNX v5 lokal dan [dua model v6](https://huggingface.co/snowfluke/ppu-paddle-ocr-models/tree/b703cc4d45acb2fd6efa0f1de1abc2c6d2938730/detection) dimuat ke sesi terpisah di halaman uji yang sama. Batas sisi 800 piksel dan ambang probabilitas 0,30 mengikuti Koma. Tidak ada penyetelan khusus tiap model.
- Setiap detektor dipanaskan sekali pada gambar pertama tiap chapter. Urutan tiga detektor bergilir melalui enam permutasi. Tiap kombinasi gambar dan detektor diukur sekali. Median dan P90 menggunakan peringkat terdekat. Waktu mencakup pemrosesan awal, inferensi dan pengolahan hasil di `detectPageLines`. Unduhan, dekode gambar, pemuatan model, deteksi balon, pengenalan huruf, deteksi ulang, penghapusan teks dan penerjemahan berada di luar waktu ini. Waktu beberapa gambar Kuaikan mendekati akhir chapter meningkat pada semua model. Median lebih mewakili gambar biasa.
- Untuk menilai teks akhir, hasil deteksi awal tersimpan dan hasil RT-DETR yang sama per gambar dipakai kembali melalui `ocrImage`. Deteksi ulang lokal memakai model yang sedang diuji. Koma menangani pengelompokan, penataan ulang tulisan vertikal, pengenalan dan filter. Dua proses membaca kumpulan gambar dari arah berlawanan setelah pengukuran waktu selesai. Keduanya memproses halaman 19 Rawkuma, dan hasil terakhir dipakai satu kali. Bahasa sumber eksplisit `ja` atau `zh-CN`. Pengujian ini tidak bergantung pada status izin popup.

## Data per gambar

[Rawkuma](./ja.csv) dan [Kuaikan](./zh.csv) hanya berisi angka dan nama kolom. Nomor gambar dimulai dari 1. Kolom `lines`, `phrases` dan `chars` menghitung kotak acuan, frasa acuan dan karakter acuan. Untuk masing-masing detektor, `ms` menunjukkan milidetik, `boxes` jumlah kotak awal, `hit40`, `hit` dan `hit60` jumlah kecocokan pada ambang 0,40, 0,50 dan 0,60. Kolom `exact` dan `standalone` mewakili frasa utuh dan balon persis. Kolom `edit` menjumlahkan jarak edit minimum tiap frasa ke potongan teks terbaik dalam satu balon. Kolom `bubbles`, `reads`, `local` dan `tess` menghitung keluaran balon, inferensi pengenalan, deteksi ulang lokal dan panggilan Tesseract.
