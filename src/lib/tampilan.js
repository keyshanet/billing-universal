'use strict';
// Tampilan bersama: manifest PWA, versi aset, dan locals untuk halaman publik (login/setup).
const fs = require('fs');
const path = require('path');
const cfg = require('../config');
const set = require('./settings');

let cacheVersi = null;

function versiAset() {
  if (cacheVersi) return cacheVersi;
  try {
    // hp.css ikut dihitung: berkas gaya HP dipisah (lihat `perangkatHp`), jadi setelah
    // hp.css diubah browser HP WAJIB mengambil versi barunya (bukan dari cache).
    const berkas = ['css/style.css', 'css/hp.css', 'js/app.js'];
    let terbaru = 0;
    for (const b of berkas) {
      try { terbaru = Math.max(terbaru, fs.statSync(path.join(cfg.AKAR, 'public', b)).mtimeMs); } catch (e) { /* berkas opsional */ }
    }
    cacheVersi = String(Math.round(terbaru || Date.now()));
  } catch (e) {
    cacheVersi = String(Date.now());
  }
  return cacheVersi;
}

/**
 * Apakah permintaan datang dari HANDPHONE (bukan komputer/tablet)?
 *
 * Tampilan HP dipisah dari tampilan web: `public/css/hp.css` HANYA dimuat bila ini HP,
 * sehingga mengubah tampilan HP tidak bisa merusak tampilan web (dan sebaliknya).
 * Tablet (iPad / Android tanpa "Mobile") sengaja dianggap WEB — layarnya lebar.
 * Server tidak tahu lebar layar, jadi jangan memakai lebar di sini.
 * @param {import('express').Request} req
 */
const POLA_HP = /Mobi|iPhone|iPod|Android.+Mobile|Windows Phone|IEMobile|Opera Mini|BlackBerry|webOS|Fennec/i;
function perangkatHp(req) {
  const ua = String((req && req.headers && req.headers['user-agent']) || '');
  if (!ua) return false;
  return POLA_HP.test(ua);
}

function versiAsetCacheReset() { cacheVersi = null; }

/**
 * Apakah aplikasi ini dibuka lewat ALAMAT AMAN sehingga bisa DIPASANG di HP (PWA)?
 *
 * Browser hanya mengizinkan pemasangan (dan service worker) dari HTTPS atau localhost.
 * Lewat `http://192.168.10.10:3005` (IP lokal) pemasangan TIDAK BISA — jadi tombolnya
 * tidak perlu ditawarkan (permintaan user 16 Des 2026: "saat diinstal pakai IP lokal
 * tidak bisa diinstal di HP"). Dipakai di route Profil Saya.
 * @param {import('express').Request} req
 */
function bisaPasang(req) {
  const proto = String((req && req.headers && req.headers['x-forwarded-proto']) || (req && req.protocol) || '').toLowerCase();
  const host = String((req && req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '');
  if (proto.split(',')[0].trim() === 'https') return true;
  return /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host);
}

function ikonUntuk(base) {
  const s = set.semua();
  const logo = s.logo_url
    ? (String(s.logo_url).startsWith('http') ? s.logo_url : `${base}${s.logo_url}`)
    : `${base}/ikon/ikon-192.png`;
  return { kecil: `${base}/ikon/ikon-192.png`, besar: logo };
}

/**
 * Alamat dasar aplikasi untuk permintaan ini: awalan subpath dari platform
 * (`X-Public-Base-Path`) + awalan pembeli (`/t/<kode>`) bila ada.
 * SEMUA link/redirect/aset memakai nilai ini, jadi tidak ada view yang perlu tahu
 * soal multi-pembeli.
 */
function hitungBase(req) {
  let base = req.headers['x-public-base-path'] || '';
  if (Array.isArray(base)) base = base[0] || '';
  base = String(base).replace(/\/+$/, '');
  // Catatan: awalan pembeli terpusat (/t/<kode>) sudah dihapus 17 Des 2026 (model terpusat
  // diganti: setiap pembeli memasang aplikasinya sendiri). Tidak ada tambahan awalan apa pun.
  return base;
}

// Locals minimum untuk halaman yang bisa dibuka tanpa login.
function globalsPublik(req, res, next) {
  const base = hitungBase(req);
  req.BASE = base;
  res.locals.base = base;
  res.locals.set = set.semua();
  res.locals.h = require('./helpers');
  res.locals.versi = cfg.VERSI;
  res.locals.aset = versiAset();
  res.locals.flash = [];
  res.locals.user = req.user || null;
  res.locals.ikon = ikonUntuk(base);
  res.locals.warna = res.locals.set.warna_utama || '#22354c';
  // hp.css hanya dimuat di HP (lihat views/partials/kepala.ejs).
  res.locals.perangkatHp = perangkatHp(req);
  next();
}

/**
 * Locals minimum untuk halaman galat terkunci yang mungkin dirender SEBELUM middleware globals
 * (mis. "pembeli tidak ditemukan" di jalur /t/<kode>). Tanpa ini, view 404/500/403 gagal karena
 * `set`, `ikon`, `base`, `aset` belum ada — dan kegagalan itu menutupi galat aslinya.
 */
function lokalCadangan(req, judul = '') {
  const set = require('./settings');
  const h = require('./helpers');
  const base = hitungBase(req);
  return {
    judul,
    set: set.semua(),
    h,
    base,
    aset: versiAset(),
    versi: cfg.VERSI,
    ikon: ikonUntuk(base),
    warna: set.semua().warna_utama || '#22354c',
    user: (req && req.user) || null,
    flash: [],
    menu: [],
    badge: {},
    jalur: (req && req.path) || '/',
    lisensi: { mode: 'mati', keadaan: 'mati', belumAda: true },
  };
}

function manifestHandler(req, res) {
  const base = req.BASE || '';
  const s = set.semua();
  res.type('application/manifest+json');
  res.setHeader('Cache-Control', 'no-cache');
  /* PWA (permintaan user 15 Des 2026: "aplikasi bisa di instal di hp").
     Ikon WAJIB memakai berkas aplikasi sendiri (192 & 512 px yang ukurannya BENAR) —
     dulu ikon 512 memakai `logo_url` pembeli yang ukurannya sembarang, sehingga browser
     menolak memasang aplikasi ("tidak ada ikon 512x512"). Logo pembeli tetap dipakai
     sebagai apple-touch-icon di <head>. `id` + `start_url` 'dashboard' supaya aplikasi
     yang dipasang langsung membuka beranda (dan bukan halaman kosong). */
  res.send(JSON.stringify({
    name: s.nama_app || 'Billing Universal',
    short_name: s.nama_app || 'Billing',
    description: s.slogan_app || 'Aplikasi billing internet',
    lang: 'id',
    dir: 'ltr',
    start_url: `${base}/dashboard?dari=aplikasi`,
    scope: `${base}/`,
    display: 'standalone',
    display_override: ['standalone', 'minimal-ui'],
    background_color: '#eef1f6',
    theme_color: s.warna_utama || '#22354c',
    categories: ['business', 'productivity'],
    icons: [
      { src: `${base}/ikon/ikon-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `${base}/ikon/ikon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `${base}/ikon/ikon-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }));
}

module.exports = {
  versiAset, versiAsetCacheReset, ikonUntuk, globalsPublik, manifestHandler, hitungBase, lokalCadangan,
  perangkatHp, POLA_HP, bisaPasang,
};
