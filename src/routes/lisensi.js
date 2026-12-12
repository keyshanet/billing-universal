'use strict';
/**
 * LISENSI INSTALASI INI (sisi pembeli).
 *
 * Penjualan lisensi TIDAK lagi ada di aplikasi ini (permintaan user 17 Des 2026:
 * "hapus SEMUA panel pemilik … sisakan lisensi pembeli saja"). Penerbitan kode, perpanjangan,
 * pembeli terpusat, dan pembayaran lisensi semuanya dikelola aplikasi TERPISAH
 * `lisensi-7x4q` (server lisensi milik penjual) — lihat AGENTS.md bagian
 * "SERVER LISENSI TERPISAH".
 *
 * Yang tersisa di sini hanya kebutuhan instalasi pembeli:
 *   1. halaman `/lisensi` — status masa berlaku, aktivasi kode, mode lisensi;
 *   2. `/lisensi/aktifkan` + `/lisensi/cek-sekarang` — bicara ke server lisensi;
 *   3. halaman terkunci `/lisensi-berakhir` (dipakai penjaga lisensi);
 *   4. `/lisensi-bayar` — perpanjangan LOKAL. Browser pembeli TIDAK pernah diarahkan ke
 *      alamat server lisensi: server aplikasi ini meminta tagihan lewat API server-ke-server
 *      (`Lisensi.perpanjangLewatServer`) lalu pembeli hanya melihat tautan gateway.
 *
 * JANGAN menambahkan kembali rute penjualan (`/pemilik*`), callback gateway lisensi
 * (`/callback/tripay|duitku`), atau tabel/tagihan lisensi lokal. Semuanya sudah dipindah.
 */
const express = require('express');
const set = require('../lib/settings');
const h = require('../lib/helpers');
const Lisensi = require('../lib/lisensi');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();

/* ------------------------------------------------- halaman aktivasi (pembeli) */

router.get('/lisensi', (req, res) => {
  res.render('lisensi/index', {
    judul: 'Lisensi Aplikasi',
    lisensi: Lisensi.status(),
    milikSendiri: Lisensi.milikSendiri(),
    sidik: Lisensi.sidikApp(),
    gatewaySiap: require('../lib/gateway-bayar').siap(),
    gatewayJenis: require('../lib/gateway-bayar').konfig().penyedia,
  });
});

// Simpan pengaturan lisensi instalasi ini (mode, alamat server, uji coba) — khusus admin.
router.post('/lisensi/simpan', requireLogin, requireRole('admin'), async (req, res) => {
  const mode = String(req.body.mode || 'mati');
  if (!Lisensi.MODE.includes(mode)) {
    req.flashSimpan('galat', 'Mode lisensi tidak dikenali.');
    return res.redirect(`${req.BASE}/lisensi`);
  }
  const isi = {
    lisensi_mode: mode,
    // Instalasi milik penjual sendiri: uji coba & kunci lisensi tidak berlaku (lihat
    // `Lisensi.milikSendiri()`). Tanpa ini, server kantor penjual ikut menampilkan uji coba.
    lisensi_milik_sendiri: String(req.body.milik_sendiri || '') === '1' ? '1' : '0',
    // Alamat server lisensi TIDAK ditampilkan ke pembeli, jadi kolom itu biasanya dikirim
    // kosong: kosong = jangan ubah (jangan sampai alamat yang sudah benar ikut terhapus).
    ...(String(req.body.lisensi_url || '').trim()
      ? { lisensi_url: String(req.body.lisensi_url).trim().replace(/\/+$/, '') }
      : {}),
    lisensi_harga: String(h.angka(req.body.harga) || 200000),
    lisensi_masa_bulan: String(Math.max(1, Number(req.body.masa_bulan) || 12)),
    lisensi_tenggang_hari: String(Math.max(0, Number(req.body.tenggang) || 0)),
    lisensi_uji_hari: String(Math.max(1, Math.min(365, Number(req.body.uji_hari) || 14))),
  };
  // Tombol "mulai ulang uji coba" (sengaja terpisah & dicatat) — dipakai penjual saat menguji
  // alur pembeli. Jangan mengosongkan tanggal uji pada setiap penyimpanan biasa.
  if (String(req.body.uji_reset || '') === '1') isi.lisensi_uji_mulai = '';
  set.simpan(isi);
  require('../lib/audit').catat(req, 'LISENSI_PENGATURAN', `mode ${mode}${isi.lisensi_uji_mulai === '' ? ' (uji coba dimulai ulang)' : ''}`);
  req.flashSimpan('sukses', `Pengaturan lisensi disimpan (mode: ${mode}).`);
  res.redirect(`${req.BASE}/lisensi`);
});

// Aktivasi/pemeriksaan kode lisensi di instalasi ini.
router.post('/lisensi/aktifkan', async (req, res) => {
  const kode = String(req.body.kode || '').trim();
  // Alamat server lisensi boleh diisi langsung dari halaman terkunci (bila penjual mengirim
  // alamat baru). Kosong = alamat tersimpan dipakai apa adanya.
  const server = String(req.body.server || '').trim();
  if (server) set.simpan({ lisensi_url: server.replace(/\/+$/, '') });
  const hasil = await Lisensi.aktifkan(kode);
  const audit = require('../lib/audit');
  if (req.user) audit.catat(req, 'LISENSI_AKTIVASI', `${kode}: ${hasil.pesan}`);
  else audit.sistem('LISENSI_AKTIVASI', `${kode}: ${hasil.pesan}`);
  req.flashSimpan(hasil.ok ? 'sukses' : 'galat', hasil.pesan);
  res.redirect(`${req.BASE}/lisensi`);
});

