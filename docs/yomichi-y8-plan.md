# Yomichi Y8 — Pengingat lintas situs

**Implementasi extension.** Pengguna yang sudah membaca di satu situs bisa melihat progres saat membuka judul yang sama di situs lain. Pemantauan rilis berkala dipindahkan ke [rencana Y9](yomichi-y9-plan.md).

## Cara mencoba

1. Aktifkan Yomichi untuk kedua situs. Terjemahan boleh mati. Baca Dandadan Ch. 67 di MangaFire sampai kunjungan tersimpan. Riwayat yang sudah tersimpan sebelum Y8 juga dapat dipakai.
2. Buka halaman detail Dandadan di situs lain yang didukung. Biarkan tab aktif dan jendela fokus. Kartu Yomichi muncul di pojok kanan bawah jika ada kecocokan yang cukup jelas. Membuka halaman detail tidak menambah chapter ke riwayat.
3. Periksa nama sumber, tanggal, chapter acuan dan chapter yang tersedia di halaman ini. Jika Ch. 67 cocok dan Ch. 68 benar-benar bersebelahan, pengguna bisa memilih 67 atau 68. Jika ada 67.5 di antaranya, lanjutan yang ditawarkan adalah 67.5.
4. Klik **Lanjut Chapter 68** dan baca chapter tujuan. Y8.1 dapat menggabungkan kedua riwayat setelah kunjungan sah jika buktinya cukup. Tombol **Buka Chapter 67** hanya membuka chapter acuan.
5. Jika langsung masuk ke halaman chapter, kartu muncul setelah konfirmasi kunjungan Y1 dan menampilkan perbandingan progres. Rekomendasi tautan otomatis memerlukan halaman daftar yang dapat dibaca. Tekan × untuk menutup kartu atau Escape saat fokus di kartu.

## Y8.1 — Penggabungan otomatis

Contoh Dandadan di MangaFire Ch. 253 dan Weeb Central Ch. 254. Setelah pembaca memilih **Lanjut Chapter 254** di kartu halaman seri, Yomichi menunggu konfirmasi Y1 di tab dan URL tujuan yang sama. Jika kedua sumber masih cocok, riwayat tampil sebagai satu seri dengan Ch. 254 sebagai acuan. Kartu sukses menggantikan pengingat kedua selama 10 detik. **Batalkan** memisahkan kedua sumber, mempertahankan kunjungan dan posisi masing-masing serta mencatat penolakan agar tidak digabungkan kembali secara otomatis. Setelah notifikasi hilang, pemisahan tetap tersedia lewat Riwayat baca.

- Tidak ada penggabungan massal untuk data lama. Jika sebelumnya sudah membuka 254 secara mandiri, pengguna dapat mengulangi alur dari halaman seri melalui tombol Lanjut atau memakai **Review match**.
- Judul setelah normalisasi, nomor acuan, musim, volume, bagian dan urutan harus sesuai. Edisi atau bahasa yang bertentangan, pilihan utama yang bertentangan dan penolakan sebelumnya mencegah penggabungan otomatis. Situs yang tidak menampilkan bahasa tidak memberi bukti konflik bahasa.
- Bukti klik berlaku paling lama 60 detik di memori worker. Ketika worker dimulai ulang sebelum kunjungan dikonfirmasi, riwayat tetap tersimpan dan penggabungan bisa diperiksa secara manual. Penulisan grup dan pilihan utama Y7 memakai satu transaksi setelah kunjungan tersimpan. Tidak ada padanan chapter permanen atau aturan selisih nomor yang dibuat otomatis.

## Y8.2 — Smart Auto-Merge Multi-Site

Jika MangaFire Ch. 253 dan Weeb Central Ch. 254 sudah tergabung, Yomichi mengenalinya sebagai satu seri saat pengguna membuka Dandadan di Kiryuu. Kartu mengutamakan pilihan utama pengguna. Jika belum ada pilihan, kartu memakai chapter utama yang paling baru dibaca di antara sumber yang cocok. Dua seri terpisah dengan judul sama tetap memerlukan pemeriksaan manual.

1. Tambahkan situs lewat **Add Site**, beri akses dan aktifkan Yomichi. Buka halaman seri dan pilih tab **Chapters**. Klik tab ini dapat memicu pemeriksaan ulang meskipun URL tetap sama. Kartu yang sudah ditutup tidak muncul lagi selama kunjungan itu.
2. Pada Kiryuu, bagian terakhir dalam `chapter-254.845692/` adalah ID. Yomichi mencocokkan nomor 254 dengan label di halaman dan mempertahankan ID di tautan. Chapter pecahan seperti `19.5.304367` tetap terbaca sebagai 19.5.
3. Jika daftar lengkap memuat 254 dan 255 bersebelahan, klik **Lanjut Chapter 255** pada kartu. Baca halaman komik selama lima detik di tab aktif. Setelah kunjungan terkonfirmasi dan grup diperiksa ulang, Kiryuu bergabung otomatis dan Ch. 255 menjadi acuan baru. Notifikasi menampilkan domain baru dan jumlah situs.
4. Ulangi langkah ini untuk situs keempat dan seterusnya. **Batalkan** hanya memisahkan sumber terakhir, menjaga riwayat dan posisi baca, serta mencatat penolakan terhadap setiap anggota grup lama. Pilihan utama sebelumnya kembali jika pengguna belum memilih sumber lain.

