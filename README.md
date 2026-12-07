# The Hita Finance

Sistem pencatatan keuangan dan peramalan arus kas untuk **The Hita Hospitality Group** —
mencatat pemasukan & pengeluaran berbasis Chart of Account (COA), memisahkan angka per
cabang dan per jenis usaha, serta memperkirakan **kapan kas akan habis** bila menjalankan
proyek besar seperti penambahan kamar.

---

## Masalah yang diselesaikan

| Kondisi sekarang | Dengan sistem ini |
|---|---|
| Sri Krisna, The Hita Legian & Play Laundry digabung di satu PMS GuestPro, dipisah hanya lewat penomoran COA | Semua unit berada di satu database, dipisah lewat **dimensi unit usaha** pada setiap baris jurnal |
| The Hita Uluwatu & IGYT Coffee di PMS terpisah, sehingga laporan gabungan harus disatukan manual | Laporan konsolidasi seluruh grup tersedia sekali klik, tanpa menggabungkan file |
| COA bengkak karena tiap cabang butuh nomor akun sendiri | Satu COA dipakai bersama; menambah cabang tidak menambah satu pun nomor akun |
| Belum ada cara memperkirakan dampak proyek besar terhadap kas | Menu **Peramalan** memproyeksikan saldo kas bulan demi bulan dan menunjukkan bulan saat kas menipis atau habis |

### Jawaban atas pertanyaan "apakah 1 sistem bisa mengatur semuanya?"

**Bisa.** Kuncinya adalah memisahkan dua hal yang selama ini tercampur:

- **Chart of Account** menjawab *"uang ini untuk apa?"* — listrik, gaji, pendapatan kamar.
- **Unit usaha** menjawab *"uang ini milik siapa?"* — Sri Krisna, Play Laundry, IGYT.

Di GuestPro keduanya dipaksa masuk ke satu kolom yang sama (nomor akun), sehingga cabang
baru berarti COA baru. Di sini keduanya jadi dua kolom terpisah pada setiap baris jurnal.
Akibatnya:

- Akun `6120.01 Biaya Listrik` dipakai kelima unit, tetapi laporannya tetap bisa dipisah.
- Satu tagihan listrik yang dipakai bersama hotel dan laundry bisa dibagi dua dalam satu
  bukti transaksi — sesuatu yang tidak mungkin dilakukan dengan pemisahan berbasis COA.
- Menambah cabang keenam cukup lewat menu **Unit Usaha**, tanpa menyentuh COA sama sekali.

---

## Unit usaha yang sudah terpasang

| Kode | Nama | Jenis | PMS lama |
|---|---|---|---|
| `SKR` | Sri Krisna | Hotel | GuestPro 1 |
| `THL` | The Hita Legian | Hotel | GuestPro 1 |
| `THU` | The Hita Uluwatu | Hotel | GuestPro 2 |
| `PLD` | Play Laundry | Laundry | GuestPro 1 |
| `IGYT` | IGYT Coffee & Eatery | Cafe & Resto | GuestPro 2 |

Kolom "PMS lama" hanya catatan asal data untuk membantu proses migrasi — di sistem ini
pengelompokan tersebut tidak lagi membatasi apa pun.

---

## Cara menjalankan

