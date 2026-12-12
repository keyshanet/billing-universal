'use strict';
// Hotspot: profil & voucher (generate, cetak, ubah, export).
const express = require('express');
const db = require('../db');
const h = require('../lib/helpers');
const set = require('../lib/settings');
const audit = require('../lib/audit');
const S = require('../lib/statistik');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();

function profil(id) {
  return db.prepare('SELECT * FROM hotspot_profil WHERE id = ?').get(Number(id));
}

function kodeDipakai(kode, kecualiId = 0) {
  const v = db.prepare('SELECT id FROM voucher WHERE upper(kode) = upper(?) AND id <> ?').get(kode, kecualiId);
  if (v) return true;
  const a = db.prepare('SELECT id FROM pppoe_akun WHERE upper(username) = upper(?)').get(kode);
  return Boolean(a);
}

function buatKode(panjang, jenis) {
  for (let i = 0; i < 50; i++) {
    const kode = jenis === 'angka' ? h.kodeAngka(panjang) : h.kodeAcak(panjang);
    if (!kodeDipakai(kode)) return kode;
  }
  throw new Error('Gagal membuat kode unik, coba lagi');
}

// =========================== VOUCHER ===========================
router.get('/voucher', requireLogin, requireRole('admin', 'operator', 'reseller'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = req.query.status || 'semua';
  const profilId = req.query.profil || '';
  const batch = String(req.query.batch || '').trim();
  const where = ['1=1']; const param = [];
  if (q) { where.push('v.kode LIKE ?'); param.push(`%${q}%`); }
  if (status !== 'semua') { where.push('v.status = ?'); param.push(status); }
  if (profilId) { where.push('v.profil_id = ?'); param.push(Number(profilId)); }
  if (batch) { where.push('v.batch = ?'); param.push(batch); }
  if (req.user.role === 'reseller') { where.push('v.reseller_id = ?'); param.push(req.user.id); }
  const rows = db.prepare(`SELECT v.*, p.nama AS nama_profil,
      CASE WHEN EXISTS (SELECT 1 FROM sesi s WHERE upper(s.username) = upper(v.kode) AND s.status = 'aktif')
        THEN 1 ELSE 0 END AS online
    FROM voucher v LEFT JOIN hotspot_profil p ON p.id = v.profil_id
    WHERE ${where.join(' AND ')} ORDER BY v.id DESC LIMIT 300`).all(...param);
  const chips = req.user.role === 'reseller'
    ? (() => {
      const r = db.prepare(`SELECT COUNT(*) AS total,
          SUM(CASE WHEN status='tersedia' THEN 1 ELSE 0 END) AS tersedia,
          SUM(CASE WHEN status='terpakai' THEN 1 ELSE 0 END) AS terpakai,
          SUM(CASE WHEN status='kadaluarsa' THEN 1 ELSE 0 END) AS kadaluarsa,
          COALESCE(SUM(harga),0) AS nilai
        FROM voucher WHERE reseller_id = ?`).get(req.user.id);
      return { ...r, online: 0 };
    })()
    : (() => {
      const r = db.prepare(`SELECT COUNT(*) AS total,
          SUM(CASE WHEN status='tersedia' THEN 1 ELSE 0 END) AS tersedia,
          SUM(CASE WHEN status='terpakai' THEN 1 ELSE 0 END) AS terpakai,
          SUM(CASE WHEN status='kadaluarsa' THEN 1 ELSE 0 END) AS kadaluarsa,
          COALESCE(SUM(harga),0) AS nilai FROM voucher`).get();
      const online = db.prepare("SELECT COUNT(*) AS n FROM sesi s JOIN voucher v ON upper(v.kode) = upper(s.username) WHERE s.status='aktif'").get().n;
      return { ...r, online };
    })();
  const edit = req.query.edit ? db.prepare('SELECT * FROM voucher WHERE id = ?').get(Number(req.query.edit)) : null;
  res.render('hotspot/voucher', {
    judul: 'Voucher Hotspot', rows, chips, q, status, profilId, batch, edit,
    profilList: db.prepare('SELECT * FROM hotspot_profil ORDER BY harga').all(),
    batchList: db.prepare("SELECT batch, COUNT(*) AS jumlah FROM voucher WHERE batch IS NOT NULL AND batch <> '' GROUP BY batch ORDER BY MAX(id) DESC LIMIT 20").all(),
    bolehHapus: req.user.role === 'admin',
    kodeTerakhir: req.query.kode || '',
    ringkasHotspot: S.ringkasHotspot(req.user.role === 'reseller' ? req.user.id : null),
  });
});

