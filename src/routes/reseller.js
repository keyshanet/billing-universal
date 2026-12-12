'use strict';
// Reseller: daftar reseller, saldo/topup, dan penjualan voucher.
const express = require('express');
const db = require('../db');
const h = require('../lib/helpers');
const audit = require('../lib/audit');
const { hashPassword } = require('../lib/password');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();

function resellerDenganRingkasan() {
  return db.prepare(`SELECT u.id, u.nama, u.email, u.no_wa, u.status, u.saldo, u.catatan,
      (SELECT COUNT(*) FROM pelanggan p WHERE p.reseller_id = u.id) AS jumlah_pelanggan,
      (SELECT COUNT(*) FROM voucher v WHERE v.reseller_id = u.id) AS jumlah_voucher,
      (SELECT COALESCE(SUM(k.nominal),0) FROM kas k WHERE k.reseller_id = u.id AND jenis='masuk'
        AND strftime('%Y-%m', k.tanggal) = strftime('%Y-%m','now','localtime')) AS penjualan_bulan_ini
    FROM users u WHERE u.role = 'reseller' ORDER BY u.nama`).all();
}

// =========================== DAFTAR RESELLER (admin) ===========================
router.get('/reseller', requireLogin, requireRole('admin'), (req, res) => {
  const edit = req.query.edit
    ? db.prepare("SELECT * FROM users WHERE id = ? AND role = 'reseller'").get(Number(req.query.edit))
    : null;
  res.render('reseller/index', {
    judul: 'Reseller', rows: resellerDenganRingkasan(), edit,
    mutasi: db.prepare(`SELECT t.*, u.nama AS nama_reseller FROM topup t LEFT JOIN users u ON u.id = t.reseller_id
        ORDER BY t.id DESC LIMIT 20`).all(),
    totalSaldo: db.prepare("SELECT COALESCE(SUM(saldo),0) AS s FROM users WHERE role='reseller'").get().s,
  });
});

router.post('/reseller/simpan', requireLogin, requireRole('admin'), (req, res) => {
  const id = Number(req.body.id) || 0;
  const nama = String(req.body.nama || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!nama || !email) {
    req.flashSimpan('galat', 'Nama dan email reseller wajib diisi.');
    return res.redirect(`${req.BASE}/reseller`);
  }
  const bentrok = db.prepare('SELECT id FROM users WHERE lower(email) = ? AND id <> ?').get(email, id);
  if (bentrok) {
    req.flashSimpan('galat', `Email ${email} sudah dipakai pengguna lain.`);
    return res.redirect(`${req.BASE}/reseller`);
  }
  if (id) {
    db.prepare(`UPDATE users SET nama=?, email=?, no_wa=?, status=?, catatan=?, updated_at=datetime('now','localtime')
        WHERE id=? AND role='reseller'`)
      .run(nama, email, String(req.body.no_wa || '').trim() || null,
        req.body.status === 'nonaktif' ? 'nonaktif' : 'aktif',
        String(req.body.catatan || '').trim() || null, id);
    audit.catat(req, 'RESELLER_UBAH', nama);
    req.flashSimpan('sukses', `Reseller ${nama} diperbarui.`);
  } else {
    const sandi = String(req.body.sandi || '').trim() || 'reseller123';
    const info = db.prepare(`INSERT INTO users (nama, email, no_wa, password, role, status, catatan)
        VALUES (?, ?, ?, ?, 'reseller', 'aktif', ?)`)
      .run(nama, email, String(req.body.no_wa || '').trim() || null, hashPassword(sandi),
        String(req.body.catatan || '').trim() || null);
    audit.catat(req, 'RESELLER_BARU', `${nama} (${email})`);
    req.flashSimpan('sukses', `Reseller ${nama} dibuat. Password: ${sandi} — beritahukan ke reseller.`);
    void info;
  }
  res.redirect(`${req.BASE}/reseller`);
});

