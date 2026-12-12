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

Setelah itu jalankan sebagai layanan supaya tombol **Mulai ulang aplikasi** juga bekerja:

```bash
sudo bash deploy/pasang-layanan.sh
```

> `deploy/billing.service` memakai `Restart=always`. Hanya di bawah systemd seperti itu
> aplikasi boleh memulai ulang dirinya sendiri setelah pembaruan (`INVOCATION_ID` terdeteksi).

## 3. Masa uji coba & kode lisensi

Instalasi baru berjalan di mode **Uji coba** (bawaan **14 hari**, bisa diubah penjual).
Selama masa uji, aplikasi bisa dipakai penuh dan di setiap halaman ada bilah kecil
"sisa N hari".

Setelah masa uji habis, aplikasi **terkunci sendiri** (HTTP 402): login tidak bisa,
hanya halaman lisensi/perpanjangan dan form aktivasi yang terbuka. **Data tidak pernah dihapus.**

Aktivasi: buka `…/lisensi` (bisa tanpa login) → isi **kode lisensi** dari penjual
(format `LIS-XXXX-XXXX-XXXX`). Alamat server lisensi sudah terisi otomatis; ubah bila penjual
memakai alamat lain. Kode terikat ke **sidik instalasi** (satu kode = satu server).

Kalau aktivasi gagal (salah ketik / internet mati), mode **tidak** berubah — masa uji coba
tetap berjalan sampai benar-benar berhasil.

## 4. Perbarui (satu klik)

**Pengaturan → Sistem → Pembaruan Aplikasi (GitHub)**

- **Cek pembaruan** — `git fetch` lalu melaporkan berapa komit tertinggal.
- **Perbarui sekarang** — `git pull --ff-only` lalu `npm install --omit=dev`
  (hanya bila `package.json`/`package-lock.json` ikut berubah).
- **Mulai ulang aplikasi** — hanya muncul bila dijalankan systemd.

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
