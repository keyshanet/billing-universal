'use strict';
/**
 * Notifikasi DALAM APLIKASI (lonceng di bilah atas).
 *
 * Dipakai untuk hal-hal yang perlu dilihat admin tanpa membuka halaman lain:
 * pembayaran online masuk, antrean WhatsApp gagal, perangkat ACS offline
 * offline, dsb. Bukan pengganti WhatsApp — ini hanya untuk pengguna yang sedang login.
 */
const db = require('../db');

/** Simpan notifikasi. `userId` null = untuk semua admin. */
function tambah({ userId = null, jenis = 'umum', judul, isi = '', tautan = '' }) {
  if (!judul) return null;
  try {
    const info = db.prepare(`INSERT INTO notifikasi (user_id, jenis, judul, isi, tautan)
        VALUES (?, ?, ?, ?, ?)`).run(userId ? Number(userId) : null, jenis, judul,
      String(isi || '').slice(0, 1000), String(tautan || '').slice(0, 300));
    // Jaga tabel tidak tumbuh tanpa batas (60 hari).
    if (Math.random() < 0.05) {
      db.prepare("DELETE FROM notifikasi WHERE dibuat < datetime('now','localtime','-60 days')").run();
    }
    return info.lastInsertRowid;
  } catch (e) {
    return null;   // notifikasi tidak boleh menggagalkan alur utama
  }
}

function daftar({ userId = null, batas = 100 } = {}) {
  return db.prepare(`SELECT * FROM notifikasi
      WHERE user_id IS NULL OR user_id = ?
      ORDER BY dibaca ASC, id DESC LIMIT ?`).all(userId ? Number(userId) : -1, Number(batas) || 100);
}

function jumlahBelumDibaca(userId = null) {
  const r = db.prepare(`SELECT COUNT(*) AS n FROM notifikasi
      WHERE dibaca = 0 AND (user_id IS NULL OR user_id = ?)`).get(userId ? Number(userId) : -1);
  return Number(r.n || 0);
}

function tandaiDibaca(id = null, userId = null) {
  if (id) {
    db.prepare('UPDATE notifikasi SET dibaca = 1 WHERE id = ? AND (user_id IS NULL OR user_id = ?)')
      .run(Number(id), userId ? Number(userId) : -1);
  } else {
    db.prepare('UPDATE notifikasi SET dibaca = 1 WHERE dibaca = 0 AND (user_id IS NULL OR user_id = ?)')
      .run(userId ? Number(userId) : -1);
  }
}

module.exports = { tambah, daftar, jumlahBelumDibaca, tandaiDibaca };
