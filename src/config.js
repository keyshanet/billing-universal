'use strict';
// Konfigurasi dasar aplikasi. Semua nilai bisa diubah lewat env atau Pengaturan di aplikasi.
const path = require('path');

const AKAR = path.join(__dirname, '..');

module.exports = {
  AKAR,
  // Port aplikasi (di platform publish, PORT diisi platform).
  PORT: Number(process.env.PORT || process.env.APP_PORT || 3005),
  DB_PATH: process.env.DB_PATH || path.join(AKAR, 'data', 'billing.db'),
  SESI_JAM: Number(process.env.SESI_JAM || 24 * 14),
  VERSI: require(path.join(AKAR, 'package.json')).version,
  // Nama folder aplikasi saat dipasang di subpath (dipakai hanya sebagai cadangan).
  SLUG: 'billing-universal',
  ZONA: process.env.ZONA_WAKTU || '',
};