router.post('/reseller/:id/hapus', requireLogin, requireRole('admin'), (req, res) => {
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND role='reseller'").get(Number(req.params.id));
  if (!u) {
    req.flashSimpan('galat', 'Reseller tidak ditemukan.');
    return res.redirect(`${req.BASE}/reseller`);
  }
  const dipakai = Number(db.prepare('SELECT COUNT(*) AS n FROM pelanggan WHERE reseller_id = ?').get(u.id).n || 0);
  if (dipakai) {
    req.flashSimpan('galat', `${u.nama} masih memiliki ${dipakai} pelanggan — pindahkan pelanggannya lebih dulu.`);
    return res.redirect(`${req.BASE}/reseller`);
  }
  db.prepare("UPDATE voucher SET reseller_id = NULL WHERE reseller_id = ?").run(u.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  audit.catat(req, 'RESELLER_HAPUS', u.nama);
  req.flashSimpan('sukses', `Reseller ${u.nama} dihapus.`);
  res.redirect(`${req.BASE}/reseller`);
});

// =========================== SALDO ===========================
function ubahSaldo(userId, nominal, keterangan, arahManual, user) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!u) throw new Error('Reseller tidak ditemukan');
  const nilai = Number(nominal);
  if (!Number.isFinite(nilai) || nilai === 0) throw new Error('Nominal tidak valid');
  const akhir = Number(u.saldo || 0) + nilai;
  if (akhir < 0) throw new Error('Saldo tidak cukup — saldo tidak boleh minus');
  const jalan = db.transaction(() => {
    db.prepare('UPDATE users SET saldo = ? WHERE id = ?').run(akhir, userId);
    db.prepare(`INSERT INTO topup (ref, reseller_id, nominal, metode, keterangan, dicatat_oleh)
        VALUES (?, ?, ?, ?, ?, ?)`)
      .run(`SLD-${h.kodeAcak(8)}`, userId, Math.abs(nilai), arahManual,
        keterangan || (nilai > 0 ? 'Topup saldo' : 'Pengurangan saldo'), user ? user.id : null);
    db.prepare(`INSERT INTO kas (jenis, kategori, nominal, keterangan, sumber, reseller_id, created_by)
        VALUES (?, 'Topup Reseller', ?, ?, 'topup', ?, ?)`)
      .run(nilai > 0 ? 'masuk' : 'keluar', Math.abs(nilai),
        `${nilai > 0 ? 'Topup' : 'Koreksi'} saldo ${u.nama}: ${keterangan || '-'}`, userId, user ? user.id : null);
  });
  jalan();
  return akhir;
}

router.post('/saldo/topup', requireLogin, requireRole('admin'), (req, res) => {
  const id = Number(req.body.reseller_id);
  try {
    const akhir = ubahSaldo(id, h.angka(req.body.nominal), String(req.body.keterangan || '').trim(),
      String(req.body.metode || 'tunai'), req.user);
    const u = db.prepare('SELECT nama FROM users WHERE id = ?').get(id);
    audit.catat(req, 'SALDO_TOPUP', `${u ? u.nama : id} +${h.rupiah(h.angka(req.body.nominal))}`);
    req.flashSimpan('sukses', `Saldo ${u ? u.nama : ''} ditambah. Saldo sekarang ${h.rupiah(akhir)}.`);
  } catch (e) {
    req.flashSimpan('galat', e.message);
  }
  res.redirect(req.get('referer') || `${req.BASE}/reseller`);
});

router.post('/saldo/koreksi', requireLogin, requireRole('admin'), (req, res) => {
  const id = Number(req.body.reseller_id);
  const nominal = h.angka(req.body.nominal);
  const arah = req.body.arah === 'kurang' ? -1 : 1;
  try {
    const akhir = ubahSaldo(id, arah * nominal, String(req.body.keterangan || 'Koreksi admin').trim(), 'koreksi', req.user);
    audit.catat(req, 'SALDO_KOREKSI', `${id} ${arah > 0 ? '+' : '-'}${h.rupiah(nominal)}`);
    req.flashSimpan('sukses', `Saldo dikoreksi. Saldo sekarang ${h.rupiah(akhir)}.`);
  } catch (e) {
    req.flashSimpan('galat', e.message);
  }
  res.redirect(req.get('referer') || `${req.BASE}/reseller`);
});

router.get('/saldo', requireLogin, requireRole('admin', 'reseller'), (req, res) => {
  const resellerId = req.user.role === 'reseller' ? req.user.id : Number(req.query.reseller_id || 0) || null;
  const reseller = resellerId ? db.prepare('SELECT * FROM users WHERE id = ?').get(resellerId) : null;
  const mutasi = resellerId
    ? db.prepare('SELECT * FROM topup WHERE reseller_id = ? ORDER BY id DESC LIMIT 100').all(resellerId)
    : [];
  const penjualan = resellerId
    ? db.prepare(`SELECT * FROM kas WHERE reseller_id = ? AND jenis = 'masuk' ORDER BY id DESC LIMIT 100`).all(resellerId)
    : [];
  res.render('reseller/saldo', {
    judul: 'Saldo', reseller, mutasi, penjualan,
    resellerList: req.user.role === 'admin' ? resellerDenganRingkasan() : [],
    totalSaldo: req.user.role === 'admin'
      ? db.prepare("SELECT COALESCE(SUM(saldo),0) AS s FROM users WHERE role='reseller'").get().s
      : Number(req.user.saldo || 0),
  });
});

