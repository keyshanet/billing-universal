'use strict';
// Konfigurasi dasar aplikasi. Semua nilai bisa diubah lewat env atau Pengaturan di aplikasi.
const path = require('path');

const AKAR = path.join(__dirname, '..');

module.exports = {
  AKAR,
  // Port aplikasi (di platform publish, PORT diisi platform).
  PORT: Number(process.env.PORT || process.env.APP_PORT || 3005),
  DB_PATH: process.env.DB_PATH || path.join(AKAR, 'data', 'billing.db'),
  // Alamat SERVER LISENSI yang dipakai instalasi ini (server lisensi LOKAL milik penjual,
  // aplikasi `lisensi-7x4q`). Bisa ditimpa env `LISENSI_URL` saat pemasangan. Alamat ini
  // SENGAJA tidak bisa diubah dari antarmuka (halaman Lisensi hanya meminta KODE) dan
  // tidak pernah dikirim ke browser. Migrasi `src/db.js` mengganti nilai LAMA yang masih
  // menunjuk alamat platform ke alamat ini (lihat URL_LISENSI_LAMA).
  URL_LISENSI: (process.env.LISENSI_URL || 'https://lisensi.keyshanet.my.id').replace(/\/+$/, ''),
  // Nilai alamat server lisensi versi LAMA. Hanya nilai yang PERSIS sama dengan salah satu
  // di sini yang diganti migrasi — alamat yang diisi sendiri oleh penjual tidak pernah ditimpa.
  URL_LISENSI_LAMA: [
    'https://amir88.vibecoder.co.id/billing-universal',
    'https://amir88.vibecoder.co.id/lisensi-7x4q',
  ],
  SESI_JAM: Number(process.env.SESI_JAM || 24 * 14),
  VERSI: require(path.join(AKAR, 'package.json')).version,
  // Nama folder aplikasi saat dipasang di subpath (dipakai hanya sebagai cadangan).
  SLUG: 'billing-universal',
  ZONA: process.env.ZONA_WAKTU || '',
};
