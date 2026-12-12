'use strict';
// Billing Universal — entry aplikasi.
const path = require('path');
const fs = require('fs');

// ---- Catatan startup/kesalahan ----
// Ditulis ke data/aplikasi.log (dan ke stdout) supaya kesalahan boot bisa diperiksa
// tanpa akses konsol — dipakai saat aplikasi di server sendiri maupun di platform publish.
// Diletakkan SEBELUM require modul aplikasi lain: kalau modul gagal dimuat (mis. database
// tidak bisa dibuka), penyebabnya tetap tercatat, bukan mati tanpa jejak.
const AKAR_APP = path.join(__dirname);
const BERKAS_LOG = path.join(AKAR_APP, 'data', 'aplikasi.log');
function catatLog(teks) {
  const baris = `[${new Date().toISOString()}] ${teks}\n`;
  try {
    if (!fs.existsSync(path.dirname(BERKAS_LOG))) fs.mkdirSync(path.dirname(BERKAS_LOG), { recursive: true });
    if (fs.existsSync(BERKAS_LOG) && fs.statSync(BERKAS_LOG).size > 512 * 1024) {
      const isi = fs.readFileSync(BERKAS_LOG, 'utf8').split('\n').slice(-500).join('\n');
      fs.writeFileSync(BERKAS_LOG, isi);
    }
    fs.appendFileSync(BERKAS_LOG, baris);
  } catch (e) { /* jangan pernah menggagalkan aplikasi karena log */ }
  process.stdout.write(baris);
}
process.on('uncaughtException', (e) => {
  catatLog(`GALAT TIDAK TERTANGANI: ${e && e.stack ? e.stack : e}`);
});
process.on('unhandledRejection', (e) => {
  catatLog(`JANJI GAGAL TIDAK TERTANGANI: ${e && e.stack ? e.stack : e}`);
});

const express = require('express');
const cfg = require('./src/config');
catatLog(`Mulai: PORT=${process.env.PORT || '(kosong, pakai bawaan)'} DB=${cfg.DB_PATH} NODE_ENV=${process.env.NODE_ENV || '-'} node=${process.version}`);

let db; let set; let audit; let tampilan; let auth; let S;
try {
  db = require('./src/db');
  set = require('./src/lib/settings');
  audit = require('./src/lib/audit');
  tampilan = require('./src/lib/tampilan');
  auth = require('./src/middleware/auth');
  S = require('./src/lib/statistik');
} catch (e) {
  catatLog(`GAGAL MEMUAT MODUL/DATABASE: ${e && e.stack ? e.stack : e}`);
  process.exit(1);
}

