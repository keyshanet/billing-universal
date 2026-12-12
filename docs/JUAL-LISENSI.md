# Menjual Aplikasi (Lisensi Tahunan) — Panduan Penjual

Aplikasi ini bisa Anda jual **per tahun** (mis. Rp 200.000/tahun) ke pembeli. Dua cara pakai yang
didukung:

| Model | Untuk siapa | Data pembeli | Cara pembeli masuk |
|---|---|---|---|
| **Pasang sendiri** (lisensi) | Pembeli mau aplikasinya di server sendiri | Di server pembeli masing-masing | Alamat server pembeli sendiri |
| **Terpusat** | Pembeli tidak mau repot pasang apa pun | Di server Anda, **satu file database per pembeli** | `<alamat-anda>/t/<kode>/login` |

Keduanya sudah tersedia. Perbedaan yang penting untuk Anda pahami:

- **Pasang sendiri** lebih murah tenaga Anda, tapi pembeli memegang salinan aplikasinya.
- **Terpusat** lebih kuat dari sisi lisensi (pembeli tidak memegang salinan aplikasinya) dan pembeli
  tidak perlu memikirkan server/VPS — tetapi seluruh data pembeli berada di server Anda, jadi Anda
  perlu menyiapkan cadangan (lihat bagian 7) dan menyampaikan hal ini secara jujur ke pembeli.

Fitur lisensi di bawah ini adalah fondasi kedua model: **masa berlaku + perpanjangan otomatis**.
Perilaku saat masa berlaku habis: **login diblokir**, pembeli hanya melihat halaman
"akun berakhir — silakan perpanjang". **Data pelanggan/tagihan pembeli tidak pernah dihapus.**

---

## 1. Yang Anda (penjual) siapkan sekali

1. **Server lisensi terpisah (cara yang dipakai sekarang).** Pemilik menjalankan aplikasi
   `lisensi-7x4q` (aplikasi terpisah, alamatnya hanya diketahui pemilik) — di sana pemilik membuat
   sandi panel, mengatur harga + payment gateway (**Pengaturan**), dan menerbitkan kode
   (**Lisensi → Terbitkan kode baru**). Aplikasi Billing Universal milik pembeli **tidak menampilkan
   alamat server lisensi** sama sekali: pembeli cukup menempelkan KODE, dan perpanjangan dilakukan
   lewat API server-ke-server sehingga browser pembeli tidak pernah dibuka ke alamat penjual.
2. Bila Anda ingin memakai aplikasi Billing Universal Anda sendiri sebagai server lisensi (cara lama,
   masih didukung): **Pengaturan → Pembayaran Online → Pembayaran Online – Perpanjangan Lisensi** →
   aktifkan gateway + isi Merchant code / API key / Private key, lalu **Lisensi** → mode
   **Pemilik** → simpan. Pastikan alamat callback terdaftar di dashboard gateway:
   `https://domain-anda/callback/tripay` atau `/callback/duitku`.

> Pada cara lama, aplikasi Anda di server ini berperan ganda: dipakai untuk usaha Anda **dan** menjadi
> **server lisensi** tempat aplikasi pembeli memeriksa masa berlakunya. Keterbatasannya: alamat itu
> ikut terlihat di aplikasi pembeli. Karena itu aplikasi lisensi dipisah (poin 1).

## 2. Membuat akun pembeli + menerbitkan lisensi

Buka **Panel Pemilik** (`👑` di menu, atau `/pemilik`):

1. Isi **nama pembeli/usaha**, WhatsApp, email, paket, harga (bawaan Rp 200.000), masa berlaku
   (bawaan 12 bulan) → tekan **Terbitkan Lisensi**.
2. Aplikasi membuat kode seperti `LIS-XXXX-XXXX-XXXX`. Kirim kode itu ke pembeli
   (tombol **Salin** tersedia di tabel).

Tabel panel pemilik menampilkan: kode, paket, berlaku sampai, **sisa hari**, apakah sudah
**terpasang** (terikat ke server pembeli), versi aplikasi pembeli, dan waktu cek terakhir.

## 3. Pembeli memasang aplikasinya

Ada dua cara memasang; keduanya harus memasukkan **kode lisensi** dari Anda.

### A. Dari GitHub (disarankan — pembaruan satu klik)

```bash
git clone https://github.com/<akun-anda>/<repo>.git /opt/billing
cd /opt/billing && npm install --omit=dev && PORT=3005 npm start
```

Sejak 18 Des 2026 **mode uji coba dihapus**: aplikasi selalu berjalan sebagai instalasi
**pembeli** yang wajib berlisensi. Instalasi baru langsung terkunci (HTTP 402) dan baru bisa
dipakai setelah kode lisensi dimasukkan. Halaman `/setup` tetap terbuka supaya admin pertama
bisa dibuat lebih dulu.

