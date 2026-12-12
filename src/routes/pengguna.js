'use strict';
// Pengguna aplikasi + log aktivitas. (Rute lisensi ada di src/routes/lisensi.js)
const express = require('express');
const db = require('../db');
const h = require('../lib/helpers');
const audit = require('../lib/audit');
const { hashPassword } = require('../lib/password');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();

// Peran `pemilik` dihapus 17 Des 2026 (penjualan lisensi pindah ke aplikasi `lisensi-7x4q`).
const ROLE = ['admin', 'operator', 'reseller', 'pelanggan'];

/** Hapus semua sesi login satu pengguna (sesi dipusatkan di database utama). */
function hapusSesiPengguna(req, userId) {
  const kode = req.tenant ? req.tenant.kode : db.KODE_UTAMA;
  db.utama.prepare("DELETE FROM sessions WHERE user_id = ? AND COALESCE(pembeli, 'utama') = ?").run(userId, kode);
}

function jumlahAdminAktif(kecualiId = 0) {
  return Number(db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'aktif' AND id <> ?")
    .get(Number(kecualiId) || 0).n || 0);
}

router.get('/pengguna', requireLogin, requireRole('admin'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const role = req.query.role || 'semua';
  const where = ['1=1']; const param = [];
  if (q) { where.push('(nama LIKE ? OR email LIKE ? OR no_wa LIKE ?)'); param.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (role !== 'semua') { where.push('role = ?'); param.push(role); }
  res.render('pengguna/index', {
    judul: 'Pengguna',
    rows: db.prepare(`SELECT * FROM users WHERE ${where.join(' AND ')} ORDER BY role, nama LIMIT 300`).all(...param),
    q, role,
    edit: req.query.edit ? db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.query.edit)) : null,
    roleList: ROLE,
  });
});

router.post('/pengguna/simpan', requireLogin, requireRole('admin'), (req, res) => {
  const id = Number(req.body.id) || 0;
  const nama = String(req.body.nama || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const role = ROLE.includes(req.body.role) ? req.body.role : 'operator';
  const status = req.body.status === 'nonaktif' ? 'nonaktif' : 'aktif';
  if (!nama || !email) {
    req.flashSimpan('galat', 'Nama dan email wajib diisi.');
    return res.redirect(`${req.BASE}/pengguna`);
  }
  const bentrok = db.prepare('SELECT id FROM users WHERE lower(email) = ? AND id <> ?').get(email, id);
  if (bentrok) {
    req.flashSimpan('galat', `Email ${email} sudah dipakai.`);
    return res.redirect(`${req.BASE}/pengguna`);
  }
  if (id && id === req.user.id && (role !== 'admin' || status !== 'aktif')) {
    req.flashSimpan('galat', 'Akun Anda sendiri tidak bisa diturunkan perannya atau dinonaktifkan.');
    return res.redirect(`${req.BASE}/pengguna`);
  }
  if (id && !jumlahAdminAktif(id) && (role !== 'admin' || status !== 'aktif')) {
    req.flashSimpan('galat', 'Ini admin aktif terakhir — tambahkan admin lain sebelum mengubahnya.');
    return res.redirect(`${req.BASE}/pengguna`);
  }
  const data = {
    nama, email,
    no_wa: String(req.body.no_wa || '').trim() || null,
    role, status,
    jabatan: String(req.body.jabatan || '').trim() || null,
    catatan: String(req.body.catatan || '').trim() || null,
  };
  if (id) {
    db.prepare(`UPDATE users SET nama=@nama, email=@email, no_wa=@no_wa, role=@role, status=@status,
        jabatan=@jabatan, catatan=@catatan, updated_at=datetime('now','localtime') WHERE id=@id`)
      .run({ ...data, id });
    audit.catat(req, 'PENGGUNA_UBAH', `${nama} (${role})`);
    req.flashSimpan('sukses', `Pengguna ${nama} diperbarui.`);
    res.redirect(`${req.BASE}/pengguna`);
  } else {
    const sandi = String(req.body.sandi || '').trim() || h.kodeAcak(8, false);
    const info = db.prepare(`INSERT INTO users (nama, email, no_wa, password, role, status, jabatan, catatan)
        VALUES (@nama, @email, @no_wa, @password, @role, @status, @jabatan, @catatan)`)
      .run({ ...data, password: hashPassword(sandi) });
    audit.catat(req, 'PENGGUNA_BARU', `${nama} (${role})`);
    req.flashSimpan('sukses', `Pengguna ${nama} dibuat. Password: ${sandi} — beritahukan ke yang bersangkutan.`);
    void info;
    res.redirect(`${req.BASE}/pengguna`);
  }
});

router.post('/pengguna/:id/reset', requireLogin, requireRole('admin'), (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!u) {
    req.flashSimpan('galat', 'Pengguna tidak ditemukan.');
    return res.redirect(`${req.BASE}/pengguna`);
  }
  const sandi = h.kodeAcak(8, false);
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashPassword(sandi), u.id);
  hapusSesiPengguna(req, u.id);
  audit.catat(req, 'PENGGUNA_RESET', u.nama);
  req.flashSimpan('sukses', `Password ${u.nama} direset menjadi: ${sandi}`);
  res.redirect(`${req.BASE}/pengguna`);
});