Y8.2 menambahkan satu sumber independen per klik. Dua grup terpisah, beberapa sumber dari domain yang sama, judul berbeda, atau konflik edisi di antara anggota tetap memerlukan pemeriksaan manual. Perubahan anggota, pilihan utama, atau penolakan selama menunggu konfirmasi membatalkan penggabungan. Kunjungan yang sah tetap tersimpan. Membuka tautan chapter langsung atau lewat popup tidak memicu penggabungan otomatis.

## Y8.3 — Universal Site Detection

1. Tambahkan situs di **Comic Sites**, izinkan akses, aktifkan Yomichi dan buka halaman seri. Terjemahan boleh mati. Tampilkan daftar chapter jika situs menyembunyikannya di tab lain.
2. Yomichi mencoba pemindai standar terlebih dahulu. Di situs tambahan, pemindai juga dapat mengenali kumpulan tautan yang memakai penanda seri dan pola nomor yang sama. Contoh yang didukung mencakup `/baca/dandadan-bab-255.845691/`, `/dandadan-255-845691` dan `/komik/dandadan/eps-255`. Nomor chapter harus sesuai dengan label. Tautan yang dibuka berasal dari halaman.
3. Jika daftar tidak dikenali, buka popup dan pilih **Ajari Yomichi** (**Teach Yomichi**). Klik judul komik, lalu dua tautan chapter berbeda dari daftar yang sama. Periksa judul, jumlah dan rentang chapter sebelum memilih **Simpan pola**. Tekan Escape untuk membatalkan. Jika tautan berubah selama pratinjau, pilih ulang.
4. Buka komik lain dengan tata letak yang sama. Yomichi memeriksa kembali struktur dan tautan sebelum menawarkan lanjutan. Untuk mengganti pola, ulangi proses di halaman seri. **Hapus pola situs** menghapus pola lokal dan mempertahankan riwayat baca. Deteksi otomatis bisa mempelajari pola lagi pada kunjungan berikutnya.

Penyimpanan pola lokal dibatasi satu pola per origin (protokol, domain dan port). Pola menyimpan posisi elemen, jenis penanda dan pemisah angka. Riwayat baca tetap terpisah. Mode ajar dapat memakai ID numerik yang tidak menunjukkan nomor chapter jika setiap tautan punya label bernomor. Situs dengan tombol JavaScript tanpa tautan, daftar di iframe, rute yang tidak memenuhi pemeriksaan keamanan, atau struktur yang berubah masih bisa gagal dikenali. Halaman pembaca tetap perlu menampilkan metadata chapter yang dapat diverifikasi dan gambar komik yang terlihat.

Verifikasi dengan `node tests/yomichi-learning.mjs` setelah build. Tes memakai Chrome dengan halaman simulasi, popup extension, riwayat lokal, dan mode terjemahan mati.

## Y8.4.2 — Deteksi template

Situs tambahan dapat dikenali melalui kombinasi struktur daftar dan baris chapter Madara, MangaStream atau kartu Aqua. Pola manual Teach Yomichi tetap diutamakan. Setiap domain diperiksa dari halaman yang sedang dibuka tanpa menyalin profil, riwayat atau izin dari domain lain. Situs bawaan tetap memakai detektor yang sudah ada.

Judul diambil dari heading yang terlihat sebelum pencarian riwayat lokal. Setiap baris harus memiliki tautan pada origin yang sama, nomor yang konsisten, dan jalur seri yang sesuai. Daftar ganda, nomor duplikat, kunci, atau tombol muat lanjutan yang masih terlihat menghalangi rekomendasi otomatis. Pengujian Chrome di `tests/yomichi-learning.mjs` memakai halaman simulasi pada dua domain. Hasilnya hanya mencakup variasi markup yang diuji.

## Y8.4.3 — Ajari Yomichi

Pilih judul dan klik bagian nomor yang sama pada dua tautan chapter berbeda. Contohnya, jika satu baris berisi tanggal, nomor chapter dan jumlah pembaca, klik teks nomor di kedua baris. Gunakan **Kembali** untuk memperbaiki pilihan terakhir, termasuk saat pratinjau. Jika verifikasi baris gagal, pilih ulang dua nomor. Jika daftar berubah sebelum disimpan, pilih ulang mulai dari judul.

