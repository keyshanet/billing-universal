'use strict';
/**
 * MIDDLEWARE PENYEWA (model terpusat) — 18 Des 2026.
 *
 * Alurnya:
 *  1. `auth.sesi` membaca sesi dari database utama dan (bila sesi itu milik penyewa) menjalankan
 *     seluruh permintaan di dalam konteks database penyewa. Jadi di sini `req.tenant` sudah ada
 *     dan `db.prepare(...)` mana pun otomatis menuju data penyewa.
 *  2. `penjaga` memeriksa LISENSI penyewa ke server lisensi (server-ke-server, ber-cache) dan
 *     mengunci hanya akun penyewa yang bermasalah — bukan seluruh aplikasi. Penyewa lain dan
 *     instalasi utama tidak terpengaruh.
 *
 * JANGAN mengunci berdasarkan instalasi (penjaga lisensi instalasi dilewati untuk penyewa),
 * karena satu instalasi yang lisensinya habis tidak boleh memutus semua penyewa.
 */
const db = require('../db');
const LisTenant = require('../lib/lisensi-tenant');

// Jalur yang tetap boleh dibuka walau lisensi penyewa berakhir (supaya bisa keluar/masuk).
const BEBAS = ['/logout', '/login', '/api/sesi', '/callback', '/manifest.webmanifest', '/lisensi-berakhir'];

// Cache singkat per proses: satu request biasanya hanya butuh satu kali evaluasi.
// Kunci cache menyertakan "sidik baris" (masa berlaku, waktu cek, status, kode) supaya
// perubahan dari panel pemilik / database langsung terasa, tidak menunggu 30 detik.
const cache = new Map();     // kode -> {waktu, sidik, status}

function sidikBaris(p) {
  if (!p) return '';
  return [p.lisensi_sampai, p.lisensi_dicek_pada, p.lisensi_jaringan, p.status, p.lisensi_kode].join('|');
}

/** Status lisensi penyewa (memakai cache 30 detik supaya tidak query berulang). */
async function statusTenant(kode, { paksa = false } = {}) {
  const k = String(kode || '').toLowerCase();
  const baris = require('../db').ambilPembeli(k);
  const pintu = cache.get(k);
  if (!paksa && pintu && Date.now() - pintu.waktu < 30000 && pintu.sidik === sidikBaris(baris)) {
    return pintu.status;
  }
  const status = await LisTenant.cek(k, { paksa });
  cache.set(k, { waktu: Date.now(), sidik: sidikBaris(require('../db').ambilPembeli(k)), status });
  return status;
}

function lupakanCache(kode = null) {
  if (kode === null) cache.clear();
  else cache.delete(String(kode).toLowerCase());
}

/** Bentuk status penyewa agar bisa dipakai bilah lisensi di layout (`res.locals.lisensi`). */
function sebagaiLisensi(status) {
  return {
    mode: 'penyewa', keadaan: status.keadaan, perluKunci: status.perluKunci,
    kode: status.kodeLisensi || status.kode, sampai: status.sampai,
    sisaHari: status.sisaHari, pesan: status.pesan, namaPembeli: status.nama,
    penyewa: status.nama,
  };
}

/** Penjaga lisensi per penyewa. Dipasang SETELAH middleware globals. */
async function penjaga(req, res, next) {
  if (!req.tenant) return next();
  let status;
  try {
    status = await statusTenant(req.tenant.kode);
  } catch (e) {
    // Kegagalan tak terduga pada pemeriksaan TIDAK boleh mengunci penyewa (data pelanggan ISP
    // tetap harus bisa dibuka). Dicatat ke log, lalu dilewatkan.
    try { require('../lib/audit').sistem('LISENSI_PENYEWA_GALAT', `${req.tenant.kode}: ${e.message}`); } catch (e2) { /* diabaikan */ }
    return next();
  }
  req.lisensiTenant = status;
  res.locals.lisensiTenant = status;
  res.locals.lisensi = sebagaiLisensi(status);
  if (!status.perluKunci) return next();
  const jalur = req.path || '/';
  if (BEBAS.some((p) => jalur === p || jalur.startsWith(`${p}/`))) return next();
  if (req.xhr || String(req.headers.accept || '').includes('application/json')) {
    return res.status(402).json({ ok: false, error: 'Masa berlaku akun berakhir', lisensi: status });
  }
  return res.status(402).render('lisensi/tenant-berakhir', {
    judul: 'Akun berakhir',
    status,
    set: res.locals.set,
    h: res.locals.h,
  });
}

module.exports = { penjaga, statusTenant, lupakanCache, sebagaiLisensi, BEBAS };
