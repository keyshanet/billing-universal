# Integrasi MikroTik (API RouterOS) — tulis secret & tarik sesi

Aplikasi ini bisa **login langsung ke router MikroTik** lewat protokol API RouterOS (port 8728)
untuk tiga hal:

1. **Menulis akun PPPoE → PPP secret** (satu arah: aplikasi → router).
2. **Menulis Paket Internet → profil PPP** (beserta rate limit).
3. **Menarik status online/offline pelanggan** dari `/ppp/active` secara berkala.

Semuanya berjalan tanpa skrip tambahan di router.

---

## 1. Siapkan pengguna API di router

Di WinBox / terminal RouterOS, buat pengguna khusus API (jangan pakai `admin`):

```routeros
/user group add name=api-billing policy=read,write,api,test
/user add name=billing password=KATA-SANDI-KUAT group=api-billing comment="Billing Universal"
```

Pastikan layanan API aktif (bawaan RouterOS sudah aktif):

```routeros
/ip service print
/ip service set api disabled=no port=8728
```

> Gunakan `api-ssl` (8729) hanya bila aplikasi di depan TLS — versi ini memakai `api` biasa (8728).

## 2. Daftarkan router di aplikasi

Menu **NAS / Router** → *Tambah NAS / Router*:

| Isian | Contoh | Keterangan |
|---|---|---|
| Nama perangkat | `Router Pusat` | Bebas |
| Host / IP | `192.168.88.1` | IP router yang terlihat dari server aplikasi |
| Port API | `8728` | Bawaan RouterOS |
| User API | `billing` | Dari langkah 1 |
| Password API | `KATA-SANDI-KUAT` | Kata sandi pengguna API |
| Tipe | `mikrotik` | |

Simpan, lalu tekan **🔌 Uji koneksi & login API**. Kalau berhasil, aplikasi menampilkan nama router,
versi RouterOS, CPU, dan uptime. Bila gagal, pesannya menyebut sebabnya (timeout / login salah).

## 3. Nyalakan sinkron di NAS / Router → Sinkron MikroTik

> Tab **Pengaturan → Integrasi** sudah dihapus (18 Des 2026) karena data perangkat sudah ada di
> menu **NAS / Router**. Kredensial API diisi di kartu NAS, sedangkan setelan sinkron (tulis
> secret/profil, tarik sesi otomatis, jeda, tenggang, NAS yang dipakai) dan semua tombol sinkron
> ada di kartu **Sinkron MikroTik** di halaman NAS yang sama (`/nas#sinkron`). Kartu itu TIDAK
> ada lagi di Pengaturan → Sistem (permintaan pemilik aplikasi 18 Des 2026).

Kartu **Sinkron ke Router MikroTik**:

- ☑ **Buat/samakan akun PPPoE & Paket Internet ke router** — menulis PPP secret & profil PPP.
- ☑ **Ambil status online/offline pelanggan langsung dari router** — membaca `/ppp/active` berkala.
- **Jeda penarikan** (bawaan 2 menit) — jangan terlalu rapat agar router ringan.
- **Tenggang sesi beku** (bawaan 15 menit) — pengaman bila penarikan berhenti.
- **NAS / Router untuk sinkron** — sumber kredensial API (bawaan: cocokkan otomatis).

Tombol yang tersedia:

| Tombol | Kegunaan |
|---|---|
| 🔌 Uji koneksi API router | Login sungguhan + baca identitas router |
| 🔄 Sinkronkan Semua ke Router | Buat/samakan **semua** paket & akun (aman dijalankan berulang) |
| ⤵️ Sinkron paksa (timpa router) | Menimpa password & profil di router dengan data aplikasi |
| 📡 Tarik sesi sekarang | Menjalankan penarikan sesi tanpa menunggu jadwal |
| 🔍 Bandingkan | Membandingkan akun aplikasi dengan PPP secret di router |