// ---- Bootstrap database & pengaturan ----
try {
  const ringkas = db.init();
  set.seed();
  if (ringkas && ringkas.pembeli) catatLog(`Database pembeli disiapkan: ${ringkas.pembeli}`);
  // CATATAN: mode lisensi sudah DIHAPUS (18 Des 2026) — aplikasi selalu berjalan di mode
  // `pembeli` dan langsung terkunci sampai kode lisensi dimasukkan. Tidak ada lagi pencatatan
  // mulai masa uji coba di sini.
  catatLog(`Lisensi: mode pembeli, ${String(set.ambil('lisensi_kode', '') || '').trim() ? 'kode terisi' : 'BELUM ada kode (aplikasi terkunci sampai kode dimasukkan)'}`);
  // SEED PENGATURAN UNTUK SETIAP PENYEWA (model terpusat 18 Des 2026).
  // `set.seed()` di atas hanya mengisi database UTAMA. Setelah pembaruan kode, kunci pengaturan
  // baru harus ikut masuk ke database tiap penyewa — kalau tidak, nilainya memang masih terbaca
  // lewat nilai bawaan (`DEFAULT`), tetapi barisnya tidak ada di tabel `pengaturan` penyewa
  // sehingga fitur yang menulis/membacanya langsung bisa berperilaku beda antar penyewa.
  // `seed()` hanya mengisi kunci yang BELUM ada, jadi pilihan/branding penyewa tidak pernah
  // tertimpa. Aman dijalankan tiap boot (idempoten) dan kegagalan satu penyewa tidak
  // menggagalkan penyewa lain atau aplikasi.
  let jumlahSeed = 0;
  for (const p of db.daftarPembeli()) {
    const kode = String(p.kode || '').toLowerCase();
    if (!kode) continue;
    try {
      db.jalankanDalam(kode, () => set.seed());
      jumlahSeed += 1;
    } catch (e) {
      catatLog(`GAGAL seed pengaturan penyewa "${kode}": ${e && e.message ? e.message : e}`);
    }
  }
  if (jumlahSeed) catatLog(`Pengaturan penyewa disiapkan: ${jumlahSeed}`);
  // Penanda "perlu mulai ulang" dari pembaruan Git dikembalikan ke '0' SETIAP kali aplikasi
  // menyala: boot = kode baru (dan migrasi skema saat boot) sudah dipakai. Tanpa ini, keterangan
  // "aplikasi belum dijalankan ulang" akan menetap selamanya setelah pembaruan.
  // Catatan: penanda ini hanya ada di database utama (bukan per penyewa) karena pembaruan kode
  // berlaku untuk seluruh proses.
  if (String(set.ambil('pembaruan_perlu_mulai_ulang', '0')) === '1') {
    set.simpan({ pembaruan_perlu_mulai_ulang: '0' });
    catatLog('Pembaruan: aplikasi menyala dengan kode baru — penanda "perlu mulai ulang" dibersihkan.');
  }
} catch (e) {
  catatLog(`GAGAL MENYIAPKAN DATABASE: ${e && e.stack ? e.stack : e}`);
  process.exit(1);
}
try {
  S.catatTrafik();
} catch (e) { /* diabaikan */ }

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(cfg.AKAR, 'views'));
app.set('trust proxy', true);
app.disable('x-powered-by');

app.use(auth.cookieParser);

// ---- Model terpusat (/t/<kode>) SUDAH DIHAPUS ----
// Permintaan user 17 Des 2026: "Hapus SEMUA (jual lisensi + pembeli terpusat)" — setiap pembeli
// sekarang memasang aplikasinya sendiri (git clone) dan lisensinya dikelola aplikasi TERPISAH
// `lisensi-7x4q`. Jalur /t/<kode> tidak dilayani lagi; sisa berkas DB pembeli di data/pembeli/
// sengaja TIDAK dihapus (data milik pengguna), hanya tidak dipakai.

// Badan permintaan MENTAH disimpan untuk jalur callback gateway: tanda tangan Tripay dihitung
// dari badan mentah, dan parser yang sudah membaca stream membuat badan aslinya hilang.
// GOTCHA yang sudah kena: middleware terpisah req.on('data') SETELAH parser tidak pernah
// menerima data apa pun sehingga permintaan callback menggantung selamanya (tanpa balasan).
function simpanMentah(req, res, buf) {
  if (buf && buf.length) req.rawBody = buf.toString('utf8');
}
app.use(express.urlencoded({ extended: true, limit: '4mb', verify: simpanMentah }));
app.use(express.json({ limit: '4mb', verify: simpanMentah }));

// Webhook gateway PEMBAYARAN ONLINE dipasang SEBELUM sesi & penjaga lisensi: gateway tidak
// membawa cookie login, dan pembayaran pelanggan harus tetap tercatat walau lisensi terkunci.
app.use(require('./src/routes/callback-bayar'));

app.use(auth.sesi);
app.use(tampilan.globalsPublik);          // res.locals dasar (dipakai juga halaman publik)
app.use(auth.globals);                    // menambah sesi/menu/badge
app.use(auth.pasangFlash);

// Manifest PWA didaftarkan SEBELUM express.static supaya ikon mengikuti logo unggahan.
app.get('/manifest.webmanifest', tampilan.manifestHandler);

app.use(express.static(path.join(cfg.AKAR, 'public'), { maxAge: '7d', index: false }));

// Penjaga lisensi INSTALASI: saat masa berlaku habis, halaman penyedia diganti halaman
// "akun berakhir". Dilewati untuk permintaan penyewa (mereka dijaga penjaga penyewa di bawah).
app.use(require('./src/middleware/lisensi').penjagaLisensi);

// Penjaga lisensi PENYEWA (model terpusat 18 Des 2026): memeriksa kode lisensi penyewa ke
// server lisensi terpisah (server-ke-server, ber-cache) dan mengunci HANYA akun penyewa itu.
app.use(require('./src/middleware/tenant').penjaga);