// =========================== PENJUALAN VOUCHER ===========================
router.get('/penjualan', requireLogin, requireRole('admin', 'reseller'), (req, res) => {
  const profilList = db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM voucher v WHERE v.profil_id = p.id AND v.status = 'tersedia') AS stok
      FROM hotspot_profil p WHERE p.aktif = 1 ORDER BY p.harga`).all();
  const ref = String(req.query.ref || '').trim();
  const terjual = ref ? db.prepare('SELECT v.*, p.nama AS nama_profil FROM voucher v LEFT JOIN hotspot_profil p ON p.id = v.profil_id WHERE v.jual_ref = ? ORDER BY v.id').all(ref) : [];
  res.render('reseller/penjualan', {
    judul: 'Jual Voucher', profilList, terjual, ref,
    saldo: Number(req.user.saldo || 0),
    riwayat: db.prepare(`SELECT * FROM kas WHERE sumber = 'voucher'
        ${req.user.role === 'reseller' ? 'AND reseller_id = ' + Number(req.user.id) : ''}
        ORDER BY id DESC LIMIT 15`).all(),
  });
});

router.post('/penjualan/jual', requireLogin, requireRole('admin', 'reseller'), (req, res) => {
  const profilId = Number(req.body.profil_id);
  const p = db.prepare('SELECT * FROM hotspot_profil WHERE id = ?').get(profilId);
  if (!p) {
    req.flashSimpan('galat', 'Profil hotspot wajib dipilih.');
    return res.redirect(`${req.BASE}/penjualan`);
  }
  const jumlah = Math.min(500, Math.max(1, Number(req.body.jumlah) || 1));
  const hargaSatuan = req.body.harga === '' || req.body.harga === undefined ? Number(p.harga) : h.angka(req.body.harga);
  const total = hargaSatuan * jumlah;
  const pembeli = String(req.body.pembeli || '').trim();
  const ref = `JUAL-${h.kodeAcak(8)}`;

  if (req.user.role === 'reseller' && Number(req.user.saldo || 0) < total) {
    req.flashSimpan('galat', `Saldo Anda ${h.rupiah(req.user.saldo)} tidak cukup untuk penjualan ${h.rupiah(total)}. Lakukan topup saldo lebih dulu.`);
    return res.redirect(`${req.BASE}/penjualan`);
  }

  let dipakai = 0;
  const jalan = db.transaction(() => {
    // Pakai stok tersedia lebih dulu (yang terlama), sisanya dibuat baru.
    const stok = db.prepare(`SELECT * FROM voucher WHERE profil_id = ? AND status = 'tersedia' AND (jual_ref IS NULL)
        ORDER BY id LIMIT ?`).all(profilId, jumlah);
    const upJual = db.prepare(`UPDATE voucher SET terjual_at = datetime('now','localtime'), jual_ref = ?,
        reseller_id = COALESCE(?, reseller_id), harga = ?, keterangan = COALESCE(?, keterangan) WHERE id = ?`);
    for (const v of stok) {
      upJual.run(ref, req.user.role === 'reseller' ? req.user.id : null, hargaSatuan, pembeli || null, v.id);
      dipakai++;
    }
    const kurang = jumlah - dipakai;
    for (let i = 0; i < kurang; i++) {
      let kode = null;
      for (let c = 0; c < 50 && !kode; c++) {
        const uji = h.kodeAcak(8);
        const ada = db.prepare('SELECT 1 FROM voucher WHERE upper(kode) = ?').get(uji)
          || db.prepare('SELECT 1 FROM pppoe_akun WHERE upper(username) = ?').get(uji);
        if (!ada) kode = uji;
      }
      db.prepare(`INSERT INTO voucher (kode, profil_id, harga, masa_aktif_jam, status, batch, terjual_at, jual_ref,
          reseller_id, created_by, keterangan)
          VALUES (?, ?, ?, ?, 'tersedia', ?, datetime('now','localtime'), ?, ?, ?, ?)`)
        .run(kode, p.id, hargaSatuan, p.masa_aktif_jam, `JUAL-${h.tanggalHariIni()}`, ref,
          req.user.role === 'reseller' ? req.user.id : null, req.user.id, pembeli || null);
    }
    db.prepare(`INSERT INTO kas (jenis, kategori, nominal, keterangan, sumber, ref, reseller_id, created_by)
        VALUES ('masuk', 'Voucher', ?, ?, 'voucher', ?, ?, ?)`)
      .run(total, `Penjualan ${jumlah} voucher ${p.nama}${pembeli ? ' — ' + pembeli : ''}`,
        ref, req.user.role === 'reseller' ? req.user.id : null, req.user.id);
    if (req.user.role === 'reseller') {
      db.prepare('UPDATE users SET saldo = saldo - ? WHERE id = ?').run(total, req.user.id);
      db.prepare(`INSERT INTO topup (ref, reseller_id, nominal, metode, keterangan, dicatat_oleh)
          VALUES (?, ?, ?, 'potong', ?, ?)`)
        .run(`JUAL-${h.kodeAcak(6)}`, req.user.id, total, `Penjualan ${jumlah} voucher ${p.nama}`, req.user.id);
    }
  });
  try {
    jalan();
  } catch (e) {
    req.flashSimpan('galat', `Penjualan gagal: ${e.message}`);
    return res.redirect(`${req.BASE}/penjualan`);
  }
  audit.catat(req, 'PENJUALAN_VOUCHER', `${jumlah}x ${p.nama} = ${h.rupiah(total)} (${ref})`);
  req.flashSimpan('sukses', `${jumlah} voucher ${p.nama} terjual sebesar ${h.rupiah(total)}.`);
  res.redirect(`${req.BASE}/penjualan?ref=${ref}`);
});

module.exports = router;
module.exports.resellerDenganRingkasan = resellerDenganRingkasan;
module.exports.ubahSaldo = ubahSaldo;
