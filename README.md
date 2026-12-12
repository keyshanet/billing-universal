# Billing Universal — aplikasi billing ISP/internet

Aplikasi billing untuk penjualan ke ISP / penyedia internet WiFi (RT-RW Net, hotspot, PPPoE).
Dibuat **white-label**: nama aplikasi, logo, warna, kontak, harga paket, template pesan, dan kredensial
integrasi semuanya bisa diubah oleh pemilik aplikasi dari halaman **Pengaturan** — tanpa menyentuh kode.

- **Stack**: Node.js 20/22 (LTS) + Express 4 + EJS + SQLite (better-sqlite3). Tanpa build step.
- **Satu instalasi = satu pembeli** (data terpisah di dalam folder aplikasi).
- **Pemasangan pertama** dilakukan lewat halaman `/setup` (membuat akun admin pertama).

## Fitur

| Modul | Isi |
|---|---|
| Dashboard | Kartu Pendapatan Hari Ini / Voucher / Billing / Reseller, panel Billing Bulanan, PPPoE, Hotspot, Integrasi, Kesehatan NAS, Log Audit, Transaksi Terbaru, Monitor Trafik, lonceng notifikasi |
| Member | Data pelanggan, pencarian & saringan, isolir/aktifkan, import & export CSV |
| Paket Internet | Nama paket, harga, kecepatan, masa aktif — **otomatis menjadi profil PPP + rate limit di router** |
| Tagihan | Generate tagihan bulanan massal, kasir (terima pembayaran, alokasi otomatis ke bulan terlama), potongan/diskon, pemakaian saldo lebih bayar, cetak invoice, tunggakan |
| Pembayaran | Pencatatan uang masuk, pembatalan (hitung ulang otomatis), export CSV |
| Akun PPPoE | Username/password, NAS, IP statis, rate limit, status isolir, **sinkron otomatis ke PPP secret router**, bandingkan dengan router, import/export CSV |
| Sesi / Online | Sesi aktif & riwayat, trafik per sesi, tarik langsung dari router MikroTik, tutup sesi |
| Voucher Hotspot | Profil (harga, masa aktif, shared users), generate massal, cetak kartu, export CSV |
| NAS / Router | Daftar perangkat, port API & kredensial RouterOS, uji koneksi & login MikroTik, token API laporan sesi |
| **WhatsApp otomatis** | Antrean pesan (tagihan dibuat, pembayaran diterima, pengingat tunggakan harian) lewat Fonnte/Wablas/custom; tanpa gateway pesan tetap tersimpan + tautan wa.me |
| **Notifikasi** | Pusat notifikasi dalam aplikasi (lonceng) untuk pembayaran online masuk, dsb. |
| **Pembayaran Online** | Halaman publik `/bayar` untuk pelanggan (cari invoice → bayar), manual (transfer + unggah bukti) atau Tripay/Midtrans; callback bertanda tangan; verifikasi admin |
| **Peta Pelanggan** | Titik pelanggan di peta (Leaflet + OpenStreetMap), warna per status, pindahkan titik dengan klik peta |
| **Perangkat ACS** | GenieACS (TR-069): daftar perangkat, ubah SSID/password WiFi (index 1 = 2,4G, index 5 = 5G), refresh, reboot, tautkan ke member |
| Reseller | Mitra penjual, saldo titipan, topup/koreksi, penjualan voucher (potong saldo), riwayat |
| Keuangan | Kas/buku besar (masuk & keluar), rekap kategori, laporan harian/bulanan, export CSV |
| Pengguna | Admin, operator, reseller, pelanggan — hak akses per peran |
| Log Aktivitas | Catatan semua tindakan penting + IP |
| Pengaturan | Identitas & tampilan (logo/warna/nama), billing, pembayaran, WhatsApp, bayar online, ACS, template pesan, sistem |
| NAS / Router | Daftar perangkat + setelan sinkron API MikroTik (tulis secret/profil, tarik sesi, jeda) + token laporan sesi di Pengaturan → Sistem |
| Lisensi | Masa berlaku tahunan, aktivasi kode, halaman "akun berakhir" saat habis, perpanjangan otomatis lewat payment gateway |
| Panel Pemilik | Terbitkan lisensi per pembeli, buat akun pembeli **terpusat** (database terpisah), pantau masa berlaku & pemasangan, perpanjang/nonaktifkan, catat pembayaran |

Portal pelanggan (`role = pelanggan`) menampilkan layanan, pemakaian bulan ini, tagihan belum lunas,
cara pembayaran, dan riwayat pembayaran.

## Pemasangan cepat

```bash
# 1. Pastikan Node.js 20 atau 22 (LTS)
node -v

# 2. Pasang dependensi (tanpa paket dev)
npm install --omit=dev

# 3. Jalankan
npm start          # port bawaan 3005, bisa diubah: PORT=8080 npm start
```

Buka `http://IP-SERVER:3005/setup` untuk membuat akun admin pertama.

