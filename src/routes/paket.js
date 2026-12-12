'use strict';
// Paket internet (nama, harga, kecepatan) — bisa diubah bebas oleh pemilik aplikasi.
const express = require('express');
const db = require('../db');
const h = require('../lib/helpers');
const audit = require('../lib/audit');
const RouterSync = require('../lib/router-sync');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();

function daftar() {
  return db.prepare(`SELECT p.*,
      (SELECT COUNT(*) FROM pelanggan c WHERE c.paket_id = p.id) AS jumlah_pelanggan
    FROM paket p ORDER BY p.harga, p.nama`).all();
}

router.get('/paket', requireLogin, requireRole('admin', 'operator', 'reseller'), (req, res) => {
  const edit = req.query.edit ? db.prepare('SELECT * FROM paket WHERE id = ?').get(Number(req.query.edit)) : null;
  res.render('paket/index', {
    judul: 'Paket Internet',
    rows: daftar(),
    edit,
    bolehUbah: req.user.role === 'admin',
    router: req.user.role === 'admin' ? RouterSync.status() : null,
  });
});

router.post('/paket/simpan', requireLogin, requireRole('admin'), async (req, res) => {
  const id = Number(req.body.id) || 0;
  const data = {
    nama: String(req.body.nama || '').trim(),
    kode: String(req.body.kode || '').trim() || null,
    harga: h.angka(req.body.harga),
    kecepatan: String(req.body.kecepatan || '').trim() || null,
    masa_aktif_hari: Math.max(1, Number(req.body.masa_aktif_hari) || 30),
    keterangan: String(req.body.keterangan || '').trim() || null,
    aktif: req.body.aktif ? 1 : 0,
  };
  if (!data.nama) {
    req.flashSimpan('galat', 'Nama paket wajib diisi.');
    return res.redirect(`${req.BASE}/paket`);
  }
  if (id) {
    db.prepare(`UPDATE paket SET nama=@nama, kode=@kode, harga=@harga, kecepatan=@kecepatan,
        masa_aktif_hari=@masa_aktif_hari, keterangan=@keterangan, aktif=@aktif WHERE id=@id`)
      .run({ ...data, id });
    audit.catat(req, 'PAKET_UBAH', data.nama);
    req.flashSimpan('sukses', `Paket ${data.nama} diperbarui.`);
  } else {
    db.prepare(`INSERT INTO paket (nama, kode, harga, kecepatan, masa_aktif_hari, keterangan, aktif)
        VALUES (@nama, @kode, @harga, @kecepatan, @masa_aktif_hari, @keterangan, @aktif)`).run(data);
    audit.catat(req, 'PAKET_BARU', `${data.nama} (${h.rupiah(data.harga)})`);
    req.flashSimpan('sukses', `Paket ${data.nama} ditambahkan.`);
  }

  // Samakan profil PPP + rate limit di router (kalau sinkron ke router dinyalakan).
  // Kegagalan router TIDAK boleh membatalkan penyimpanan paket.
  const baris = db.prepare('SELECT * FROM paket WHERE nama = ?').get(data.nama);
  if (baris) {
    const hasil = await RouterSync.setelahSimpan('paket', baris);
    audit.catat(req, hasil.ok ? 'ROUTER_PROFIL' : 'ROUTER_PROFIL_GAGAL', hasil.pesan);
    if (hasil.ok) req.flashSimpan('sukses', `Router: ${hasil.pesan}`);
    else req.flashSimpan('galat', `Paket tersimpan, tetapi router belum tersinkron: ${hasil.pesan}`);
  }
  res.redirect(`${req.BASE}/paket`);
});

// Sinkronkan semua paket jadi profil PPP di router
router.post('/paket/sinkron-router', requireLogin, requireRole('admin'), async (req, res) => {
  const hasil = await RouterSync.sinkronSemua({ user: req.user, paket: true, secret: false });
  req.flashSimpan(hasil.ok ? 'sukses' : 'galat', hasil.ok ? `Profil PPP: ${hasil.pesan}` : `Gagal sinkron profil: ${hasil.pesan}`);
  res.redirect(`${req.BASE}/paket`);
});

router.post('/paket/:id/hapus', requireLogin, requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const paket = db.prepare('SELECT * FROM paket WHERE id = ?').get(id);
  if (!paket) {
    req.flashSimpan('galat', 'Paket tidak ditemukan.');
    return res.redirect(`${req.BASE}/paket`);
  }
  const dipakai = Number(db.prepare('SELECT COUNT(*) AS n FROM pelanggan WHERE paket_id = ?').get(id).n || 0);
  if (dipakai) {
    req.flashSimpan('galat', `Paket ${paket.nama} masih dipakai ${dipakai} pelanggan — tidak bisa dihapus.`);
    return res.redirect(`${req.BASE}/paket`);
  }
  db.prepare('DELETE FROM paket WHERE id = ?').run(id);
  audit.catat(req, 'PAKET_HAPUS', paket.nama);
  req.flashSimpan('sukses', `Paket ${paket.nama} dihapus.`);
  res.redirect(`${req.BASE}/paket`);
});

module.exports = router;
module.exports.daftar = daftar;
