'use strict';
// Profil pengguna yang sedang masuk: ubah data, ganti password, kelola sesi login.
const express = require('express');
const db = require('../db');
const h = require('../lib/helpers');
const audit = require('../lib/audit');
const { hashPassword, verifyPassword } = require('../lib/password');
const { requireLogin, hapusSesi } = require('../middleware/auth');

const router = express.Router();

router.get('/akun', requireLogin, (req, res) => {
  const kode = req.tenant ? req.tenant.kode : db.KODE_UTAMA;
  const sesi = db.utama.prepare(`SELECT * FROM sessions WHERE user_id = ? AND COALESCE(pembeli, 'utama') = ?
      ORDER BY dibuat DESC LIMIT 20`).all(req.user.id, kode);
  // Pemasangan aplikasi di HP (PWA) HANYA bisa dari alamat aman (HTTPS/domain). Lewat
  // http://IP-lokal browser tidak mengizinkan pemasangan (dan service worker tidak jalan),
  // jadi kartunya tidak ditawarkan — lihat permintaan user 16 Des 2026.
  const bisaPasang = require('../lib/tampilan').bisaPasang(req);
  res.render('akun/index', { judul: 'Profil Saya', sesi, token: req.token, bisaPasang });
});

router.post('/akun/simpan', requireLogin, (req, res) => {
  const nama = String(req.body.nama || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!nama || !email) {
    req.flashSimpan('galat', 'Nama dan email wajib diisi.');
    return res.redirect(`${req.BASE}/akun`);
  }
  const bentrok = db.prepare('SELECT id FROM users WHERE lower(email) = ? AND id <> ?').get(email, req.user.id);
  if (bentrok) {
    req.flashSimpan('galat', 'Email itu sudah dipakai pengguna lain.');
    return res.redirect(`${req.BASE}/akun`);
  }
  db.prepare(`UPDATE users SET nama = ?, email = ?, no_wa = ?, updated_at = datetime('now','localtime') WHERE id = ?`)
    .run(nama, email, String(req.body.no_wa || '').trim() || null, req.user.id);
  audit.catat(req, 'AKUN_UBAH', nama);
  req.flashSimpan('sukses', 'Profil diperbarui.');
  res.redirect(`${req.BASE}/akun`);
});

router.post('/akun/password', requireLogin, (req, res) => {
  const lama = String(req.body.lama || '');
  const baru = String(req.body.baru || '');
  if (!verifyPassword(lama, req.user.password)) {
    req.flashSimpan('galat', 'Password lama tidak cocok.');
    return res.redirect(`${req.BASE}/akun`);
  }
  if (baru.length < 6) {
    req.flashSimpan('galat', 'Password baru minimal 6 karakter.');
    return res.redirect(`${req.BASE}/akun`);
  }
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashPassword(baru), req.user.id);
  audit.catat(req, 'AKUN_PASSWORD', 'Password diubah sendiri');
  req.flashSimpan('sukses', 'Password berhasil diubah.');
  res.redirect(`${req.BASE}/akun`);
});

router.post('/akun/sesi/:token/hapus', requireLogin, (req, res) => {
  const token = String(req.params.token || '');
  const sesi = db.utama.prepare('SELECT * FROM sessions WHERE token = ? AND user_id = ?').get(token, req.user.id);
  if (!sesi) {
    req.flashSimpan('galat', 'Sesi tidak ditemukan.');
    return res.redirect(`${req.BASE}/akun`);
  }
  if (token === req.token) {
    hapusSesi(res, token);
    return res.redirect(`${req.BASE}/login`);
  }
  db.utama.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  audit.catat(req, 'AKUN_SESI_HAPUS', 'Sesi lain dikeluarkan');
  req.flashSimpan('sukses', 'Sesi dikeluarkan.');
  res.redirect(`${req.BASE}/akun`);
});

module.exports = router;
