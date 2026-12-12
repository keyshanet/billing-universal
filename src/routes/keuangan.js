'use strict';
// Keuangan: kas (buku besar) sederhana + laporan.
const express = require('express');
const db = require('../db');
const h = require('../lib/helpers');
const audit = require('../lib/audit');
const S = require('../lib/statistik');
const T = require('../lib/tagihan');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();

const KATEGORI = ['Tagihan', 'Voucher', 'Topup Reseller', 'Pembelian Perangkat', 'Gaji', 'Operasional',
  'Sewa', 'Listrik', 'Transport', 'Lain-lain'];

function daftarKas(filter = {}) {
  const where = ['1=1']; const param = [];
  if (filter.dari) { where.push('tanggal >= ?'); param.push(filter.dari); }
  if (filter.sampai) { where.push('tanggal <= ?'); param.push(filter.sampai); }
  if (filter.jenis && filter.jenis !== 'semua') { where.push('jenis = ?'); param.push(filter.jenis); }
  if (filter.sumber) { where.push('sumber = ?'); param.push(filter.sumber); }
  if (filter.q) { where.push('(keterangan LIKE ? OR ref LIKE ?)'); param.push(`%${filter.q}%`, `%${filter.q}%`); }
  const batas = filter.semua ? 5000 : 300;
  return db.prepare(`SELECT * FROM kas WHERE ${where.join(' AND ')}
      ORDER BY tanggal DESC, id DESC LIMIT ${batas}`).all(...param);
}

router.get('/kas', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const filter = {
    dari: String(req.query.dari || S.rentang('bulan').dari),
    sampai: String(req.query.sampai || S.rentang('bulan').sampai),
    jenis: req.query.jenis || 'semua',
    sumber: req.query.sumber || '',
    q: String(req.query.q || '').trim(),
    semua: req.query.semua === '1',
  };
  const rows = daftarKas(filter);
  const laporan = S.laporanKas(filter.dari, filter.sampai);
  res.render('keuangan/kas', {
    judul: 'Kas & Buku Besar', rows, filter, laporan, kategori: KATEGORI,
    saldo: S.saldoKas(),
    bolehHapus: req.user.role === 'admin',
    // Halaman ini tidak punya mode ubah; `edit` HARUS tetap ada karena view memakainya
    // untuk memutuskan apakah kartu form disembunyikan di HP (data-form-modal).
    edit: null,
  });
});

router.post('/kas/simpan', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const jenis = req.body.jenis === 'keluar' ? 'keluar' : 'masuk';
  const nominal = h.angka(req.body.nominal);
  if (nominal <= 0) {
    req.flashSimpan('galat', 'Nominal harus lebih dari 0.');
    return res.redirect(`${req.BASE}/kas`);
  }
  db.prepare(`INSERT INTO kas (tanggal, jenis, kategori, nominal, keterangan, sumber, created_by)
      VALUES (?, ?, ?, ?, ?, 'manual', ?)`)
    .run(String(req.body.tanggal || h.tanggalHariIni()), jenis, String(req.body.kategori || 'Lain-lain'),
      nominal, String(req.body.keterangan || '').trim() || null, req.user.id);
  audit.catat(req, jenis === 'masuk' ? 'KAS_MASUK' : 'KAS_KELUAR', `${h.rupiah(nominal)} ${req.body.keterangan || ''}`);
  req.flashSimpan('sukses', `Kas ${jenis} ${h.rupiah(nominal)} dicatat.`);
  res.redirect(`${req.BASE}/kas`);
});

