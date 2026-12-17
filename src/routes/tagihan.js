'use strict';
// Tagihan bulanan, pembayaran (kasir), cetak invoice, dan daftar pembayaran.
const express = require('express');
const db = require('../db');
const h = require('../lib/helpers');
const T = require('../lib/tagihan');
const set = require('../lib/settings');
const audit = require('../lib/audit');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();
const JURU = ['admin', 'operator', 'reseller'];

function scopeReseller(req) {
  return req.user.role === 'reseller' ? req.user.id : null;
}

function ambilTagihan(req, id) {
  const t = db.prepare(`SELECT t.*, p.nama AS nama_pelanggan, p.kode AS kode_pelanggan, p.no_wa, p.email,
      p.reseller_id, p.saldo AS saldo_pelanggan, pk.nama AS nama_paket, p.alamat, ${T.TOTAL_SQL} AS total, ${T.SISA_SQL} AS sisa
    FROM tagihan t LEFT JOIN pelanggan p ON p.id = t.pelanggan_id LEFT JOIN paket pk ON pk.id = t.paket_id
    WHERE t.id = ?`).get(Number(id));
  if (!t) return null;
  if (req.user.role === 'reseller' && Number(t.reseller_id) !== Number(req.user.id)) return null;
  return t;
}

router.get('/tagihan', requireLogin, requireRole(...JURU), (req, res) => {
  const bulan = req.query.bulan || h.bulanIni();
  const status = req.query.status || 'semua';
  const q = String(req.query.q || '').trim();
  const daftar = T.daftar({ bulan, status, q, resellerId: scopeReseller(req), batas: req.query.semua === '1' ? 5000 : 300 });
  // Chips dihitung dari SELURUH hasil filter (bukan dari daftar yang dibatasi)
  const chips = (() => {
    const sc = scopeReseller(req);
    const where = ['t.bulan = ?', "t.status <> 'batal'"]; const param = [bulan];
    if (sc) { where.push('p.reseller_id = ?'); param.push(sc); }
    if (q) { where.push('(p.nama LIKE ? OR p.kode LIKE ? OR t.nomor LIKE ?)'); param.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    const r = db.prepare(`SELECT
        SUM(CASE WHEN ${T.BELUM_SQL} THEN 1 ELSE 0 END) AS belum_jumlah,
        SUM(CASE WHEN ${T.BELUM_SQL} THEN ${T.SISA_SQL} ELSE 0 END) AS belum_nominal,
        SUM(CASE WHEN t.status = 'lunas' THEN 1 ELSE 0 END) AS lunas_jumlah,
        SUM(CASE WHEN ${T.BELUM_SQL} AND t.jatuh_tempo < date('now','localtime') THEN 1 ELSE 0 END) AS terlambat,
        COUNT(*) AS total
      FROM tagihan t LEFT JOIN pelanggan p ON p.id = t.pelanggan_id WHERE ${where.join(' AND ')}`).get(...param);
    return {
      total: Number(r.total || 0), belumJumlah: Number(r.belum_jumlah || 0),
      belumNominal: Number(r.belum_nominal || 0), lunasJumlah: Number(r.lunas_jumlah || 0),
      terlambat: Number(r.terlambat || 0),
    };
  })();
  // Tampilan HP memakai daftar KARTU (satu tagihan = satu kartu), tampilan web tetap
  // tabel. Datanya sama (`daftar`, `chips`) — tidak ada query baru.
  res.render(res.locals.perangkatHp ? 'tagihan/index-hp' : 'tagihan/index', {
    judul: 'Tagihan', rows: daftar, chips, bulan, status, q,
    ringkas: T.ringkasBulan(bulan),
    tunggakanSemua: require('../lib/statistik').tunggakanTotal(req.user.role === 'reseller' ? req.user.id : null).total,
    bolehHapus: req.user.role === 'admin',
    bolehGenerate: ['admin', 'operator', 'reseller'].includes(req.user.role),
  });
});

router.post('/tagihan/generate', requireLogin, requireRole(...JURU), (req, res) => {
  const bulan = String(req.body.bulan || h.bulanIni());
  if (!/^\d{4}-\d{2}$/.test(bulan)) {
    req.flashSimpan('galat', 'Format bulan tidak dikenali (gunakan YYYY-MM).');
    return res.redirect(`${req.BASE}/tagihan`);
  }
  const hasil = T.generateMassal(bulan, { resellerId: scopeReseller(req) });
  audit.catat(req, 'TAGIHAN_GENERATE', `Bulan ${bulan}: ${hasil.dibuat} dibuat, ${hasil.dilewati} sudah ada`);
  let waDibuat = 0;
  try {
    waDibuat = require('../lib/wa-otomatis').antreTagihanBulan(bulan).dibuat;
  } catch (e) { console.warn('WA tagihan gagal diantrekan:', e.message); }
  req.flashSimpan('sukses', `Tagihan ${h.bulanLabel(bulan)}: ${hasil.dibuat} tagihan dibuat, ${hasil.dilewati} sudah ada sebelumnya (tidak diduplikasi).`
    + (waDibuat ? ` ${waDibuat} pesan WhatsApp masuk antrean.` : ''));
  res.redirect(`${req.BASE}/tagihan?bulan=${bulan}`);
});

router.get('/tagihan/:id', requireLogin, requireRole(...JURU), (req, res) => {
  const t = ambilTagihan(req, req.params.id);
  if (!t) return res.status(404).render('404', { judul: 'Tagihan tidak ditemukan' });
  const alokasi = db.prepare(`SELECT a.*, p.ref, p.metode, p.petugas, p.created_at FROM pembayaran_alokasi a
      JOIN pembayaran p ON p.id = a.pembayaran_id WHERE a.tagihan_id = ? ORDER BY a.id DESC`).all(t.id);
  res.render('tagihan/detail', {
    judul: `Tagihan ${t.nomor || t.bulan}`, t, alokasi,
    pesanTagihan: T.ringkasBulan(t.bulan),
    jumlahPelanggan: db.prepare('SELECT COUNT(*) AS n FROM tagihan WHERE pelanggan_id = ?').get(t.pelanggan_id).n,
  });
});

// Kasir: terima pembayaran untuk satu tagihan
router.post('/tagihan/:id/bayar', requireLogin, requireRole(...JURU), (req, res) => {
  const t = ambilTagihan(req, req.params.id);
  if (!t) return res.status(404).render('404', { judul: 'Tagihan tidak ditemukan' });
  const nominal = req.body.nominal === '' || req.body.nominal === undefined ? t.sisa : h.angka(req.body.nominal);
  try {
    const hasil = T.bayar({
      pelangganId: t.pelanggan_id, tagihanId: t.id, nominal,
      metode: String(req.body.metode || 'tunai'), keterangan: String(req.body.keterangan || '').trim(), user: req.user,
    });
    audit.catat(req, 'PEMBAYARAN', `${t.nama_pelanggan} ${h.rupiah(hasil.nominal)} (${hasil.ref})`);
    // Sisa tagihan setelah pembayaran ini (dipakai pesan & WhatsApp).
    const sesudah = ambilTagihan(req, t.id);
    const sisaSesudah = sesudah ? Number(sesudah.sisa || 0) : 0;
    // WhatsApp otomatis (tidak boleh menggagalkan pencatatan pembayaran).
    try {
      require('../lib/wa-otomatis').pembayaranDiterima({
        pelangganId: t.pelanggan_id, nominal: hasil.nominal, bulan: t.bulan, ref: hasil.ref,
        sisa: sisaSesudah, status: sesudah ? sesudah.status : '',
      });
    } catch (e) { console.warn('WA pembayaran gagal diantrekan:', e.message); }
    let pesan = `Pembayaran ${h.rupiah(hasil.nominal)} dari ${t.nama_pelanggan} tersimpan (ref ${hasil.ref}).`;
    if (hasil.saldo > 0) pesan += ` Kelebihan ${h.rupiah(hasil.saldo)} masuk saldo pelanggan.`;
    /* PEMBAYARAN KURANG / CICILAN (permintaan user 20 Des 2026: "tagihan prinsipnya bisa
       pembayaran kurang dan bisa di partial ke bulan berikutnya"). Sisa TIDAK dipindahkan ke
       bulan lain dan TIDAK dihapus: tetap menempel di tagihan bulan ini dengan status
       `sebagian`, dan bisa dicicil kapan saja lewat halaman Kasir yang sama. */
    if (sisaSesudah > 0 && hasil.saldo <= 0) {
      pesan += ` Dibayar sebagian — sisa ${h.rupiah(sisaSesudah)} tetap di tagihan ${h.bulanLabel(t.bulan)}`
        + ' (status: sebagian) dan bisa dicicil kapan saja.';
    }
    req.flashSimpan('sukses', pesan);
  } catch (e) {
    req.flashSimpan('galat', e.message);
  }
  res.redirect(`${req.BASE}/tagihan/${t.id}`);
});

// Pakai saldo lebih bayar pelanggan untuk melunasi tagihan ini (dan tagihan terlama lainnya)
router.post('/tagihan/:id/pakai-saldo', requireLogin, requireRole(...JURU), (req, res) => {
  const t = ambilTagihan(req, req.params.id);
  if (!t) return res.status(404).render('404', { judul: 'Tagihan tidak ditemukan' });
  try {
    const hasil = T.pakaiSaldo(t.pelanggan_id, req.user);
    if (!hasil.dipakai) {
      req.flashSimpan('galat', 'Pelanggan ini tidak punya saldo lebih bayar.');
    } else {
      audit.catat(req, 'SALDO_DIPAKAI', `${t.nama_pelanggan} ${h.rupiah(hasil.dipakai)}`);
      req.flashSimpan('sukses', `Saldo ${h.rupiah(hasil.dipakai)} dipakai untuk ${hasil.tagihan.length} tagihan. Sisa saldo ${h.rupiah(hasil.sisaSaldo)}.`);
    }
  } catch (e) {
    req.flashSimpan('galat', e.message);
  }
  res.redirect(`${req.BASE}/tagihan/${t.id}`);
});

router.post('/tagihan/:id/potongan', requireLogin, requireRole('admin'), (req, res) => {
  const t = ambilTagihan(req, req.params.id);
  if (!t) return res.status(404).render('404', { judul: 'Tagihan tidak ditemukan' });
  const potongan = h.angka(req.body.potongan);
  db.prepare('UPDATE tagihan SET potongan = ?, status = ? WHERE id = ?')
    .run(potongan, T.statusDari(t.nominal, potongan, t.dibayar), t.id);
  audit.catat(req, 'TAGIHAN_POTONGAN', `${t.nomor}: potongan ${h.rupiah(potongan)}`);
  req.flashSimpan('sukses', `Potongan ${h.rupiah(potongan)} disimpan.`);
  res.redirect(`${req.BASE}/tagihan/${t.id}`);
});

router.post('/tagihan/:id/hapus', requireLogin, requireRole('admin'), (req, res) => {
  const t = ambilTagihan(req, req.params.id);
  if (!t) return res.status(404).render('404', { judul: 'Tagihan tidak ditemukan' });
  if (Number(t.dibayar) > 0) {
    req.flashSimpan('galat', 'Tagihan sudah ada pembayarannya. Batalkan pembayarannya lebih dulu.');
    return res.redirect(`${req.BASE}/tagihan/${t.id}`);
  }
  db.prepare('DELETE FROM tagihan WHERE id = ?').run(t.id);
  audit.catat(req, 'TAGIHAN_HAPUS', `${t.nomor || t.bulan} ${t.nama_pelanggan}`);
  req.flashSimpan('sukses', 'Tagihan dihapus.');
  res.redirect(`${req.BASE}/tagihan?bulan=${t.bulan}`);
});

// Halaman cetak invoice (tanpa tata letak aplikasi)
router.get('/tagihan/:id/cetak', requireLogin, requireRole(...JURU), (req, res) => {
  const t = ambilTagihan(req, req.params.id);
  if (!t) return res.status(404).render('404', { judul: 'Tagihan tidak ditemukan' });
  res.render('tagihan/cetak', { judul: `Invoice ${t.nomor}`, t, set: set.semua() });
});

// ---- Daftar pembayaran (kasir) ----
router.get('/pembayaran', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const dari = String(req.query.dari || '').trim();
  const sampai = String(req.query.sampai || '').trim();
  const where = ['1=1']; const param = [];
  if (q) { where.push('(p.nama LIKE ? OR p.kode LIKE ? OR pb.ref LIKE ?)'); param.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (dari) { where.push('pb.tanggal >= ?'); param.push(dari); }
  if (sampai) { where.push('pb.tanggal <= ?'); param.push(sampai); }
  const rows = db.prepare(`SELECT pb.*, p.nama AS nama_pelanggan, p.kode AS kode_pelanggan, t.bulan, t.nomor AS nomor_tagihan
      FROM pembayaran pb LEFT JOIN pelanggan p ON p.id = pb.pelanggan_id LEFT JOIN tagihan t ON t.id = pb.tagihan_id
      WHERE ${where.join(' AND ')} ORDER BY pb.id DESC LIMIT 300`).all(...param);
  const total = rows.reduce((s, r) => s + Number(r.nominal || 0), 0);
  const hariIni = db.prepare(`SELECT COALESCE(SUM(nominal),0) AS total, COUNT(*) AS jumlah FROM pembayaran
      WHERE tanggal = date('now','localtime')`).get();
  const pelangganList = db.prepare('SELECT id, kode, nama FROM pelanggan ORDER BY nama').all();
  const belumBayar = db.prepare(`SELECT t.*, p.nama AS nama_pelanggan, ${T.SISA_SQL} AS sisa
      FROM tagihan t LEFT JOIN pelanggan p ON p.id = t.pelanggan_id
      WHERE ${T.BELUM_SQL} ORDER BY t.jatuh_tempo ASC LIMIT 100`).all();
  res.render('tagihan/pembayaran', {
    // Judul "Riwayat Pembayaran" (permintaan user 18 Des 2026: "di beranda pembayaran ganti
    // namanya dengan riwayat pembayaran dan isi menu catat bayar di hapus karna sudah ada di
    // tagihan"). Form kasir di view hanya dirender untuk operator.
    judul: 'Riwayat Pembayaran', rows, q, dari, sampai, total, hariIni, pelangganList, belumBayar,
    saldoKas: require('../lib/statistik').saldoKas(),
  });
});

router.post('/pembayaran/catat', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const pelangganId = Number(req.body.pelanggan_id);
  const pel = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelangganId);
  if (!pel) {
    req.flashSimpan('galat', 'Pelanggan tidak ditemukan.');
    return res.redirect(`${req.BASE}/pembayaran`);
  }
  try {
    const hasil = T.bayar({
      pelangganId, nominal: h.angka(req.body.nominal), bulan: String(req.body.bulan || '').trim() || null,
      metode: String(req.body.metode || 'tunai'), keterangan: String(req.body.keterangan || '').trim(), user: req.user,
    });
    audit.catat(req, 'PEMBAYARAN', `${pel.nama} ${h.rupiah(hasil.nominal)} (${hasil.ref})`);
    let pesan = `Pembayaran ${h.rupiah(hasil.nominal)} dari ${pel.nama} dicatat (ref ${hasil.ref}).`;
    if (hasil.saldo > 0) pesan += ` Kelebihan ${h.rupiah(hasil.saldo)} masuk saldo pelanggan.`;
    // Bila ada tagihan yang masih bersisa, sebutkan (pembayaran sebagian = cicilan).
    const sisa = db.prepare(`SELECT COALESCE(SUM(${T.SISA_SQL}),0) AS s FROM tagihan t
        WHERE t.pelanggan_id = ? AND ${T.BELUM_SQL}`).get(pelangganId).s;
    if (Number(sisa) > 0) pesan += ` Sisa tunggakan ${h.rupiah(sisa)} (bisa dicicil kapan saja di menu Tagihan → Kasir).`;
    req.flashSimpan('sukses', pesan);
  } catch (e) {
    req.flashSimpan('galat', e.message);
  }
  res.redirect(`${req.BASE}/pembayaran`);
});