Aktivasi: buka halaman **Lisensi** (bisa tanpa login) → tempel **kode lisensi**. Hanya itu
isiannya — mode aplikasi, masa uji coba, harga, dan alamat server lisensi tidak lagi muncul di
antarmuka. Alamat server lisensi diatur di aplikasi (bawaan di `src/config.js`
`URL_LISENSI`, bisa ditimpa env `LISENSI_URL` saat pemasangan) dan **tidak pernah dikirim ke
browser**. Bila aktivasi gagal, aplikasi tetap terkunci sampai kode benar-benar diterima.

Pembaruan aplikasi untuk pembeli: **Pengaturan → Sistem → Pembaruan Aplikasi** →
**Cek pembaruan** → **Perbarui sekarang** (`git pull --ff-only` + `npm install --omit=dev`
bila dependensi berubah). Setelah terpasang, aplikasi **mulai ulang sendiri** (bila dijalankan
sebagai layanan systemd) — tidak ada tombol mulai ulang terpisah. Folder `data/` (database)
diabaikan Git sehingga data pembeli tidak pernah tertimpa. Rincian: `docs/PASANG-GITHUB.md`.

### B. Dari zip / salin folder

1. Pembeli menyalin folder aplikasi ke servernya (`npm install --omit=dev`, `npm start`),
   lalu membuka `/setup` untuk membuat admin pertama.
2. Masuk sebagai admin → halaman **Lisensi** → pilih mode **Pembeli**, isi **Alamat server
   lisensi** = alamat aplikasi Anda (mis. `https://billing.usaha-anda.com`), lalu
   **Aktivasi** dengan kode dari Anda. Tombol pembaruan otomatis tidak tersedia untuk
   pemasangan cara ini (tanpa Git).
3. Setelah aktif, masa berlaku tersimpan di instalasi pembeli dan **diperiksa ulang otomatis**
   (tiap 6 jam, dan selalu saat aplikasi baru menyala).

Satu kode hanya berlaku untuk **satu instalasi** (diikat ke “sidik instalasi” server pembeli).
Bila pembeli pindah server, tekan **Lepas pengikatan instalasi** di panel pemilik — kode bisa
dipakai lagi di server baru.

> **Instalasi lama / Anda sendiri:** menghindari penguncian? Mode **Tanpa lisensi** dan
> **Pemilik** tidak pernah dikunci. Yang berubah pada versi ini hanyalah **bawaan untuk
> instalasi baru** (mode `uji`); database instalasi yang sudah ada tetap memakai nilainya
> sendiri.

## 4. Saat masa berlaku habis

- Aplikasi pembeli terkunci: **halaman login diganti halaman “Masa berlaku aplikasi berakhir”**,
  berisi status, tanggal berakhir, tombol **Perpanjang sekarang**, dan tombol WhatsApp Anda.
- Data tidak disentuh; begitu perpanjangan selesai, aplikasi langsung terbuka kembali
  (paling lambat pada pemeriksaan berikutnya, atau tekan **Cek status sekarang**).
- **Masa tenggang**: bila server lisensi Anda tidak terjangkau (internet pembeli mati), aplikasi
  pembeli **tidak langsung terkunci**. Masa tenggang diatur di halaman Lisensi (bawaan 7 hari).
  Ini penting supaya gangguan internet tidak memutus operasional pembeli.

## 5. Perpanjangan (pembeli bayar sendiri)

1. Pembeli menekan **Perpanjang sekarang** di aplikasinya → terbuka halaman perpanjangan dengan
   kode lisensinya terisi.
2. Pembeli menekan **Buat tagihan pembayaran** → aplikasi Anda membuat transaksi ke payment gateway
   dan menampilkan halaman pembayaran (QRIS/VA sesuai pengaturan penyedia).
3. Setelah pembeli membayar, gateway mengirim **notifikasi (callback)** ke aplikasi Anda →
   aplikasi **otomatis menandai lunas dan memperpanjang masa berlaku**.
4. Aplikasi pembeli kembali terbuka penuh pada pemeriksaan berikutnya.

Bila pembayaran dilakukan manual (transfer, tanpa gateway), di panel pemilik:

- buka daftar **Pembayaran Perpanjangan** → tekan **Lunas** (tagihan sudah dibuat), **atau**
- tekan **Perpanjang N bulan** di baris pembeli itu.

### Kalau pemeriksaan ke server lisensi gagal

| Kejadian | Perilaku aplikasi pembeli |
|---|---|
| Internet pembeli mati | Tetap jalan sampai masa tenggang berakhir |
| Kode lisensi salah | Halaman lisensi menampilkan pesan penolakan dari server |
| Kode sudah dipakai di server lain | Ditolak + saran minta penjual melepas pengikatan |
| Lisensi dinonaktifkan penjual | Ditolak saat pemeriksaan berikutnya |

---

## 6. Model terpusat (banyak pembeli, satu aplikasi)

1. Buka **Panel Pemilik** → bagian **🏢 Pembeli Terpusat** → isi: nama pembeli/usaha, **kode alamat**
   (mis. `cepatnet` → alamatnya `<alamat-anda>/t/cepatnet/login`), kontak/WhatsApp, email admin,
   password awal (kosongkan = dibuat otomatis), paket, harga, masa berlaku.