// ---- Rute ----
// Catatan: callback gateway LISENSI (`/callback/tripay|duitku`) sudah TIDAK ada di aplikasi ini —
// pembayaran lisensi ditangani server lisensi terpisah (`lisensi-7x4q`). Callback yang tersisa
// hanya milik PEMBAYARAN PELANGGAN (`src/routes/callback-bayar.js`, dipasang di atas).

app.use(require('./src/routes/auth'));
app.use(require('./src/routes/dashboard'));
app.use(require('./src/routes/pelanggan'));
app.use(require('./src/routes/paket'));
app.use(require('./src/routes/tagihan'));
app.use(require('./src/routes/jaringan'));
app.use(require('./src/routes/hotspot'));
app.use(require('./src/routes/keuangan'));
app.use(require('./src/routes/reseller'));
app.use(require('./src/routes/pengguna'));
app.use(require('./src/routes/pengaturan'));
app.use(require('./src/routes/akun'));
app.use(require('./src/routes/notifikasi'));
app.use(require('./src/routes/peta'));
app.use(require('./src/routes/acs'));
app.use(require('./src/routes/pembayaran-online'));
app.use(require('./src/routes/lisensi'));
app.use(require('./src/routes/pembeli'));

app.use((req, res) => {
  res.status(404).render('404', { judul: 'Halaman tidak ditemukan' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('Galat:', err && err.stack ? err.stack : err);
  try {
    audit.sistem('GALAT_APLIKASI', `${req.method} ${req.originalUrl}: ${err.message}`);
  } catch (e) { /* diabaikan */ }
  if (res.headersSent) return;
  // Locals cadangan dipakai bila galat terjadi sebelum middleware globals (mis. di jalur pembeli).
  res.status(500).render('500', {
    ...require('./src/lib/tampilan').lokalCadangan(req, 'Terjadi kesalahan'),
    pesan: err.message,
  });
});

// ---- Sampel trafik tiap menit (untuk kartu Monitor Trafik) ----
const timerTrafik = setInterval(() => {
  try { S.catatTrafik(); } catch (e) { console.warn('gagal mencatat trafik:', e.message); }
}, 60 * 1000);
if (timerTrafik.unref) timerTrafik.unref();

// ---- Pemeriksaan lisensi berkala (hanya di instalasi mode `pembeli`) ----
const LisensiRoutes = require('./src/routes/lisensi');
const timerLisensi = setInterval(() => {
  LisensiRoutes.cekBerkala().catch((e) => console.warn('cek lisensi gagal:', e.message));
}, 6 * 60 * 60 * 1000);   // tiap 6 jam
if (timerLisensi.unref) timerLisensi.unref();
setTimeout(() => {
  LisensiRoutes.cekBerkala().catch((e) => console.warn('cek lisensi gagal:', e.message));
}, 8000).unref?.();

// ---- WhatsApp otomatis (antrean + pengingat tunggakan) ----
require('./src/lib/wa-otomatis').mulaiJadwal();

// ---- Penarikan sesi PPP dari router (penjadwal ada di src/lib/router-jadwal.js) ----
// Status online/offline pelanggan terisi sendiri dari /ppp/active tanpa skrip lapor manual.
require('./src/lib/router-jadwal').aturUlang();

const PORT = cfg.PORT;
const server = app.listen(PORT, () => {
  catatLog(`Siap di port ${PORT} (${cfg.DB_PATH})`);
  const jumlahUser = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (!jumlahUser) {
    console.log(`Belum ada pengguna — buka http://localhost:${PORT}/setup untuk membuat akun admin pertama.`);
  }
});

server.on('error', (err) => {
  catatLog(`GAGAL MENDENGARKAN PORT ${PORT}: ${err.code || ''} ${err.message}`);
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} sedang dipakai proses lain. Jalankan dengan PORT lain, contoh: PORT=3006 npm start`);
  } else if (err.code === 'EACCES') {
    console.error(`Tidak punya izin memakai port ${PORT}. Pakai port di atas 1024 (mis. PORT=3005).`);
  } else {
    console.error('Server gagal jalan:', err.message);
  }
  process.exit(1);
});

module.exports = app;
