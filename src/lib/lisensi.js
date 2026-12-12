'use strict';
/**
 * Lisensi aplikasi (jual tahunan per pembeli).
 *
 * Dua sisi yang dipakai satu modul ini:
 *  1. SISI PEMILIK (mode `pemilik`) — aplikasi pemilik menjadi SERVER LISENSI.
 *     Menyimpan daftar lisensi tiap pembeli (`lisensi_terbit`), melayani aktivasi (`daftar`)
 *     dan pemeriksaan berkala (`cek`), serta memperpanjang masa berlaku setelah pembayaran.
 *  2. SISI PEMBELI (mode `pembeli`) — instalasi milik pembeli. Menyimpan kode aktivasi +
 *     masa berlaku hasil pemeriksaan terakhir, dan mengecek ulang berkala ke server lisensi
 *     (`lisensi_url`). Bila masa berlaku habis, aplikasi terkunci (lihat `src/middleware/lisensi.js`).
 *  3. MODE `uji` (BAWAAN instalasi baru) — instalasi hasil `git clone`/pasang sendiri langsung
 *     berjalan dalam masa uji coba (`lisensi_uji_hari`, bawaan 14 hari) dan WAJIB memasukkan kode
 *     lisensi dari penjual. Setelah masa uji habis, aplikasi terkunci sendiri (sama seperti masa
 *     berlaku habis). Aktivasi yang BERHASIL mengubah mode menjadi `pembeli`.
 *
 * ATURAN:
 *  - Saat masa berlaku habis: LOGIN DIBLOKIR, hanya halaman "akun berakhir" yang tampil.
 *    Data TIDAK pernah dihapus/diubah oleh modul ini.
 *  - Bila server lisensi tidak terjangkau, aplikasi masih boleh dipakai sampai masa tenggang
 *    (`lisensi_tenggang_hari`, bawaan 7 hari) — internet mati tidak boleh langsung mengunci
 *    pembayaran pelanggan di lapangan.
 *  - Keterbatasan yang jujur: lisensi ini dipasang di server pembeli, jadi pembeli yang
 *    berpengetahuan teknis tetap BISA mengakalinya (mengubah database/berkas kode). Ini
 *    pemeriksaan keadilan pemakaian, bukan pelindung anti-bajak yang mutlak. Jangan menjanjikan
 *    lebih dari ini ke pembeli.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const db = require('../db');
const set = require('./settings');
const audit = require('./audit');
const cfg = require('../config');

// Peran/mode `pemilik` (server lisensi di aplikasi ini) SUDAH DIHAPUS 17 Des 2026:
// penjualan lisensi dikelola aplikasi terpisah `lisensi-7x4q`. Nilai lama 'pemilik' di
// database otomatis dibersihkan migrasi (src/db.js) menjadi 'mati'.
const MODE = ['uji', 'mati', 'pembeli'];
const HARI = 86400000;

/* ------------------------------------------------------------- waktu */

