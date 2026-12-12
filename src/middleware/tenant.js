'use strict';
/**
 * Dukungan BANYAK PEMBELI (model terpusat) di sisi permintaan HTTP.
 *
 * Cara kerja: pembeli mengakses aplikasi lewat jalur /t/(kode pembeli) — misalnya
 * `/billing-universal/t/sumberjaya/login`. Middleware ini:
 *  1. membaca kode pembeli dari URL & memastikan terdaftar di tabel master `pembeli`;
 *  2. membuang awalan `/t/<kode>` dari URL supaya seluruh router yang sudah ada tetap cocok;
 *  3. menambah awalan itu ke `req.BASE` → SEMUA link/redirect/aset di view otomatis ikut
 *     berawalan pembeli (tidak ada view yang perlu diubah);
 *  4. menjalankan seluruh permintaan di dalam konteks database pembeli (AsyncLocalStorage),
 *     sehingga data pembeli tidak pernah tercampur dengan pembeli lain atau dengan penyedia.
 *
 * Pemakaian aplikasi versi lama (jalur tanpa `/t/...`) TIDAK berubah: database utama,
 * seperti sebelum fitur ini ada.
 */
const db = require('../db');
const set = require('../lib/settings');
const h = require('../lib/helpers');
const tampilan = require('../lib/tampilan');

const POLA = /^\/t\/([A-Za-z0-9-]{2,40})(?=\/|$)/;

// Jalur yang tetap boleh dibuka walau masa berlaku pembeli berakhir (untuk memperpanjang).
const BEBAS = ['/css', '/js', '/ikon', '/unggahan', '/sw.js', '/offline.html', '/manifest.webmanifest',
  '/lisensi-berakhir', '/lisensi-bayar', '/logout',
  // Router pelanggan pembeli tidak boleh terputus hanya karena masa berlaku habis:
  // laporan sesi tetap diterima supaya daftar online/offline tetap jujur saat perpanjangan berlangsung.
  '/api/sesi', '/callback'];

function ambilPembeli(kode) {
  try {
    return db.utama.prepare('SELECT * FROM pembeli WHERE kode = ?').get(String(kode).toLowerCase()) || null;
  } catch (e) {
    return null;
  }
}

/** Langkah 1-4: kenali pembeli, rapikan URL, jalankan di konteks database pembeli. */
function deteksi(req, res, next) {
  const cocok = String(req.url || '').match(POLA);
  if (!cocok) return next();
  const kode = cocok[1].toLowerCase();
  const pembeli = ambilPembeli(kode);
  if (!pembeli) {
    // Render dengan locals cadangan: middleware globals belum jalan di titik ini.
    return res.status(404).render('404', {
      ...tampilan.lokalCadangan(req, 'Pembeli tidak ditemukan'),
      pesan: `Alamat /t/${kode} tidak terdaftar di aplikasi ini.`,
    });
  }
  req.url = req.url.slice(cocok[0].length) || '/';
  if (!req.url.startsWith('/')) req.url = `/${req.url}`;
  req.tenant = { kode, pembeli };
  req.baseTambahan = `/t/${kode}`;
  res.locals.tenant = { kode, nama: pembeli.nama };
  db.jalankanDalam(kode, () => next());
}

/** Status masa berlaku pembeli (dipakai penjaga & tampilan). */
function statusPembeli(pembeli) {
  const sampai = String(pembeli.sampai || '').slice(0, 10);
  const sisa = sampai ? (() => {
    const a = new Date(`${sampai}T00:00:00`);
    const b = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00`);
    return Math.round((a - b) / 86400000);
  })() : null;
  const nonaktif = String(pembeli.status) !== 'aktif';
  const berakhir = sisa === null || sisa < 0;
  return {
    kode: pembeli.kode, nama: pembeli.nama, sampai, sisa,
    aktif: !nonaktif && !berakhir,
    perluKunci: nonaktif || berakhir,
    sebab: nonaktif ? 'Akun pembeli ini sedang dinonaktifkan oleh penyedia.'
      : (sisa === null ? 'Masa berlaku belum diatur.' : `Masa berlaku berakhir pada ${sampai}.`),
    kontak: pembeli.kontak, email: pembeli.email,
  };
}

/**
 * Penetralan di jalur pembeli — dipasang SEGERA setelah `auth.sesi` (sebelum menu/locals dibangun),
 * supaya:
 *  1. peran `pemilik` (penyedia) tidak berlaku di database pembeli → menu Panel Pemilik tidak
 *     pernah muncul di akun pembeli (permintaan pemilik aplikasi);
 *  2. halaman master penyedia (`/pemilik`) tidak bisa dibuka dari jalur pembeli.
 * Hanya bergantung pada req.tenant + req.user, jadi aman dijalankan lebih awal.
 */
function netralkan(req, res, next) {
  if (!req.tenant) return next();
  const asli = req.user && req.user.role;
  if (req.user && req.user.role === 'pemilik') {
    req.user.role = 'admin';
    req.peranDiturunkan = asli;
  }
  if (/^\/pemilik(\/|$)/.test(req.path || '')) {
    return res.status(403).render('403', { ...tampilan.lokalCadangan(req, 'Akses ditolak') });
  }
  return next();
}

/**
 * Penjaga per pembeli: masa berlaku habis/nonaktif → semua halaman (termasuk login) diganti
 * halaman "berakhir" + tombol perpanjang. Data pembeli tidak pernah disentuh.
 * Dipasang SETELAH middleware globals karena halaman terkunci memakai locals (ikon/aset/warna).
 */
function penjaga(req, res, next) {
  if (!req.tenant) return next();
  const st = statusPembeli(req.tenant.pembeli);
  res.locals.tenantStatus = st;
  if (!st.perluKunci) return next();
  const jalur = req.path || '/';
  if (BEBAS.some((p) => jalur === p || jalur.startsWith(`${p}/`))) return next();
  if (req.xhr || String(req.headers.accept || '').includes('application/json')) {
    return res.status(402).json({ ok: false, error: 'Masa berlaku akun berakhir', pembeli: st });
  }
  return res.status(402).render('lisensi/berakhir', {
    judul: 'Akun berakhir',
    lisensi: {
      mode: 'terpusat', keadaan: st.aktif ? 'aktif' : 'berakhir', kode: st.kode, sampai: st.sampai,
      sisaHari: st.sisa, pesan: st.sebab, namaPembeli: st.nama,
    },
    terpusat: true,
    set: set.semua(),
    h,
  });
}

module.exports = { deteksi, netralkan, penjaga, statusPembeli, ambilPembeli, BEBAS, POLA };