router.post('/voucher/generate', requireLogin, requireRole('admin', 'operator', 'reseller'), (req, res) => {
  const p = profil(req.body.profil_id);
  if (!p) {
    req.flashSimpan('galat', 'Profil hotspot wajib dipilih.');
    return res.redirect(`${req.BASE}/voucher`);
  }
  const jumlah = Math.min(500, Math.max(1, Number(req.body.jumlah) || 1));
  const panjang = Math.min(20, Math.max(4, Number(req.body.panjang) || 8));
  const jenis = req.body.jenis_kode === 'angka' ? 'angka' : 'campur';
  const prefix = String(req.body.prefix || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const masaRaw = String(req.body.masa_aktif || '').trim();
  const masa = masaRaw ? h.keJamMasaAktifAtauBatas(masaRaw) : Number(p.masa_aktif_jam);
  if (masa === null) {
    req.flashSimpan('galat', `Masa aktif "${masaRaw}" tidak dikenali (contoh: 12, 1d, 7d, tanpa batas).`);
    return res.redirect(`${req.BASE}/voucher`);
  }
  const harga = req.body.harga === '' || req.body.harga === undefined ? Number(p.harga) : h.angka(req.body.harga);
  const batch = String(req.body.batch || '').trim() || `${h.tanggalHariIni()}-${p.nama}`;
  const kodeDibuat = [];

  const jalan = db.transaction(() => {
    const ins = db.prepare(`INSERT INTO voucher (kode, profil_id, harga, masa_aktif_jam, status, batch,
        reseller_id, created_by, keterangan)
        VALUES (?, ?, ?, ?, 'tersedia', ?, ?, ?, ?)`);
    for (let i = 0; i < jumlah; i++) {
      const sisa = Math.max(4, panjang - prefix.length);
      const kode = prefix + buatKode(sisa, jenis);
      ins.run(kode, p.id, harga, masa, batch, req.user.role === 'reseller' ? req.user.id : null,
        req.user.id, String(req.body.keterangan || '').trim() || null);
      kodeDibuat.push(kode);
    }
  });
  try {
    jalan();
  } catch (e) {
    req.flashSimpan('galat', `Gagal membuat voucher: ${e.message}`);
    return res.redirect(`${req.BASE}/voucher`);
  }
  audit.catat(req, 'VOUCHER_GENERATE', `${jumlah} voucher profil ${p.nama} (batch ${batch})`);
  req.flashSimpan('sukses', `${jumlah} voucher dibuat untuk profil ${p.nama} (batch ${batch}).`);
  res.redirect(`${req.BASE}/voucher?batch=${encodeURIComponent(batch)}&kode=${encodeURIComponent(kodeDibuat[0] || '')}`);
});

router.post('/voucher/:id/edit', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const id = Number(req.params.id);
  const v = db.prepare('SELECT * FROM voucher WHERE id = ?').get(id);
  if (!v) {
    req.flashSimpan('galat', 'Voucher tidak ditemukan.');
    return res.redirect(`${req.BASE}/voucher`);
  }
  const kodeBaru = String(req.body.kode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24) || v.kode;
  if (kodeBaru !== v.kode && kodeDipakai(kodeBaru, id)) {
    req.flashSimpan('galat', `Kode ${kodeBaru} sudah dipakai.`);
    return res.redirect(`${req.BASE}/voucher?edit=${id}`);
  }
  const masaRaw = String(req.body.masa_aktif || '').trim();
  const masa = masaRaw ? h.keJamMasaAktifAtauBatas(masaRaw) : Number(v.masa_aktif_jam);
  if (masa === null) {
    req.flashSimpan('galat', `Masa aktif "${masaRaw}" tidak dikenali.`);
    return res.redirect(`${req.BASE}/voucher?edit=${id}`);
  }
  const status = ['tersedia', 'terpakai', 'nonaktif', 'kadaluarsa'].includes(req.body.status) ? req.body.status : v.status;
  db.prepare(`UPDATE voucher SET kode=?, profil_id=?, harga=?, masa_aktif_jam=?, status=?,
      batch=?, keterangan=?, dipakai_at = CASE WHEN ? = 'terpakai' THEN COALESCE(dipakai_at, datetime('now','localtime')) ELSE NULL END
      WHERE id=?`)
    .run(kodeBaru, Number(req.body.profil_id) || v.profil_id,
      req.body.harga === '' || req.body.harga === undefined ? v.harga : h.angka(req.body.harga),
      masa, status, String(req.body.batch || '').trim() || v.batch,
      String(req.body.keterangan || '').trim() || null, status, id);
  audit.catat(req, 'VOUCHER_UBAH', `${v.kode} -> ${kodeBaru}`);
  req.flashSimpan('sukses', `Voucher ${kodeBaru} diperbarui.`);
  res.redirect(`${req.BASE}/voucher`);
});