Yang perlu dipasang lebih dulu: **Node.js versi 20 atau lebih baru**
(unduh di <https://nodejs.org>, pilih versi LTS).

### Cara termudah (macOS)

Klik dua kali berkas **`mulai.command`**. Berkas itu memeriksa Node.js, memasang
komponen, menyiapkan database, menjalankan aplikasi, dan membuka browser secara
otomatis. Panduan lengkap langkah demi langkah ada di
[docs/panduan-macbook.md](docs/panduan-macbook.md).

### Lewat Terminal

```bash
# 1. Ambil kode dan masuk ke foldernya
git clone https://github.com/Sugandiganting/TheHita.git
cd TheHita

# 2. Pasang komponen yang dibutuhkan
npm install

# 3. Buat database + isi COA, unit usaha, dan data contoh 18 bulan
npm run setup

# 4. Jalankan
npm run mulai
```

Buka <http://localhost:3000> di browser.

Berkas `.env` dibuat sendiri dari `.env.example` saat perintah `npm run setup`,
`npm run mulai`, `npm run dev`, `npm run build`, atau `npm start` pertama kali
dijalankan. Perintah
yang sama juga menyamakan struktur database dengan skema bila skemanya berubah,
sehingga menu baru yang memerlukan tabel baru langsung bisa dipakai.

### Memperbarui

```bash
git pull
npm install
npm run mulai
```

Tidak ada langkah database yang perlu diingat: penambahan tabel dijalankan sendiri
saat aplikasi dinyalakan, dan data yang sudah ada tidak tersentuh — perubahan yang
akan menghapus data ditolak, bukan dijalankan diam-diam.

### Lewat unduhan ZIP

Kalau tidak memakai git, tombol **Code -> Download ZIP** di halaman GitHub juga
bisa. Isinya kode lengkap, tetapi dua berkas sengaja tidak ikut karena
di-*ignore*: `.env` dan database `prisma/hita.db`. Yang pertama dibuat otomatis;
yang kedua harus disalin sendiri dari folder lama, kalau tidak sistemnya akan
terbuka dengan data kosong. Setelah itu jalankan `npm install` lalu `npm run dev`
seperti biasa.

### Mulai dari data kosong

`npm run setup` ikut memasang data contoh supaya menu Peramalan langsung bisa dicoba.
Untuk memakai sistem dengan data asli tanpa transaksi contoh:

```bash
SEED_DEMO=0 npm run db:reset
```

COA, unit usaha, dan skenario peramalan tetap terpasang; hanya transaksi contoh dan
proyek contoh yang dilewati.

### Perintah lain

| Perintah | Kegunaan |
|---|---|
| `npm run mulai` | **Menjalankan untuk pemakaian sehari-hari** — menyusun ulang hanya bila kodenya berubah |
| `npm run dev` | Mode pengembangan: perubahan kode langsung terlihat, tetapi tiap halaman disusun saat pertama dibuka sehingga terasa lambat |
| `npm test` | Menjalankan pengujian mesin peramalan & aturan akuntansi |
| `npm run db:reset` | Mengosongkan database lalu mengisi ulang data awal |
| `npm run db:generate` | Menyusun ulang Prisma Client setelah skema database berubah |
| `npm run db:studio` | Membuka database secara langsung bila perlu koreksi manual |
| `npm run impor -- <berkas> --pms=PMS2 --unit=THL` | Impor lewat baris perintah, untuk banyak berkas sekaligus |
| `npm run impor-kas -- <Proyeksi.xlsx> <Kondisi_Keuangan.xlsx>` | Memuat posisi kas mingguan dari workbook kerja ke menu Rencana Kas |
| `npm run impor-riwayat -- <Proyeksi.xlsx>` | Mengisi posisi kas bulan-bulan yang sudah lewat, untuk menu Arus Kas Bulanan |
| `bash deploy/unggah-db.sh` | Menaikkan basis data komputer ini ke server, menggantikan yang di sana |

Jalankan semuanya lewat `npm run`, bukan `npx`. Perintah `npm run` memakai Prisma
yang terpasang di folder projek ini (versi 5), sedangkan `npx prisma` akan mengunduh
versi terbaru dari internet bila belum terpasang — paket itu kini alat yang berbeda
dan akan menolak dengan `No command registered for 'generate'`.

Pakai `npm run mulai`, bukan `npm run dev`, untuk pemakaian sehari-hari. Mode
pengembangan menyusun tiap halaman saat pertama dibuka: pada mesin pengujian,
halaman pertama perlu 16 detik dan tiap menu baru 1,5-4,7 detik, sedangkan mode
produksi siap dalam 0,2 detik dan tiap menu terbuka di bawah 0,1 detik.

### Di mana berkas Excel-nya ditaruh

Perintah impor membaca berkas dari folder tempat perintah itu dijalankan, yaitu
folder projek ini. Cara paling sederhana: salin workbook ke folder `data/` di
dalam projek, lalu sebut `data/Proyeksi.xlsx`. Nama berkas yang mengandung spasi
ditulis di antara tanda kutip.

```bash
mkdir -p data          # sekali saja
npm run impor-riwayat -- "data/Copy of Proyeksi The Hita orak orek.xlsx" --coba
```

Berkas Excel tidak akan ikut terkirim ke GitHub: `*.xlsx`, `*.xls`, `*.xlsm`, dan
seluruh folder `data/` diabaikan git. Ini penting karena repositori ini publik
sedangkan workbook berisi angka keuangan sebenarnya.

Berkas boleh juga ditaruh di luar projek asal jalurnya disebut lengkap. Di
Terminal macOS, jalur lengkap bisa didapat tanpa mengetik: ketik perintahnya
sampai `-- `, lalu seret berkasnya dari Finder ke jendela Terminal.

### Memuat posisi kas mingguan dari workbook

Menu Rencana Kas bisa diisi dari dua berkas kerja yang sudah dipakai sehari-hari,
tanpa mengetik ulang angkanya:

```bash
npm run impor-kas -- data/Proyeksi.xlsx data/Kondisi_Keuangan.xlsx --coba
npm run impor-kas -- data/Proyeksi.xlsx data/Kondisi_Keuangan.xlsx
```

Yang dibaca: baris saldo terakhir pada sheet **Saldo New Format**, lalu kolom bulan
berjalan pada sheet **Combined Cashflow Normal** untuk uang masuk dan belanja
Purchasing, HR, dan Bank Perusahaan. Proyeksi tiga skenario diambil dari kolom
proyeksi bulan itu di ketiga sheet Combined Cashflow, dan pengeluaran rutin per
bulan dari total uang keluar bulan lalu ditambah cicilan bank. Bulan-bulan
sesudahnya tidak ikut diimpor: angkanya diturunkan dari **pola musim** di
Master Data.

Angka belanja dicatat sebagai *setel ulang*, bukan tambah, karena workbook selalu
menyimpan total sejak awal bulan — jadi berkas yang sama boleh diimpor berkali-kali
tanpa menumpuk ganda. Jalankan dengan `--coba` dulu untuk melihat hasil bacaannya.

### Mengisi riwayat untuk Arus Kas Bulanan

`impor-kas` mengisi satu bulan berjalan secara lengkap. Untuk laporan **Arus Kas
Bulanan** yang dibutuhkan hanya dua angka per bulan — saldo kas akhir bulan dan
uang masuk — tetapi untuk seluruh bulan yang sudah lewat. Keduanya ada di sheet
Combined Cashflow, jadi cukup satu berkas:

```bash
npm run impor-riwayat -- data/Proyeksi.xlsx --coba
npm run impor-riwayat -- data/Proyeksi.xlsx
```

Yang dibaca: tiap kolom bulan yang sudah terjadi, yaitu kolom bertanda
**(Berjalan)** dan kolom bulan sebelumnya. Kolom **(Projected)** dan bulan
sesudah kolom berjalan terakhir dilewati. Saldo diambil dari baris **NET CASH
CUMMULATIVE (Cash Basis)** dan uang masuk dari baris **CASHFLOW**. Tanggal
laporan diambil dari baris tanggal di bawah judul kolom bila ada — "Saldo per 28
Oktober" terbaca sebagai tanggal 28 — selebihnya hari terakhir bulan itu.

Hasil bacaannya langsung diperiksa terhadap baris **NET CASH FLOW** di workbook
dan ditandai `cocok` atau `BEDA` per bulan, jadi ketidakcocokan ketahuan di
layar perintah, bukan baru setelah dibuka di aplikasi. Aman dijalankan
berulang: laporan dengan tanggal yang sama diperbarui, bukan digandakan.

Uang keluar tidak perlu diketik sama sekali. Saldo bank akhir bulan sudah
mencerminkan semuanya, jadi aplikasi menurunkannya sendiri: `uang keluar = uang
masuk − (saldo akhir − saldo akhir bulan lalu)`. Angka itu sudah termasuk
cicilan bank, sehingga lebih besar daripada baris `TOTAL CASHOUTFLOW` di
workbook sebesar `UTANG BANK`.

### Mengubah Sales Summary Report (PDF) menjadi jurnal

GuestPro juga bisa mengekspor **Sales Summary Report** sebagai PDF. Laporan itu memuat
pendapatan per tipe kamar untuk satu bulan, dan mencakup dua properti sekaligus yang
dibedakan lewat nama tipe kamarnya.

```bash
pip install pdfplumber
python3 scripts/baca-sales-summary.py laporan/*.pdf -o jurnal.csv
npm run impor -- jurnal.csv --pms=PMS2 --unit=THL --kolom=unit:3 --coba
```

Skrip memecah pendapatan menjadi Pendapatan Kamar, Pendapatan Lain-lain (kolom Extra
Charge), dan Pendapatan Laundry (kolom POS). Hasil pembacaan selalu dicocokkan dengan
baris total yang tercetak di laporan; bila tidak cocok skrip berhenti, bukan menghasilkan
angka yang salah.

### Impor lewat baris perintah

Untuk memuat banyak berkas sekaligus, mis. dua belas berkas bulanan:

```bash
# Lihat dulu hasilnya tanpa menyimpan apa pun
npm run impor -- data/*.csv --pms=PMS2 --unit=THL --coba

# Bila sudah yakin, jalankan tanpa --coba
npm run impor -- data/*.csv --pms=PMS2 --unit=THL
```

`--pms` menentukan arti penanda cabang pada nomor akun lama, `--unit` adalah cabang bawaan
untuk baris yang tidak membawa penanda apa pun. Berkas yang sama boleh dijalankan ulang —
bukti yang sudah masuk dikenali dan dilewati. Setelah selesai, seluruh buku diperiksa
keseimbangannya.

---

## Isi menu

### Dashboard
Ringkasan saldo kas, pendapatan, beban, dan laba bersih. Bisa difilter per cabang atau
ditampilkan konsolidasi seluruh grup. Termasuk perbandingan laba antar cabang dan
peringatan dini bila kas diproyeksikan habis.

### Cash and Bank
Tiga cara uang bergerak, masing-masing punya halamannya sendiri:

- **Transfer Money** — memindahkan uang antar rekening milik grup, misalnya dari Bank IGYT ke
  Bank The Hita Legian, atau dari bank ke Kas Kecil Purchasing. Transfer tidak menambah atau
  mengurangi kekayaan grup, hanya memindahkan letaknya.
- **Receive Money** — mencatat uang masuk. Satu penerimaan boleh dipecah ke beberapa akun sekaligus.
- **Pay Money** — mencatat uang keluar. Satu pembayaran boleh dipecah ke beberapa akun beban dan
  dibagi ke beberapa cabang, misalnya satu tagihan listrik satu meteran untuk hotel dan laundry.

Halaman **Ringkasan Saldo** menampilkan posisi tiap rekening per cabang, sehingga "Bank BCA milik
IGYT" dan "Bank BCA milik The Hita Legian" terbaca sebagai dua kantong uang berbeda meski memakai
satu nomor akun.

#### Transaksi antar cabang

Ketika uang berpindah antar cabang, sistem otomatis menambahkan sepasang baris:
`1190.01 Piutang Antar Unit` pada cabang pemberi dan `2190.01 Hutang Antar Unit` pada cabang penerima.

Tanpa keduanya, jurnal memang tetap balance secara keseluruhan — tetapi neraca masing-masing cabang
tidak lagi seimbang berdiri sendiri, dan laporan per cabang menjadi salah tanpa ketahuan. Saldo kedua
akun itu selalu saling meniadakan pada laporan konsolidasi; kartu **Posisi antar unit** di halaman
Ringkasan Saldo memantaunya.

### Impor Data
Memasukkan transaksi dari ekspor GuestPro. Nomor akun lama diterjemahkan otomatis ke COA baru
memakai tabel padanan, dan penanda cabang pada nomor akun (`-10`, `-30`, awalan `TH -`, `SK -`,
`IGYT -`) dipakai menentukan unit usahanya — sehingga berkas ekspor tidak perlu punya kolom cabang.

Alurnya tiga langkah: unggah berkas, cocokkan kolom (sistem menebak sendiri dari judulnya), lalu
periksa pratinjau sebelum disimpan. Hanya bukti yang seimbang yang masuk; sisanya dilaporkan
beserta nomor barisnya. Bukti yang menyentuh lebih dari satu cabang otomatis dilengkapi baris
antar unit. Berkas yang sama bisa diunggah ulang tanpa risiko data ganda.

Menerima CSV dan XLSX. Berkas `.xls` lama dari GuestPro perlu dibuka di Excel atau Numbers lalu
disimpan ulang — pustaka pembaca `.xls` untuk Node yang tersedia punya celah keamanan yang belum
diperbaiki, jadi sengaja tidak dipakai.

### Transaksi
Dua cara mencatat:

- **Entri cepat** — pilih *Pemasukan* atau *Pengeluaran*, isi nominal, kategori, dan kas
  yang dipakai. Jurnal debit/kredit dibuat otomatis. Ini untuk pemakaian harian.
- **Jurnal manual** — untuk transaksi yang menyentuh banyak akun sekaligus, misalnya satu
  tagihan listrik yang dibagi ke dua cabang, atau pelunasan hutang supplier. Tombol simpan
  baru aktif setelah debit dan kredit seimbang.

### Laporan
Laba rugi tersusun menurut COA, rincian saldo kas & bank, dan neraca saldo lengkap dengan
pemeriksaan keseimbangan debit-kredit. Semua bisa difilter per cabang dan per periode.

### Peramalan
Inti dari sistem ini — lihat bagian berikutnya.

### Proyek
Setiap proyek melewati alur persetujuan **Draft → Proposed → Funding Review → Approved**,
lalu **In Progress** sendiri saat tanggal mulainya tiba, dan **Completed**. Proyek bisa
**Rejected** (saat pengajuan atau peninjauan dana) atau **Cancelled** (setelah disetujui);
keduanya wajib disertai catatan. Setiap perpindahan dicatat oleh siapa dan kapan. Hanya
proyek **Approved** dan **In Progress** yang ikut memotong kas di Peramalan; proyek lama
berstatus *Direncanakan* dibaca sebagai Approved. Siapa yang boleh melakukan tiap langkah
diatur lewat **User Level** (lihat di bawah). Proyek Funding Review dan Approved (sebelum
mulai) bisa dikembalikan ke Draft.

Proyek yang berhenti di tengah jalan ditandai **On Hold** (mangkrak, alasannya wajib).
Sisa itemnya tidak lagi memotong kas sampai dilanjutkan (**Resume Project**, kembali ke
Approved); dari On Hold proyek juga bisa dibatalkan. Daftar proyek bisa disaring menurut
kelompoknya: Pengajuan, Berjalan, Selesai, Mangkrak, Batal. Proyek yang sudah berhenti
(On Hold, Completed, Cancelled) tetap membawa pembayaran sesudah posisi kas ke Rencana
Kas, karena uang itu belum tercermin di saldo.

**Item tambahan.** Item yang ditambahkan setelah proyek Approved tidak langsung masuk
rencana: ia dikumpulkan dalam **pengajuan tambahan** (Tambahan #1, #2, …) yang melewati
alur yang sama — Draft → Proposed → Funding Review → Approved, atau Rejected. Itemnya
baru ikut total proyek, memotong kas, dan bisa direalisasikan setelah pengajuannya
Approved. Selama pengajuan ditinjau itemnya terkunci (kembalikan ke Draft untuk
mengubah); yang sudah Approved tidak bisa ditarik lagi. Proyek yang On Hold, Completed,
atau Cancelled tidak menerima item baru.

Realisasi item dicatat per pembayaran: satu item boleh dibayar beberapa kali. Setiap
pembayaran boleh mencatat **qty** yang dibeli; nominalnya terisi sendiri dari qty × harga
satuan RAB dan bisa diubah sesuai harga nyata. Qty boleh dikosongkan untuk DP atau termin. Status
pembelanjaannya (**Belum dibayar / Sebagian / Selesai**) berdiri sendiri; item boleh
ditandai selesai walau realisasinya tidak sama dengan rencana, dan selisihnya tampil
sebagai *hemat* atau *lebih*. Peramalan hanya menghitung yang masih akan keluar: nol
untuk item selesai, rencana dikurangi yang sudah dibayar untuk yang belum.
Kolom realisasi, selisih, status per item, dan tombol **Realisasi** baru muncul setelah
proyek **Approved** (sesudah Funding Review), dan server pun menolak pencatatan sebelum itu.
Bila proyek dikembalikan ke Draft, pembayaran yang sudah tercatat tetap tersimpan dan tampil
lagi setelah disetujui ulang.

**Hemat** dihitung per item setelah item ditandai selesai: RAB dikurangi realisasi.
Jumlahnya per proyek (hemat dikurangi yang lebih mahal) tampil di menu Proyek dan di
halaman detailnya. Angka ini informasi kinerja saja: tidak ikut menghitung uang keluar
maupun plafon belanja, dan tidak berubah karena posisi kas diperbarui.

Proyek yang **Approved / In Progress** ikut memotong kas di **Rencana Kas Mingguan**
(boleh belanja, "Kapan kas habis", dan kemampuan beli di rencana belanja) menurut tanggal
rencana dibayar tiap item. Item yang belum selesai dihitung sisanya (RAB − sudah dibayar);
yang tanggal rencananya sudah lewat dihitung di bulan berjalan. Item selesai hanya
realisasinya. Pembayaran yang tanggalnya sebelum atau pada tanggal posisi kas sudah ada di
saldo, jadi tidak dihitung lagi. Item proyek bulan itu tampil di panel **Belanja bulan
ini** di Rencana Kas.

Rencana belanja modal beserta jadwal pembayaran per item (qty × harga satuan = total, dan
akun yang menanggungnya wajib dipilih; item bisa diubah selama proyek berjalan), sumber dana (kas sendiri,
pinjaman bank, atau setoran modal), dan perkiraan tambahan pendapatan setelah proyek
beroperasi. Jadwal inilah yang disuntikkan ke proyeksi arus kas.

### RAB
Rencana Anggaran Biaya bulanan, dipisah menjadi dua menu: **Input RAB** untuk menyusun
anggaran, **Laporan RAB** untuk melihat anggaran, realisasi, dan sisanya.

**Daftar RAB bisa disaring** dua tingkat: RAB-nya (jenis — boleh lebih dari satu, pemilik, status draf/disahkan,
rentang bulan) dan baris rinciannya (kata kunci barang/akun/catatan seperti "STAAH" atau
"Gaji", status realisasi, rentang tanggal rencana atau realisasi). Bila penyaring baris
aktif, total tiap RAB dan total keseluruhan dihitung dari baris yang cocok saja, dan
baris-baris itu tampil di tabel *Rincian yang cocok* — mis. total STAAH di semua RAB.

**Impor dari Excel** (tombol di Input RAB, hak *Impor RAB dari Excel* di User Level)
memasukkan RAB Purchasing dari template bulanan: satu sheet per cabang (nama sheet = nama
atau kode cabang; "SRK" dibaca SKR), kolom bulan seperti "Des 2026", dan bila ada **TOTAL
REALISASI**, **EXECUTION DATE** (tanggal rencana), serta **URGENSI**. Barang dicocokkan
dengan master barang lewat kode dan departemen; akunnya mengikuti master barang dan tidak
ada barang baru yang dibuat. Baris tanpa HARGA (listrik pascabayar) dibaca sebagai rupiah
langsung. *Periksa dulu* menampilkan ringkasan per cabang dan semua masalah tanpa menulis
apa pun; *Impor* menyimpan semuanya sebagai **draf** dalam satu transaksi. RAB draf yang
sudah ada diganti isinya bila *Timpa* dicentang; RAB yang sudah disahkan tidak pernah
disentuh. Realisasi tercatat sebagai pembayaran pada tanggal rencananya, tampil di RAB draf
untuk dibaca, dan baru ikut Rencana Kas setelah RAB-nya disahkan.

Tiap RAB punya **jenis**: Purchasing (disusun per barang), Umum, dan jenis yang
ditambahkan sendiri di **Master Data › Jenis RAB** seperti HR atau Management (per akun).
Satu cabang boleh punya satu RAB tiap jenis dalam sebulan. Seluruh baris RAB yang
**sudah disahkan** masuk panel *Belanja bulan ini* di Rencana Kas; RAB draf belum dihitung
dan disebut di bawah panel itu. RAB per akun yang masih draf bisa diganti jenisnya, dan barisnya bisa dipindah ke RAB
lain milik cabang dan bulan yang sama.

**Gaji dibaca dari RAB lewat akunnya.** Baris RAB berakun kelompok `6130 Biaya Karyawan`
(gaji, service, THR, bonus dan gaji management), di RAB jenis apa pun, dipakai Rencana
Kas sebagai *kebutuhan gaji*: gaji **awal** bulan depan, yaitu baris yang dibayar tanggal
1–7, harus tersedia di saldo akhir bulan ini. Itulah cadangan di plafon dan batas aman
rencana belanja. Service dan bonus pertengahan bulan ditutup uang masuk bulan itu sendiri.
Baris bulan depan yang belum bertanggal memakai tanggal baris yang sama bulan ini; yang
tidak punya keduanya ikut dijaga. Angka yang diketik di *Asumsi bulanan* tetap menang.

**Belanja bulan ini.** Rencana Kas tidak lagi memakai kategori dengan jatah yang diketik
sendiri. Seluruh uang keluar bulan berjalan diambil dari satu panel, *Belanja bulan ini*,
yang terisi otomatis dari sumbernya: baris RAB yang sudah disahkan (semua jenis, semua
cabang), item proyek Approved, komitmen, kewajiban terjadwal, dan cicilan rencana belanja.
Aturannya satu: yang belum selesai dihitung sisanya, yang selesai hanya realisasinya, dan
pembayaran sebelum atau pada tanggal posisi kas sudah ada di saldo. Realisasinya dicatat
di menu asalnya (RAB, Proyek, atau tanda dibayar komitmen di panel itu).
Panel itu bisa disaring menurut nama, **jenis** — boleh lebih dari satu (HR, Purchasing,
Management, Proyek, Komitmen, …), **status realisasi** (belum, sudah, sebagian, selesai), dan **rentang tanggal**
— tanggal realisasi (pembayaran terakhir) atau tanggal rencana. Total di bawah tabel
mengikuti hasil saringan. Untuk bulan-bulan sebelumnya, pilih bulannya di kepala halaman.

*Boleh belanja* = saldo posisi kas + sisa uang masuk − belanja bulan ini − gaji awal bulan
depan: ruang belanja di luar semua yang sudah dijadwalkan, angka yang sama dipakai
kalkulator rencana belanja. Tabel mingguan menaruh jadwal keluar di minggu tanggalnya dan
membandingkannya dengan target uang masuk. Belanja yang tidak ada di RAB, komitmen, atau
proyek tidak terhitung, jadi panel memperingatkan RAB yang masih draf dan cabang yang
belum punya RAB disahkan bulan itu. Bulan-bulan sesudahnya tetap memakai pengeluaran
rutin.

Satu RAB dimiliki satu **pemilik anggaran**, yang bisa berupa satu cabang (`THL`) atau satu
kelompok cabang (`THL+SKR`) untuk biaya yang ditanggung bersama. Bentuknya sama persis
dengan penanda pada baris jurnal, sehingga anggaran dan realisasi selalu diukur dengan
dasar yang sama — lihat [Siapa menanggung apa](#siapa-menanggung-apa).

Beberapa hal yang menentukan laporannya bisa dipercaya:

- **Biaya bersama tidak dihitung sebagai realisasi cabang.** Gaji staf yang bekerja di
  Legian dan Sri Krisna bukan sesuatu yang bisa dikendalikan Legian sendiri; menagihkannya
  ke RAB Legian membuat selisihnya tidak bermakna. Biaya seperti itu punya RAB tersendiri
  atas nama kelompok penanggungnya.
- **Akun yang terpakai tanpa pernah dianggarkan tetap ditampilkan**, ditandai tersendiri.
  Menyembunyikannya akan membuat total realisasi di laporan tidak sama dengan beban yang
  benar-benar terjadi.
- **RAB yang sudah disahkan terkunci.** Untuk mengubahnya, kembalikan dulu ke draf —
  anggaran tidak berubah diam-diam setelah disepakati.
- **Salin ke bulan lain** menyalin nominalnya apa adanya ke tiap bulan sampai bulan yang
  dipilih, dan selalu menghasilkan draf. Perkiraan tanggal belanja ikut ke tanggal yang
  sama di bulan tujuan (tanggal yang tidak ada jatuh ke hari terakhir bulan itu). Bulan yang sudah punya RAB sejenis dilewati,
  kecuali dicentang **Timpa**: isinya lalu diganti dengan RAB yang disalin, untuk
  meneruskan perubahan anggaran ke bulan-bulan sesudahnya. RAB yang sudah disahkan atau
  sudah ada realisasinya tidak pernah ditimpa. Yang menyusun anggaran tetap orangnya,
  bukan sistem.
- **Satu akun boleh dianggarkan beberapa kali** pada RAB selain Purchasing, misalnya
  Neuviz, Guestpro, dan STAAH yang sama-sama Biaya Software dan Langganan. Catatannya
  yang membedakan, jadi catatan wajib diisi begitu akunnya sudah ada di RAB itu.
  Realisasi dilaporkan per baris; perbandingan dengan jurnal tetap per akun, karena
  jurnal tidak mencatat tagihan mana yang dibayar.
- **Realisasi RAB sama dengan realisasi item proyek.** Setelah RAB disahkan, setiap baris
  dicatat per pembayaran: tanggal, nominal, catatan, dan qty untuk RAB per barang (nominal
  terisi dari qty × harga satuan dan bisa diubah). Baris ditandai **selesai** bila belanjanya
  tuntas; hemat = anggaran − realisasi, informasi saja. Realisasi lama yang dulu diketik
  sekali tetap terbaca sebagai entri pertama. Di Rencana Kas, sisa baris yang belum selesai
  tetap dihitung akan keluar, item selesai hanya realisasinya, dan pembayaran bertanggal
  sebelum atau pada tanggal posisi kas tidak dikurangkan lagi karena sudah ada di saldo.

### User Level
**Master Data › User Level** mengatur hak akses tiap kelompok pengguna. Level ditambah
dan diubah lewat dialog bertab: satu tab per menu, hak dikelompokkan per sub menu, dengan
*Pilih semua* per tab dan per sub menu. Levelnya dipasang ke pengguna di menu **Pengguna**.
Saat ini yang diatur:

- **Proyek** — buat & ubah proyek, Submit Proposal, Approve Plan, Approve Funding, Reject,
  Return to Draft, Put On Hold & Resume, Mark Completed, Cancel Project, dan catat
  realisasi. Pengajuan item tambahan memakai hak yang sama dengan langkah senamanya.
- **Master Data** — untuk setiap menu (Chart of Account, Unit Usaha, Musim, Target Margin,
  Jenis RAB, Kewajiban Terjadwal, Kendaraan, Pengguna, User Level): **Lihat, Tambah, Ubah,
  Hapus**, ditampilkan sebagai tabel di dialognya. Tanpa *Lihat*, menunya disembunyikan dari
  sidebar dan halamannya tidak bisa dibuka; mencentang Tambah/Ubah/Hapus ikut mencentang
  Lihat. Menonaktifkan pengguna memakai hak *Hapus Pengguna*. Hak lama "Kelola pengguna &
  user level" otomatis dibaca sebagai seluruh hak Pengguna dan User Level.

Server menolak langkah yang tidak dimiliki penggunanya, dan tombolnya tidak ditampilkan;
kartu persetujuan menyebut langkah berikutnya yang menunggu pengguna lain. Hak akses dibaca
dari basis data setiap kali, jadi perubahan langsung berlaku tanpa masuk ulang. Pengguna
yang belum diberi level berakses penuh seperti sebelum fitur ini ada — supaya tidak ada yang
terkunci — dan sistem menolak perubahan yang membuat tidak ada lagi pengguna aktif dengan hak
Lihat dan Ubah untuk Pengguna dan User Level. Menu di luar Proyek dan Master Data belum
dibatasi.

### COA
Daftar akun (±125 akun bawaan, disusun mengikuti kebiasaan pembukuan hotel di Indonesia).
Bisa ditambah, diubah, atau dinonaktifkan. Akun bertanda **kas** adalah akun yang saldonya
dipakai mesin peramalan.

Nama beberapa akun beban disamakan dengan template RAB (mis. *Biaya Amenities*, *Biaya
Cleaning & Supplies*, *Biaya Chemical Laundry*, *Biaya Supplies & Packaging IGYT*), dan air
isi ulang IGYT mendapat akun sendiri (6160.07). Nomor akunnya tetap, jadi riwayat jurnal dan
RAB tidak berubah. Penyelarasan ini berjalan sendiri saat aplikasi dinyalakan
(`scripts/selaraskan-coa.ts`, daftarnya di `src/lib/coa-selaras.ts`) dan hanya mengubah akun
yang namanya masih nama lama.

### Unit Usaha
Daftar cabang dan jenis usaha. Menambah cabang baru cukup dari sini.

---

## Cara kerja peramalan

Mesin peramalan berada di [`src/lib/forecast.ts`](src/lib/forecast.ts) dan bekerja dalam
enam langkah:

1. **Mengumpulkan histori.** Seluruh jurnal diringkas menjadi pemasukan dan pengeluaran
   kas per bulan.
2. **Mencari pola dasar** dengan salah satu dari tiga metode:
   - *Rata-rata tertimbang* (bawaan) — bulan terbaru diberi bobot lebih besar. Cocok bila
     kondisi usaha sedang berubah.
   - *Rata-rata sederhana* — semua bulan berbobot sama. Paling stabil.
   - *Garis tren* — mengikuti arah naik atau turun dari data.
3. **Mengoreksi pola musiman.** Bila histori sudah 12 bulan atau lebih, sistem menghitung
   indeks tiap bulan — misalnya Agustus biasanya 35% di atas rata-rata, Februari 20% di
   bawah. Pola musim dihilangkan dulu sebelum mencari tren, lalu dipasang kembali pada
   hasil ramalan, supaya tren tidak tertipu oleh perbedaan high/low season.
4. **Menerapkan asumsi pertumbuhan** pendapatan dan kenaikan biaya per tahun, dihitung
   berbunga majemuk per bulan.
5. **Menyuntikkan rencana proyek** — belanja modal sesuai jadwal pembayaran, pencairan
   pinjaman, cicilan (rumus anuitas), serta tambahan pendapatan dan biaya setelah proyek
   beroperasi.
6. **Menggulung saldo kas** bulan demi bulan untuk menemukan kapan saldo menembus batas
   aman dan kapan saldo menjadi minus.

### Angka yang dihasilkan

| Angka | Artinya |
|---|---|
| **Kapan uang habis** | Bulan pertama saldo kas diproyeksikan minus, beserta sisa waktunya dari sekarang |
| **Saldo terendah** | Titik paling kritis sepanjang periode proyeksi, dan bulan terjadinya |
| **Kemampuan belanja proyek** | Dana maksimum yang bisa dikeluarkan sekarang tanpa menembus batas aman — dihitung tanpa memperhitungkan proyek yang sudah ada |
| **Surplus/defisit rata-rata** | Selisih pemasukan dan pengeluaran rutin per bulan, sebelum belanja proyek |
| **Cukup tidak untuk membeli** | Apakah kas cukup membeli sesuatu, dan berapa kali pembelian itu perlu dipecah bila belum |

### Cukup tidak untuk membeli?

Pemeriksa kemampuan beli di menu **Peramalan**. Isi harga barang, lalu sistem menjawab
cukup atau tidak, dan bila tidak — berapa kali pembelian itu perlu dipecah supaya aman.

| | |
|---|---|
| **Dipecah berapa kali** | 1 berarti dibayar sekaligus. Jaraknya bisa mingguan atau bulanan. |
| **Jawabannya** | Cukup, atau kurang sekian dari batas aman, beserta bulan titik terendahnya |
| **Usulannya** | Jumlah cicilan terkecil yang membuat pembelian itu aman |

Dua hal yang membuat jawabannya bisa dipercaya:

- **Yang diperiksa bukan hanya saat tiap cicilan dibayar, tetapi juga bulan-bulan
  sesudahnya.** Pembelian menurunkan saldo kas seterusnya, jadi bisa saja tiap cicilan
  terlihat aman tetapi kasnya jebol beberapa bulan kemudian. Pemeriksaan yang hanya
  melihat titik pembayaran akan memberi lampu hijau yang keliru.
- **Ada pembelian yang tidak akan pernah terjangkau.** Kalau pada akhirnya seluruh harga
  membuat kas menembus batas aman, dipecah berapa kali pun tidak menolong, dan sistem
  mengatakannya apa adanya daripada mengusulkan cicilan yang sia-sia.

Skenario **Optimis** di panel Rencana belanja memakai aturan yang lebih longgar: batas
aman (gaji awal bulan depan) hanya diperiksa di akhir bulan, sedangkan pada hari
pembayaran cukup kas tidak minus — kecuali pembayaran tanggal 1–7, saat gaji awal bulan
dibayar dari saldo yang sama. Pesimis dan Normal tetap memeriksa batas aman di setiap
hari pembayaran. Saat Optimis dipilih, panel menyebut posisi uang masuk bulan ini yang
sebenarnya (paling dekat ke skenario mana), supaya hasil yang longgar tidak terbaca
sebagai keputusan.

Satu anggapan yang perlu diingat: di dalam satu bulan, arus kas dianggap mengalir rata
tiap hari. Kenyataannya hotel menerima uang hampir tiap hari, tetapi gaji dan tagihan
besar menumpuk di tanggal tertentu. Untuk pembelian yang mepet dengan batas aman, jangan
bersandar pada selisih beberapa hari.

### Menguji sebuah proyek

1. Buat proyek di menu **Proyek** beserta rincian biaya dan jadwal pembayarannya.
2. Buka **Peramalan**. Proyek aktif otomatis ikut dihitung.
3. Isi *Saldo kas minimum yang dijaga* — misalnya tiga bulan biaya operasional.
4. Hapus centang proyek tersebut untuk membandingkan kondisi kas dengan dan tanpa proyek.
5. Perhatikan tabel **Rincian bulanan**: baris kuning berarti saldo di bawah batas aman,
   baris merah berarti saldo minus.

Seluruh asumsi tersimpan di alamat halaman, sehingga satu skenario bisa disalin dan
dikirim ke pemilik atau bank lewat tautan biasa.

### Batasan yang perlu diketahui

- Ramalan hanya sebaik data yang diinput. Di bawah 3 bulan histori hasilnya masih kasar;
  pola musiman baru aktif setelah 12 bulan.
- Beban penyusutan sengaja **tidak** diperhitungkan karena bukan pengeluaran kas.
- Sistem memproyeksikan kelanjutan pola masa lalu. Kejadian luar biasa — pandemi,
  penutupan jalan, pembukaan pesaing besar — tidak bisa ditebak dari data historis.
  Gunakan kolom asumsi pertumbuhan untuk menurunkan proyeksi secara manual bila perlu.

---

## Struktur data

```
BusinessGroup                     grup usaha, untuk konsolidasi
└── BusinessUnit                  cabang / jenis usaha (SKR, THL, THU, PLD, IGYT)

Account                           COA, dipakai bersama seluruh unit

JournalEntry                      bukti transaksi
└── JournalLine                   baris debit/kredit — membawa accountId DAN unitId
                                  (inilah yang memisahkan cabang tanpa menggandakan COA)

Project                           rencana belanja modal
└── ProjectCostItem               rincian biaya + jadwal pembayaran

MonthlyStat                       statistik operasional (kamar terjual, tamu)
ForecastScenario                  skenario peramalan tersimpan
```

Setiap transaksi disimpan sebagai jurnal **double-entry**. Sistem menolak jurnal yang
tidak seimbang dan menolak posting ke akun induk, sehingga laporan selalu bisa
dipertanggungjawabkan.

---

## Struktur COA

| Rentang | Kelompok | Contoh |
|---|---|---|
| `1110` – `1120` | Kas & bank | Kas Pemasukan, Petty Cash FO, Bank Mandiri/BCA, Shopee Pay |
| `1130` – `1131` | Piutang | Guest Ledger, Piutang EDC, Piutang Booking.com, Piutang Traveloka |
| `1140` – `1143` | Persediaan | Amenities, Chemical HK, Bahan Makanan, Linen, Chemical Laundry |
| `1190` / `2190` | Antar unit | Piutang & Hutang Antar Unit (dibuat otomatis) |
| `1210` – `1220` | Aset tetap | Gedung & Bangunan, FF&E, Aset Dalam Pengerjaan |
| `2101` – `2103` | Kewajiban | Account Payable, Utang Pajak, Hotel Tax / PHR, Service Charge |
| `3101` | Modal | Modal Pemilik, Prive, Laba Ditahan, Opening Balance Equity |
| `4110` – `4113` | Pendapatan | Pendapatan Kamar, F&B Makanan, Laundry Kiloan, Rental Motor |
| `5110` | Harga pokok | HPP Food, HPP Minuman, HPP Breakfast, HPP Tour & Transfer |
| `6110` | Komisi OTA | Komisi Booking.com, Agoda, Traveloka, Klook, Trip.com |
| `6120` – `6191` | Beban operasional | Biaya Listrik, Gaji Karyawan, Pemeliharaan AC, Biaya Laundry |
| `7110` / `8110` | Non operasional | Interest Income, Bank Charge Expense |

<a id="siapa-menanggung-apa"></a>

### Siapa menanggung apa

Sebagian biaya di GuestPro tidak menyebut cabangnya. Siapa yang menanggungnya ditetapkan
di [`src/lib/beban-bersama.ts`](src/lib/beban-bersama.ts), bukan diterka dari pendapatan:

| | GuestPro 1 (Uluwatu + IGYT) | GuestPro 2 (Legian + Sri Krisna + Laundry) |
|---|---|---|
| Listrik | **Uluwatu + IGYT** — satu meteran | sudah bertanda cabang |
| Air PDAM (`6120.10`) | **Uluwatu + IGYT** — satu meteran | Legian + Sri Krisna |
| Software & Langganan | Uluwatu | **Legian** |
| Gaji & Service Karyawan | Uluwatu | **Legian + Sri Krisna** — stafnya orang yang sama, berpindah lokasi |
| Bonus & Gaji Management | Uluwatu | **Legian + Sri Krisna** |
| Lainnya | Uluwatu | Legian + Sri Krisna |

Biaya yang penanggungnya satu cabang dicatat sebagai biaya langsung cabang itu. Yang
ditanggung beberapa cabang tetap dibagi supaya pembukuan tiap cabang balance, tetapi
barisnya diberi penanda kelompok (`JournalLine.sharedGroup`) sehingga laporan bisa
menyajikannya kembali sebagai satu beban bersama — bukan sebagai biaya yang bisa
dikendalikan cabangnya. Ini sejalan dengan USALI, yang menempatkan *undistributed
operating expenses* di bawah departmental profit.

---

Struktur ini diambil langsung dari COA GuestPro yang sedang dipakai, dengan akun yang
digandakan per cabang digabung menjadi satu. Padanan nomor lama ke nomor baru ada di
[docs/pemetaan-coa-guestpro.md](docs/pemetaan-coa-guestpro.md).

Daftar lengkap ada di [`src/lib/coa-template.ts`](src/lib/coa-template.ts).

---

## Rencana migrasi dari GuestPro

1. **Tutup buku** di GuestPro sampai tanggal tertentu, misalnya akhir bulan.
2. **Catat saldo awal.** Isi saldo kas & bank tiap unit lewat menu *Unit Usaha*, atau buat
   jurnal pembuka memakai akun `3101.02 Opening Balance Equity`.
3. **Pakai tabel padanan COA.** Seluruh 376 baris akun dari kedua berkas GuestPro sudah
   dipetakan ke nomor baru di [docs/pemetaan-coa-guestpro.md](docs/pemetaan-coa-guestpro.md).
   Akun yang dulu digandakan per cabang — `Biaya Listrik - TH`, `Biaya Listrik - SRK`, dan
   `Biaya Listrik` pada PMS satunya — kini menjadi satu akun `6120.01 Biaya Listrik`,
   dibedakan oleh kolom unit.
4. **Jalankan paralel satu bulan.** Catat di kedua sistem, lalu bandingkan laba rugi dan
   saldo kas untuk memastikan hasilnya cocok.
5. **Masukkan histori** minimal 12 bulan bila ingin peramalan langsung memperhitungkan
   pola musiman — ini investasi waktu yang paling berpengaruh pada kualitas ramalan.

Langkah, laporan GuestPro mana yang dipakai, dan keputusan pembagian beban bersama
antar cabang dijelaskan di [docs/impor-data-guestpro.md](docs/impor-data-guestpro.md).
Ringkasnya:

```bash
python3 scripts/baca-pnl.py laporan/PnL-*.pdf --keluar=data/pnl.json
npx tsx scripts/pnl-ke-jurnal.ts data/pnl.json --keluar=data/jurnal-pnl.csv
npm run impor -- data/jurnal-pnl.csv --pms=PMS2 --unit=THL --coba
```

Perhatian: **Profit and Loss Report** dan **Sales Summary** tumpang tindih isinya. Laba
rugi yang dipakai sebagai sumber angka pembukuan; Sales Summary hanya untuk statistik
room night dan pax. Mengimpor keduanya untuk bulan yang sama berarti mencatat
pendapatan dua kali.

---

## Catatan teknis

- **Next.js 15** (App Router) + **React 19** + **TypeScript**
- **Prisma** + **SQLite** — database berupa satu berkas, mudah dicadangkan (salin
  `prisma/hita.db`). Untuk pemakaian banyak orang sekaligus, ubah `datasource` di
  `prisma/schema.prisma` ke PostgreSQL tanpa mengubah kode aplikasi.
- **Tailwind CSS** untuk tampilan, **Recharts** untuk grafik
- Perhitungan tanggal memakai UTC agar hasilnya tidak bergeser karena zona waktu server
- Nilai uang disimpan dalam rupiah penuh

### Pengujian

```bash
npm test
```

Mencakup: aritmetika periode, ketiga metode estimasi, indeks musiman, rumus cicilan
anuitas, deteksi bulan kas habis, pengaruh proyek terhadap saldo, dan pembentukan jurnal
double-entry.

---

## Keamanan

Setiap pengguna masuk dengan nama pengguna dan kata sandi. Hak akses per user level saat
ini mengatur menu Proyek dan seluruh Master Data; menu lain masih terbuka untuk semua
pengguna yang bisa masuk, jadi berikan akun hanya kepada orang yang berhak melihat
pembukuan.
