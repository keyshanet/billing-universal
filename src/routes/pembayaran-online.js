'use strict';
/**
 * HALAMAN BAYAR ONLINE (publik, tanpa login) + verifikasi oleh admin.
 *
 * Token halaman dihitung sendiri (HMAC) supaya pelanggan tidak bisa menebak tagihan
 * orang lain: `token = id + '.' + hmac(id)` — bukan id berurutan yang bisa diubah-ubah.
 *
 * Alur:
 *   1. Pelanggan membuka /bayar → mencari tagihannya (nomor invoice / kode / nomor WA).
 *   2. Halaman tagihan → "Bayar online" (manual: transfer + unggah bukti; gateway: tautan).
 *   3. Pembayaran manual diverifikasi admin di /pembayaran-online; gateway lewat callback.
 *      Khusus Duitku, pelanggan MEMILIH SENDIRI metodenya (QRIS/VA/e-wallet) di halaman
 *      tagihan: daftar metode aktif diminta ke Duitku (`GB.metodeDuitku()`), lalu kode metode
 *      yang dipilih dikirim saat membuat transaksi.
 *   4. Semua jalur memanggil `gateway-bayar.selesaikan()` → `tagihan.bayar()` (satu jalur uang).
 */
const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const db = require('../db');
const set = require('../lib/settings');
const h = require('../lib/helpers');
const audit = require('../lib/audit');
const T = require('../lib/tagihan');
const GB = require('../lib/gateway-bayar');
const media = require('../lib/media');
const Notif = require('../lib/notifikasi');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();
const unggah = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } });

/* ------------------------------------------------------------------- token */

function kunciToken() {
  return String(set.ambil('sidik_instalasi', '') || set.ambil('api_token', '') || 'billing-universal');
}

function tokenTagihan(id) {
  const dasar = String(id);
  const tanda = crypto.createHmac('sha256', kunciToken()).update(`tagihan:${dasar}`).digest('hex').slice(0, 24);
  return `${dasar}.${tanda}`;
}

function bacaToken(token) {
  const m = String(token || '').match(/^(\d+)\.([a-f0-9]{24})$/i);
  if (!m) return null;
  if (tokenTagihan(m[1]) !== String(token)) return null;
  return Number(m[1]);
}

/**
 * Alamat publik aplikasi untuk satu permintaan (tanpa garis miring akhir).
 * Duitku membutuhkan URL callback & URL kembali yang bisa dijangkau dari internet; alamat
 * ini dibentuk dari host permintaan + awalan subpath platform (`req.BASE`), jadi tetap benar
 * di alamat platform maupun domain sendiri.
 */
function alamatPublik(req) {
  const dasar = `${req.protocol}://${req.get('host') || ''}`;
  return `${dasar}${req.BASE || ''}`.replace(/\/+$/, '');
}

function tagihanPublik(id) {
  return db.prepare(`SELECT t.*, p.nama AS nama_pelanggan, p.kode AS kode_pelanggan, p.no_wa, p.alamat,
        pk.nama AS nama_paket, ${T.TOTAL_SQL} AS total, ${T.SISA_SQL} AS sisa
      FROM tagihan t LEFT JOIN pelanggan p ON p.id = t.pelanggan_id LEFT JOIN paket pk ON pk.id = t.paket_id
      WHERE t.id = ?`).get(Number(id));
}

/** Cari tagihan belum lunas berdasarkan nomor invoice, kode pelanggan, atau nomor WA. */
function cariTagihan(q) {
  const cari = String(q || '').trim();
  if (!cari) return [];
  const dasar = `SELECT t.*, p.nama AS nama_pelanggan, p.kode AS kode_pelanggan, pk.nama AS nama_paket,
      ${T.TOTAL_SQL} AS total, ${T.SISA_SQL} AS sisa
    FROM tagihan t LEFT JOIN pelanggan p ON p.id = t.pelanggan_id LEFT JOIN paket pk ON pk.id = t.paket_id
    WHERE ${T.BELUM_SQL}`;
  if (/^INV-/i.test(cari)) {
    return db.prepare(`${dasar} AND upper(t.nomor) = upper(?) ORDER BY t.bulan DESC LIMIT 20`).all(cari);
  }
  const kandidat = db.prepare(`${dasar} AND (upper(p.kode) = upper(?) OR upper(t.nomor) = upper(?)) ORDER BY t.bulan DESC LIMIT 20`).all(cari, cari);
  if (kandidat.length) return kandidat;
  // Nomor WhatsApp: cocokkan lewat varian nomor (62/0/8…).
  const semua = db.prepare(`${dasar} AND COALESCE(TRIM(p.no_wa),'') <> '' ORDER BY t.bulan DESC LIMIT 200`).all();
  return semua.filter((t) => h.nomorSama(t.no_wa, cari));
}

