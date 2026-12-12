'use strict';
/**
 * Menu ACS (GenieACS): daftar perangkat pelanggan, sinkron, ubah WiFi, refresh, reboot.
 *
 * Semua tindakan memakai `src/lib/acs.js`. Bila ACS belum diatur, halaman tetap terbuka
 * dan menjelaskan apa yang harus diisi (tidak melempar galat 500).
 */
const express = require('express');
const db = require('../db');
const set = require('../lib/settings');
const audit = require('../lib/audit');
const Acs = require('../lib/acs');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();

function pelangganAktif() {
  return db.prepare('SELECT id, kode, nama, acs_serial FROM pelanggan ORDER BY nama LIMIT 2000').all();
}

router.get('/acs', requireLogin, requireRole('admin'), async (req, res) => {
  const cari = String(req.query.q || '').trim();
  const k = Acs.konfig();
  let perangkat = [];
  let galat = '';
  if (Acs.siap() && String(req.query.live || '') === '1') {
    try {
      perangkat = await Acs.daftarPerangkat({ cari, batas: 200 });
    } catch (e) {
      galat = e.message;
    }
  }
  const tersimpan = db.prepare(`SELECT o.*, p.nama AS nama_pelanggan, p.kode AS kode_pelanggan
      FROM ont o LEFT JOIN pelanggan p ON p.id = o.pelanggan_id
      ORDER BY o.last_inform DESC LIMIT 500`).all();
  res.render('acs/index', {
    judul: 'Perangkat ACS',
    k, siap: Acs.siap(), alasan: Acs.alasanBelumSiap(),
    perangkat, galat, tersimpan, cari,
    otomatis: Acs.siap() && !galat && perangkat.length > 0,
    terakhir: String(set.ambil('acs_terakhir', '') || ''),
    pelanggan: pelangganAktif(),
  });
});

router.post('/acs/uji', requireLogin, requireRole('admin'), async (req, res) => {
  try {
    const daftar = await Acs.daftarPerangkat({ batas: 5 });
    req.flashSimpan('sukses', `ACS terhubung. ${daftar.length} perangkat terbaca (uji ambil 5).`);
  } catch (e) {
    req.flashSimpan('galat', `ACS gagal: ${e.message}`);
  }
  res.redirect(`${req.BASE}/acs`);
});

router.post('/acs/sinkron', requireLogin, requireRole('admin'), async (req, res) => {
  const hasil = await Acs.sinkron();
  audit.catat(req, 'ACS_SINKRON', hasil.pesan);
  req.flashSimpan(hasil.ok ? 'sukses' : 'galat', hasil.pesan);
  res.redirect(`${req.BASE}/acs`);
});

/** Tugas ke satu perangkat (refresh / reboot). */
router.post('/acs/:id/tugas', requireLogin, requireRole('admin'), async (req, res) => {
  const id = String(req.params.id || '');
  const jenis = String(req.body.jenis || 'refresh');
  try {
    const hasil = jenis === 'reboot' ? await Acs.reboot(id) : await Acs.refresh(id);
    audit.catat(req, `ACS_${jenis.toUpperCase()}`, `${id}: ${hasil.pesan}`);
    req.flashSimpan('sukses', hasil.pesan);
  } catch (e) {
    req.flashSimpan('galat', `Gagal mengirim tugas ${jenis}: ${e.message}`);
  }
  res.redirect(`${req.BASE}/acs`);
});

/** Ubah SSID/password WiFi (index 1 = 2,4G, index 5 = 5G). */
router.post('/acs/:id/wifi', requireLogin, requireRole('admin'), async (req, res) => {
  const id = String(req.params.id || '');
  const band = ['dua', 'lima', 'semua'].includes(req.body.band) ? req.body.band : 'semua';
  try {
    const hasil = await Acs.setWifi(id, {
      ssid: String(req.body.ssid || '').trim(),
      sandi: String(req.body.sandi || ''),
      band,
    });
    audit.catat(req, 'ACS_WIFI', `${id} (${band}): ${hasil.pesan}`);
    req.flashSimpan(hasil.ok ? 'sukses' : 'galat', hasil.pesan);
  } catch (e) {
    req.flashSimpan('galat', `Gagal mengubah WiFi: ${e.message}`);
  }
  res.redirect(`${req.BASE}/acs`);
});

/** Tautkan/lepas perangkat ke pelanggan (manual, bila serial tidak diisi di data member). */
router.post('/acs/tautkan', requireLogin, requireRole('admin'), (req, res) => {
  const ontId = Number(req.body.ont_id);
  const pelangganId = Number(req.body.pelanggan_id) || null;
  const o = db.prepare('SELECT * FROM ont WHERE id = ?').get(ontId);
  if (!o) {
    req.flashSimpan('galat', 'Perangkat tidak ditemukan.');
    return res.redirect(`${req.BASE}/acs`);
  }
  if (pelangganId) {
    const p = db.prepare('SELECT id, nama FROM pelanggan WHERE id = ?').get(pelangganId);
    if (!p) {
      req.flashSimpan('galat', 'Pelanggan tidak ditemukan.');
      return res.redirect(`${req.BASE}/acs`);
    }
    db.prepare('UPDATE ont SET pelanggan_id = ? WHERE id = ?').run(p.id, o.id);
    db.prepare('UPDATE pelanggan SET acs_serial = ? WHERE id = ?').run(o.serial, p.id);
    audit.catat(req, 'ACS_TAUTKAN', `${o.serial} → ${p.nama}`);
    req.flashSimpan('sukses', `Perangkat ${o.serial} ditautkan ke ${p.nama}.`);
  } else {
    db.prepare('UPDATE ont SET pelanggan_id = NULL WHERE id = ?').run(o.id);
    audit.catat(req, 'ACS_LEPAS', o.serial);
    req.flashSimpan('sukses', `Tautan perangkat ${o.serial} dilepas.`);
  }
  res.redirect(`${req.BASE}/acs`);
});

module.exports = router;