router.post('/kas/:id/hapus', requireLogin, requireRole('admin'), (req, res) => {
  const k = db.prepare('SELECT * FROM kas WHERE id = ?').get(Number(req.params.id));
  if (!k) {
    req.flashSimpan('galat', 'Baris kas tidak ditemukan.');
    return res.redirect(`${req.BASE}/kas`);
  }
  if (k.sumber && k.sumber !== 'manual') {
    req.flashSimpan('galat', `Baris ini berasal dari ${k.sumber} — batalkan transaksinya di menu asalnya, bukan dihapus di sini.`);
    return res.redirect(`${req.BASE}/kas`);
  }
  db.prepare('DELETE FROM kas WHERE id = ?').run(k.id);
  audit.catat(req, 'KAS_HAPUS', `${k.jenis} ${h.rupiah(k.nominal)}`);
  req.flashSimpan('sukses', 'Baris kas dihapus.');
  res.redirect(`${req.BASE}/kas`);
});

// =========================== LAPORAN ===========================
router.get('/laporan', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const periode = req.query.periode === 'harian' ? 'harian' : 'bulanan';
  const tanggal = req.query.tanggal || (periode === 'harian' ? h.tanggalHariIni() : h.bulanIni());
  const r = S.rentang(periode === 'harian' ? 'hari' : 'bulan', tanggal);
  const kas = S.laporanKas(r.dari, r.sampai);
  const bulanTagihan = periode === 'harian' ? h.bulanIni() : tanggal;

  const ringkasTagihan = T.ringkasBulan(bulanTagihan);
  const pelangganBaru = db.prepare(`SELECT COUNT(*) AS n FROM pelanggan WHERE tgl_daftar BETWEEN ? AND ?`).get(r.dari, r.sampai).n;
  const pendapatanPaket = db.prepare(`SELECT pk.nama AS paket, COUNT(*) AS jumlah, COALESCE(SUM(pb.nominal),0) AS total
      FROM pembayaran pb LEFT JOIN pelanggan p ON p.id = pb.pelanggan_id LEFT JOIN paket pk ON pk.id = p.paket_id
      WHERE pb.tanggal BETWEEN ? AND ? GROUP BY pk.id ORDER BY total DESC`).all(r.dari, r.sampai);
  const perPetugas = db.prepare(`SELECT COALESCE(petugas,'-') AS petugas, COUNT(*) AS jumlah, COALESCE(SUM(nominal),0) AS total
      FROM pembayaran WHERE tanggal BETWEEN ? AND ? GROUP BY petugas ORDER BY total DESC`).all(r.dari, r.sampai);
  const penjualanVoucher = db.prepare(`SELECT COUNT(*) AS jumlah, COALESCE(SUM(nominal),0) AS total FROM kas
      WHERE sumber = 'voucher' AND tanggal BETWEEN ? AND ?`).get(r.dari, r.sampai);
  const tunggakan = S.tunggakanTotal();

  res.render('keuangan/laporan', {
    judul: 'Laporan', periode, tanggal, rentang: r, kas, ringkasTagihan, bulanTagihan,
    pelangganBaru, pendapatanPaket, perPetugas, penjualanVoucher, tunggakan,
    pelanggan: S.ringkasPelanggan(), pppoe: S.ringkasPppoe(), hotspot: S.ringkasHotspot(),
  });
});

router.get('/laporan/export', requireLogin, requireRole('admin'), (req, res) => {
  const periode = req.query.periode === 'harian' ? 'hari' : 'bulan';
  const r = S.rentang(periode, req.query.tanggal || (periode === 'hari' ? h.tanggalHariIni() : h.bulanIni()));
  const rows = daftarKas({ dari: r.dari, sampai: r.sampai, semua: true });
  const csv = h.tulisCsv(rows, ['tanggal', 'jenis', 'kategori', 'nominal', 'keterangan', 'sumber', 'ref'],
    h.pemisahDari(req.query.pemisah));
  audit.catat(req, 'EXPORT_LAPORAN', `${rows.length} baris (${r.dari} s/d ${r.sampai})`);
  res.type('text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="laporan-kas-${r.dari}_${r.sampai}.csv"`);
  res.send('\uFEFF' + csv);
});

module.exports = router;
module.exports.daftarKas = daftarKas;
module.exports.KATEGORI = KATEGORI;