function tanggalHariIni(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function tambahHari(tanggal, hari) {
  const d = new Date(`${tanggal}T00:00:00`);
  d.setDate(d.getDate() + hari);
  return tanggalHariIni(d);
}

/** Selisih hari (bisa negatif bila sudah lewat). */
function selisihHari(tanggal, dari = new Date()) {
  if (!tanggal) return null;
  const a = new Date(`${String(tanggal).slice(0, 10)}T00:00:00`);
  const b = new Date(`${tanggalHariIni(dari)}T00:00:00`);
  if (Number.isNaN(a.getTime())) return null;
  return Math.round((a.getTime() - b.getTime()) / HARI);
}

/* ---------------------------------------------------- identitas instalasi */

/** Sidik instalasi: mengunci satu kode lisensi ke satu instalasi (host + folder database). */
function sidikApp() {
  let dasar = String(set.ambil('sidik_instalasi', '') || '').trim();
  if (!dasar) {
    dasar = crypto.randomBytes(16).toString('hex');
    set.simpan({ sidik_instalasi: dasar });
  }
  return crypto.createHash('sha256')
    .update(`${os.hostname()}|${path.resolve(cfg.DB_PATH)}|${dasar}`)
    .digest('hex').slice(0, 20);
}

/** Kunci rahasia untuk menandatangani balasan/nota (dibuat otomatis sekali). */
function kunciLisensi() {
  let kunci = String(set.ambil('lisensi_secret', '') || '').trim();
  if (!kunci) {
    kunci = crypto.randomBytes(32).toString('hex');
    set.simpan({ lisensi_secret: kunci });
  }
  return kunci;
}

/* ======================== MODE LISENSI INSTALASI INI (sisi pembeli) ========
   Catatan: penerbitan kode, nota bertanda tangan, dan panel pemilik sudah dipindah ke
   aplikasi terpisah `lisensi-7x4q`. Jangan menghidupkan kembali fungsi sisi penjual di sini. */

function mode() {
  const m = String(set.ambil('lisensi_mode', 'mati')).trim().toLowerCase();
  return MODE.includes(m) ? m : 'mati';
}

/* ------------------------------------------------- instalasi milik sendiri */

/**
 * Apakah instalasi ini MILIK PENJUAL SENDIRI (server kantornya sendiri), bukan instalasi
 * pembeli hasil `git clone`?
 *
 * Kenapa perlu: bawaan instalasi baru = mode `uji` (supaya clone baru tidak bebas tanpa
 * lisensi). Akibatnya server penjual sendiri ikut menampilkan "masa uji coba" dan pada
 * akhirnya terkunci — itu yang dikeluhkan pemilik aplikasi ("pemilik masih ada tampilan
 * uji coba?"). Instalasi milik sendiri sekarang dianggap BERLISENSI: bilah uji coba tidak
 * tampil dan aplikasi tidak pernah terkunci.
 *
 * Tanda yang dipakai:
 *  - pengaturan `lisensi_milik_sendiri` = '1' (sakelar satu klik di halaman Lisensi), ATAU
 *  - sudah ada lisensi yang DITERBITKAN (`lisensi_terbit`) — tanda server penjual versi lama
 *    (sebelum penjualan lisensi dipindah ke aplikasi `lisensi-7x4q`).
 *
 * JANGAN memakai "ada akun admin" sebagai tanda: di setiap instalasi pembeli akun pertama juga
 * admin, jadi tidak ada pembeli yang pernah ditagih. Peran `pemilik` SUDAH DIHAPUS (17 Des 2026)
 * — migrasi `src/db.js` menandai instalasi yang punya akun itu sebagai milik sendiri SEBELUM
 * akunnya dihapus, supaya server kantor penjual tidak mendadak terkunci.
 * @returns {boolean}
 */
function milikSendiri() {
  if (String(set.ambil('lisensi_milik_sendiri', '0')) === '1') return true;
  try {
    if (db.prepare('SELECT 1 FROM lisensi_terbit LIMIT 1').get()) return true;
  } catch (e) { /* tabel belum siap pada instalasi sangat lama — abaikan */ }
  return false;
}

/* ---------------------------------------------------------------- uji coba */

/**
 * Info masa uji coba (dipakai mode `uji`).
 * Tanggal mulai dicatat OTOMATIS pada boot pertama (`pastikanUjiCoba`), supaya masa uji tidak
 * bisa diulang hanya dengan mengosongkan nilai pengaturan.
 * @returns {{mulai:string, hari:number, akhir:string, sisaHari:number, berjalan:boolean, belumMulai:boolean}}
 */
function ujiCoba() {
  const hari = Math.max(1, Number(set.ambil('lisensi_uji_hari', 14)) || 14);
  const mulai = String(set.ambil('lisensi_uji_mulai', '') || '').trim().slice(0, 10);
  if (!mulai) {
    return { mulai: '', hari, akhir: '', sisaHari: hari, berjalan: true, belumMulai: true };
  }
  const akhir = tambahHari(mulai, hari);
  const sisaHari = selisihHari(akhir);
  return { mulai, hari, akhir, sisaHari, berjalan: (sisaHari ?? -1) >= 0, belumMulai: false };
}

/** Catat mulai uji coba bila mode `uji` dan tanggalnya belum ada. Aman dipanggil berulang. */
function pastikanUjiCoba() {
  if (mode() !== 'uji') return ujiCoba();
  if (!String(set.ambil('lisensi_uji_mulai', '') || '').trim()) {
    set.simpan({ lisensi_uji_mulai: tanggalHariIni() });
    try {
      audit.sistem('LISENSI_UJI_MULAI', `Masa uji coba ${set.ambil('lisensi_uji_hari', 14)} hari dimulai.`);
    } catch (e) { /* log tidak boleh menggagalkan aplikasi */ }
  }
  return ujiCoba();
}

/* ============================================================ SISI PEMBELI */

/**
 * Status lisensi INSTALASI INI (dipakai penjaga login).
 * @returns {{mode:string, perluKunci:boolean, keadaan:string, sisaHari:number|null, pesan:string}}
 */
function status() {
  const m = mode();
  const dasar = {
    mode: m, perluKunci: false, keadaan: 'mati', sisaHari: null, pesan: '', kode: '', sampai: '', uji: null,
  };
  if (m === 'mati') return dasar;

  // Instalasi MILIK PENJUAL SENDIRI dianggap berlisensi: tanpa bilah uji coba, tanpa kunci.
  if (milikSendiri()) {
    return {
      ...dasar, mode: 'pemilik', keadaan: 'mati',
      pesan: 'Instalasi milik sendiri — uji coba & kunci lisensi tidak berlaku.',
    };
  }

  const kode = String(set.ambil('lisensi_kode', '') || '').trim();
  const sampai = String(set.ambil('lisensi_berlaku_sampai', '') || '').trim().slice(0, 10);

  // Mode uji coba: belum ada kode lisensi → hitung sisa masa uji, lalu kunci sendiri.
  if (m === 'uji' && (!kode || !sampai)) {
    const u = pastikanUjiCoba();
    if (!u.berjalan) {
      return {
        ...dasar, perluKunci: true, keadaan: 'uji_berakhir', sisaHari: u.sisaHari, uji: u,
        pesan: `Masa uji coba berakhir pada ${u.akhir}. Masukkan kode lisensi untuk memakai aplikasi kembali.`,
      };
    }
    return {
      ...dasar, keadaan: 'uji_coba', sisaHari: u.sisaHari, uji: u,
      pesan: `Masa uji coba: sisa ${u.sisaHari} hari (berakhir ${u.akhir}). Masukkan kode lisensi untuk mengaktifkan.`,
    };
  }

  if (!kode || !sampai) {
    return {
      ...dasar, perluKunci: true, keadaan: 'belum_aktif', kode, sampai,
      pesan: 'Instalasi ini belum diaktifkan. Masukkan kode lisensi yang Anda terima, lalu coba lagi.',
    };
  }
  const sisa = selisihHari(sampai);
  if (sisa !== null && sisa >= 0) {
    return {
      ...dasar, keadaan: sisa <= 30 ? 'segera_berakhir' : 'aktif', sisaHari: sisa, kode, sampai,
      pesan: sisa <= 30 ? `Masa berlaku tinggal ${sisa} hari — sebaiknya perpanjang sekarang.` : `Aktif sampai ${sampai}.`,
    };
  }
  // Sudah lewat masa berlaku.
  // PENTING (pernah salah): masa tenggang HANYA berlaku bila kita BELUM berhasil menghubungi
  // server lisensi hari ini. Kalau server lisensi baru saja menjawab "habis", aplikasi harus
  // langsung terkunci — kalau tidak, lisensi yang sudah kedaluwarsa tetap bisa dipakai.
  // Tenggang ada untuk kasus internet/server lisensi tidak terjangkau, bukan untuk menunda.
  const tenggang = Math.max(0, Number(set.ambil('lisensi_tenggang_hari', 7)) || 0);
  const cekTerakhir = String(set.ambil('lisensi_cek_terakhir', '') || '').trim().slice(0, 10);
  const hariSejakCek = cekTerakhir ? selisihHari(cekTerakhir) : null;
  const baruDiperiksa = hariSejakCek !== null && hariSejakCek >= 0;   // berhasil diperiksa hari ini
  const lewatSejak = Math.abs(sisa ?? 0);                             // berapa hari sejak berakhir
  if (tenggang > 0 && !baruDiperiksa && lewatSejak <= tenggang) {
    return {
      ...dasar, keadaan: 'tenggang', sisaHari: sisa, kode, sampai,
      pesan: `Masa berlaku berakhir ${sampai}. Aplikasi masih dibuka sementara karena server lisensi belum `
        + `bisa dihubungi (tenggang ${tenggang} hari sejak ${cekTerakhir || 'belum pernah diperiksa'}).`,
    };
  }
  return {
    ...dasar, perluKunci: true, keadaan: 'berakhir', sisaHari: sisa, kode, sampai,
    pesan: `Masa berlaku berakhir pada ${sampai}. Silakan perpanjang untuk memakai aplikasi kembali.`,
  };
}

/** Simpan hasil pemeriksaan dari server lisensi ke pengaturan instalasi ini. */
function simpanHasil(data) {
  const isi = {
    lisensi_berlaku_sampai: String(data.sampai || '').slice(0, 10),
    lisensi_cek_terakhir: tanggalHariIni(),
    lisensi_nama_pembeli: String(data.pemilik || '').trim(),
    lisensi_pesan: String(data.pesan || '').trim(),
  };
  if (data.kode) isi.lisensi_kode = String(data.kode).toUpperCase();
  set.simpan(isi);
  return isi;
}

/**
 * Hubungi server lisensi untuk aktivasi/pemeriksaan.
 * @returns {Promise<{ok:boolean, pesan:string, data?:object}>}
 */
async function hubungiServer({ aksi = 'cek' } = {}) {
  const alamat = String(set.ambil('lisensi_url', '') || '').trim().replace(/\/+$/, '');
  const kode = String(set.ambil('lisensi_kode', '') || '').trim();
  if (!alamat) return { ok: false, pesan: 'Alamat server lisensi belum diisi (Pengaturan → Lisensi).' };
  if (!kode) return { ok: false, pesan: 'Kode lisensi belum diisi.' };
  const alamatApi = /\/api\/lisensi\/(cek|daftar)$/.test(alamat)
    ? alamat.replace(/\/(cek|daftar)$/, `/${aksi === 'daftar' ? 'daftar' : 'cek'}`)
    : `${alamat}/api/lisensi/${aksi === 'daftar' ? 'daftar' : 'cek'}`;
  let jawab;
  try {
    const res = await fetch(alamatApi, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kode, sidik: sidikApp(), versi: cfg.VERSI, aksi }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(12000) : undefined,
    });
    jawab = await res.json();
  } catch (e) {
    set.simpan({ lisensi_pesan: `Server lisensi tidak terjangkau: ${e.message}` });
    const ekor = mode() === 'pembeli' ? ' Aplikasi tetap bisa dipakai selama masa tenggang.' : ' Periksa alamat server lisensi, lalu coba lagi.';
    return { ok: false, pesan: `Server lisensi tidak terjangkau (${e.message}).${ekor}` };
  }
  if (!jawab || !jawab.ok) {
    const pesan = (jawab && jawab.pesan) || 'Server lisensi menolak permintaan.';
    set.simpan({ lisensi_pesan: pesan });
    return { ok: false, pesan, data: jawab };
  }
  simpanHasil(jawab);
  audit.sistem('LISENSI_CEK', `${jawab.kode} — ${jawab.pesan}`);
  return { ok: true, pesan: jawab.pesan, data: jawab };
}

