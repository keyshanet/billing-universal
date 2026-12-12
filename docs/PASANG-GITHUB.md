# Memasang dari GitHub (disarankan) + pembaruan satu klik

Cara ini dipakai pembeli yang ingin memasang sendiri dan tetap bisa menerima pembaruan
dengan menekan satu tombol di aplikasi (tidak perlu masuk ke server, tidak perlu `git` manual).

## 1. Yang dibutuhkan

| Hal | Keterangan |
|---|---|
| Node.js | **20 atau 22 LTS** |
| Git | wajib ada di server pembeli (`git --version`) — dipakai tombol "Perbarui" |
| Akses repo | repo **publik** → bisa clone & update tanpa token |

## 2. Pasang

```bash
# folder tujuan bebas, contoh /opt/billing
git clone https://github.com/<akun>/<repo>.git /opt/billing
cd /opt/billing
npm install --omit=dev
PORT=3005 npm start
```

Buka `http://IP-SERVER:3005/setup` → buat akun admin pertama.

Setelah itu jalankan sebagai layanan supaya pembaruan bisa menyalakan ulang aplikasi sendiri:

```bash
sudo bash deploy/pasang-layanan.sh
```

> `deploy/billing.service` memakai `Restart=always`. Hanya di bawah systemd seperti itu
> aplikasi boleh memulai ulang dirinya sendiri setelah pembaruan (`INVOCATION_ID` terdeteksi).
> Tanpa systemd (mis. `npm start` di terminal), aplikasi tidak mematikan dirinya sendiri —
> admin cukup menjalankan ulang sendiri di server.

## 3. Kode lisensi (WAJIB — tidak ada masa uji coba)

Instalasi baru **terkunci sejak awal** (HTTP 402): login belum bisa, yang terbuka hanya
halaman **Lisensi**, halaman `/setup` (membuat admin pertama), dan halaman bayar pelanggan.
**Data tidak pernah dihapus** oleh penguncian ini.

Aktivasi: buka `…/lisensi` (bisa tanpa login) → isi **kode lisensi** dari penjual
(format `LIS-XXXX-XXXX-XXXX`) — hanya itu isiannya. Alamat server lisensi sudah diatur di
aplikasi (tidak ditampilkan ke pembeli) dan kode terikat ke **sidik instalasi**
(satu kode = satu server).

Kalau aktivasi gagal (salah ketik / server lisensi tidak terjangkau), aplikasi **tetap terkunci**
sampai kode benar-benar diterima.

## 4. Perbarui (satu klik)

**Pengaturan → Sistem → Pembaruan Aplikasi (GitHub)**

- **Cek pembaruan** — `git fetch` lalu melaporkan berapa komit tertinggal.
- **Perbarui sekarang** — `git pull --ff-only` lalu `npm install --omit=dev`
  (hanya bila `package.json`/`package-lock.json` ikut berubah). **Setelah berhasil, aplikasi
  langsung mulai ulang sendiri** (halaman "sedang dimulai ulang" terbuka lagi otomatis dalam
  beberapa detik) — tidak ada tombol mulai ulang terpisah lagi.

> Mulai ulang otomatis hanya jalan bila aplikasi dijalankan systemd (`Restart=always`).
> Bila tidak, halaman Pengaturan hanya menampilkan keterangan perintah mulai ulang manual.

Yang **tidak** pernah tersentuh pembaruan:

- `data/` (database SQLite + unggahan lokal) — diabaikan Git (`.gitignore`),
- pengaturan, pelanggan, tagihan, dan seluruh data operasional (semuanya di dalam database).

Bila ada perubahan skema, migrasi berjalan otomatis saat aplikasi dijalankan ulang.

### Kalau pembaruan ditolak

| Pesan | Artinya |
|---|---|
| "Ada perubahan lokal pada N berkas" | ada berkas yang diubah di server pembeli. Simpan dulu (`git stash`) atau kembalikan (`git checkout -- .`), lalu coba lagi. Ini sengaja menolak supaya perubahan pembeli tidak tertimpa. |
| "Tidak bisa menghubungi repositori" | server tidak bisa akses GitHub (DNS/firewall). Periksa koneksi. |
| "Folder aplikasi ini bukan hasil git clone" | aplikasi dipasang dari zip. Tombol pembaruan hanya untuk pemasangan lewat `git clone`. |

## 5. Catatan jujur

- Lisensi berjalan di server pembeli. Pembeli yang paham teknis tetap bisa mengubah kode
  di servernya sendiri — penguncian ini untuk keadilan pemakaian, bukan DRM mutlak.
  Model **terpusat** (`/t/<kode>`) lebih kuat karena pembeli tidak memegang salinan aplikasinya.
- Pembaruan memerlukan repositori **publik** (atau token yang ditanam di remote, yang
  berarti kredensial tersimpan di server pembeli — tidak disarankan).
