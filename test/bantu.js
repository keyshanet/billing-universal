'use strict';
/**
 * ALAT UJI (bukan bagian aplikasi).
 *
 * Sejak 18 Des 2026 mode lisensi DIHAPUS: aplikasi selalu `pembeli` dan TERKUNCI sampai ada
 * kode lisensi (mode uji coba tidak ada lagi). Uji otomatis tetap perlu bisa membuka aplikasi
 * untuk menguji fitur lain, jadi sebelum server dinyalakan helper ini menulis satu lisensi
 * yang masih berlaku ke database SEMENTARA milik uji itu:
 *
 *   lisensi_kode           = LIS-UJI0-UJI0-UJI0
 *   lisensi_berlaku_sampai = hari ini + 1 tahun
 *
 * Tabel `pengaturan` dibuat lebih dulu (definisinya sama dengan `src/schema.sql`); saat
 * `db.init()` berjalan, `CREATE TABLE IF NOT EXISTS` tidak mengubahnya dan `set.seed()` hanya
 * mengisi kunci yang belum ada — nilai lisensi di atas tidak pernah ditimpa.
 *
 * JANGAN memakai helper ini pada database sungguhan: fungsinya HANYA untuk database di /tmp.
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const KODE_UJI = 'LIS-UJI0-UJI0-UJI0';

function tanggal(offsetHari = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetHari);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Tulis lisensi aktif ke database uji SEBELUM aplikasi dijalankan.
 * @param {string} dbFile jalur database uji (folder /tmp)
 * @param {{kode?:string, sampai?:string}} [opsi]
 */
function beriLisensi(dbFile, opsi = {}) {
  if (!/tmp|temp/i.test(path.resolve(dbFile))) {
    throw new Error(`beriLisensi() hanya untuk database uji di /tmp — ditolak untuk ${dbFile}`);
  }
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const d = new Database(dbFile);
  try {
    d.exec('CREATE TABLE IF NOT EXISTS pengaturan (kunci TEXT PRIMARY KEY, nilai TEXT)');
    const up = d.prepare('INSERT INTO pengaturan (kunci, nilai) VALUES (?, ?) '
      + 'ON CONFLICT(kunci) DO UPDATE SET nilai = excluded.nilai');
    up.run('lisensi_kode', String(opsi.kode || KODE_UJI));
    up.run('lisensi_berlaku_sampai', String(opsi.sampai || tanggal(365)));
    up.run('lisensi_cek_terakhir', tanggal(0));
    up.run('lisensi_mode', 'pembeli');
  } finally {
    d.close();
  }
  return { kode: String(opsi.kode || KODE_UJI), sampai: String(opsi.sampai || tanggal(365)) };
}

module.exports = { KODE_UJI, tanggal, beriLisensi };
