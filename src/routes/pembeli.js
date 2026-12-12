'use strict';
/**
 * PANEL PENYEWA (model terpusat) — 18 Des 2026.
 *
 * Permintaan user: "akun pembeli dibuatkan Bapak (tanpa formulir daftar publik)" dan
 * "kode lisensi per pembeli dari lisensi.keyshanet.my.id, dicek berkala".
 *
 * Halaman ini HANYA untuk pemilik instalasi (database utama): membuat akun penyewa, memasang
 * kode lisensinya, menonaktifkan, dan mengatur ulang sandi admin penyewa. Penyewa sendiri
 * TIDAK bisa membuka halaman ini (ditolak 403) dan tidak bisa mengubah lisensinya.
 *
 * Catatan penting:
 *  - Setiap penyewa punya database sendiri (`data/pembeli/<kode>.db`) sehingga data pelanggan
 *    antar penyewa tidak pernah tercampur.
 *  - Kode lisensi penyewa diverifikasi ke server lisensi terpisah (`lisensi-7x4q`) lewat
 *    `src/lib/lisensi-tenant.js` (server-ke-server). Jangan menampilkan alamat server lisensi
 *    ke penyewa.
 *  - TIDAK ada rute pendaftaran publik (`/daftar`). Jangan menambahkannya tanpa permintaan.
 */
const express = require('express');
const db = require('../db');
const set = require('../lib/settings');
const h = require('../lib/helpers');
const audit = require('../lib/audit');
const LisTenant = require('../lib/lisensi-tenant');
const Tenant = require('../middleware/tenant');
const { hashPassword } = require('../lib/password');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();

// Panel ini hanya untuk PEMILIK APLIKASI (database utama). Penyewa selalu ditolak.
router.use((req, res, next) => {
  if (req.tenant) {
    return res.status(403).render('403', { judul: 'Akses ditolak' });
  }
  return next();
});
router.use(requireLogin, requireRole('admin'));