router.post('/voucher/:id/status', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const id = Number(req.params.id);
  const v = db.prepare('SELECT * FROM voucher WHERE id = ?').get(id);
  if (!v) {
    req.flashSimpan('galat', 'Voucher tidak ditemukan.');
    return res.redirect(`${req.BASE}/voucher`);
  }
  const status = ['tersedia', 'terpakai', 'nonaktif', 'kadaluarsa'].includes(req.body.status) ? req.body.status : 'tersedia';
  db.prepare(`UPDATE voucher SET status = ?, dipakai_at = CASE WHEN ? = 'terpakai' THEN COALESCE(dipakai_at, datetime('now','localtime')) ELSE NULL END WHERE id = ?`)
    .run(status, status, id);
  audit.catat(req, 'VOUCHER_STATUS', `${v.kode} -> ${status}`);
  req.flashSimpan('sukses', `Voucher ${v.kode} ditandai ${status}.`);
  res.redirect(req.get('referer') || `${req.BASE}/voucher`);
});

router.post('/voucher/:id/hapus', requireLogin, requireRole('admin'), (req, res) => {
  const v = db.prepare('SELECT * FROM voucher WHERE id = ?').get(Number(req.params.id));
  if (!v) {
    req.flashSimpan('galat', 'Voucher tidak ditemukan.');
    return res.redirect(`${req.BASE}/voucher`);
  }
  db.prepare('DELETE FROM voucher WHERE id = ?').run(v.id);
  audit.catat(req, 'VOUCHER_HAPUS', v.kode);
  req.flashSimpan('sukses', `Voucher ${v.kode} dihapus.`);
  res.redirect(req.get('referer') || `${req.BASE}/voucher`);
});

// Cetak voucher (halaman mandiri)
router.get('/voucher/cetak', requireLogin, requireRole('admin', 'operator', 'reseller'), (req, res) => {
  const where = ['1=1']; const param = [];
  if (req.query.batch) { where.push('v.batch = ?'); param.push(String(req.query.batch)); }
  if (req.query.profil) { where.push('v.profil_id = ?'); param.push(Number(req.query.profil)); }
  if (req.query.status) { where.push('v.status = ?'); param.push(String(req.query.status)); }
  else where.push("v.status = 'tersedia'");
  const rows = db.prepare(`SELECT v.*, p.nama AS nama_profil, p.kecepatan FROM voucher v
      LEFT JOIN hotspot_profil p ON p.id = v.profil_id WHERE ${where.join(' AND ')}
      ORDER BY v.id LIMIT 500`).all(...param);
  res.render('hotspot/cetak', { judul: 'Cetak Voucher', rows, set: set.semua(), h });
});

