'use strict';
// Dashboard (admin/operator/reseller) dan portal pelanggan.
const express = require('express');
const os = require('os');
const db = require('../db');
const h = require('../lib/helpers');
const S = require('../lib/statistik');
const T = require('../lib/tagihan');
const set = require('../lib/settings');
const audit = require('../lib/audit');
const RouterSync = require('../lib/router-sync');
const { requireLogin } = require('../middleware/auth');

const router = express.Router();

router.get('/dashboard', requireLogin, (req, res) => {
  if (req.user.role === 'pelanggan') return portal(req, res);

  const resellerId = req.user.role === 'reseller' ? req.user.id : null;
  const bulan = h.bulanIni();
  const data = {
    judul: 'Dashboard',
    ringkasHari: {
      pendapatan: S.pendapatanHariIni(),
      voucher: S.voucherHariIni(),
      billing: S.billingHariIni(),
      reseller: S.resellerHariIni(),
    },
    billingBulanan: T.ringkasBulan(bulan),
    bulan,
    pppoe: S.ringkasPppoe(resellerId),
    hotspot: S.ringkasHotspot(resellerId),
    pelanggan: S.ringkasPelanggan(resellerId),
    integrasi: S.statusIntegrasi(),
    statusRouter: RouterSync.status(),
    nas: S.statusNas().slice(0, 4),
    jumlahNas: S.statusNas().length,
    sesiAktif: S.jumlahSesiAktif(),
    tunggakan: S.tunggakanTotal(resellerId),
    saldoKas: req.user.role === 'reseller' ? null : S.saldoKas(),
    log: audit.terbaru(7),
    transaksi: S.transaksiTerbaru(7),
    trafik: S.trafikTerbaru(60),
    perangkat: {
      uptime: process.uptime(),
      load: os.loadavg()[0],
      cpu: os.cpus().length,
      memakai: os.totalmem() - os.freemem(),
      total: os.totalmem(),
      host: os.hostname(),
    },
    tanggalHariIni: h.tanggalHariIni(),
  };
  // Tampilan HP punya beranda sendiri (dashboard penuh gaya aplikasi + bilah tab bawah).
  // Dipilih dari perangkat (User-Agent), bukan lebar layar — jadi tampilan WEB tidak berubah.
  // Data ctx-nya SAMA; view HP hanya memakai sebagian (angka dari `S.ringkasHp`).
  if (res.locals.perangkatHp) {
    // Pemilih bulan di kepala beranda HP. Bulan lain hanya boleh 'YYYY-MM' yang sah.
    const bulanHp = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.bulan || ''))
      ? String(req.query.bulan) : bulan;
    const daftarBulan = [];
    const kini = new Date();
    for (let i = 0; i < 12; i++) {
      const d = new Date(kini.getFullYear(), kini.getMonth() - i, 1);
      daftarBulan.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    return res.render('dashboard/index-hp', {
      ...data, bulan: bulanHp, daftarBulan, hp: S.ringkasHp(bulanHp, resellerId),
    });
  }
  res.render('dashboard/index', data);
});

function portal(req, res) {
  const user = req.user;
  const pel = db.prepare(`SELECT p.*, pk.nama AS nama_paket, pk.harga, pk.kecepatan
      FROM pelanggan p LEFT JOIN paket pk ON pk.id = p.paket_id
      WHERE (p.email IS NOT NULL AND p.email <> '' AND lower(p.email) = lower(?))
         OR (p.no_wa IS NOT NULL AND p.no_wa <> '' AND p.no_wa = ?)
      LIMIT 1`).get(user.email || '', user.no_wa || '');

  if (!pel) {
    return res.render('dashboard/portal', {
      judul: 'Beranda', pel: null, akun: [], tagihanBelum: [], pembayaran: [], pemakaian: null,
      online: false, bulan: h.bulanIni(),
    });
  }

  const akun = db.prepare('SELECT * FROM pppoe_akun WHERE pelanggan_id = ? ORDER BY username').all(pel.id);
  const usernames = akun.map((a) => a.username);
  let sesiAktif = null;
  if (usernames.length) {
    const tanya = usernames.map(() => '?').join(',');
    sesiAktif = db.prepare(`SELECT * FROM sesi WHERE username IN (${tanya}) AND status = 'aktif'
        ORDER BY mulai DESC LIMIT 1`).get(...usernames);
  }
  const bulan = h.bulanIni();
  let pemakaian = { rx: 0, tx: 0, sesi: 0, detik: 0 };
  if (usernames.length) {
    const tanya = usernames.map(() => '?').join(',');
    const r = db.prepare(`SELECT COALESCE(SUM(rx),0) AS rx, COALESCE(SUM(tx),0) AS tx, COUNT(*) AS sesi,
        COALESCE(SUM(uptime_detik),0) AS detik FROM sesi
        WHERE username IN (${tanya}) AND strftime('%Y-%m', mulai) = ?`).get(...usernames, bulan);
    pemakaian = { rx: Number(r.rx || 0), tx: Number(r.tx || 0), sesi: Number(r.sesi || 0), detik: Number(r.detik || 0) };
  }

  const tagihanBelum = db.prepare(`SELECT t.*, ${T.TOTAL_SQL} AS total, ${T.SISA_SQL} AS sisa FROM tagihan t
      WHERE t.pelanggan_id = ? AND ${T.BELUM_SQL} ORDER BY t.bulan ASC`).all(pel.id);
  const tagihanLunas = db.prepare(`SELECT t.*, ${T.TOTAL_SQL} AS total, ${T.SISA_SQL} AS sisa FROM tagihan t
      WHERE t.pelanggan_id = ? AND t.status = 'lunas' ORDER BY t.bulan DESC LIMIT 12`).all(pel.id);
  const pembayaran = db.prepare('SELECT * FROM pembayaran WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 12').all(pel.id);

  res.render('dashboard/portal', {
    judul: 'Beranda',
    pel, akun, tagihanBelum, tagihanLunas, pembayaran, pemakaian,
    online: Boolean(sesiAktif), sesi: sesiAktif, bulan,
    tunggakan: tagihanBelum.reduce((s, t) => s + Number(t.sisa || 0), 0),
    infoPembayaran: set.ambil('info_pembayaran'), rekening: set.ambil('rekening'),
  });
}

module.exports = router;