router.post('/pengguna/:id/hapus', requireLogin, requireRole('admin'), (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
  if (!u) {
    req.flashSimpan('galat', 'Pengguna tidak ditemukan.');
    return res.redirect(`${req.BASE}/pengguna`);
  }
  if (u.id === req.user.id) {
    req.flashSimpan('galat', 'Tidak bisa menghapus akun yang sedang dipakai.');
    return res.redirect(`${req.BASE}/pengguna`);
  }
  if (u.role === 'admin' && !jumlahAdminAktif(u.id)) {
    req.flashSimpan('galat', 'Ini admin aktif terakhir — tidak bisa dihapus.');
    return res.redirect(`${req.BASE}/pengguna`);
  }
  const jalan = db.transaction(() => {
    db.prepare('UPDATE pelanggan SET reseller_id = NULL WHERE reseller_id = ?').run(u.id);
    hapusSesiPengguna(req, u.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  });
  jalan();
  audit.catat(req, 'PENGGUNA_HAPUS', u.nama);
  req.flashSimpan('sukses', `Pengguna ${u.nama} dihapus.`);
  res.redirect(`${req.BASE}/pengguna`);
});

// =========================== LOG AKTIVITAS ===========================
router.get('/log', requireLogin, requireRole('admin'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const aksi = String(req.query.aksi || '').trim();
  const tanggal = String(req.query.tanggal || '').trim();
  const where = ['1=1']; const param = [];
  if (q) { where.push('(nama LIKE ? OR keterangan LIKE ?)'); param.push(`%${q}%`, `%${q}%`); }
  if (aksi) { where.push('aksi = ?'); param.push(aksi); }
  if (tanggal) { where.push('date(dibuat) = ?'); param.push(tanggal); }
  const rows = db.prepare(`SELECT * FROM log_aktivitas WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 500`).all(...param);
  const daftarAksi = db.prepare('SELECT aksi, COUNT(*) AS n FROM log_aktivitas GROUP BY aksi ORDER BY n DESC LIMIT 30').all();
  res.render('pengguna/log', { judul: 'Log Aktivitas', rows, q, aksi, tanggal, daftarAksi });
});

router.post('/log/bersihkan', requireLogin, requireRole('admin'), (req, res) => {
  const simpan = Math.max(100, Number(req.body.simpan) || 1000);
  db.prepare('DELETE FROM log_aktivitas WHERE id NOT IN (SELECT id FROM log_aktivitas ORDER BY id DESC LIMIT ?)').run(simpan);
  audit.catat(req, 'LOG_BERSIHKAN', `Menyisakan ${simpan} catatan terakhir`);
  req.flashSimpan('sukses', `Log dibersihkan, ${simpan} catatan terbaru tetap disimpan.`);
  res.redirect(`${req.BASE}/log`);
});

module.exports = router;