Posisi label disimpan relatif terhadap tautan. Pola lokal tidak menyimpan teks label atau URL contoh. Pada halaman satu sumber seperti `/source/rgypn3`, mode ajar juga menerima tautan seperti `/chapter/zx4dok6` dengan ID 5–64 karakter berisi huruf dan angka. Nomor tetap diambil dari label yang terlihat. Pola hanya berlaku untuk origin tersebut dan diperiksa ulang saat digunakan. Daftar yang masih perlu dimuat, terkunci, atau mengandung nomor yang bertentangan tidak dapat disimpan.

## Y8.4.4a — Kompatibilitas halaman publik

Lihat [hasil tes langsung dan langkah pengulangan](yomichi-y8-4-4-public.md). Halaman sumber dapat memakai ID huruf 6–7 karakter di mode ajar. Pola tetap memerlukan dua tautan bernomor dan pemeriksaan ulang seluruh baris. Label volume dan chapter khusus tetap dibedakan. Jika satu pasangan lama memakai akhiran seperti 26.5 dan 26.50, keduanya dipertahankan sebagai tautan berbeda. Ambiguitas ini menghalangi rekomendasi di nomor tersebut tanpa memblokir lanjutan dari chapter yang lebih baru.

## Y8.4.5 — Performance Benchmark & Optimization

Jalankan `bun run build` lalu `npm run bench:yomichi:templates`. Playwright memuat ekstensi di Chrome lokal dengan halaman uji offline. Setiap kasus memakai 3 pemanasan dan 15 pengukuran waktu sejak permintaan scan hingga respons diterima, termasuk pengiriman data antarproses. Tab pengendali tetap aktif agar pengecekan notifikasi otomatis tidak ikut terukur.

Hasil lokal dalam milidetik. Setiap sel menunjukkan median / persentil ke-90.

| Template | Chapter | Sebelum | Sesudah | Uji ulang terpisah |
| --- | ---: | ---: | ---: | ---: |
| Lector | 261 | 57,8 / 67,2 | 50,6 / 75,2 | 27,0 / 44,0 |
| Cards | 435 | 87,8 / 102,7 | 46,3 / 81,9 | 54,7 / 95,2 |
| Cards | 1.000 | 227,7 / 294,1 | 110,0 / 157,8 | 107,7 / 144,7 |

Pengecekan judul yang tidak cocok melewati scan daftar pada template yang sudah dikenal. Situs yang belum dikenal tetap bisa dipelajari. Dalam satu scan sinkron, Yomichi memakai ulang hasil pemeriksaan elemen induk, teks dan URL. Scan berikutnya membaca ulang DOM. Benchmark juga menguji perubahan visibilitas, tautan ke domain lain dan status terkunci.

Waktu dipengaruhi beban mesin. P90 Lector sempat memburuk pada pengukuran pertama dan membaik saat diulang. Median untuk 1.000 chapter masih di atas 100 ms. Angka ini tidak mengukur waktu muat situs, latensi notifikasi, FPS, RAM atau OCR. Tes memeriksa kebenaran hasil tanpa ambang waktu tetap.

## Batas dan implementasi

- `src/background/yomichi-arrival.js` mencari judul melalui indeks ringkasan Y2, memeriksa grup dan penolakan, serta mengambil acuan Y7. Jika ada beberapa kemungkinan tanpa pilihan yang jelas, tidak ada kartu. Perbedaan judul yang belum ditautkan dapat gagal cocok.
- `src/content/yomichi-arrival.js` memeriksa halaman detail setelah 450 ms, dengan paling banyak dua percobaan tambahan untuk halaman dinamis. Situs tambahan yang belum memiliki pola dapat mempelajari daftar sebelum ada riwayat yang cocok. Tautan diperiksa ulang sebelum dibuka. Tidak ada pencarian saat scroll, pengambilan HTML atau gambar tambahan, OCR, izin baru atau tab tersembunyi.
- Daftar parsial, terkunci, edisi ganda atau urutan meragukan tidak menghasilkan tombol otomatis ke chapter berikutnya. Pengguna tetap dapat melihat riwayat. Kartu bisa menampilkan chapter acuan saja jika daftar tidak terbaca. Tidak ada perpindahan posisi gambar antarwebsite.
- Pengingat halaman chapter memakai balasan penyimpanan Y1. Data kartu dirender dalam shadow root tertutup. Mode incognito, tab unduhan dan situs dengan Yomichi mati tidak memicu pengingat.
- Verifikasi dengan `bun run build`, `npm run test:unit` dan `node tests/yomichi-arrival.mjs`. Skenario Dandadan menggunakan Chrome dengan halaman simulasi MangaFire, MangaDex, Weeb Central dan satu situs tambahan. Tes IndexedDB memperluas grup hingga 17 situs dan memeriksa perubahan pilihan serta penolakan terhadap anggota lama. Perubahan struktur situs publik dapat memengaruhi hasil.
