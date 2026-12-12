# Panduan Pemasangan di Server Sendiri

Panduan ini untuk pemilik/pembeli aplikasi yang memasang **Billing Universal** di server sendiri
(VPS, komputer kantor, mini PC, atau Raspberry Pi). Aplikasi ini satu instalasi untuk satu pemilik —
datanya terpisah di dalam foldernya sendiri.

---

## 1. Kebutuhan minimum

| Hal | Keterangan |
|---|---|
| Node.js | **20 LTS atau 22 LTS** (wajib; Node 18 ke bawah tidak didukung) |
| RAM | 1 GB cukup untuk ratusan pelanggan |
| Disk | 2 GB (database SQLite sangat kecil, ~1–5 MB per 1.000 pelanggan) |
| OS | Linux (Ubuntu/Debian disarankan), macOS, atau Windows |
| Port | bawaan **3005** (bisa diubah) |

Cek versi Node:

```bash
node -v
```

Bila belum ada Node 20/22 di Ubuntu:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
```

---

## 2. Memasang aplikasi

```bash
# Salin folder aplikasi ke server, contoh: /opt/billing
cd /opt/billing

# Pasang dependensi (tanpa paket pengembang)
npm install --omit=dev

# Jalankan uji cepat (opsional, memakai database sementara di /tmp)
npm test

# Jalankan aplikasi
npm start
```

Buka `http://IP-SERVER:3005/setup` → isi nama aplikasi (mis. nama ISP Anda), nama, email,
nomor WhatsApp, dan password admin. Setelah itu halaman `/setup` menutup sendiri.

Port bisa diubah:

```bash
PORT=8080 npm start
```

---

## 3. Menjalankan sebagai layanan (systemd)

Agar aplikasi hidup terus dan otomatis jalan saat server dinyalakan:

```bash
sudo bash deploy/pasang-layanan.sh
```

Skrip itu menulis satuan systemd `billing.service`, mengaktifkannya, dan (opsional) membuka port
di firewall `ufw`. Periksa parameter di dalam skrip (jalur folder, user, port) sebelum dijalankan.

Perintah sehari-hari:

```bash
sudo systemctl status billing     # status
sudo systemctl restart billing    # mulai ulang
sudo journalctl -u billing -f     # lihat log
```

---

## 4. Proksi web & HTTPS (disarankan)

Jalankan aplikasi di depan proksi web supaya bisa diakses lewat domain (mis. `billing.isp-anda.com`)
dan HTTPS. Berkas siap pakai ada di folder `deploy/`:

- `Caddyfile` — contoh Caddy (HTTPS otomatis, paling mudah)
- `nginx-billing.conf` — contoh Nginx

Yang **wajib** diteruskan proksi ke aplikasi:

| Header | Kenapa |
|---|---|
| `Host` | alamat asli yang dibuka pengunjung |
| `X-Forwarded-Proto` | aplikasi tahu pengunjung memakai https |
| `X-Real-IP` / `X-Forwarded-For` | log aktivitas mencatat IP asli |

Contoh Nginx:

