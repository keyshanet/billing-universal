'use strict';
/**
 * Lisensi aplikasi + panel pemilik + halaman perpanjangan (pembayaran otomatis).
 *
 * Alur jual-beli tahunan:
 *   1. Pemilik (penjual) membuat akun/lisensi pembeli di panel `/pemilik` → dapat KODE LISENSI.
 *   2. Pembeli memasukkan kode di aplikasinya (Pengaturan → Lisensi atau halaman terkunci).
 *      Aplikasi pembeli menghubungi server lisensi (`lisensi_url`) → masa berlaku tersimpan.
 *   3. Aplikasi pembeli mengecek ulang berkala. Bila masa berlaku habis → login diblokir,
 *      hanya halaman "akun berakhir" + tombol perpanjang yang tampil (data tetap aman).
 *   4. Pembeli membayar lewat gateway → callback menandai lunas → masa berlaku diperpanjang
 *      otomatis di server lisensi → aplikasi pembeli kembali terbuka pada pemeriksaan berikutnya.
 */
const express = require('express');
const db = require('../db');
const set = require('../lib/settings');
const h = require('../lib/helpers');
const audit = require('../lib/audit');
const Lisensi = require('../lib/lisensi');
const Gateway = require('../lib/gateway');
const { requireLogin, requireRole } = require('../middleware/auth');
const { hashPassword } = require('../lib/password');
const Tenant = require('../middleware/tenant');

const router = express.Router();

/**
 * Tagihan & pembayaran LISENSI selalu milik PENYEDIA (database utama), walaupun halamannya
 * dibuka dari alamat pembeli terpusat (`/t/<kode>/lisensi-bayar`). Tanpa ini, kredensial
 * payment gateway yang dibaca adalah milik database pembeli (kosong) sehingga pembeli tidak
 * bisa memperpanjang sendiri. Callback gateway juga harus dijalankan di konteks utama supaya
 * tanda tangannya diverifikasi dengan kunci penyedia.
 */
const JALUR_UTAMA = ['/lisensi-bayar', '/callback'];
function konteksUtama(req, res, next) {
  if (!req.tenant) return next();
  return db.jalankanDalam(db.KODE_UTAMA, () => next());
}
router.use(JALUR_UTAMA, konteksUtama);

function bagian(pesan) {
  return { judul: 'Lisensi', lisensi: Lisensi.status(), pemilik: Lisensi.ringkasPemilik(), pesan };
}

/* ------------------------------------------------- halaman aktivasi (pembeli) */

router.get('/lisensi', (req, res) => {
  const daftar = db.prepare('SELECT * FROM lisensi ORDER BY id DESC LIMIT 20').all();
  res.render('lisensi/index', {
    judul: 'Lisensi Aplikasi',
    lisensi: Lisensi.status(),
    milikSendiri: Lisensi.milikSendiri(),
    sidik: Lisensi.sidikApp(),
    catatan: daftar,
    gatewaySiap: Gateway.siap(),
    gatewayJenis: Gateway.konfig().jenis,
    urlApp: `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host') || 'localhost'}${req.BASE}`,
  });
});

// Simpan pengaturan lisensi (mode, alamat server, kode) — khusus admin.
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
    // Penghapusan yang disengaja memakai centang `lisensi_url_kosong` (khusus pemilik).
    ...(String(req.body.lisensi_url || '').trim()
      ? { lisensi_url: String(req.body.lisensi_url).trim().replace(/\/+$/, '') }
      : {}),
    ...(String(req.body.lisensi_url_kosong || '') === '1' ? { lisensi_url: '' } : {}),
    lisensi_harga: String(h.angka(req.body.harga) || 200000),
    lisensi_masa_bulan: String(Math.max(1, Number(req.body.masa_bulan) || 12)),
    lisensi_tenggang_hari: String(Math.max(0, Number(req.body.tenggang) || 0)),
    lisensi_uji_hari: String(Math.max(1, Math.min(365, Number(req.body.uji_hari) || 14))),
  };
  // Tombol "mulai ulang uji coba" (sengaja terpisah & dicatat) — dipakai penjual saat menguji
  // alur pembeli. Jangan mengosongkan tanggal uji pada setiap penyimpanan biasa.
  if (String(req.body.uji_reset || '') === '1') isi.lisensi_uji_mulai = '';
  set.simpan(isi);
  audit.catat(req, 'LISENSI_PENGATURAN', `mode ${mode}${isi.lisensi_uji_mulai === '' ? ' (uji coba dimulai ulang)' : ''}`);
  req.flashSimpan('sukses', `Pengaturan lisensi disimpan (mode: ${mode}).`);
  res.redirect(`${req.BASE}/lisensi`);
});