/* --------------------------------------------------------------- halaman publik */

router.get('/bayar', (req, res) => {
  const q = String(req.query.q || '').trim();
  const hasil = q ? cariTagihan(q) : [];
  res.render('bayar/index', {
    judul: 'Bayar Tagihan', q, hasil, aktif: GB.siap(), konfig: GB.konfig(),
    tokenTagihan,
    pesan: String(req.query.pesan || '').slice(0, 300),
  });
});

router.get('/bayar/t/:token', async (req, res) => {
  const id = bacaToken(req.params.token);
  const t = id ? tagihanPublik(id) : null;
  if (!t) return res.status(404).render('bayar/tidak-ada', { judul: 'Tagihan tidak ditemukan' });
  const transaksi = db.prepare("SELECT * FROM bayar_online WHERE tagihan_id = ? ORDER BY id DESC LIMIT 5").all(t.id);
  const konfig = GB.konfig();
  // Duitku: tampilkan daftar metode AKTIF milik akun ini supaya pelanggan memilih sendiri.
  // Gagal membaca daftar bukan alasan menutup halaman — tombol bayar tetap ada (metode bawaan).
  const metode = konfig.penyedia === 'duitku' && GB.siap() ? await GB.metodeDuitku() : [];
  res.render('bayar/detail', {
    judul: `Tagihan ${t.nomor || t.bulan}`, t, transaksi,
    konfig, aktif: GB.siap(), token: req.params.token, metode,
    pesan: String(req.query.pesan || '').slice(0, 300),
  });
});

router.post('/bayar/t/:token/buat', async (req, res) => {
  const id = bacaToken(req.params.token);
  const kembali = `${req.BASE}/bayar/t/${encodeURIComponent(req.params.token)}`;
  const t = id ? tagihanPublik(id) : null;
  if (!t) return res.status(404).render('bayar/tidak-ada', { judul: 'Tagihan tidak ditemukan' });
  if (Number(t.sisa) <= 0) {
    return res.redirect(`${kembali}?pesan=${encodeURIComponent('Tagihan ini sudah lunas.')}`);
  }
  const pel = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(t.pelanggan_id);
  const konfig = GB.konfig();
  // Metode Duitku yang dipilih pelanggan DIVALIDASI dulu: hanya kode pendek alfanumerik, dan
  // bila daftar metode aktif sudah terbaca, pilihannya harus ada di daftar itu. Jangan pernah
  // mengirim teks bebas dari pelanggan ke API gateway.
  let metode = '';
  if (konfig.penyedia === 'duitku') {
    const pilih = String(req.body.metode || '').trim().toUpperCase();
    const daftar = await GB.metodeDuitku();
    if (pilih && /^[A-Z0-9]{1,8}$/.test(pilih) && (!daftar.length || daftar.some((m) => m.kode === pilih))) {
      metode = pilih;
    } else if (daftar.length) {
      return res.redirect(`${kembali}?pesan=${encodeURIComponent('Silakan pilih metode pembayaran lebih dulu.')}`);
    }
  }
  const hasil = await GB.buatTransaksi({
    tagihan: t, pelanggan: pel, metode, publik: alamatPublik(req),
    kembali: `/bayar/t/${encodeURIComponent(req.params.token)}`,
  });
  if (!hasil.ok) {
    return res.redirect(`${kembali}?pesan=${encodeURIComponent(hasil.pesan)}`);
  }
  audit.sistem('BAYAR_ONLINE_BUAT', `${t.nomor || t.bulan} (${pel.nama}) ${hasil.penyedia} ${hasil.kode}${metode ? ' ' + metode : ''}`);
  if (hasil.tautan) return res.redirect(hasil.tautan);
  return res.redirect(`${kembali}?pesan=${encodeURIComponent('Silakan transfer, lalu unggah bukti pembayaran di halaman ini.')}`);
});

