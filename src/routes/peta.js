'use strict';
/**
 * PETA PELANGGAN — titik pelanggan di peta (Leaflet + OpenStreetMap, tanpa kunci API).
 *
 *  - Menampilkan semua pelanggan yang punya koordinat, warna sesuai status
 *    (aktif / isolir / nonaktif), dengan pencarian & saringan.
 *  - Operator dapat memindahkan titik: pilih pelanggan → klik peta → simpan
 *    (`POST /peta/titik`). Titik juga bisa diisi dari form Member.
 *  - Pelanggan tanpa koordinat tetap terdaftar di panel samping supaya bisa dititikkan.
 */
const express = require('express');
const db = require('../db');
const h = require('../lib/helpers');
const audit = require('../lib/audit');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();

function daftarTitik(q = '', status = 'semua') {
  const where = ['1=1'];
  const param = [];
  if (q) {
    where.push('(p.nama LIKE ? OR p.kode LIKE ? OR p.alamat LIKE ?)');
    param.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (['aktif', 'isolir', 'nonaktif'].includes(status)) { where.push('p.status = ?'); param.push(status); }
  return db.prepare(`SELECT p.id, p.kode, p.nama, p.alamat, p.area, p.status, p.lat, p.lng,
        p.no_wa, pk.nama AS paket
      FROM pelanggan p LEFT JOIN paket pk ON pk.id = p.paket_id
      WHERE ${where.join(' AND ')} ORDER BY p.nama LIMIT 2000`).all(...param);
}

router.get('/peta', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = ['aktif', 'isolir', 'nonaktif'].includes(req.query.status) ? req.query.status : 'semua';
  const semua = daftarTitik(q, status);
  res.render('peta/index', {
    judul: 'Peta Pelanggan',
    q, status,
    bertitik: semua.filter((p) => p.lat !== null && p.lng !== null),
    tanpatitik: semua.filter((p) => p.lat === null || p.lng === null),
    total: semua.length,
  });
});

/** Simpan/perbarui koordinat satu pelanggan (dipakai peta & form member). */
router.post('/peta/titik', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const id = Number(req.body.id || req.body.pelanggan_id);
  const lat = req.body.lat === '' || req.body.lat === undefined ? null : Number(req.body.lat);
  const lng = req.body.lng === '' || req.body.lng === undefined ? null : Number(req.body.lng);
  if (!id) {
    req.flashSimpan('galat', 'Pelanggan tidak dikenali.');
    return res.redirect(`${req.BASE}/peta`);
  }
  if (lat !== null && (Number.isNaN(lat) || lat < -90 || lat > 90)) {
    req.flashSimpan('galat', 'Lintang (lat) harus antara -90 dan 90.');
    return res.redirect(`${req.BASE}/peta`);
  }
  if (lng !== null && (Number.isNaN(lng) || lng < -180 || lng > 180)) {
    req.flashSimpan('galat', 'Bujur (lng) harus antara -180 dan 180.');
    return res.redirect(`${req.BASE}/peta`);
  }
  const pel = db.prepare('SELECT id, nama FROM pelanggan WHERE id = ?').get(id);
  if (!pel) {
    req.flashSimpan('galat', 'Pelanggan tidak ditemukan.');
    return res.redirect(`${req.BASE}/peta`);
  }
  db.prepare("UPDATE pelanggan SET lat = ?, lng = ?, updated_at = datetime('now','localtime') WHERE id = ?")
    .run(lat, lng, id);
  audit.catat(req, 'PETA_TITIK', `${pel.nama}: ${lat === null ? '(dihapus)' : `${lat}, ${lng}`}`);
  req.flashSimpan('sukses', `Titik ${pel.nama} ${lat === null ? 'dihapus' : 'disimpan'}.`);
  res.redirect(`${req.BASE}/peta${req.body.kembali ? '' : ''}`);
});

/** Data titik untuk peta (JSON, dipakai penyegaran tanpa memuat ulang halaman). */
router.get('/peta/data.json', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  res.json({ ok: true, titik: daftarTitik(String(req.query.q || ''), req.query.status || 'semua') });
});

module.exports = router;