// Aktivasi/pemeriksaan kode lisensi di instalasi ini.
router.post('/lisensi/aktifkan', async (req, res) => {
  const kode = String(req.body.kode || '').trim();
  // Alamat server lisensi boleh diisi langsung dari halaman terkunci (pembeli hasil clone).
  const server = String(req.body.server || '').trim();
  if (server) set.simpan({ lisensi_url: server.replace(/\/+$/, '') });
  const hasil = await Lisensi.aktifkan(kode);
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
 * Permintaan user 17 Des 2026: alamat server lisensi hanya diketahui pemilik, jadi
 * halaman perpanjangan pembeli TIDAK mengarahkan browser ke server lisensi (alamatnya
 * akan terlihat di kolom alamat). Sebagai gantinya, aplikasi ini meminta tagihan ke
 * server lisensi lewat API server-ke-server (`Lisensi.perpanjangLewatServer`) dan
 * mengalihkan pembeli LANGSUNG ke halaman pembayaran gateway.
 */
function pakaiServerLisensi(req) {
  if (req.tenant) return false;                       // pembeli terpusat: ditangani tenant
  if (Lisensi.mode() !== 'pembeli') return false;     // penjual / tanpa lisensi / uji coba
  return Boolean(Lisensi.alamatServer());
}

function urlPerpanjang(req) {
  // Selalu halaman LOKAL: alamat server lisensi tidak boleh muncul di tautan.
  return `${req.BASE}/lisensi-bayar?kode=${encodeURIComponent(String(set.ambil('lisensi_kode', '')))}`;
}

/**
 * Halaman perpanjangan. Bisa dibuka di instalasi pembeli (tombol "Perpanjang") maupun
 * di server lisensi pemilik dengan `?kode=…` (dibuka oleh pembeli yang ingin membayar).
 */
/**
 * Ambil tujuan perpanjangan dari sebuah kode: baris `lisensi_terbit` (pembeli pasang-sendiri)
 * ATAU baris `pembeli` di database UTAMA (model terpusat). Pembeli terpusat dinormalkan supaya
 * view bisa memakai kolom yang sama (`pemilik`, `sampai`, `harga`, `masa_bulan`).
 */
function tujuanPerpanjangan(kode) {
  const k = String(kode || '').trim();
  if (!k) return { lis: null, pembeli: null };
  const terbit = Lisensi.ambilKode(k);
  if (terbit) return { lis: terbit, pembeli: null };
  const p = db.utama.prepare('SELECT * FROM pembeli WHERE lower(kode) = lower(?)').get(k);
  if (!p) return { lis: null, pembeli: null };
  return {
    pembeli: p,
    lis: {
      id: p.id, kode: p.kode, pemilik: p.nama, nama: p.nama,
      sampai: p.sampai, status: p.status, harga: p.harga, masa_bulan: p.masa_bulan,
      terpusat: true,
    },
  };
}

router.get('/lisensi-bayar', (req, res) => {
  // Pembeli berlisensi (server lisensi terpisah): halaman sendiri, tanpa alamat penjual.
  if (pakaiServerLisensi(req)) {
    return res.render('lisensi/perpanjang', {
      judul: 'Perpanjang Lisensi',
      lisensi: Lisensi.status(),
      kode: String(set.ambil('lisensi_kode', '') || ''),
      harga: h.angka(set.ambil('lisensi_harga', 200000)) || 200000,
      masaBulan: Math.max(1, Number(set.ambil('lisensi_masa_bulan', 12)) || 12),
      sampai: String(set.ambil('lisensi_berlaku_sampai', '') || ''),
      namaPembeli: String(set.ambil('lisensi_nama_pembeli', '') || ''),
    });
  }
  // Di jalur pembeli terpusat (/t/<kode>) kodenya sudah jelas: milik TENANT itu sendiri.
  // Tanpa ini, halaman perpanjangan di instalasi pembeli terpusat tidak tahu harus
  // memperpanjang akun siapa (form-nya mati) — sudah terjadi & diperbaiki di sini.
  const kode = String(
    req.query.kode
    || (req.tenant ? req.tenant.kode : '')
    || set.ambil('lisensi_kode', '')
    || '',
  ).trim();
  const { lis, pembeli } = tujuanPerpanjangan(kode);
  const ref = String(req.query.ref || '').trim();
  const bayar = ref ? db.utama.prepare('SELECT * FROM lisensi_bayar WHERE ref = ?').get(ref) : null;
  res.render('lisensi/bayar', {
    judul: 'Perpanjang Lisensi',
    kode, lis, bayar, pembeli,
    lisensi: Lisensi.status(),
    // Harga yang tampil harus milik PEMILIK aplikasi (bukan bawaan database tenant).
    harga: h.angka((lis && lis.harga) || db.utama.prepare("SELECT nilai FROM pengaturan WHERE kunci = 'lisensi_harga'").get()?.nilai || 200000),
    masaBulan: Math.max(1, Number((lis && lis.masa_bulan) || db.utama.prepare("SELECT nilai FROM pengaturan WHERE kunci = 'lisensi_masa_bulan'").get()?.nilai || 12)),
    gatewaySiap: Gateway.siap(),
    gatewayJenis: Gateway.konfig().jenis,
    urlPerpanjang: urlPerpanjang(req),
    pesan: String(req.query.pesan || ''),
    terpusat: Boolean(pembeli),
  });
});

// Buat tagihan perpanjangan (pesanan) + tautan pembayaran gateway.
router.post('/lisensi-bayar/buat', async (req, res) => {
  if (pakaiServerLisensi(req)) {
    const hasil = await Lisensi.perpanjangLewatServer({ masaBulan: req.body.masa_bulan });
    if (!hasil.ok) {
      req.flashSimpan('galat', hasil.pesan);
      return res.redirect(`${req.BASE}/lisensi-bayar`);
    }
    // Ada tautan gateway → pembeli langsung ke penyedia pembayaran (bukan ke server lisensi).
    if (hasil.tautan) return res.redirect(hasil.tautan);
    req.flashSimpan('sukses', hasil.pesan || 'Tagihan dibuat. Menunggu konfirmasi penjual.');
    return res.redirect(`${req.BASE}/lisensi-bayar/selesai?ref=${encodeURIComponent(String(hasil.ref || ''))}`);
  }
  const kode = String(req.body.kode || (req.tenant ? req.tenant.kode : '') || '').trim();
  const tujuan = tujuanPerpanjangan(kode);
  const lis = tujuan.lis;
  if (!lis) {
    req.flashSimpan('galat', `Kode lisensi ${kode || '(kosong)'} tidak dikenali.`);
    return res.redirect(`${req.BASE}/lisensi-bayar?kode=${encodeURIComponent(kode)}`);
  }
  const masaBulan = Math.max(1, Number(req.body.masa_bulan) || Number(lis.masa_bulan) || 12);
  const nominal = h.angka(req.body.nominal) || Number(lis.harga) || h.angka(set.ambil('lisensi_harga', 200000));
  const ref = `LIS-${Date.now().toString(36).toUpperCase()}-${h.kodeAcak(4)}`;
  const targetPembeli = Boolean(tujuan.pembeli);   // perpanjangan akun pembeli terpusat

  const hasil = await Gateway.buatTransaksi({
    ref, nominal,
    keterangan: `Perpanjangan akun ${lis.kode} (${masaBulan} bulan) — ${set.ambil('nama_app', 'Billing')}`,
    email: lis.email || '', nama: lis.pemilik || lis.nama || '',
  });
  if (!hasil.ok) {
    req.flashSimpan('galat', hasil.pesan);
    return res.redirect(`${req.BASE}/lisensi-bayar?kode=${encodeURIComponent(kode)}`);
  }
  db.utama.prepare(`INSERT INTO lisensi_bayar (lisensi_id, kode, ref, nominal, masa_bulan, metode, status, tautan_bayar, keterangan)
      VALUES (?, ?, ?, ?, ?, ?, 'menunggu', ?, ?)`)
    .run(targetPembeli ? null : lis.id, lis.kode, ref, nominal, masaBulan, hasil.penyedia, hasil.tautan || null,
      `Perpanjangan ${masaBulan} bulan${targetPembeli ? ' (pembeli terpusat)' : ''}`);
  audit.sistem('LISENSI_TAGIHAN', `${lis.kode} ${h.rupiah(nominal)} (${ref}) via ${hasil.penyedia}`);
  if (hasil.tautan) return res.redirect(hasil.tautan);
  req.flashSimpan('sukses', `Tagihan ${ref} dibuat (${h.rupiah(nominal)}). Penyedia: ${hasil.penyedia}.`);
  res.redirect(`${req.BASE}/lisensi-bayar?kode=${encodeURIComponent(kode)}&ref=${ref}`);
});

// Mode uji / catat manual: tandai tagihan lunas dan perpanjang (dipakai pemilik).
router.post('/lisensi-bayar/lunas', requireLogin, requireRole('admin', 'pemilik'), (req, res) => {
  const ref = String(req.body.ref || '').trim();
  const hasil = selesaikan(ref, req.user);
  req.flashSimpan(hasil.ok ? 'sukses' : 'galat', hasil.pesan);
  res.redirect(req.get('referer') || `${req.BASE}/pemilik`);
});

// Halaman setelah kembali dari gateway.
router.get('/lisensi-bayar/selesai', async (req, res) => {
  const ref = String(req.query.ref || '').trim();
  if (pakaiServerLisensi(req)) {
    // Status tagihan diambil dari server lisensi (server-ke-server), alamatnya tetap rahasia.
    const hasil = ref ? await Lisensi.statusTagihanServer(ref) : { ok: false, pesan: 'Nomor tagihan kosong.' };
    const bayar = hasil.ok ? {
      ref: hasil.ref, status: hasil.status, nominal: hasil.nominal, masa_bulan: hasil.masa_bulan,
      kode: hasil.kode, created_at: '-', dibayar_at: null, tautan_bayar: null,
    } : null;
    return res.render('lisensi/selesai', {
      judul: 'Status Pembayaran',
      bayar,
      lis: hasil.ok ? { pemilik: String(set.ambil('lisensi_nama_pembeli', '') || ''), sampai: hasil.sampai } : null,
      ref,
      pesanServer: hasil.pesan || '',
    });
  }
  // Selalu dari database UTAMA: tagihan perpanjangan (termasuk pembeli terpusat) disimpan di sana.
  const bayar = ref ? db.utama.prepare('SELECT * FROM lisensi_bayar WHERE ref = ?').get(ref) : null;
  const tujuan = bayar ? tujuanPerpanjangan(bayar.kode) : { lis: null };
  res.render('lisensi/selesai', {
    judul: 'Status Pembayaran',
    bayar,
    lis: tujuan.lis,
    ref,
  });
});

/**
 * Menandai tagihan perpanjangan LUNAS + memperpanjang lisensi. Idempoten
 * (callback gateway bisa datang berulang) — baris yang sudah berhasil dilewati.
 */
function selesaikan(ref, user = null, mentah = null) {
  const bayar = db.utama.prepare('SELECT * FROM lisensi_bayar WHERE ref = ?').get(String(ref || '').trim());
  if (!bayar) return { ok: false, pesan: `Tagihan ${ref} tidak ditemukan.` };
  if (bayar.status === 'berhasil') return { ok: true, pesan: `Tagihan ${ref} sudah lunas sebelumnya.` };
  const lis = Lisensi.ambilTerbit(bayar.lisensi_id) || Lisensi.ambilKode(bayar.kode);
  const pembeli = lis ? null : db.utama.prepare('SELECT * FROM pembeli WHERE kode = ?').get(String(bayar.kode || '').toLowerCase());
  if (!lis && !pembeli) return { ok: false, pesan: `Tujuan perpanjangan tagihan ${ref} tidak ditemukan.` };
  const jalan = db.utama.transaction(() => {
    db.utama.prepare(`UPDATE lisensi_bayar SET status = 'berhasil', dibayar_at = datetime('now','localtime'),
        keterangan = COALESCE(?, keterangan) WHERE id = ?`).run(mentah ? `Callback: ${String(mentah).slice(0, 200)}` : null, bayar.id);
    if (lis) Lisensi.perpanjang(lis.id, bayar.masa_bulan, { keterangan: `Pembayaran ${bayar.ref}`, user });
    else perpanjangPembeli(pembeli.id, bayar.masa_bulan, { keterangan: `Pembayaran ${bayar.ref}`, user });
  });
  jalan();
  const baru = lis ? Lisensi.ambilTerbit(lis.id) : ambilPembeliId(pembeli.id);
  audit.sistem('LISENSI_LUNAS', `${bayar.kode} ${h.rupiah(bayar.nominal)} → berlaku s/d ${baru.sampai}`);
  return { ok: true, pesan: `Pembayaran ${bayar.ref} lunas. ${bayar.kode} berlaku sampai ${baru.sampai}.`, lisensi: baru };
}

/* ------------------------------------------------- pembeli (model terpusat) */

/** Daftar pembeli terpusat + status masa berlaku. */
function daftarPembeli(opsi = {}) {
  const where = ['1=1']; const param = [];
  if (opsi.q) {
    where.push('(nama LIKE ? OR kode LIKE ? OR kontak LIKE ? OR email LIKE ?)');
    const l = `%${opsi.q}%`; param.push(l, l, l, l);
  }
  if (opsi.status === 'aktif' || opsi.status === 'nonaktif') { where.push('status = ?'); param.push(opsi.status); }
  const baris = db.utama.prepare(`SELECT * FROM pembeli WHERE ${where.join(' AND ')} ORDER BY id DESC`).all(...param);
  return baris.map((p) => ({
    ...p,
    ...Tenant.statusPembeli(p),
    jumlah_pengguna: (() => {
      try {
        return db.jalankanDalam(p.kode, () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n);
      } catch (e) { return 0; }
    })(),
    jumlah_pelanggan: (() => {
      try {
        return db.jalankanDalam(p.kode, () => db.prepare('SELECT COUNT(*) AS n FROM pelanggan').get().n);
      } catch (e) { return 0; }
    })(),
  }));
}

function ambilPembeliId(id) {
  return db.utama.prepare('SELECT * FROM pembeli WHERE id = ?').get(Number(id)) || null;
}

/**
 * Perpanjang masa berlaku pembeli `bulan` bulan. Dihitung dari tanggal yang lebih akhir
 * antara hari ini dan masa berlaku sekarang (perpanjangan lebih awal tidak memotong sisa masa).
 */
function perpanjangPembeli(id, bulan = null, { keterangan = '', user = null } = {}) {
  const p = ambilPembeliId(id);
  if (!p) throw new Error('Pembeli tidak ditemukan');
  const n = Math.max(1, Number(bulan) || Number(p.masa_bulan) || 12);
  const skrg = Lisensi.tanggalHariIni();
  const sisa = Lisensi.selisihHari(p.sampai) ?? -1;
  const dasar = sisa > 0 ? p.sampai : skrg;
  const sampai = Lisensi.tambahHari(dasar, n * 30);
  db.utama.prepare("UPDATE pembeli SET sampai = ?, status = 'aktif' WHERE id = ?").run(sampai, p.id);
  audit.sistem('PEMBELI_PERPANJANG', `${p.kode} (${p.nama}) ${n} bulan → ${sampai}. ${keterangan}`.trim());
  if (user) audit.catat({ user }, 'PEMBELI_PERPANJANG', `${p.kode} → ${sampai}`);
  return db.utama.prepare('SELECT * FROM pembeli WHERE id = ?').get(p.id);
}

/* ---------------------------------------------------------------- API lisensi */

// Aktivasi pertama kali dari instalasi pembeli: mengikat kode ke sidik instalasi.
router.post('/api/lisensi/daftar', (req, res) => {
  const { kode, sidik, versi } = req.body || {};
  const hasil = Lisensi.periksaUntukAktivasi(kode, sidik, versi);
  if (hasil.ok) audit.sistem('LISENSI_AKTIVASI_API', `${hasil.lisensi.kode} dari sidik ${String(sidik).slice(0, 8)}… (v${versi || '-'})`);
  else audit.sistem('LISENSI_AKTIVASI_GAGAL', `${kode || '(kosong)'}: ${hasil.pesan}`);
  res.json(Lisensi.balasanApi(hasil));
});

// Pemeriksaan berkala dari instalasi pembeli (tidak mengubah masa berlaku).
router.post('/api/lisensi/cek', (req, res) => {
  const { kode, sidik, versi } = req.body || {};
  const hasil = Lisensi.periksaUntukAktivasi(kode, sidik, versi);
  res.json(Lisensi.balasanApi(hasil));
});

/* ---------------------------------------------------------- callback gateway */

async function terimaCallback(penyedia, req, res, mentah) {
  const verifikasi = Gateway.verifikasiCallback(penyedia, req.body, mentah, req.headers);
  if (!verifikasi.ok) {
    audit.sistem('GATEWAY_CALLBACK_DITOLAK', `${penyedia}: ${verifikasi.pesan}`);
    return res.status(401).json({ ok: false, pesan: verifikasi.pesan });
  }
  const bayar = db.prepare('SELECT * FROM lisensi_bayar WHERE ref = ?').get(String(verifikasi.ref || ''));
  if (!bayar) {
    audit.sistem('GATEWAY_CALLBACK_ASING', `${penyedia}: ref ${verifikasi.ref} tidak dikenali`);
    return res.status(404).json({ ok: false, pesan: 'Referensi tidak dikenal.' });
  }
  if (verifikasi.nominal && Number(bayar.nominal) !== Number(verifikasi.nominal)) {
    audit.sistem('GATEWAY_NOMINAL_BEDA', `${verifikasi.ref}: tagihan ${bayar.nominal} vs callback ${verifikasi.nominal}`);
  }
  if (!verifikasi.berhasil) {
    if (bayar.status === 'menunggu') {
      db.prepare("UPDATE lisensi_bayar SET status = 'batal', keterangan = ? WHERE id = ?")
        .run(`Callback ${penyedia}: ${verifikasi.mentah && verifikasi.mentah.status ? verifikasi.mentah.status : 'tidak berhasil'}`, bayar.id);
    }
    return res.json({ ok: true, pesan: 'Callback diterima (belum lunas).' });
  }
  const hasil = selesaikan(bayar.ref, null, verifikasi.mentah && verifikasi.mentah.status);
  return res.json({ ok: hasil.ok, pesan: hasil.pesan });
}

// Callback gateway: badan mentah sudah disimpan middleware di server.js (`req.rawBody`).
router.post('/callback/tripay', async (req, res) => {
  const mentah = req.rawBody || JSON.stringify(req.body || {});
  return terimaCallback('tripay', req, res, mentah);
});

// Duitku mengirim form-urlencoded; tanda tangannya memakai nilai di dalam badan (bukan mentah).
router.post('/callback/duitku', async (req, res) => terimaCallback('duitku', req, res, null));

/* ------------------------------------------------------------ panel pemilik */

router.get('/pemilik', requireLogin, requireRole('admin', 'pemilik'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = req.query.status || 'semua';
  const urlApp = `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host') || 'localhost'}${req.BASE}`;
  res.render('lisensi/pemilik', {
    judul: 'Panel Pemilik — Lisensi',
    rows: Lisensi.daftarTerbit({ q, status }),
    ringkas: Lisensi.ringkasPemilik(),
    pembeliRows: daftarPembeli({ q, status }),
    urlApp,
    q, status,
    pembayaran: db.prepare(`SELECT b.*, l.pemilik FROM lisensi_bayar b LEFT JOIN lisensi_terbit l ON l.id = b.lisensi_id
        ORDER BY b.id DESC LIMIT 25`).all(),
    hargaBawaan: h.angka(set.ambil('lisensi_harga', 200000)),
    masaBawaan: Math.max(1, Number(set.ambil('lisensi_masa_bulan', 12)) || 12),
  });
});

// ---- Kelola pembeli terpusat (buat akun, perpanjang, nonaktif, reset sandi) ----

router.post('/pemilik/pembeli', requireLogin, requireRole('admin', 'pemilik'), (req, res) => {
  const kode = String(req.body.kode || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
  const nama = String(req.body.nama || '').trim();
  if (!kode || kode.length < 3) {
    req.flashSimpan('galat', 'Kode pembeli minimal 3 huruf/angka (dipakai di alamat: /t/kode).');
    return res.redirect(`${req.BASE}/pemilik`);
  }
  if (!nama) {
    req.flashSimpan('galat', 'Nama pembeli wajib diisi.');
    return res.redirect(`${req.BASE}/pemilik`);
  }
  if (db.utama.prepare('SELECT 1 FROM pembeli WHERE kode = ?').get(kode)) {
    req.flashSimpan('galat', `Kode "${kode}" sudah dipakai pembeli lain.`);
    return res.redirect(`${req.BASE}/pemilik`);
  }
  const adminEmail = String(req.body.admin_email || '').trim().toLowerCase();
  const adminSandi = String(req.body.admin_sandi || '').trim() || h.kodeAcak(8, false);
  if (!adminEmail) {
    req.flashSimpan('galat', 'Email admin pembeli wajib diisi (untuk masuk pertama kali).');
    return res.redirect(`${req.BASE}/pemilik`);
  }
  const masaBulan = Math.max(1, Number(req.body.masa_bulan) || 12);
  const mulai = Lisensi.tanggalHariIni();
  const sampai = Lisensi.tambahHari(mulai, masaBulan * 30);
  try {
    const berkas = db.buatPembeli(kode);
    // Akun admin pertama pembeli dibuat DI DATABASE PEMBELI (bukan database penyedia).
    db.jalankanDalam(kode, () => {
      set.seed();                       // isi pengaturan bawaan database pembeli ini
      db.prepare(`INSERT INTO users (nama, email, password, role, status, jabatan)
          VALUES (?, ?, ?, 'admin', 'aktif', 'Administrator')`)
        .run(String(req.body.admin_nama || nama).trim(), adminEmail, hashPassword(adminSandi));
      // Nama aplikasi database pembeli = nama pembelinya (bukan bawaan). Pakai UPDATE karena
      // seed di atas sudah mengisi nilai bawaan.
      db.prepare("INSERT INTO pengaturan (kunci, nilai) VALUES ('nama_app', ?) ON CONFLICT(kunci) DO UPDATE SET nilai = excluded.nilai")
        .run(nama);
      db.prepare("INSERT INTO pengaturan (kunci, nilai) VALUES ('slogan_app', ?) ON CONFLICT(kunci) DO UPDATE SET nilai = excluded.nilai")
        .run('Internet Service Provider');
    });
    db.utama.prepare(`INSERT INTO pembeli (kode, nama, kontak, email, paket, harga, masa_bulan, mulai, sampai, status, db_file, catatan)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'aktif', ?, ?)`)
      .run(kode, nama, String(req.body.kontak || '').trim() || null, adminEmail,
        String(req.body.paket || 'Standar').trim(), h.angka(req.body.harga ?? set.ambil('lisensi_harga', 200000)),
        masaBulan, mulai, sampai, berkas, String(req.body.catatan || '').trim() || null);
    set.lupakanCache(kode);
    audit.catat(req, 'PEMBELI_BARU', `${kode} (${nama}) s/d ${sampai}`);
    req.flashSimpan('sukses', `Pembeli "${nama}" dibuat. Alamat masuk: ${req.BASE}/t/${kode}/login · `
      + `Email: ${adminEmail} · Password awal: ${adminSandi} — kirimkan ke pembeli (password hanya tampil sekali).`);
  } catch (e) {
    req.flashSimpan('galat', `Gagal membuat akun pembeli: ${e.message}`);
  }
  res.redirect(`${req.BASE}/pemilik`);
});

router.post('/pemilik/pembeli/:id/perpanjang', requireLogin, requireRole('admin', 'pemilik'), (req, res) => {
  try {
    const p = perpanjangPembeli(req.params.id, req.body.masa_bulan, {
      keterangan: String(req.body.keterangan || 'Perpanjangan dari panel pemilik').trim(), user: req.user,
    });
    req.flashSimpan('sukses', `Masa berlaku ${p.kode} diperpanjang sampai ${p.sampai}.`);
  } catch (e) {
    req.flashSimpan('galat', e.message);
  }
  res.redirect(`${req.BASE}/pemilik`);
});

router.post('/pemilik/pembeli/:id/status', requireLogin, requireRole('admin', 'pemilik'), (req, res) => {
  const p = ambilPembeliId(req.params.id);
  if (!p) {
    req.flashSimpan('galat', 'Pembeli tidak ditemukan.');
    return res.redirect(`${req.BASE}/pemilik`);
  }
  const baru = String(req.body.status) === 'nonaktif' ? 'nonaktif' : 'aktif';
  db.utama.prepare('UPDATE pembeli SET status = ? WHERE id = ?').run(baru, p.id);
  audit.catat(req, 'PEMBELI_STATUS', `${p.kode} → ${baru}`);
  req.flashSimpan('sukses', `Akun pembeli ${p.nama} sekarang ${baru}.`);
  res.redirect(`${req.BASE}/pemilik`);
});

router.post('/pemilik/pembeli/:id/sandi', requireLogin, requireRole('admin', 'pemilik'), (req, res) => {
  const p = ambilPembeliId(req.params.id);
  if (!p) {
    req.flashSimpan('galat', 'Pembeli tidak ditemukan.');
    return res.redirect(`${req.BASE}/pemilik`);
  }
  try {
    const sandi = db.jalankanDalam(p.kode, () => {
      const admin = db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();
      if (!admin) return null;
      const s = String(req.body.sandi || '').trim() || h.kodeAcak(8, false);
      db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashPassword(s), admin.id);
      db.utama.prepare("DELETE FROM sessions WHERE user_id = ? AND COALESCE(pembeli, 'utama') = ?").run(admin.id, p.kode);
      return { email: admin.email, sandi: s };
    });
    if (!sandi) {
      req.flashSimpan('galat', `Pembeli ${p.kode} belum punya akun admin di database-nya.`);
    } else {
      audit.catat(req, 'PEMBELI_SANDI', p.kode);
      req.flashSimpan('sukses', `Password admin ${p.nama} direset. Email: ${sandi.email} · Password baru: ${sandi.sandi}`);
    }
  } catch (e) {
    req.flashSimpan('galat', `Gagal mereset password: ${e.message}`);
  }
  res.redirect(`${req.BASE}/pemilik`);
});

// Terbitkan lisensi baru (1 pembeli = 1 lisensi, langsung aktif 12 bulan).
router.post('/pemilik/terbit', requireLogin, requireRole('admin', 'pemilik'), (req, res) => {
  try {
    const lis = Lisensi.terbitkan({
      pemilik: req.body.pemilik, kontak: req.body.kontak, email: req.body.email,
      paket: req.body.paket, harga: req.body.harga, masa_bulan: req.body.masa_bulan, catatan: req.body.catatan,
    });
    audit.catat(req, 'LISENSI_TERBIT', `${lis.kode} ${lis.pemilik} s/d ${lis.sampai}`);
    req.flashSimpan('sukses', `Lisensi ${lis.kode} untuk ${lis.pemilik} dibuat (berlaku s/d ${lis.sampai}). `
      + 'Kirim kode ini ke pembeli untuk dimasukkan di aplikasinya.');
  } catch (e) {
    req.flashSimpan('galat', e.message);
  }
  res.redirect(`${req.BASE}/pemilik`);
});

router.post('/pemilik/:id/perpanjang', requireLogin, requireRole('admin', 'pemilik'), (req, res) => {
  try {
    const lis = Lisensi.perpanjang(req.params.id, req.body.masa_bulan, {
      keterangan: String(req.body.keterangan || 'Perpanjangan manual').trim(), user: req.user,
    });
    req.flashSimpan('sukses', `Lisensi ${lis.kode} diperpanjang, berlaku sampai ${lis.sampai}.`);
  } catch (e) {
    req.flashSimpan('galat', e.message);
  }
  res.redirect(`${req.BASE}/pemilik`);
});

router.post('/pemilik/:id/status', requireLogin, requireRole('admin', 'pemilik'), (req, res) => {
  try {
    const lis = Lisensi.setStatus(req.params.id, req.body.status);
    req.flashSimpan('sukses', `Lisensi ${lis.kode} sekarang ${lis.status}.`);
  } catch (e) {
    req.flashSimpan('galat', e.message);
  }
  res.redirect(`${req.BASE}/pemilik`);
});

router.post('/pemilik/:id/lepas', requireLogin, requireRole('admin', 'pemilik'), (req, res) => {
  try {
    const lis = Lisensi.lepasSidik(req.params.id, { user: req.user });
    req.flashSimpan('sukses', `Pengikatan instalasi lisensi ${lis.kode} dilepas — kode bisa dipakai di server baru.`);
  } catch (e) {
    req.flashSimpan('galat', e.message);
  }
  res.redirect(`${req.BASE}/pemilik`);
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
module.exports.selesaikan = selesaikan;
module.exports.cekBerkala = cekBerkala;
module.exports.urlPerpanjang = urlPerpanjang;