router.post('/pembayaran/:id/batal', requireLogin, requireRole('admin'), (req, res) => {
  try {
    const row = T.batal(Number(req.params.id), req.user);
    audit.catat(req, 'PEMBAYARAN_BATAL', `${row.ref} ${h.rupiah(row.nominal)}`);
    req.flashSimpan('sukses', `Pembayaran ${row.ref} dibatalkan; tagihan dihitung ulang.`);
  } catch (e) {
    req.flashSimpan('galat', e.message);
  }
  res.redirect(req.get('referer') || `${req.BASE}/pembayaran`);
});

router.get('/pembayaran/export', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const rows = db.prepare(`SELECT pb.ref, pb.tanggal, p.kode, p.nama AS nama_pelanggan, pb.nominal, pb.metode, pb.petugas
      FROM pembayaran pb LEFT JOIN pelanggan p ON p.id = pb.pelanggan_id ORDER BY pb.id DESC LIMIT 5000`).all();
  const csv = h.tulisCsv(rows, ['ref', 'tanggal', 'kode', 'nama_pelanggan', 'nominal', 'metode', 'petugas'], h.pemisahDari(req.query.pemisah));
  audit.catat(req, 'EXPORT_PEMBAYARAN', `${rows.length} baris`);
  res.type('text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="pembayaran-${h.tanggalHariIni()}.csv"`);
  res.send('\uFEFF' + csv);
});

module.exports = router;