**Menyimpan NAS otomatis menarik sesi** dari router, jadi setelah mengisi/mengubah host & password
API, status online/offline langsung terisi tanpa menekan “Tarik sesi”.

## 4. Apa yang ditulis ke router

**Akun PPPoE → `/ppp/secret`**

| Data aplikasi | Properti router |
|---|---|
| Username | `name` |
| Password akun PPPoE | `password` |
| Nama Paket Internet | `profile` |
| `KODE-NAMA` pelanggan | `comment` (mis. `PLG-0001 Budi Santoso`) |
| Status akun `nonaktif` | `disabled=yes` |

Sinkron ini **idempoten**: menjalankan ulang tidak membuat entri ganda. Hanya field yang benar-benar
berbeda yang ditulis (kalau semuanya sudah sama, router tidak disentuh sama sekali).

**Paket Internet → `/ppp/profile`**

| Data aplikasi | Properti router |
|---|---|
| Nama paket | `name` |
| Kecepatan (mis. `10 Mbps`) | `rate-limit` → `10M/10M` |
| Nama aplikasi | `comment` |

Kolom Kecepatan menerima `10 Mbps`, `10M`, `10M/5M` (unduh/unggah berbeda), atau `512 kbps`.
Teks yang tidak bisa dibaca (mis. "cepat") **tidak** dikirim ke router — profil tetap dibuat tanpa
rate limit supaya tidak ada nilai salah yang mengunci pelanggan.

## 5. Menghapus akun

Menghapus akun PPPoE di aplikasi menampilkan kotak centang **“hapus di router”** pada dialog
konfirmasi. Bila dicentang, PPP secret-nya ikut dihapus dari router. Bila tidak, secret dibiarkan
(dinonaktifkan lewat `disabled` saat statusnya nonaktif) sehingga pelanggan lama tidak langsung putus.

Sinkron **tidak pernah menghapus** secret yang tidak dikenal — hanya menambah dan menyamakan.

## 6. Membandingkan dengan router

Menu **Akun PPPoE → 🔍 Bandingkan dengan Router** menampilkan empat kelompok:

- **Cocok** — username, password, dan profil sama.
- **Beda** — password dan/atau profil berbeda (tabel menampilkan keduanya berdampingan).
- **Hanya di router** — secret yang belum terdaftar di aplikasi (mis. pelanggan lama). Buat akunnya
  di aplikasi agar ikut terkelola.
- **Hanya di aplikasi** — akun yang belum ada di router; tombol *Sinkronkan ke Router* akan membuatnya.

Halaman ini **tidak mengubah apa pun** — aman dibuka kapan saja.

## 7. Status online/offline pelanggan

Aplikasi membaca `/ppp/active` setiap *jeda* menit:

- akun di router tetapi belum tercatat → sesi dibuka (durasi dihitung dari uptime router);
- sesi yang sudah tercatat → trafik (unduh/unggah) & IP diperbarui;
- sesi yang sudah tidak ada di router → ditutup otomatis;
- username di router yang belum terdaftar sebagai akun tetap dicatat, supaya admin melihat ada
  koneksi tak dikenal.

**Pengaman penting:** kalau penarikan gagal (router mati / jaringan bermasalah), sesi **tidak**
langsung ditutup — supaya pelanggan yang sebenarnya online tidak tampak offline. Sesi hanya ditutup
oleh penarikan yang **berhasil**, atau oleh penjaga "sesi beku" setelah **3 kegagalan berturut-turut**
dan melewati tenggang (bawaan 15 menit).

Sesi juga bisa datang dari jalur lain: **POST `/api/sesi/lapor`** (skrip lapor dengan token, lihat
menu NAS) atau input manual. Penarikan router hanya mengelola sesi yang sumbernya `router`, jadi
tidak saling menutup.

## 8. Pemecahan masalah

