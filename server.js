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

// ---- Bootstrap database & pengaturan (termasuk seluruh database pembeli) ----
try {
  const ringkas = db.init();
  set.seed();
  if (ringkas && ringkas.pembeli) catatLog(`Database pembeli disiapkan: ${ringkas.pembeli}`);
  // Instalasi baru (bawaan mode `uji`) mencatat mulai masa uji coba SEKALI di sini, supaya
  // hitungannya tetap walau aplikasi jarang dibuka. Instalasi `mati`/`pemilik` tidak tersentuh.
  const Lisensi = require('./src/lib/lisensi');
  const uji = Lisensi.pastikanUjiCoba();
  if (uji && !uji.belumMulai) catatLog(`Lisensi mode ${Lisensi.mode()}: uji coba ${uji.hari} hari, mulai ${uji.mulai} s/d ${uji.akhir}`);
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

// ---- Multi-pembeli (model terpusat) ----
// Dikenali dari jalur /t/<kode>; URL dirapikan & seluruh permintaan dijalankan di dalam
// konteks database pembeli. Permintaan tanpa /t/... tetap memakai database utama (perilaku lama).
const tenant = require('./src/middleware/tenant');
app.use(tenant.deteksi);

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
// Di jalur pembeli: turunkan peran `pemilik`→`admin` & tolak /pemilik SEBELUM menu dibangun,
// supaya akun pembeli tidak pernah menampilkan (atau bisa membuka) panel pemilik penyedia.
app.use(tenant.netralkan);
app.use(tampilan.globalsPublik);          // res.locals dasar (dipakai juga halaman publik)
app.use(auth.globals);                    // menambah sesi/menu/badge
app.use(auth.pasangFlash);
// Penjaga masa berlaku PEMBELI (terpusat). Dijalankan setelah sesi supaya bisa menetralkan
// peran `pemilik` di dalam database pembeli.
app.use(tenant.penjaga);

// Manifest PWA didaftarkan SEBELUM express.static supaya ikon mengikuti logo unggahan.
app.get('/manifest.webmanifest', tampilan.manifestHandler);

app.use(express.static(path.join(cfg.AKAR, 'public'), { maxAge: '7d', index: false }));

// Penjaga lisensi: saat masa berlaku habis, login diblokir & hanya halaman "akun berakhir" tampil.
app.use((req, res, next) => (req.tenant ? next() : require('./src/middleware/lisensi').penjagaLisensi(req, res, next)));

// ---- Rute ----
// Alamat dasar aplikasi ini dipakai untuk URL callback gateway (menghormati subpath platform).
app.use((req, res, next) => {
  try {
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`;
    // Alamat callback gateway LISENSI milik penyedia: buang awalan pembeli (/t/<kode>) supaya
    // webhook gateway masuk ke konteks utama, bukan konteks database pembeli.
    const baseUtama = String(req.BASE || '').replace(String(req.baseTambahan || ''), '') || '';
    require('./src/lib/gateway').setAlamatDasar(`${String(proto).split(',')[0].trim()}://${host}${baseUtama}`);
  } catch (e) { /* diabaikan */ }
  next();
});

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