/** Simpan kode aktivasi + langsung coba aktivasi ke server lisensi. */
async function aktifkan(kode) {
  const bersih = String(kode || '').trim().toUpperCase();
  if (!bersih) return { ok: false, pesan: 'Kode lisensi tidak boleh kosong.' };
  // PENTING: mode TIDAK diubah sebelum aktivasi berhasil. Kalau diubah lebih dulu, salah ketik
  // kode/alamat server akan langsung mengunci instalasi yang sedang masa uji coba.
  set.simpan({ lisensi_kode: bersih });
  const hasil = await hubungiServer({ aksi: 'daftar' });
  if (!hasil.ok) {
    return { ok: false, pesan: hasil.pesan, data: hasil.data };
  }
  set.simpan({ lisensi_mode: 'pembeli' });
  return { ok: true, pesan: `Lisensi aktif untuk ${hasil.data.pemilik || 'pembeli'} sampai ${hasil.data.sampai}.`, data: hasil.data };
}

/* ============================ PERPANJANGAN LEWAT SERVER LISENSI (terpisah) */

/**
 * Alamat SERVER LISENSI (aplikasi `lisensi-7x4q` milik penjual).
 * PENTING (permintaan user 17 Des 2026: "hanya pemilik yang tahu alamat webnya"):
 * alamat ini HANYA dipakai di sisi server. Jangan pernah mengirimkannya ke browser
 * (jangan ditaruh di view, href, JSON, atau pesan galat).
 */