| Gejala | Penyebab & solusi |
|---|---|
| `Gagal menghubungi 192.168.88.1:8728 — ECONNREFUSED` | Layanan API mati / port salah. Cek `/ip service print`, pastikan `api` tidak `disabled` dan port 8728 (bukan 8728/tcp yang diblok firewall) |
| `timeout ... tidak ada jawaban` | Router tidak menjangkau server aplikasi, atau firewall router memblokir. Cek dari server: `nc -vz IP-ROUTER 8728` |
| `Router menolak /login: invalid user name or password` | Nama/password API salah, atau grup pengguna tidak punya policy `api` |
| `Router menolak /login: not logged in` | Pengguna API kurang policy `read`/`write` |
| Akun dibuat di aplikasi tetapi tidak muncul di router | Saklar **sinkron tulis** belum dinyalakan, atau sinkron gagal (lihat pesan galat di kartu Sinkron MikroTik (menu NAS / Router)) |
| Secret sudah ada tapi password tidak berubah | Pakai **Sinkron paksa (timpa router)** — tanpa paksa, aplikasi hanya menulis yang berbeda; pastikan juga password di aplikasi memang yang benar |
| Pelanggan tiba-tiba tampak offline semua | Penarikan gagal >3× berturut + lewat tenggang. Cek pesan galat; sesi lama tetap ada sampai penjaga bekerja, lalu pulih otomatis begitu router terjangkau lagi |
| Rate limit tidak berefek | Nama profil di secret harus sama dengan nama profil di router (lihat halaman Bandingkan); cek `/ppp/profile print` |
| `already have such entry` | Nama profil/secret ganda di router. Hapus duplikatnya di router lalu sinkron ulang |

## 9. Yang belum termasuk

- **RADIUS (Access-Request/Accept)** — aplikasi ini **tidak** menjadi RADIUS server dan tidak
  memakainya sama sekali. Menghubungkan pelanggan hanya lewat **API MikroTik** di atas; kalau
  jaringan Anda memakai RADIUS, gunakan server RADIUS terpisah di luar aplikasi ini.
- **Voucher hotspot** dicetak & dijual dari aplikasi; memasukkannya ke router masih manual
  (menu Hotspot → Voucher).
- **Hotspot voucher di router** — voucher di aplikasi ini dikelola sebagai data penjualan (kode,
  harga, masa aktif, cetak). Pemasangan voucher ke user hotspot MikroTik masih manual.
- **api-ssl (8729)** dan **RouterOS v6 lama** belum diuji — protokol API yang dipakai sama-sama suporet
  oleh v6, tetapi belum ada pengujian di perangkat v6.

## Alamat router: IP publik, VPN, lokal, atau domain

Kolom **Host / IP router** di menu **NAS / Router** menerima semuanya:

| Bentuk | Contoh | Catatan |
|---|---|---|
| IP lokal | `192.168.88.1`, `10.10.0.1` | router di jaringan yang sama dengan server |
| IP publik | `103.20.30.40` | router dengan IP publik statis |
| IP VPN / CGNAT | `10.8.0.2`, `100.72.14.5` | WireGuard, OpenVPN, Tailscale, ZeroTier |
| Nama host / DDNS | `router.contoh.id` | cocok untuk IP dinamis |
| Dengan port menempel | `103.20.30.40:8729` | port otomatis dipindah ke kolom Port |
| Ditempel dari browser | `http://103.20.30.40:8728/` | skema & garis miring dibuang otomatis |

Yang **wajib** disiapkan di router: `/ip service` → `api` aktif (port 8728 atau port khusus
Anda), firewall mengizinkan alamat server aplikasi, dan user API dengan policy
`read`, `write`, `ppp`, `test`. Kalau router berada di belakang NAT/IP dinamis, pakai VPN
(disarankan, tidak membuka port ke internet) atau DDNS + port forward.

Tombol **Uji port** di daftar NAS hanya memeriksa apakah port TCP bisa dihubungi — bukan
memastikan user/password benar. Untuk login sungguhan, gunakan **menu NAS / Router →
kartu Sinkron MikroTik → 🔌 Uji koneksi API**.