router.post('/lisensi/cek-sekarang', async (req, res) => {
  const hasil = await Lisensi.hubungiServer({ aksi: 'cek' });
  req.flashSimpan(hasil.ok ? 'sukses' : 'galat', hasil.pesan);
  res.redirect(`${req.BASE}/lisensi`);
});

/* ------------------------------------------------ halaman terkunci & perpanjangan */

// Halaman "akun berakhir" (dipakai penjaga lisensi).
router.get('/lisensi-berakhir', (req, res) => {
  res.render('lisensi/berakhir', { judul: 'Akun berakhir', lisensi: Lisensi.status() });
});

/**
 * Apakah instalasi ini PEMBELI yang memakai SERVER LISENSI TERPISAH?
 *
 * Alamat server lisensi hanya diketahui pemilik, jadi halaman perpanjangan TIDAK mengarahkan
 * browser ke sana (alamatnya akan terlihat di kolom alamat). Aplikasi ini meminta tagihan ke
 * server lisensi lewat API server-ke-server lalu pembeli hanya melihat tautan gateway.
 */
function pakaiServerLisensi() {
  if (Lisensi.mode() !== 'pembeli') return false;     // penjual / tanpa lisensi / uji coba
  return Boolean(Lisensi.alamatServer());
}

router.get('/lisensi-bayar', (req, res) => {
  if (!pakaiServerLisensi()) {
    req.flashSimpan('galat', 'Perpanjangan lisensi diatur penjual. Hubungi penjual aplikasi untuk memperpanjang.');
    return res.redirect(`${req.BASE}/lisensi`);
  }
  res.render('lisensi/perpanjang', {
    judul: 'Perpanjang Lisensi',
    lisensi: Lisensi.status(),
    kode: String(set.ambil('lisensi_kode', '') || ''),
    harga: h.angka(set.ambil('lisensi_harga', 200000)) || 200000,
    masaBulan: Math.max(1, Number(set.ambil('lisensi_masa_bulan', 12)) || 12),
    sampai: String(set.ambil('lisensi_berlaku_sampai', '') || ''),
    namaPembeli: String(set.ambil('lisensi_nama_pembeli', '') || ''),
  });
});

// Minta tagihan perpanjangan ke server lisensi (server-ke-server) lalu arahkan ke gateway.
router.post('/lisensi-bayar/buat', async (req, res) => {
  if (!pakaiServerLisensi()) {
    req.flashSimpan('galat', 'Perpanjangan lisensi diatur penjual. Hubungi penjual aplikasi.');
    return res.redirect(`${req.BASE}/lisensi`);
  }
  const hasil = await Lisensi.perpanjangLewatServer({ masaBulan: req.body.masa_bulan });
  if (!hasil.ok) {
    req.flashSimpan('galat', hasil.pesan);
    return res.redirect(`${req.BASE}/lisensi-bayar`);
  }
  // Ada tautan gateway → pembeli langsung ke penyedia pembayaran (bukan ke server lisensi).
  if (hasil.tautan) return res.redirect(hasil.tautan);
  req.flashSimpan('sukses', hasil.pesan || 'Tagihan dibuat. Menunggu konfirmasi penjual.');
  res.redirect(`${req.BASE}/lisensi-bayar/selesai?ref=${encodeURIComponent(String(hasil.ref || ''))}`);
});

// Halaman setelah kembali dari gateway (status diambil dari server lisensi).
router.get('/lisensi-bayar/selesai', async (req, res) => {
  const ref = String(req.query.ref || '').trim();
  if (!pakaiServerLisensi()) return res.redirect(`${req.BASE}/lisensi`);
  const hasil = ref ? await Lisensi.statusTagihanServer(ref) : { ok: false, pesan: 'Nomor tagihan kosong.' };
  const bayar = hasil.ok ? {
    ref: hasil.ref, status: hasil.status, nominal: hasil.nominal, masa_bulan: hasil.masa_bulan,
    kode: hasil.kode, created_at: '-', dibayar_at: null, tautan_bayar: null,
  } : null;
  res.render('lisensi/selesai', {
    judul: 'Status Pembayaran',
    bayar,
    lis: hasil.ok ? { pemilik: String(set.ambil('lisensi_nama_pembeli', '') || ''), sampai: hasil.sampai } : null,
    ref,
    pesanServer: hasil.pesan || '',
  });
});

/** Pemeriksaan berkala lisensi instalasi ini (dipakai server.js). */
async function cekBerkala() {
  if (Lisensi.mode() !== 'pembeli') return { ok: false, pesan: 'Bukan instalasi berlisensi.' };
  const st = Lisensi.status();
  const perlu = st.keadaan === 'berakhir' || st.keadaan === 'tidak_terjangkau' || st.keadaan === 'belum_aktif'
    || (st.sisaHari !== null && st.sisaHari <= 7)
    || (String(set.ambil('lisensi_cek_terakhir', '') || '') !== Lisensi.tanggalHariIni());
  if (!perlu) return { ok: true, pesan: 'Belum perlu diperiksa.' };
  return Lisensi.hubungiServer({ aksi: 'cek' });
}

module.exports = router;
module.exports.cekBerkala = cekBerkala;