**Pemasangan dari GitHub (disarankan):** aplikasi ini **wajib berlisensi** — tidak ada lagi
masa uji coba. Instalasi baru langsung menampilkan halaman **Lisensi** dan aplikasi baru bisa
dipakai setelah **kode lisensi** dari penjual dimasukkan (halaman `/setup` tetap bisa dibuka
untuk membuat admin pertama).
Pembaruan berikutnya cukup satu klik di **Pengaturan → Sistem → Pembaruan Aplikasi**
(`git pull` + `npm install` otomatis; database di `data/` tidak pernah tersentuh).
Panduan: **[docs/PASANG-GITHUB.md](docs/PASANG-GITHUB.md)**.

Panduan lengkap lain (systemd, proksi web, HTTPS, backup): **[docs/PASANG-SERVER.md](docs/PASANG-SERVER.md)**.
Integrasi router MikroTik: **[docs/INTEGRASI-MIKROTIK.md](docs/INTEGRASI-MIKROTIK.md)**.
Menjual aplikasi per tahun (lisensi + perpanjangan otomatis): **[docs/JUAL-LISENSI.md](docs/JUAL-LISENSI.md)**.


## Dua cara memakai aplikasi ini

1. **Pasang sendiri (per pembeli).** Pembeli memasang salinan aplikasi di servernya, lalu memasukkan
   kode lisensi dari penjual. Database pelanggan ada di server pembeli masing-masing.
2. **Terpusat (penyewa).** Penjual menjalankan SATU aplikasi; setiap pembeli menjadi **penyewa**
   dengan database sendiri (`data/pembeli/<kode>.db`). Akun penyewa dibuatkan penjual di halaman
   **Pembeli / Penyewa**, tidak ada pendaftaran publik. Semua penyewa masuk lewat **alamat yang
   sama** dan aplikasi otomatis mengarahkan ke akunnya sendiri. Setiap penyewa punya **kode lisensi
   sendiri** dari server lisensi penjual dan diperiksa berkala; bila lisensinya berakhir, hanya akun
   penyewa itu yang terkunci (data tidak dihapus, penyewa lain tetap jalan).

## Struktur

```
server.js              entry aplikasi (Express)
src/config.js          konfigurasi (port, lokasi database, versi)
src/db.js              koneksi SQLite + bootstrap skema
src/schema.sql         skema database
src/lib/               modul bersama (tagihan, statistik, pengaturan, media, helper, log)
src/routes/            rute per modul
src/middleware/        sesi login, hak akses, variabel tampilan
views/                 template EJS (partials + halaman)
public/                CSS, JS, ikon, berkas unggahan lokal
tools/                 alat pengembang (pembuat ikon)
deploy/                berkas siap pakai untuk server (systemd, Caddy, nginx, backup)
test/                  uji asap, uji router tiruan, uji tampilan (Playwright)
data/billing.db        database (dibuat otomatis)
public/pratinjau/      gambar pratinjau dashboard (bisa dilihat di browser)
```

## Perintah

```bash
npm start             # jalankan aplikasi
npm test              # uji asap alur utama (database sementara di /tmp)
npm run test:router   # integrasi MikroTik memakai router TIRUAN (protokol API asli)
npm run test:migrasi  # memastikan versi baru tetap jalan di atas database instalasi lama
npm run test:lisensi  # lisensi & perpanjangan (dua aplikasi: server lisensi + instalasi pembeli)
npm run test:visual   # uji tampilan dengan browser sungguhan
npm run test:subpath  # memastikan link/aset benar saat dipasang di subfolder
npm run test:semua    # semuanya
npm run test:fitur    # WhatsApp, bayar online (manual/Duitku/Tripay) + callback, peta, ACS
npm run test:tenant   # multi-tenant: 2 akun di 1 server, kunci per akun, perpanjangan per tahun
npm run test:hp       # tampilan HP gaya aplikasi (hp.css terpisah, web tidak berubah)
npm run test:uji      # lisensi wajib: terkunci tanpa kode, terbuka setelah kode aktif
npm run test:tenant   # model terpusat: penyewa, isolasi data, lisensi per penyewa
npm run test:pembaruan # pembaruan dari Git (git pull) memakai repo sungguhan
npm run ikon          # buat ulang ikon aplikasi
```

## Kredensial

Tidak ada akun bawaan. Akun admin pertama dibuat saat halaman `/setup` dibuka.
Akun berikutnya dibuat dari menu **Pengguna** (admin / operator / reseller / pelanggan).

## Kalau aplikasi tidak mau menyala

Cek **`data/aplikasi.log`** — berkas itu mencatat waktu boot, port, dan pesan kesalahan
(termasuk kegagalan database). Contoh isi:

```
[2026-09-30T18:29:18Z] Mulai: PORT=3005 DB=/opt/billing/data/billing.db NODE_ENV=production node=v20.20.2
[2026-09-30T18:29:18Z] Siap di port 3005 (/opt/billing/data/billing.db)
```

## Menjual aplikasi ini (lisensi tahunan)

