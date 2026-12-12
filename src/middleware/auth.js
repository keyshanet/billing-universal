'use strict';
// Middleware bersama: cookie, sesi login, variabel global view, hak akses.
const db = require('../db');
const set = require('../lib/settings');
const h = require('../lib/helpers');
const flash = require('../lib/flash');
const menu = require('../lib/menu');
const audit = require('../lib/audit');
const cfg = require('../config');
const S = require('../lib/statistik');

const NAMA_COOKIE = 'bu_session';

function cookieParser(req, res, next) {
  const mentah = req.headers.cookie || '';
  const hasil = {};
  for (const bagian of mentah.split(';')) {
    const i = bagian.indexOf('=');
    if (i < 0) continue;
    const k = bagian.slice(0, i).trim();
    const v = bagian.slice(i + 1).trim();
    if (!k) continue;
    try { hasil[k] = decodeURIComponent(v); } catch (e) { hasil[k] = v; }
  }
  req.cookies = hasil;
  next();
}

function sesi(req, res, next) {
  const token = req.cookies ? req.cookies[NAMA_COOKIE] : null;
  req.token = token || null;
  req.user = null;
  // Konteks database: default database utama (instalasi/pemilik). Kalau sesi tercatat milik
  // seorang PENYEWA (model terpusat 18 Des 2026), seluruh permintaan dijalankan di dalam
  // konteks database penyewa itu — jadi semua `db.prepare(...)` yang sudah ada otomatis
  // menuju data penyewa tanpa satu pun view/route perlu diubah.
  req.kodeTenant = db.KODE_UTAMA;
  if (!token) return next();

  // Sesi SELALU di database utama (`db.utama`), lalu pengguna dimuat dari database penyewa
  // yang tercatat di sesi itu. Lihat catatan di src/db.js soal alasan sesi dipusatkan.
  const baris = db.utama.prepare(`SELECT * FROM sessions
      WHERE token = ? AND kedaluwarsa > datetime('now','localtime')`).get(token);
  if (!baris) {
    db.utama.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    res.clearCookie(NAMA_COOKIE);
    req.token = null;
    return next();
  }
  const kodeSesi = baris.pembeli ? String(baris.pembeli).toLowerCase() : db.KODE_UTAMA;
  // Penyewa yang sudah dihapus/dinonaktifkan dari tabel master: sesinya tidak dipakai.
  const pembeli = kodeSesi === db.KODE_UTAMA ? null : db.ambilPembeli(kodeSesi);
  if (kodeSesi !== db.KODE_UTAMA && !pembeli) {
    db.utama.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    res.clearCookie(NAMA_COOKIE);
    req.token = null;
    return next();
  }
  // Jalankan SISA permintaan di dalam konteks database penyewa (AsyncLocalStorage).
  return db.jalankanDalam(kodeSesi, () => {
    req.kodeTenant = kodeSesi;
    req.sesiPembeli = kodeSesi;
    if (pembeli) req.tenant = { kode: kodeSesi, pembeli };
    const pengguna = db.prepare('SELECT * FROM users WHERE id = ?').get(baris.user_id);
    if (!pengguna) {
      db.utama.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      res.clearCookie(NAMA_COOKIE);
      req.token = null;
      return next();
    }
    req.user = pengguna;
    res.setHeader('Cache-Control', 'no-store');
    return next();
  });
}

