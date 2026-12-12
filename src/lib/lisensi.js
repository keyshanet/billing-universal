'use strict';
/**
 * Lisensi aplikasi — SISI PEMBELI SAJA.
 *
 * Sejarah singkat (jangan dihidupkan kembali tanpa bertanya):
 *  - Sisi PENJUAL (menerbitkan kode, panel pemilik, pembeli terpusat `/t/<kode>`) sudah DIHAPUS
 *    17 Des 2026 dan dipindah ke aplikasi terpisah `lisensi-7x4q`.
 *  - Mode lisensi (uji coba / tanpa lisensi / milik sendiri) juga DIHAPUS (permintaan user
 *    17 Des 2026: "mode dan pengaturan lisensi hapus karena aplikasi fokus hanya untuk pembeli
 *    dan mode aplikasi wajib ke pembeli"). Sekarang:
 *      * mode selalu `pembeli` — tidak ada masa uji coba dan tidak ada pengecualian;
 *      * instalasi baru TERKUNCI sampai kode lisensi dari penjual dimasukkan;
 *      * halaman Lisensi hanya meminta KODE (alamat server lisensi diatur di kode konfigurasi,
 *        lihat `cfg.URL_LISENSI`, dan tidak pernah dikirim ke browser).
 *
 * ATURAN yang tetap berlaku:
 *  - Saat masa berlaku habis: LOGIN DIBLOKIR, hanya halaman "akun berakhir" yang tampil.
 *    Data TIDAK pernah dihapus/diubah oleh modul ini.
 *  - Bila server lisensi tidak terjangkau, aplikasi masih boleh dipakai sampai masa tenggang
 *    (`lisensi_tenggang_hari`, bawaan 7 hari) — internet mati tidak boleh langsung mengunci
 *    pembayaran pelanggan di lapangan.
 *  - Keterbatasan yang jujur: lisensi ini dipasang di server pembeli, jadi pembeli yang
 *    berpengetahuan teknis tetap BISA mengakalinya (mengubah database/berkas kode). Ini
 *    pemeriksaan keadilan pemakaian, bukan pelindung anti-bajak yang mutlak.
 */
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');
const set = require('./settings');
const audit = require('./audit');
const cfg = require('../config');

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

/* ============================================ STATUS LISENSI INSTALASI INI */

/**
 * Status lisensi INSTALASI INI (dipakai penjaga login).
 * Mode SELALU `pembeli` — tidak ada uji coba/pengecualian.
 * @returns {{mode:string, perluKunci:boolean, keadaan:string, sisaHari:number|null, pesan:string,
 *            kode:string, sampai:string}}
 */
function status() {
  const dasar = {
    mode: 'pembeli', perluKunci: false, keadaan: 'mati', sisaHari: null, pesan: '', kode: '', sampai: '',
  };
  const kode = String(set.ambil('lisensi_kode', '') || '').trim();
  const sampai = String(set.ambil('lisensi_berlaku_sampai', '') || '').trim().slice(0, 10);

  if (!kode || !sampai) {
    return {
      ...dasar, perluKunci: true, keadaan: 'belum_aktif', kode, sampai,
      pesan: 'Instalasi ini belum diaktifkan. Masukkan kode lisensi yang Anda terima dari penjual, lalu coba lagi.',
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
  const alamat = alamatServer();
  const kode = String(set.ambil('lisensi_kode', '') || '').trim();
  if (!alamat) return { ok: false, pesan: 'Alamat server lisensi belum diatur di aplikasi ini. Hubungi penjual.' };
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
    return {
      ok: false,
      pesan: `Server lisensi tidak terjangkau (${e.message}). Aplikasi tetap bisa dipakai selama masa tenggang.`,
    };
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
  set.simpan({ lisensi_kode: bersih });
  const hasil = await hubungiServer({ aksi: 'daftar' });
  if (!hasil.ok) {
    return { ok: false, pesan: hasil.pesan, data: hasil.data };
  }
  return {
    ok: true,
    pesan: `Lisensi aktif untuk ${hasil.data.pemilik || 'pembeli'} sampai ${hasil.data.sampai}.`,
    data: hasil.data,
  };
}

/* ============================ PERPANJANGAN LEWAT SERVER LISENSI (terpisah) */

/**
 * Alamat SERVER LISENSI (aplikasi `lisensi-7x4q` milik penjual).
 * PENTING: alamat ini HANYA dipakai di sisi server. Jangan pernah mengirimkannya ke browser
 * (jangan ditaruh di view, href, JSON, atau pesan galat).
 */
function alamatServer() {
  return String(set.ambil('lisensi_url', '') || '').trim().replace(/\/+$/, '');
}

/** Panggil API server lisensi (server-ke-server). Selalu mengembalikan objek, tidak melempar. */
async function panggilServer(jalur, isi = {}) {
  const alamat = alamatServer();
  if (!alamat) return { ok: false, pesan: 'Alamat server lisensi belum diatur. Hubungi penjual.' };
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
  HARI,
  tanggalHariIni, tambahHari, selisihHari,
  sidikApp, kunciLisensi,
  status, simpanHasil, hubungiServer, aktifkan,
  alamatServer, panggilServer, perpanjangLewatServer, statusTagihanServer,
};