/** Kode penyewa: huruf kecil, angka, tanda hubung. */
function kodeRapi(teks) {
  return String(teks || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function kodeUnik(dasar) {
  let kode = kodeRapi(dasar) || `penyewa-${Date.now().toString(36)}`;
  if (!db.ambilPembeli(kode)) return kode;
  for (let i = 2; i < 500; i++) {
    const coba = `${kode}-${i}`.slice(0, 40);
    if (!db.ambilPembeli(coba)) return coba;
  }
  return `${kode.slice(0, 30)}-${Date.now().toString(36)}`;
}

function jumlahPenggunaTenant(kode) {
  try {
    return Number(db.jalankanDalam(kode, () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n) || 0);
  } catch (e) {
    return 0;
  }
}

router.get('/pembeli', async (req, res) => {
  const rows = db.daftarPembeli().map((p) => ({
    ...p,
    statusLisensi: LisTenant.evaluasi(p),
    jumlahPengguna: jumlahPenggunaTenant(p.kode),
    berjalan: db.terbuka.includes(String(p.kode).toLowerCase()),
  }));
  res.render('pembeli/index', {
    judul: 'Pembeli / Penyewa',
    rows,
    server: LisTenant.infoServer(),     // alamat server lisensi — hanya untuk pemilik
    pesanServer: String(req.query.cek || '').slice(0, 300),
  });
});

// Buat akun penyewa + admin pertamanya + pasang kode lisensinya.
router.post('/pembeli/tambah', async (req, res) => {
  const b = req.body || {};
  const nama = String(b.nama || '').trim();
  const emailAdmin = String(b.email_admin || '').trim();
  const sandi = String(b.sandi || '');
  const kodeLisensi = String(b.lisensi_kode || '').trim().toUpperCase();
  if (!nama) {
    req.flashSimpan('galat', 'Nama penyewa/usaha wajib diisi.');
    return res.redirect(`${req.BASE}/pembeli`);
  }
  if (!emailAdmin || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailAdmin)) {
    req.flashSimpan('galat', 'Email admin penyewa wajib diisi dengan format yang benar.');
    return res.redirect(`${req.BASE}/pembeli`);
  }
  if (sandi.length < 6) {
    req.flashSimpan('galat', 'Password admin penyewa minimal 6 karakter.');
    return res.redirect(`${req.BASE}/pembeli`);
  }
  const kode = kodeUnik(b.kode || nama);
  let berkas;
  try {
    berkas = db.buatPembeli(kode);
  } catch (e) {
    req.flashSimpan('galat', `Gagal membuat database penyewa: ${e.message}`);
    return res.redirect(`${req.BASE}/pembeli`);
  }
  // Isi database penyewa: pengaturan awal + admin pertama.
  try {
    db.jalankanDalam(kode, () => {
      set.seed();
      set.simpan({ nama_app: nama, nama_perusahaan: nama });
      db.prepare(`INSERT INTO users (nama, email, no_wa, password, role, status, jabatan)
          VALUES (?, ?, ?, ?, 'admin', 'aktif', 'Administrator')`)
        .run(String(b.nama_admin || 'Admin').trim() || 'Admin', emailAdmin,
          String(b.kontak || '').trim() || null, hashPassword(sandi));
    });
  } catch (e) {
    req.flashSimpan('galat', `Database penyewa dibuat, tetapi admin pertama gagal disimpan: ${e.message}`);
    return res.redirect(`${req.BASE}/pembeli`);
  }
  db.utama.prepare(`INSERT INTO pembeli (kode, nama, kontak, email, paket, masa_bulan, mulai,
      status, db_file, catatan, lisensi_kode)
      VALUES (?, ?, ?, ?, ?, ?, date('now','localtime'), 'aktif', ?, ?, ?)`)
    .run(kode, nama, String(b.kontak || '').trim() || null, emailAdmin,
      String(b.paket || 'Standar').trim() || 'Standar', Math.max(1, Number(b.masa_bulan) || 12),
      berkas, String(b.catatan || '').trim() || null, kodeLisensi || null);
  audit.catat(req, 'PENYEWA_BARU', `${kode} — ${nama}`);
  if (!kodeLisensi) {
    req.flashSimpan('sukses', `Penyewa "${nama}" dibuat. Belum ada kode lisensi — akunnya masih terkunci sampai kode diisi.`);
    return res.redirect(`${req.BASE}/pembeli`);
  }
  const st = await LisTenant.cek(kode, { paksa: true });
  Tenant.lupakanCache(kode);
  audit.catat(req, 'PENYEWA_LISENSI', `${kode}: ${st.keadaan} — ${st.pesan}`);
  req.flashSimpan(st.perluKunci ? 'galat' : 'sukses',
    `Penyewa "${nama}" dibuat (kode ${kode}). Lisensi: ${st.pesan || st.keadaan}`);
  return res.redirect(`${req.BASE}/pembeli`);
});

// Aktif / nonaktifkan akun penyewa (data TIDAK dihapus).
router.post('/pembeli/:id/status', (req, res) => {
  const p = db.utama.prepare('SELECT * FROM pembeli WHERE id = ?').get(Number(req.params.id));
  if (!p) {
    req.flashSimpan('galat', 'Penyewa tidak ditemukan.');
    return res.redirect(`${req.BASE}/pembeli`);
  }
  const jadi = String(req.body.status || '') === 'aktif' ? 'aktif' : 'nonaktif';
  db.utama.prepare('UPDATE pembeli SET status = ? WHERE id = ?').run(jadi, p.id);
  if (jadi === 'nonaktif') {
    // Sesi penyewa itu diputus supaya perubahan langsung terasa.
    db.utama.prepare('DELETE FROM sessions WHERE lower(COALESCE(pembeli, \'\')) = ?').run(String(p.kode).toLowerCase());
  }
  Tenant.lupakanCache(p.kode);
  audit.catat(req, 'PENYEWA_STATUS', `${p.kode} → ${jadi}`);
  req.flashSimpan('sukses', `Penyewa "${p.nama}" ${jadi === 'aktif' ? 'diaktifkan' : 'dinonaktifkan'}.`);
  res.redirect(`${req.BASE}/pembeli`);
});

// Pasang / ganti kode lisensi penyewa, lalu verifikasi ke server lisensi.
router.post('/pembeli/:id/lisensi', async (req, res) => {
  const p = db.utama.prepare('SELECT * FROM pembeli WHERE id = ?').get(Number(req.params.id));
  if (!p) {
    req.flashSimpan('galat', 'Penyewa tidak ditemukan.');
    return res.redirect(`${req.BASE}/pembeli`);
  }
  const kodeLisensi = String(req.body.lisensi_kode || '').trim().toUpperCase();
  db.utama.prepare(`UPDATE pembeli SET lisensi_kode = ?, lisensi_sampai = '', lisensi_dicek_pada = '',
      lisensi_jaringan = '0', lisensi_pesan = '' WHERE id = ?`).run(kodeLisensi || null, p.id);
  Tenant.lupakanCache(p.kode);
  audit.catat(req, 'PENYEWA_LISENSI_KODE', `${p.kode}: ${kodeLisensi || '(dikosongkan)'}`);
  if (!kodeLisensi) {
    req.flashSimpan('sukses', `Kode lisensi penyewa "${p.nama}" dikosongkan — akunnya terkunci sampai kode diisi.`);
    return res.redirect(`${req.BASE}/pembeli`);
  }
  const st = await LisTenant.cek(p.kode, { paksa: true });
  Tenant.lupakanCache(p.kode);
  req.flashSimpan(st.perluKunci ? 'galat' : 'sukses', `Lisensi ${p.nama}: ${st.pesan || st.keadaan}`);
  res.redirect(`${req.BASE}/pembeli`);
});

/**
 * HAPUS kode lisensi penyewa (permintaan user: "di menu penyewa bisa edit/hapus lisensi supaya
 * gampang kalau lisensi ganti").
 *
 * Yang dihapus HANYA data lisensi di tabel master `pembeli` — database & data pelanggan penyewa
 * TIDAK disentuh. Akibatnya akun penyewa langsung terkunci (keadaan `belum_aktif`) sampai kode
 * baru dipasang lewat form "Ganti kode lisensi" di kartu yang sama. Sidik di server lisensi juga
 * tidak diubah dari sini: kalau kode yang sama mau dipakai lagi, cukup tempel ulang kodenya
 * (sidik penyewa tidak berubah), dan kalau kodenya dipakai penyewa lain → "Lepas pengikatan"
 * di panel server lisensi.
 */
router.post('/pembeli/:id/lisensi/hapus', (req, res) => {
  const p = db.utama.prepare('SELECT * FROM pembeli WHERE id = ?').get(Number(req.params.id));
  if (!p) {
    req.flashSimpan('galat', 'Penyewa tidak ditemukan.');
    return res.redirect(`${req.BASE}/pembeli`);
  }
  const kodeLama = String(p.lisensi_kode || '').trim();
  db.utama.prepare(`UPDATE pembeli SET lisensi_kode = NULL, lisensi_sampai = '', lisensi_dicek_pada = '',
      lisensi_jaringan = '0', lisensi_pesan = '' WHERE id = ?`).run(p.id);
  Tenant.lupakanCache(p.kode);
  audit.catat(req, 'PENYEWA_LISENSI_HAPUS', `${p.kode}: ${kodeLama || '(memang kosong)'} dihapus`);
  req.flashSimpan('sukses', kodeLama
    ? `Lisensi penyewa "${p.nama}" (${kodeLama}) dihapus — akunnya terkunci sampai kode baru dipasang. Data pelanggan tidak dihapus.`
    : `Penyewa "${p.nama}" memang belum punya kode lisensi.`);
  res.redirect(`${req.BASE}/pembeli`);
});

// Periksa ulang sekarang (memaksa, melewati cache 2 jam).
router.post('/pembeli/:id/cek', async (req, res) => {
  const p = db.utama.prepare('SELECT * FROM pembeli WHERE id = ?').get(Number(req.params.id));
  if (!p) {
    req.flashSimpan('galat', 'Penyewa tidak ditemukan.');
    return res.redirect(`${req.BASE}/pembeli`);
  }
  const st = await LisTenant.cek(p.kode, { paksa: true });
  Tenant.lupakanCache(p.kode);
  audit.catat(req, 'PENYEWA_LISENSI_CEK', `${p.kode}: ${st.keadaan}`);
  req.flashSimpan(st.perluKunci ? 'galat' : 'sukses',
    `Lisensi ${p.nama}: ${st.keadaan} — ${st.pesan || '-'}${st.sampai ? ` (s/d ${st.sampai})` : ''}`);
  res.redirect(`${req.BASE}/pembeli`);
});

// Atur ulang sandi admin penyewa (mis. penyewa lupa sandi / minta diganti).
router.post('/pembeli/:id/sandi', (req, res) => {
  const p = db.utama.prepare('SELECT * FROM pembeli WHERE id = ?').get(Number(req.params.id));
  const sandi = String(req.body.sandi || '');
  if (!p) {
    req.flashSimpan('galat', 'Penyewa tidak ditemukan.');
    return res.redirect(`${req.BASE}/pembeli`);
  }
  if (sandi.length < 6) {
    req.flashSimpan('galat', 'Password baru minimal 6 karakter.');
    return res.redirect(`${req.BASE}/pembeli`);
  }
  const email = String(req.body.email_admin || '').trim() || String(p.email || '').trim();
  const hasil = db.jalankanDalam(p.kode, () => {
    const admin = db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();
    if (!admin) return { ok: false, pesan: 'Admin penyewa belum ada.' };
    const emailAkhir = email || admin.email;
    db.prepare('UPDATE users SET password = ?, email = ? WHERE id = ?')
      .run(hashPassword(sandi), emailAkhir, admin.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND lower(COALESCE(pembeli, \'\')) = ?')
      .run(admin.id, String(p.kode).toLowerCase());
    return { ok: true, pesan: `Sandi admin ${p.nama} diperbarui (${emailAkhir}).` };
  });
  if (!hasil.ok) {
    req.flashSimpan('galat', hasil.pesan);
    return res.redirect(`${req.BASE}/pembeli`);
  }
  audit.catat(req, 'PENYEWA_SANDI', `${p.kode}: sandi admin diatur ulang`);
  req.flashSimpan('sukses', hasil.pesan);
  res.redirect(`${req.BASE}/pembeli`);
});

module.exports = router;
