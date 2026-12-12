'use strict';
// Satu-satunya penulis tabel log_aktivitas.
const db = require('../db');

// PENTING (multi-pembeli): TIDAK boleh `db.prepare(...)` di tingkat modul — statement diikat ke
// database yang aktif saat itu, sehingga log pembeli A bisa tersimpan ke database pembeli B.
// Pakai `db.siapkan()` yang menyimpan cache PER database (tetap cepat, tetap benar).
const SQL_SIMPAN = 'INSERT INTO log_aktivitas (user_id, nama, aksi, keterangan, ip) VALUES (?, ?, ?, ?, ?)';

function catat(req, aksi, keterangan = '') {
  try {
    const user = req && req.user ? req.user : null;
    // Boleh dipanggil dengan req asli MAUPUN hanya { user } (mis. dari modul latar) —
    // jangan mengakses headers/socket tanpa pemeriksaan.
    const ip = (req && ((req.headers && req.headers['x-forwarded-for'])
      || (req.socket && req.socket.remoteAddress))) || '';
    db.siapkan(SQL_SIMPAN).run(user ? user.id : null, user ? user.nama : 'Sistem', aksi, String(keterangan).slice(0, 500),
      String(ip).split(',')[0].trim());
  } catch (e) {
    console.warn('gagal mencatat log aktivitas:', e.message);
  }
}

function sistem(aksi, keterangan = '') {
  try {
    db.siapkan(SQL_SIMPAN).run(null, 'Sistem', aksi, String(keterangan).slice(0, 500), '');
  } catch (e) { /* diabaikan */ }
}

function terbaru(batas = 8) {
  return db.prepare('SELECT * FROM log_aktivitas ORDER BY id DESC LIMIT ?').all(batas);
}

function bersihkanSimpan(batas = 2000) {
  db.prepare('DELETE FROM log_aktivitas WHERE id NOT IN (SELECT id FROM log_aktivitas ORDER BY id DESC LIMIT ?)')
    .run(batas);
}

module.exports = { catat, sistem, terbaru, bersihkanSimpan };