function alamatServer() {
  return String(set.ambil('lisensi_url', '') || '').trim().replace(/\/+$/, '');
}

/** Panggil API server lisensi (server-ke-server). Selalu mengembalikan objek, tidak melempar. */
async function panggilServer(jalur, isi = {}) {
  const alamat = alamatServer();
  if (!alamat) return { ok: false, pesan: 'Penjual belum mengatur alamat server lisensi. Hubungi penjual.' };
  try {
    const res = await fetch(`${alamat}${jalur}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(isi),
      signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
    });
    const jawab = await res.json().catch(() => null);
    if (!jawab || typeof jawab !== 'object') {
      return { ok: false, pesan: 'Balasan server lisensi tidak terbaca. Coba lagi atau hubungi penjual.' };
    }
    return jawab;
  } catch (e) {
    return { ok: false, pesan: `Server lisensi tidak terjangkau (${e.message}). Coba lagi nanti atau hubungi penjual.` };
  }
}

/**
 * Minta tagihan perpanjangan ke server lisensi.
 * @returns {Promise<{ok:boolean, pesan:string, ref?:string, tautan?:string, nominal?:number, masa_bulan?:number}>}
 */
async function perpanjangLewatServer({ masaBulan = null } = {}) {
  const kode = String(set.ambil('lisensi_kode', '') || '').trim();
  if (!kode) return { ok: false, pesan: 'Kode lisensi belum diisi, jadi perpanjangan tidak bisa dibuat.' };
  const isi = { kode, sidik: sidikApp() };
  const bulan = Number(masaBulan);
  if (bulan > 0) isi.masa_bulan = bulan;
  return panggilServer('/api/bayar/buat', isi);
}

/** Status satu tagihan perpanjangan di server lisensi. */
async function statusTagihanServer(ref) {
  if (!ref) return { ok: false, pesan: 'Nomor tagihan kosong.' };
  return panggilServer('/api/bayar/status', { ref });
}

module.exports = {
  MODE, mode, HARI,
  tanggalHariIni, tambahHari, selisihHari,
  milikSendiri,
  ujiCoba, pastikanUjiCoba,
  sidikApp, kunciLisensi,
  status, simpanHasil, hubungiServer, aktifkan,
  alamatServer, panggilServer, perpanjangLewatServer, statusTagihanServer,
};
