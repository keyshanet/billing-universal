'use strict';
/**
 * Penjaga lisensi: saat masa berlaku instalasi habis (mode `pembeli`), LOGIN DIBLOKIR
 * dan semua permintaan dijawab halaman "akun berakhir — silakan perpanjang".
 * Data TIDAK pernah dihapus atau diubah oleh penjaga ini.
 *
 * Yang tetap boleh diakses saat terkunci (supaya pembeli bisa memperpanjang & halaman
 * terkunci tetap tampil rapi):
 *  - berkas statis (css/js/ikon) + manifest + offline.html
 *  - halaman terkunci itu sendiri, halaman perpanjangan, dan API lisensi
 *  - logout (supaya tidak terjebak di sesi lama)
 */
const Lisensi = require('../lib/lisensi');

// Awalan jalur yang tetap boleh dibuka walau lisensi berakhir.
// CATATAN: `/login` SENGAJA TIDAK ada di sini — saat masa berlaku habis, halaman login pun
// diganti halaman "akun berakhir" (permintaan pemilik aplikasi: "login diblokir, hanya muncul
// halaman akun berakhir"). Yang tetap terbuka hanya yang diperlukan untuk MEMPERPANJANG:
// halaman lisensi/aktivasi, halaman perpanjangan, API lisensi, berkas statis, dan logout.
const BEBAS = [
  '/css', '/js', '/ikon', '/unggahan', '/sw.js', '/offline.html', '/manifest.webmanifest',
  '/api/lisensi', '/api/sesi', '/callback',
  '/bayar', '/lisensi-berakhir', '/lisensi-bayar', '/lisensi', '/logout', '/setup',
];

/**
 * Apakah server ini menjadi INDUK penyewa (model terpusat, 18 Des 2026)?
 * Kalau ya, halaman `/login` harus tetap terbuka walau lisensi instalasi induk habis — pengguna
 * penyewa (yang lisensinya masih aktif) harus bisa masuk di alamat yang sama.
 * Instalasi biasa (tanpa penyewa, mis. server pembeli yang memasang sendiri) TETAP mengunci
 * `/login` seperti sebelumnya (permintaan pemilik aplikasi: "login diblokir").
 */
function adaPenyewa() {
  try {
    return require('../db').daftarPembeli().length > 0;
  } catch (e) {
    return false;
  }
}

function penjagaLisensi(req, res, next) {
  // Permintaan milik PENYEWA (model terpusat) TIDAK dijaga lisensi instalasi: satu instalasi
  // induk yang lisensinya habis tidak boleh memutus semua penyewa. Penyewa punya penjaganya
  // sendiri (src/middleware/tenant.js) yang memeriksa lisensi penyewa itu.
  if (req.kodeTenant && req.kodeTenant !== require('../db').KODE_UTAMA) return next();
  const st = Lisensi.status();
  res.locals.lisensi = st;
  if (!st.perluKunci) return next();
  const jalur = req.path || '/';
  const bebas = BEBAS.slice();
  if (adaPenyewa()) bebas.push('/login');
  if (bebas.some((p) => jalur === p || jalur.startsWith(`${p}/`) || jalur.startsWith(p))) return next();
  if (req.xhr || String(req.headers.accept || '').includes('application/json')) {
    return res.status(402).json({ ok: false, error: 'Masa berlaku aplikasi berakhir', lisensi: st });
  }
  return res.status(402).render('lisensi/berakhir', {
    judul: 'Akun berakhir',
    lisensi: st,
    set: require('../lib/settings').semua(),
    h: require('../lib/helpers'),
  });
}

module.exports = { penjagaLisensi, BEBAS };
