'use strict';
// Login, logout, dan pemasangan pertama (/setup).
const express = require('express');
const db = require('../db');
const set = require('../lib/settings');
const h = require('../lib/helpers');
const { hashPassword, verifyPassword } = require('../lib/password');
const auth = require('../middleware/auth');
const audit = require('../lib/audit');

const router = express.Router();

function jumlahPengguna() {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM users').get().n || 0);
}

/**
 * Cari akun di SEMUA database: instalasi utama (milik penyedia aplikasi) lebih dulu, lalu
 * setiap penyewa yang terdaftar. Model terpusat (18 Des 2026) memakai SATU alamat login —
 * pengguna tidak memilih/mengetik kode penyewa, aplikasi yang menemukan akunnya.
 * @returns {Array<{kode:string, user:object}>}
 */
function cariAkunSemua(identitas) {
  const hasil = [];
  const utama = cariAkun(identitas).map((user) => ({ kode: db.KODE_UTAMA, user }));
  hasil.push(...utama);
  for (const p of db.daftarPembeli()) {
    const kode = String(p.kode || '').toLowerCase();
    if (!kode || kode === db.KODE_UTAMA) continue;
    let akun = [];
    try {
      akun = db.jalankanDalam(kode, () => cariAkun(identitas));
    } catch (e) {
      continue;                       // database penyewa tidak terbaca — lewati, jangan gagalkan login
    }
    hasil.push(...akun.map((user) => ({ kode, user, pembeli: p })));
  }
  return hasil;
}

function cariAkun(identitas) {
  const id = String(identitas || '').trim();
  if (!id) return [];
  if (id.includes('@')) {
    const a = db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').all(id);
    if (a.length) return a;
    return db.prepare("SELECT * FROM users WHERE lower(trim(email)) = lower(?)").all(id);
  }
  const kandidat = db.prepare("SELECT * FROM users WHERE no_wa IS NOT NULL AND trim(no_wa) <> ''").all();
  return kandidat.filter((u) => h.nomorSama(u.no_wa, id));
}

router.get('/', (req, res) => {
  if (!jumlahPengguna()) return res.redirect(`${req.BASE}/setup`);
  if (!req.user) return res.redirect(`${req.BASE}/login`);
  return res.redirect(`${req.BASE}/dashboard`);
});

router.get('/login', (req, res) => {
  if (!jumlahPengguna()) return res.redirect(`${req.BASE}/setup`);
  if (req.user) return res.redirect(`${req.BASE}/dashboard`);
  res.render('login', { judul: 'Masuk', pesan: req.query.pesan || '', layout: false });
});

router.post('/login', (req, res) => {
  const identitas = String(req.body.identitas || '').trim();
  const sandi = String(req.body.sandi || '');
  const semua = cariAkunSemua(identitas);
  if (!semua.length) {
    return res.redirect(`${req.BASE}/login?pesan=` + encodeURIComponent('Email/nomor WhatsApp ini belum terdaftar.'));
  }
  // Kecocokan password menentukan akun mana yang dipakai (satu email bisa ada di dua
  // penyewa berbeda — jangan menebak). Kalau tidak ada yang cocok, tetap "password salah".
  const cocok = semua.filter((a) => verifyPassword(sandi, a.user.password));
  if (!cocok.length) {
    audit.sistem('LOGIN_GAGAL', `Percobaan masuk gagal untuk ${identitas}`);
    return res.redirect(`${req.BASE}/login?pesan=` + encodeURIComponent('Password salah.'));
  }
  if (cocok.length > 1) {
    return res.redirect(`${req.BASE}/login?pesan=` + encodeURIComponent('Email ini terdaftar di lebih dari satu akun dengan password sama. Hubungi admin aplikasi.'));
  }
  const { kode, user, pembeli } = cocok[0];
  if (user.status !== 'aktif') {
    return res.redirect(`${req.BASE}/login?pesan=` + encodeURIComponent('Akun ini sedang nonaktif, hubungi admin.'));
  }
  if (pembeli && String(pembeli.status || 'aktif') !== 'aktif') {
    return res.redirect(`${req.BASE}/login?pesan=` + encodeURIComponent('Akun penyewa ini sedang dinonaktifkan. Hubungi penjual aplikasi.'));
  }
  // Konteks login ditentukan hasil pencarian di atas, bukan dari URL.
  req.kodeTenant = kode;
  auth.buatSesi(res, user.id, req);
  const reqUntukLog = { user, headers: req.headers, socket: req.socket };
  audit.catat(reqUntukLog, 'LOGIN', `${user.nama} (${user.role}) masuk${kode !== db.KODE_UTAMA ? ` sebagai penyewa "${kode}"` : ''}`);
  res.redirect(`${req.BASE}/dashboard`);
});

router.post('/logout', (req, res) => {
  if (req.user) audit.catat(req, 'LOGOUT', `${req.user.nama} keluar`);
  auth.hapusSesi(res, req.token);
  res.redirect(`${req.BASE}/login`);
});

// ---- Pemasangan pertama ----
router.get('/setup', (req, res) => {
  if (jumlahPengguna()) return res.redirect(`${req.BASE}/login`);
  res.render('setup', { judul: 'Pemasangan awal', galat: null, isian: {} });
});

router.post('/setup', (req, res) => {
  if (jumlahPengguna()) return res.redirect(`${req.BASE}/login`);
  const isian = {
    nama_app: String(req.body.nama_app || '').trim(),
    nama: String(req.body.nama || '').trim(),
    email: String(req.body.email || '').trim(),
    no_wa: String(req.body.no_wa || '').trim(),
    sandi: String(req.body.sandi || ''),
  };
  if (!isian.nama || !isian.email || isian.sandi.length < 6) {
    return res.status(400).render('setup', {
      judul: 'Pemasangan awal', isian,
      galat: 'Nama, email, dan password (minimal 6 karakter) wajib diisi.',
    });
  }
  const jalan = db.transaction(() => {
    const info = db.prepare(`INSERT INTO users (nama, email, no_wa, password, role, status, jabatan)
        VALUES (?, ?, ?, ?, 'admin', 'aktif', 'Administrator')`)
      .run(isian.nama, isian.email, isian.no_wa || null, hashPassword(isian.sandi));
    if (isian.nama_app) set.simpan({ nama_app: isian.nama_app });
    if (isian.no_wa) set.simpan({ no_whatsapp_admin: isian.no_wa });
    set.simpan({ api_token: h.tokenAcak(16) });
    return info.lastInsertRowid;
  });
  const id = jalan();
  audit.sistem('PEMASANGAN', `Akun admin pertama dibuat: ${isian.email}`);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  auth.buatSesi(res, user.id, req);
  const req2 = { user, headers: req.headers, socket: req.socket };
  audit.catat(req2, 'SETUP', 'Aplikasi dipasang pertama kali');
  res.redirect(`${req.BASE}/dashboard`);
});

module.exports = router;
module.exports.jumlahPengguna = jumlahPengguna;
module.exports.hashPassword = hashPassword;
