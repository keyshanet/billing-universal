'use strict';
/**
 * LISENSI PER PENYEWA (model terpusat) — 18 Des 2026.
 *
 * Permintaan user: penyewa (pembeli) memakai aplikasi di SATU alamat milik penjual, akunnya
 * dibuatkan penjual (tanpa formulir daftar publik), dan **setiap penyewa punya kode lisensi
 * sendiri** yang diterbitkan di server lisensi terpisah `lisensi-7x4q`
 * (`https://lisensi.keyshanet.my.id`), **dicek berkala** oleh aplikasi ini.
 *
 * ATURAN PENTING:
 *  - Data lisensi penyewa disimpan di tabel MASTER `pembeli` (database utama), BUKAN di database
 *    penyewa. Alasannya: penjual harus bisa memperpanjang/menonaktifkan tanpa masuk ke akun
 *    penyewa, dan penyewa tidak boleh bisa mengubah statusnya sendiri.
 *  - Sidik lisensi penyewa BERBEDA per penyewa (`sidikTenant`), karena semua penyewa berada di
 *    server yang sama (hostname & folder database sama). Tanpa ini, kode lisensi penyewa A akan
 *    dianggap "sudah dipakai di instalasi lain" saat penyewa B mengaktifkannya.
 *  - Pemeriksaan dilakukan SERVER-KE-SERVER (bukan dari browser penyewa) dan di-cache
 *    (`JEDA_CEK_MS`). Kegagalan jaringan TIDAK langsung mengunci: ada masa tenggang
 *    (`TENGGANG_HARI`) — internet/server lisensi mati tidak boleh memutus layanan pelanggan ISP.
 *  - Kalau server lisensi MENJAWAB dan menolak (kode salah/nonaktif/habis), penyewa langsung
 *    terkunci. Ini sama dengan aturan lisensi instalasi (jangan menunda penguncian).
 */
const os = require('os');
const crypto = require('crypto');
const db = require('../db');
const cfg = require('../config');

const HARI_MS = 86400000;
const JEDA_CEK_MS = 2 * 3600 * 1000;   // cek ulang paling cepat tiap 2 jam
const TENGGANG_HARI = 3;               // toleransi bila server lisensi tidak terjangkau

function hariIni(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function selisihHari(tanggal, dari = new Date()) {
  if (!tanggal) return null;
  const a = new Date(`${String(tanggal).slice(0, 10)}T00:00:00`);
  const b = new Date(`${hariIni(dari)}T00:00:00`);
  if (Number.isNaN(a.getTime())) return null;
  return Math.round((a.getTime() - b.getTime()) / HARI_MS);
}

/** Kunci sidik instalasi dasar (dibuat sekali di database utama). */
function dasarSidik() {
  const b = db.utama.prepare("SELECT nilai FROM pengaturan WHERE kunci = 'sidik_instalasi'").get();
  const ada = b && b.nilai ? String(b.nilai).trim() : '';
  if (ada) return ada;
  const baru = crypto.randomBytes(16).toString('hex');
  db.utama.prepare("INSERT INTO pengaturan (kunci, nilai) VALUES ('sidik_instalasi', ?) "
    + 'ON CONFLICT(kunci) DO UPDATE SET nilai = excluded.nilai').run(baru);
  return baru;
}

/** Sidik SATU penyewa — mengikat satu kode lisensi ke satu penyewa di server ini. */
function sidikTenant(kode) {
  return crypto.createHash('sha256')
    .update(`${os.hostname()}|tenant:${String(kode || '').toLowerCase()}|${dasarSidik()}`)
    .digest('hex').slice(0, 20);
}

function alamatServer() {
  // Sama dengan lisensi instalasi: alamat diatur di kode (cfg.URL_LISENSI), tidak dari UI.
  const b = db.utama.prepare("SELECT nilai FROM pengaturan WHERE kunci = 'lisensi_url'").get();
  const dariSetelan = b && b.nilai ? String(b.nilai).trim().replace(/\/+$/, '') : '';
  return dariSetelan || cfg.URL_LISENSI;
}

/** Simpan hasil satu pemeriksaan ke baris master (selalu database utama). */
function simpanHasil(kode, isi) {
  const kolom = [];
  const nilai = [];
  for (const [k, v] of Object.entries(isi)) { kolom.push(`${k} = ?`); nilai.push(v); }
  if (!kolom.length) return;
  db.utama.prepare(`UPDATE pembeli SET ${kolom.join(', ')} WHERE lower(kode) = ?`).run(...nilai, String(kode).toLowerCase());
}

/**
 * Minta status lisensi penyewa ke server lisensi (server-ke-server).
 * Endpoint `daftar` dipakai untuk keduanya: ia MENGIKAT sidik saat pertama kali dan
 * MEMERIKSA kecocokan sidik pada pemeriksaan berikutnya (lihat lisensi-7x4q/src/lisensi.js).
 * @returns {Promise<{ok:boolean, jaringan:boolean, jawab?:object, pesan:string}>}
 */
async function tanyaServer(kode, kodeLisensi) {
  const alamat = alamatServer();
  if (!alamat) return { ok: false, jaringan: false, pesan: 'Alamat server lisensi belum diatur.' };
  try {
    const res = await fetch(`${alamat}/api/lisensi/daftar`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kode: kodeLisensi, sidik: sidikTenant(kode), versi: cfg.VERSI, aksi: 'daftar' }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(12000) : undefined,
    });
    const jawab = await res.json().catch(() => null);
    if (!jawab || typeof jawab !== 'object') {
      return { ok: false, jaringan: true, pesan: 'Balasan server lisensi tidak terbaca.' };
    }
    return { ok: Boolean(jawab.ok), jaringan: false, jawab, pesan: String(jawab.pesan || '') };
  } catch (e) {
    return { ok: false, jaringan: true, pesan: `Server lisensi tidak terjangkau (${e.message}).` };
  }
}