2. Aplikasi membuat **database baru khusus pembeli itu** (`data/pembeli/<kode>.db`) + akun admin
   pertamanya. Salin alamat masuk (`Salin alamat login`) dan kirimkan ke pembeli bersama email &
   password awalnya.
3. Pembeli membuka alamat itu, masuk, dan langsung bisa memakai seluruh fitur (member, tagihan,
   PPPoE, voucher, kas, laporan). Branding/pengaturannya sendiri (di database-nya sendiri).
4. Masa berlakunya dipantau di tabel: kolom **Berlaku sampai**, **sisa hari**, dan **Isi data**
   (jumlah pengguna & pelanggan). Saat habis atau dinonaktifkan, pembeli itu saja yang terkunci —
   pembeli lain dan instalasi Anda tetap normal.
5. **Perpanjangan**: tekan **Link bayar perpanjangan** → kirim tautannya ke pembeli → pembeli
   membayar lewat payment gateway → **notifikasi gateway memperpanjang otomatis**. Bisa juga
   perpanjang manual (transfer) dengan tombol **Perpanjang** pada baris pembeli.
6. Tersedia juga **Reset password admin pembeli** (kalau pembeli lupa sandinya) dan
   **Nonaktifkan akun** (mis. pembeli menunggak).

Pemisahan datanya nyata, bukan sekadar tampilan: setiap permintaan pembeli dijalankan di dalam
"konteks database" pembeli tersebut, sehingga halaman, laporan, export CSV, bahkan pengaturan/branding
tidak pernah bercampur. Ada uji otomatis yang membuktikannya (dua pembeli berjalan bersamaan).

## 7. Cadangan pada model terpusat

Yang perlu dicadangkan di server Anda:

```
data/billing.db                (database utama: tabel `pembeli`, lisensi, & data usaha Anda sendiri)
data/pembeli/*.db              (database tiap pembeli)
public/unggahan/               (berkas unggahan, bila disimpan lokal)
```

Contoh (aman dijalankan saat aplikasi hidup):

```bash
sqlite3 data/billing.db ".backup 'backup-utama-$(date +%F).db'"
for f in data/pembeli/*.db; do
  sqlite3 "$f" ".backup 'backup-$(basename "$f" .db)-$(date +%F).db'"
done
```

## 8. Catatan jujur (penting dibaca sebelum menjual)

- Pemeriksaan lisensi berjalan **di server pembeli** (aplikasi disalin ke sana). Pembeli yang
  berpengetahuan teknis **bisa mengubah database/berkas kode** untuk melewati pemeriksaan.
  Fitur ini adalah **pemeriksaan keadilan pemakaian**, bukan pelindung anti-bajak yang mutlak.
  Bila Anda butuh jaminan lebih kuat, gunakan **model terpusat** (data & aplikasi tetap di server
  Anda sehingga pembeli tidak memegang salinan aplikasinya).
- Kunci API gateway Anda **tidak ikut** ke salinan aplikasi pembeli selama Anda tidak membagikan
  kredensialnya; pembeli mengisi gateway sendiri bila ingin memakai pembayaran online untuk
  tagihan pelanggannya.
- Selalu cadangkan `data/` (database) aplikasi Anda dan server pembeli; perpanjangan **tidak pernah**
  menyentuh data pelanggan.

## Model terpusat: penyewa di satu server (18 Des 2026)

Selain menjual salinan aplikasi (pembeli memasang sendiri), aplikasi ini juga bisa dipakai
sebagai **server terpusat** milik Anda:

- Akun penyewa **Anda buatkan** di halaman **Pembeli / Penyewa** (`/pembeli`) — tidak ada
  formulir pendaftaran publik.
- Semua penyewa masuk lewat **alamat yang sama**; aplikasi otomatis mengarahkan ke akunnya
  masing-masing (satu email satu akun per penyewa).
- Tiap penyewa punya **database sendiri** (`data/pembeli/<kode>.db`) — data pelanggan ISP tidak
  pernah tercampur.
- Tiap penyewa punya **kode lisensi sendiri** yang diterbitkan di server lisensi
  (`lisensi-7x4q`). Aplikasi memeriksa kode itu ke server lisensi secara berkala; bila masa
  berlakunya habis (atau dinonaktifkan), **hanya penyewa itu** yang terkunci — penyewa lain dan
  akun Anda tetap jalan, dan data penyewa tidak dihapus.
- Anda bisa menonaktifkan penyewa, memasang/mengganti kode lisensinya, dan mengatur ulang sandi
  admin penyewa dari halaman yang sama.

Catatan jujur: pada model terpusat, koneksi pelanggan tiap penyewa tetap lewat **API MikroTik**,
jadi router penyewa harus bisa dijangkau dari server Anda (port 8728). Router di balik IP
dinamis/NAT tidak akan tersambung.