Aplikasi bisa dijual per tahun (mis. Rp 200.000/tahun) dengan dua model:

- **Pasang sendiri** — pembeli memasang di servernya, memasukkan kode lisensi dari Anda, dan
  aplikasi memeriksa masa berlaku ke server lisensi Anda secara berkala. Saat habis, **login
  diblokir** dan hanya halaman "akun berakhir — silakan perpanjang" yang tampil (data tetap aman).
  Pembeli bisa memperpanjang sendiri lewat payment gateway, dan lisensinya aktif otomatis.
- **Terpusat** — pembeli memakai aplikasi Anda tanpa memasang apa pun. Anda membuatkan akunnya di
  **Panel Pemilik**; setiap pembeli mendapat **file database terpisah** (`data/pembeli/<kode>.db`)
  sehingga datanya tidak pernah tercampur. Pembeli masuk lewat alamat
  `<alamat-anda>/t/<kode>/login`. Masa berlaku dijaga per pembeli: saat habis, pembeli itu saja
  yang terkunci (pembeli lain dan instalasi Anda tetap normal), dan perpanjangan lewat payment
  gateway mengaktifkannya kembali secara otomatis.

Panduan langkah demi langkah: **[docs/JUAL-LISENSI.md](docs/JUAL-LISENSI.md)**.

## Catatan penting

- Database berada di `data/billing.db`. Database ini **wajib ikut dicadangkan**.
- Berkas unggahan: di server sendiri disimpan di `public/unggahan/` (ikut dicadangkan).
- **WhatsApp otomatis** tersedia (Pengaturan → WhatsApp): Fonnte, Wablas, atau endpoint sendiri.
  Tanpa token, penyedia "catat saja" TIDAK mengirim apa pun — pesan tersimpan di antrean beserta
  tautan `wa.me` untuk dikirim manual (jangan menganggapnya terkirim).
- **Integrasi MikroTik sudah aktif lewat API RouterOS (port 8728):** akun PPPoE yang dibuat/diubah
  di aplikasi otomatis ditulis sebagai PPP secret di router (username, password, profil, komentar),
  Paket Internet menjadi profil PPP + rate limit, dan status online/offline pelanggan ditarik
  berkala dari `/ppp/active`. Nyalakan di **NAS / Router → Sinkron API MikroTik**. Rincian & pemecahan masalah:
  `docs/INTEGRASI-MIKROTIK.md`.
- Jalur cadangan tanpa API tetap ada: `POST /api/sesi/lapor` (token) atau pencatatan sesi manual.
- **Multi-tenant (satu server, banyak akun) sudah tersedia** — tidak perlu memasang aplikasi di
  server tiap pembeli: satu instalasi melayani banyak akun, tiap akun punya **database terpisah**
  (`data/pembeli/<kode>.db`) dan alamat sendiri `/t/<kode>`. Data antar akun tidak bercampur.
- **Akun tenant diperpanjang per tahun**: penyedia membuat akun di **Panel Pemilik**
  (kode, nama, email admin, harga, masa 12 bulan). Saat masa berlaku habis, hanya akun itu yang
  terkunci (login diblokir, halaman "akun berakhir"); akun lain tetap normal. Tenant bisa
  **memperpanjang sendiri** dari alamatnya → tombol **Perpanjang akun (per tahun)** → tagihan
  dibuat → bayar lewat gateway → **aktif otomatis** lewat callback. Tanpa gateway, penyedia
  mencatat perpanjangan manual dari panel pemilik.
- **Satu cara menghubungkan pelanggan: API MikroTik (RouterOS, port 8728).** Aplikasi menulis PPP
  secret & profil PPP ke router dan menarik status online/offline dari `/ppp/active`. Aplikasi ini
  **BUKAN** RADIUS server — fitur RADIUS sudah dihapus (permintaan pemilik aplikasi: cukup API
  MikroTik). Kalau suatu saat perlu RADIUS, gunakan server RADIUS terpisah.
- **Banyak akun (multi-tenant) dalam satu server** tetap berlaku untuk modul lain: billing, tagihan,
  voucher, keuangan, WhatsApp, bayar online, peta, ACS — semuanya lewat jalur `/t/<kode>` dan
  database terpisah per akun.
- **Bayar online pelanggan**: halaman publik `/bayar` (tanpa login) untuk manual (transfer +
  unggah bukti, admin verifikasi) atau Tripay/Midtrans. Uang hanya tercatat lewat satu jalur
  (`tagihan.bayar()`), callback wajib bertanda tangan sah.
- **Peta pelanggan** (Leaflet + OpenStreetMap) dan **perangkat ACS** (GenieACS) tersedia sebagai menu.
- Belum termasuk: pemasangan voucher **langsung ke hotspot router** (voucher dicetak & dijual di
  aplikasi; memasukkannya ke router masih manual), api-ssl 8729, dan pengujian Tripay/Midtrans
  dengan kredensial produksi asli (baru diuji dengan server tiruan).