function buatSesi(res, userId, req) {
  const token = h.tokenAcak(24);
  const kedaluwarsa = new Date(Date.now() + cfg.SESI_JAM * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  // Penyewa ditentukan oleh PEMANGGIL (hasil pencarian akun saat login), bukan dari URL:
  // model terpusat memakai SATU alamat, jadi tidak ada awalan /t/<kode>.
  const kode = (req && (req.kodeTenant || (req.tenant && req.tenant.kode))) || db.KODE_UTAMA;
  db.utama.prepare('INSERT INTO sessions (token, user_id, ip, agent, kedaluwarsa, pembeli) VALUES (?, ?, ?, ?, ?, ?)')
    .run(token, userId, (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(),
      String(req.headers['user-agent'] || '').slice(0, 200), kedaluwarsa, kode === db.KODE_UTAMA ? null : kode);
  res.cookie(NAMA_COOKIE, token, {
    httpOnly: true, sameSite: 'lax', maxAge: cfg.SESI_JAM * 3600 * 1000,
    secure: String(req.headers['x-forwarded-proto'] || '').includes('https'),
  });
  return token;
}

function hapusSesi(res, token) {
  if (token) db.utama.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.clearCookie(NAMA_COOKIE);
  flash.bersihkan(token);
}

// ---- Badge menu (dihitung sekali per 5 detik, bukan tiap permintaan) ----
// Cache PER database (multi-pembeli) — kalau global, angka menu pembeli A muncul di pembeli B.
const cacheBadge = new Map();
function badge() {
  const kodeDb = db.kodeAktif();
  const tersimpan = cacheBadge.get(kodeDb);
  if (tersimpan && Date.now() - tersimpan.waktu < 5000) return tersimpan.data;
  try {
    const data = {
      tagihan: Number(db.prepare("SELECT COUNT(*) AS n FROM tagihan WHERE status NOT IN ('lunas','batal')").get().n || 0),
      sesi: S.jumlahSesiAktif(),
      voucher: Number(db.prepare("SELECT COUNT(*) AS n FROM voucher WHERE status = 'tersedia'").get().n || 0),
      pppoe: S.ringkasPppoe().online,
      pembayaran_tagihan: S.billingHariIni().jumlah,
      bayarOnline: (() => {
        try { return Number(db.prepare("SELECT COUNT(*) AS n FROM bayar_online WHERE status = 'menunggu'").get().n || 0) || undefined; } catch (e) { return undefined; }
      })(),
      lisensiHampirHabis: (() => {
        try {
          const n = db.prepare(`SELECT COUNT(*) AS n FROM lisensi_terbit
              WHERE status = 'aktif' AND sampai IS NOT NULL
                AND sampai <= date('now','localtime','+30 days')`).get().n;
          return Number(n || 0) || undefined;
        } catch (e) { return undefined; }
      })(),
    };
    cacheBadge.set(kodeDb, { waktu: Date.now(), data });
    return data;
  } catch (e) {
    return (tersimpan && tersimpan.data) || {};
  }
}

function globals(req, res, next) {
  // Awalan subpath platform + awalan pembeli (/t/<kode>) bila permintaan datang dari jalur pembeli.
  const base = require('../lib/tampilan').hitungBase(req);
  req.BASE = base;

  const s = set.semua();
  res.locals.base = base;
  res.locals.user = req.user || null;
  res.locals.set = s;
  res.locals.h = h;
  res.locals.versi = cfg.VERSI;
  res.locals.flash = flash.ambil(req.token);
  res.locals.judul = '';
  res.locals.auth = { login: Boolean(req.user), demo: false };
  res.locals.ikon = {
    bawaan: `${base}/ikon/ikon-192.png`,
    besar: s.logo_url ? (String(s.logo_url).startsWith('http') ? s.logo_url : `${base}${s.logo_url}`) : `${base}/ikon/ikon-192.png`,
  };
  res.locals.badge = req.user ? badge() : {};
  res.locals.menu = req.user ? menu.menuUntuk(req, badge()) : [];
  // Tab bilah bawah HP: satu sumber dengan menu yang boleh dibuka peran ini
  // (dipakai views/partials/nav-bawah-hp.ejs & beranda HP supaya tidak dobel).
  res.locals.tabHp = (grup) => menu.tabHp(grup || res.locals.menu, req.user ? req.user.role : '');
  // Tampilan HP gaya aplikasi: hp.css HANYA di HP. Beranda, daftar Member, dan daftar
  // Tagihan memakai view khusus HP (lihat route masing-masing). `hpApp` juga menuntut
  // ada pengguna (halaman login/setup tidak memakai gaya aplikasi).
  res.locals.perangkatHp = require('../lib/tampilan').perangkatHp(req);
  res.locals.hpApp = res.locals.perangkatHp && Boolean(req.user);
  res.locals.jalur = req.path;
  res.locals.warna = s.warna_utama || '#22354c';
  // Lonceng notifikasi (jumlah belum dibaca). Aman bila tabel belum ada.
  try {
    res.locals.notifJumlah = req.user ? require('../lib/notifikasi').jumlahBelumDibaca(req.user.id) : 0;
  } catch (e) { res.locals.notifJumlah = 0; }
  next();
}

// Menyediakan req.flashSimpan(jenis, pesan) untuk semua route.
function pasangFlash(req, res, next) {
  req.flashSimpan = (jenis, pesan) => flash.taruh(req.token, jenis, pesan);
  next();
}

function requireLogin(req, res, next) {  if (!req.user) return res.redirect(`${req.BASE}/login?lanjut=${encodeURIComponent(req.originalUrl)}`);
  if (req.user.status !== 'aktif') {
    hapusSesi(res, req.token);
    return res.redirect(`${req.BASE}/login?pesan=nonaktif`);
  }
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.redirect(`${req.BASE}/login`);
    // Peran `pemilik` sudah TIDAK ADA (17 Des 2026 — penjualan lisensi pindah ke aplikasi
    // `lisensi-7x4q`). Pemeriksaan peran sekarang sederhana: harus salah satu dari `roles`.
    if (!roles.includes(req.user.role)) {
      audit.catat(req, 'AKSES_DITOLAK', `Mencoba membuka ${req.originalUrl}`);
      return res.status(403).render('403', { judul: 'Akses ditolak' });
    }
    next();
  };
}

// Token untuk pelaporan sesi dari router (POST /api/sesi/lapor)
function cekTokenApi(req, res, next) {
  const token = req.headers['x-api-token'] || req.query.token || (req.body && req.body.token) || '';
  const asli = set.ambil('api_token', '');
  if (!asli) return res.status(503).json({ ok: false, error: 'Token API belum diisi di Pengaturan' });
  if (String(token) !== String(asli)) return res.status(401).json({ ok: false, error: 'Token tidak sah' });
  next();
}

module.exports = {
  NAMA_COOKIE, cookieParser, sesi, buatSesi, hapusSesi, globals, pasangFlash,
  requireLogin, requireRole, cekTokenApi, badge,
};