router.post('/bayar/t/:token/bukti', unggah.single('bukti'), async (req, res) => {
  const id = bacaToken(req.params.token);
  const kembali = `${req.BASE}/bayar/t/${encodeURIComponent(req.params.token)}`;
  const t = id ? tagihanPublik(id) : null;
  if (!t) return res.status(404).render('bayar/tidak-ada', { judul: 'Tagihan tidak ditemukan' });
  if (!req.file) return res.redirect(`${kembali}?pesan=${encodeURIComponent('Berkas bukti belum dipilih.')}`);
  let url;
  try {
    const simpan = await media.simpanBerkas(req.file, { base: req.BASE });
    url = simpan.url;
  } catch (e) {
    return res.redirect(`${kembali}?pesan=${encodeURIComponent(`Gagal mengunggah bukti: ${e.message}`)}`);
  }
  const ada = db.prepare(`SELECT * FROM bayar_online WHERE tagihan_id = ? AND status = 'menunggu' ORDER BY id DESC LIMIT 1`).get(t.id);
  if (ada) {
    db.prepare('UPDATE bayar_online SET bukti_url = ?, keterangan = ? WHERE id = ?')
      .run(url, String(req.body.catatan || '').slice(0, 300) || null, ada.id);
  } else {
    db.prepare(`INSERT INTO bayar_online (tagihan_id, pelanggan_id, kode, penyedia, nominal, status, bukti_url, keterangan)
        VALUES (?, ?, ?, 'manual', ?, 'menunggu', ?, ?)`)
      .run(t.id, t.pelanggan_id, GB.kodeBaru(), h.angka(t.sisa), url, String(req.body.catatan || '').slice(0, 300) || null);
  }
  Notif.tambah({
    jenis: 'pembayaran',
    judul: 'Bukti pembayaran baru diunggah',
    isi: `${t.nama_pelanggan || 'Pelanggan'} — ${t.nomor || t.bulan} (${h.rupiah(t.sisa)}). Menunggu verifikasi.`,
    tautan: '/pembayaran-online',
  });
  audit.sistem('BAYAR_ONLINE_BUKTI', `${t.nomor || t.bulan} oleh ${t.nama_pelanggan}: ${url}`);
  return res.redirect(`${kembali}?pesan=${encodeURIComponent('Bukti terkirim. Pembayaran akan diverifikasi admin.')}`);
});

/* ------------------------------------------------------------ verifikasi admin */

router.get('/pembayaran-online', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const status = ['menunggu', 'lunas', 'batal'].includes(req.query.status) ? req.query.status : 'menunggu';
  const rows = db.prepare(`SELECT b.*, t.nomor, t.bulan, p.nama AS nama_pelanggan, p.kode AS kode_pelanggan
      FROM bayar_online b LEFT JOIN tagihan t ON t.id = b.tagihan_id LEFT JOIN pelanggan p ON p.id = b.pelanggan_id
      WHERE b.status = ? ORDER BY b.id DESC LIMIT 300`).all(status);
  res.render('bayar/admin', {
    judul: 'Pembayaran Online', rows, status,
    ringkas: {
      menunggu: db.prepare("SELECT COUNT(*) AS n FROM bayar_online WHERE status = 'menunggu'").get().n,
      lunas: db.prepare("SELECT COUNT(*) AS n FROM bayar_online WHERE status = 'lunas'").get().n,
      batal: db.prepare("SELECT COUNT(*) AS n FROM bayar_online WHERE status = 'batal'").get().n,
    },
    aktif: GB.siap(), konfig: GB.konfig(),
  });
});

router.post('/pembayaran-online/:id/lunas', requireLogin, requireRole('admin'), (req, res) => {
  const b = db.prepare('SELECT * FROM bayar_online WHERE id = ?').get(Number(req.params.id));
  if (!b) {
    req.flashSimpan('galat', 'Transaksi tidak ditemukan.');
    return res.redirect(`${req.BASE}/pembayaran-online`);
  }
  const hasil = GB.selesaikan(b.kode, { keterangan: `Diverifikasi ${req.user.nama}` });
  audit.catat(req, 'BAYAR_ONLINE_VERIFIKASI', `${b.kode}: ${hasil.pesan}`);
  req.flashSimpan(hasil.ok ? 'sukses' : 'galat', hasil.pesan);
  res.redirect(`${req.BASE}/pembayaran-online`);
});

router.post('/pembayaran-online/:id/batal', requireLogin, requireRole('admin'), (req, res) => {
  const b = db.prepare('SELECT * FROM bayar_online WHERE id = ?').get(Number(req.params.id));
  if (!b) {
    req.flashSimpan('galat', 'Transaksi tidak ditemukan.');
    return res.redirect(`${req.BASE}/pembayaran-online`);
  }
  GB.tandaiBatal(b.kode, `Dibatalkan ${req.user.nama}`);
  audit.catat(req, 'BAYAR_ONLINE_BATAL', b.kode);
  req.flashSimpan('sukses', 'Transaksi dibatalkan.');
  res.redirect(`${req.BASE}/pembayaran-online`);
});

module.exports = router;
module.exports.tokenTagihan = tokenTagihan;
module.exports.bacaToken = bacaToken;