router.get('/voucher/export', requireLogin, requireRole('admin', 'operator', 'reseller'), (req, res) => {
  const where = ['1=1']; const param = [];
  if (req.user.role === 'reseller') { where.push('v.reseller_id = ?'); param.push(req.user.id); }
  if (req.query.batch) { where.push('v.batch = ?'); param.push(String(req.query.batch)); }
  if (req.query.status) { where.push('v.status = ?'); param.push(String(req.query.status)); }
  const rows = db.prepare(`SELECT v.kode, p.nama AS profil, v.harga, v.masa_aktif_jam, v.status, v.batch,
      v.dipakai_at, v.berlaku_sampai, v.keterangan FROM voucher v
      LEFT JOIN hotspot_profil p ON p.id = v.profil_id WHERE ${where.join(' AND ')} ORDER BY v.id DESC LIMIT 10000`).all(...param);
  const csv = h.tulisCsv(rows, ['kode', 'profil', 'harga', 'masa_aktif_jam', 'status', 'batch', 'dipakai_at', 'berlaku_sampai', 'keterangan'], h.pemisahDari(req.query.pemisah));
  audit.catat(req, 'EXPORT_VOUCHER', `${rows.length} baris`);
  res.type('text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="voucher-${h.tanggalHariIni()}.csv"`);
  res.send('\uFEFF' + csv);
});

// =========================== PROFIL HOTSPOT ===========================
router.get('/profil-hotspot', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  res.render('hotspot/profil', {
    judul: 'Profil Hotspot',
    rows: db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM voucher v WHERE v.profil_id = p.id) AS jumlah_voucher
        FROM hotspot_profil p ORDER BY p.harga`).all(),
    edit: req.query.edit ? profil(req.query.edit) : null,
  });
});

router.post('/profil-hotspot/simpan', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const id = Number(req.body.id) || 0;
  const nama = String(req.body.nama || '').trim();
  if (!nama) {
    req.flashSimpan('galat', 'Nama profil wajib diisi.');
    return res.redirect(`${req.BASE}/profil-hotspot`);
  }
  const masaRaw = String(req.body.masa_aktif || '').trim();
  const masa = masaRaw ? h.keJamMasaAktifAtauBatas(masaRaw) : 24;
  if (masa === null) {
    req.flashSimpan('galat', `Masa aktif "${masaRaw}" tidak dikenali (contoh: 12, 1d, 7d, tanpa batas).`);
    return res.redirect(`${req.BASE}/profil-hotspot`);
  }
  const shared = Number(req.body.shared_users);
  if (!Number.isInteger(shared) || shared < 0 || shared > 1000) {
    req.flashSimpan('galat', 'Shared users harus 0 (tanpa batas) sampai 1000.');
    return res.redirect(`${req.BASE}/profil-hotspot`);
  }
  const data = {
    nama,
    harga: h.angka(req.body.harga),
    kecepatan: String(req.body.kecepatan || '').trim() || null,
    masa_aktif_jam: masa,
    shared_users: shared,
    keterangan: String(req.body.keterangan || '').trim() || null,
    aktif: req.body.aktif ? 1 : 0,
  };
  if (id) {
    db.prepare(`UPDATE hotspot_profil SET nama=@nama, harga=@harga, kecepatan=@kecepatan, masa_aktif_jam=@masa_aktif_jam,
        shared_users=@shared_users, keterangan=@keterangan, aktif=@aktif WHERE id=@id`).run({ ...data, id });
    audit.catat(req, 'PROFIL_HOTSPOT_UBAH', nama);
    req.flashSimpan('sukses', `Profil ${nama} diperbarui.`);
  } else {
    db.prepare(`INSERT INTO hotspot_profil (nama, harga, kecepatan, masa_aktif_jam, shared_users, keterangan, aktif)
        VALUES (@nama, @harga, @kecepatan, @masa_aktif_jam, @shared_users, @keterangan, @aktif)`).run(data);
    audit.catat(req, 'PROFIL_HOTSPOT_BARU', `${nama} (${h.rupiah(data.harga)})`);
    req.flashSimpan('sukses', `Profil ${nama} ditambahkan.`);
  }
  res.redirect(`${req.BASE}/profil-hotspot`);
});

router.post('/profil-hotspot/:id/hapus', requireLogin, requireRole('admin'), (req, res) => {
  const p = profil(req.params.id);
  if (!p) {
    req.flashSimpan('galat', 'Profil tidak ditemukan.');
    return res.redirect(`${req.BASE}/profil-hotspot`);
  }
  const dipakai = Number(db.prepare('SELECT COUNT(*) AS n FROM voucher WHERE profil_id = ?').get(p.id).n || 0);
  if (dipakai) {
    req.flashSimpan('galat', `Profil ${p.nama} masih dipakai ${dipakai} voucher — tidak bisa dihapus.`);
    return res.redirect(`${req.BASE}/profil-hotspot`);
  }
  db.prepare('DELETE FROM hotspot_profil WHERE id = ?').run(p.id);
  audit.catat(req, 'PROFIL_HOTSPOT_HAPUS', p.nama);
  req.flashSimpan('sukses', `Profil ${p.nama} dihapus.`);
  res.redirect(`${req.BASE}/profil-hotspot`);
});

module.exports = router;
