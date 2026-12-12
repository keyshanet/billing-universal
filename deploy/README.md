# Catatan berkas di folder deploy/

Semua berkas di folder ini **siap pakai** tetapi perlu disesuaikan dengan server Anda
(jalur folder, nama user, port, nama domain). Baca juga `docs/PASANG-SERVER.md`.

| Berkas | Kegunaan |
|---|---|
| `pasang-layanan.sh` | Menulis & mengaktifkan satuan systemd `billing.service`, membuka port di `ufw`, opsional memasang Caddyfile |
| `billing.service` | Contoh satuan systemd (acuan bila tidak memakai skrip) |
| `Caddyfile` | Contoh Caddy: HTTPS otomatis + proksi ke aplikasi |
| `nginx-billing.conf` | Contoh Nginx (HTTP; tambahkan sertifikat untuk HTTPS) |
| `backup-harian.sh` | Cadangan database memakai `sqlite3 .backup` + retensi otomatis |

## Port bawaan

- Aplikasi billing: **3005** (ubah lewat env `PORT`)
- Pastikan konfigurasi proksi (`reverse_proxy` / `proxy_pass`) memakai port yang sama.

## Header yang wajib diteruskan proksi

`Host`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`.
Tanpa header ini, log aktivitas mencatat IP proksi dan aplikasi tidak tahu permintaan datang
lewat HTTPS (cookie sesi jadi tidak `secure`).

## Menjalankan cadangan

```bash
TUJUAN=/var/backups/billing SIMPAN=14 bash deploy/backup-harian.sh
```

Simpan cadangan **di luar folder aplikasi** supaya hasil cadangan tidak ikut tercadang lagi.