/** Hitung keadaan dari data master (tanpa memanggil jaringan). */
function evaluasi(p) {
  const sampai = String(p.lisensi_sampai || '').slice(0, 10);
  const sisa = selisihHari(sampai);
  const dasar = {
    kode: p.kode, nama: p.nama, sampai, sisaHari: sisa,
    pesan: String(p.lisensi_pesan || '').trim(), kodeLisensi: String(p.lisensi_kode || '').trim(),
    perluKunci: false, keadaan: 'aktif',
  };
  if (String(p.status || 'aktif') !== 'aktif') {
    return { ...dasar, perluKunci: true, keadaan: 'nonaktif', pesan: 'Akun penyewa ini dinonaktifkan penjual.' };
  }
  if (!dasar.kodeLisensi) {
    return {
      ...dasar, perluKunci: true, keadaan: 'belum_aktif',
      pesan: 'Lisensi penyewa ini belum dipasang. Hubungi penjual aplikasi.',
    };
  }
  if (!sampai) {
    return {
      ...dasar, perluKunci: true, keadaan: 'belum_aktif',
      pesan: dasar.pesan || 'Lisensi penyewa ini belum aktif. Hubungi penjual aplikasi.',
    };
  }
  if (sisa !== null && sisa >= 0) {
    return {
      ...dasar,
      keadaan: sisa <= 30 ? 'segera_berakhir' : 'aktif',
      pesan: sisa <= 30 ? `Masa berlaku tinggal ${sisa} hari — hubungi penjual untuk memperpanjang.` : `Aktif sampai ${sampai}.`,
    };
  }
  // Sudah lewat. Tenggang HANYA bila upaya terakhir gagal menghubungi server lisensi.
  const jaringan = String(p.lisensi_jaringan || '0') === '1';
  const dicek = Date.parse(p.lisensi_dicek_pada || '') || 0;
  const dalamTenggang = jaringan && dicek && (Date.now() - dicek) <= TENGGANG_HARI * HARI_MS;
  if (dalamTenggang) {
    return {
      ...dasar, keadaan: 'tenggang',
      pesan: `Masa berlaku berakhir ${sampai}. Aplikasi masih dibuka sementara karena server lisensi belum bisa dihubungi (tenggang ${TENGGANG_HARI} hari).`,
    };
  }
  return {
    ...dasar, perluKunci: true, keadaan: 'berakhir',
    pesan: `Masa berlaku berakhir pada ${sampai}. Hubungi penjual aplikasi untuk memperpanjang.`,
  };
}

/**
 * Status lisensi satu penyewa. Menyegarkan dari server lisensi paling cepat tiap `JEDA_CEK_MS`
 * (atau bila `paksa`). SELALU mengembalikan objek (tidak melempar) supaya tidak memutus request.
 * @param {string} kode
 * @param {{paksa?:boolean}} [opsi]
 */
async function cek(kode, { paksa = false } = {}) {
  const k = String(kode || '').toLowerCase();
  const p = db.ambilPembeli(k);
  if (!p) {
    return {
      kode: k, nama: '', sampai: '', sisaHari: null, pesan: 'Akun penyewa tidak ditemukan.',
      kodeLisensi: '', perluKunci: true, keadaan: 'tidak_ada',
    };
  }
  const kodeLisensi = String(p.lisensi_kode || '').trim();
  const dicek = Date.parse(p.lisensi_dicek_pada || '') || 0;
  const perluTanya = kodeLisensi && (paksa || (Date.now() - dicek) > JEDA_CEK_MS);
  if (!perluTanya) return evaluasi(db.ambilPembeli(k) || p);

  const hasil = await tanyaServer(k, kodeLisensi);
  const sekarang = new Date().toISOString();
  if (hasil.ok && hasil.jawab) {
    const j = hasil.jawab;
    simpanHasil(k, {
      lisensi_sampai: String(j.sampai || '').slice(0, 10),
      lisensi_dicek_pada: sekarang,
      lisensi_jaringan: '0',
      lisensi_pesan: String(j.pesan || '').trim(),
    });
  } else if (hasil.jaringan) {
    // Tidak terjangkau: jangan hapus masa berlaku yang sudah ada; cukup catat waktunya.
    simpanHasil(k, {
      lisensi_dicek_pada: sekarang,
      lisensi_jaringan: '1',
      lisensi_pesan: hasil.pesan,
    });
  } else {
    // Server MENJAWAB dan menolak (kode salah/nonaktif/dipakai di tempat lain) → terkunci.
    simpanHasil(k, {
      lisensi_sampai: '',
      lisensi_dicek_pada: sekarang,
      lisensi_jaringan: '0',
      lisensi_pesan: hasil.pesan || 'Lisensi ditolak server lisensi.',
    });
  }
  return evaluasi(db.ambilPembeli(k) || p);
}

/** Alamat & keterangan server lisensi (dipakai panel pemilik; JANGAN dikirim ke penyewa). */
function infoServer() {
  return { alamat: alamatServer(), sidikDasar: dasarSidik() };
}

module.exports = {
  JEDA_CEK_MS, TENGGANG_HARI,
  hariIni, selisihHari,
  sidikTenant, alamatServer, infoServer,
  evaluasi, cek, tanyaServer, simpanHasil,
};