```nginx
server {
    listen 80;
    server_name billing.isp-anda.com;

    location / {
        proxy_pass http://127.0.0.1:3005;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Catatan: aplikasi ini **tidak** membaca berkas `.htaccess` (itu hanya berlaku untuk Apache).
Jangan mengandalkan `.htaccess` untuk apa pun.

---

## 5. Mengubah identitas aplikasi (white-label)

Masuk sebagai admin → **Pengaturan**:

| Tab | Untuk apa |
|---|---|
| Identitas & Tampilan | Nama aplikasi, slogan, logo, warna utama, nama/alamat perusahaan, WhatsApp & email admin, teks footer |
| Billing | Awalan nomor invoice & kode member, jatuh tempo bawaan, denda & PPN (acuan) |
| Pembayaran | Rekening/QRIS dan petunjuk pembayaran (tampil di invoice & portal pelanggan) |
| NAS / Router | Kredensial API MikroTik + kartu Sinkron MikroTik (tulis secret/profil, tarik sesi, jeda, tombol uji/sinkron/bandingkan); token API laporan sesi ada di Pengaturan → Sistem |
| Template Pesan | Isi pesan tagihan/pembayaran/voucher yang dipakai tombol WhatsApp |
| Sistem | Informasi versi, ukuran database, jumlah data, cara cadangan |

Logo sebaiknya **persegi**, minimal 192×192 px (PNG/JPG/WEBP/SVG, maksimal 2 MB).

---

## 6. Menghubungkan ke router MikroTik

Aplikasi login sendiri ke router lewat **API RouterOS (port 8728)** — tanpa skrip di router:

1. **NAS / Router** → tambah perangkat (host/IP, port 8728, user & password API) — pengguna API
   di router perlu policy `api,read,write,test`.
2. Tekan **🔌 Uji koneksi & login API** untuk memastikan aplikasi benar-benar bisa masuk.
3. **NAS / Router → Sinkron API MikroTik**: nyalakan
   *"Buat/samakan akun PPPoE & Paket Internet ke router"* (satu arah: aplikasi → router) dan
   *"Ambil status online/offline pelanggan langsung dari router"*.
4. Tekan **🔄 Sinkronkan Semua ke Router** sekali untuk membuat seluruh PPP secret & profil PPP
   yang sudah ada di aplikasi (aman dijalankan berulang, tidak membuat entri ganda).

Setelah itu:

- Akun PPPoE yang dibuat/diubah di aplikasi otomatis menjadi PPP secret di router
  (username, password, profil dari Paket Internet, komentar berisi kode & nama pelanggan).
- Paket Internet menjadi profil PPP di router, rate limit diambil dari kolom kecepatan
  (`10 Mbps` → `10M/10M`).
- Status online/offline pelanggan terisi otomatis dari `/ppp/active` setiap beberapa menit
  (jeda diatur di menu NAS / Router → Sinkron MikroTik, bawaan 2 menit).
- Halaman **Akun PPPoE → 🔍 Bandingkan dengan Router** membandingkan data aplikasi dengan router
  (cocok / beda / hanya di router / hanya di aplikasi) tanpa mengubah apa pun.

Panduan rinci termasuk pemecahan masalah: **docs/INTEGRASI-MIKROTIK.md**.

Bila router tidak memakai MikroTik (atau API tidak bisa dibuka), status sesi tetap bisa diisi lewat
jalur cadangan: skrip lapor `POST /api/sesi/lapor` dengan token API dari Pengaturan → Sistem,
atau pencatatan manual di menu **Sesi**.

---

## 7. Cadangan (backup) — WAJIB

Yang perlu dicadangkan:

```
data/billing.db        (database utama)
public/unggahan/       (logo & berkas unggahan lokal)
```

Contoh perintah cadangan harian (aman dijalankan saat aplikasi hidup):

```bash
sqlite3 data/billing.db ".backup 'backup-$(date +%F).db'"
```

Atau pakai skrip siap pakai:

```bash
TUJUAN=/var/backups/billing SIMPAN=14 bash deploy/backup-harian.sh
```

Tambahkan ke `crontab -e` supaya jalan setiap malam:

```
0 2 * * * TUJUAN=/var/backups/billing bash /opt/billing/deploy/backup-harian.sh
```

### Memulihkan

```bash
sudo systemctl stop billing
cp /var/backups/billing/backup-2026-09-30.db data/billing.db
rm -f data/billing.db-wal data/billing.db-shm
sudo systemctl start billing
```

---

## 8. Pindah server / menambah cabang

1. Hentikan aplikasi (`sudo systemctl stop billing`).
2. Salin **seluruh folder aplikasi** (termasuk `data/` dan `public/unggahan/`) ke server baru.
3. Jalankan `npm install --omit=dev` lalu `npm start`.

---

## 9. Pemecahan masalah

| Gejala | Penyebab & solusi |
|---|---|
| `Port 3005 sedang dipakai proses lain` | Jalankan dengan port lain: `PORT=3006 npm start`, atau matikan proses lama |
| `Tidak punya izin memakai port ...` | Pakai port di atas 1024 (mis. 3005) atau jalankan lewat systemd |
| Halaman terbuka tanpa gaya (CSS) | Proksi tidak meneruskan permintaan aset; pastikan seluruh jalur diproksikan ke satu port |
| Login gagal padahal password benar | Password bersifat peka huruf besar/kecil; gunakan tombol 👁 untuk memeriksa isian, atau minta admin mereset dari menu Pengguna |
| Angka online selalu 0 | Sinkron router belum dinyalakan (bagian 6), kredensial API salah, atau router tidak membuka port 8728 (uji dari server: `nc -vz IP-ROUTER 8728`) |
| Akun dibuat di aplikasi tetapi tidak ada di router | Saklar *sinkron tulis* mati, atau sinkron gagal — lihat pesan galat di NAS / Router dan tekan 🔌 Uji koneksi |
| Semua pelanggan tiba-tiba tampak offline | Penarikan gagal berkali-kali (router mati) melewati tenggang sesi beku. Cek pesan galat; pulih otomatis begitu router terjangkau. Sesi lama sengaja tidak langsung ditutup |
| Pelanggan tidak bisa mengakses portal | Tambahkan akun pengguna dengan peran `pelanggan` dan email yang sama dengan data member |
| Data hilang setelah ganti server | Folder `data/` belum ikut disalin |
| Aplikasi tidak menyala setelah update | Periksa **`data/aplikasi.log`** — di situ tertulis penyebabnya (mis. kegagalan migrasi database). Cadangkan `data/`, lalu tanyakan ke pengembang dengan menyertakan isi log |
| Ingin mengosongkan log aktivitas | Log Aktivitas → "Bersihkan Log Lama" (menyisakan catatan terbaru) |
