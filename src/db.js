'use strict';
/**
 * Koneksi database + dukungan BANYAK PEMBELI (model terpusat).
 *
 * Konsep:
 *  - **Database utama** (`cfg.DB_PATH`) = instalasi milik PENYEDIA (pemilik aplikasi).
 *    Berisi juga tabel master: `pembeli` (daftar pembeli), `lisensi_terbit`, `lisensi_bayar`.
 *  - **Database pembeli** (`data/pembeli/<kode>.db`) = data ISP milik satu pembeli
 *    (pelanggan, tagihan, voucher, dsb). TERPISAH TOTAL antar pembeli.
 *  - Permintaan yang datang lewat jalur `/t/<kode>/...` dijalankan di dalam konteks pembeli itu,
 *    sehingga SEMUA `db.prepare(...)` yang sudah ada di aplikasi otomatis menuju database pembeli
 *    tanpa perlu diubah satu per satu (dipakai `AsyncLocalStorage`).
 *  - Permintaan di jalur biasa (`/dashboard`, dst.) tetap memakai database utama — jadi pemakaian
 *    lama (satu instalasi = satu pemilik, termasuk pembeli yang memasang sendiri) TIDAK berubah.
 *
 * ATURAN:
 *  - Kode modul lain TIDAK boleh menyimpan hasil `db.prepare()` di tingkat atas modul: statement
 *    diikat ke handle database saat itu, sehingga akan bocor ke database yang salah. Pakai
 *    `db.prepare()` di dalam fungsi (yang sudah jadi kebiasaan seluruh aplikasi) atau
 *    `db.siapkan(sql)` yang menyimpan cache PER database.
 *  - Untuk tabel master (mis. `pembeli`, `lisensi_terbit`) pakai `db.utama` secara eksplisit.
 */
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const Database = require('better-sqlite3');
const cfg = require('./config');

const KODE_UTAMA = 'utama';
const DIR_PEMBELI = path.join(path.dirname(cfg.DB_PATH), 'pembeli');
const BERKAS_SCHEMA = path.join(__dirname, 'schema.sql');

const konteks = new AsyncLocalStorage();
/** @type {Map<string, import('better-sqlite3').Database>} */
const handle = new Map();
const cacheStatement = new Map();   // `${kode}::${sql}` -> statement

/* --------------------------------------------------------------- pembukaan */

function siapkanHandle(file) {
  const folder = path.dirname(file);
  if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
  const h = new Database(file, { timeout: 8000 });
  h.pragma('journal_mode = WAL');
  h.pragma('synchronous = NORMAL');
  h.pragma('busy_timeout = 5000');
  h.pragma('foreign_keys = ON');
  return h;
}

/** Handle database utama (instalasi penyedia + tabel master). */
function utama() {
  if (!handle.has(KODE_UTAMA)) handle.set(KODE_UTAMA, siapkanHandle(cfg.DB_PATH));
  return handle.get(KODE_UTAMA);
}

/** Kode pembeli yang sedang aktif di konteks permintaan ini (default `utama`). */
function kodeAktif() {
  return konteks.getStore() || KODE_UTAMA;
}

/** Handle database yang aktif (pembeli bila sedang di konteks pembeli). */
function aktif() {
  const kode = kodeAktif();
  if (kode === KODE_UTAMA) return utama();
  return ambilHandle(kode);
}

/** Jalankan `tugas` di dalam konteks pembeli tertentu. */
function jalankanDalam(kode, tugas) {
  const k = String(kode || KODE_UTAMA).toLowerCase();
  if (k === KODE_UTAMA) return konteks.run(KODE_UTAMA, tugas);
  ambilHandle(k);                       // pastikan file & skema siap
  return konteks.run(k, tugas);
}

/** Buka (dan bila perlu buat) database pembeli. */
function ambilHandle(kode) {
  const k = String(kode || '').toLowerCase();
  if (!k || k === KODE_UTAMA) return utama();
  if (handle.has(k)) return handle.get(k);
  const h = siapkanHandle(berkasPembeli(k));
  skemaHandle(h);
  handle.set(k, h);
  return h;
}

/** Pastikan skema database aktif sudah lengkap (dipakai uji & pemeliharaan). */
function migrasi() {
  skemaHandle(aktif());
  return true;
}

function berkasPembeli(kode) {
  const bersih = String(kode || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
  return path.join(DIR_PEMBELI, `${bersih}.db`);
}

function tutup(kode) {
  const k = String(kode || '').toLowerCase();
  const h = handle.get(k);
  if (h) {
    try { h.close(); } catch (e) { /* diabaikan */ }
    handle.delete(k);
    for (const kunci of [...cacheStatement.keys()]) {
      if (kunci.startsWith(`${k}::`)) cacheStatement.delete(kunci);
    }
  }
}

/** Tutup semua handle (dipakai uji & saat mematikan aplikasi). */
function tutupSemua() {
  for (const k of [...handle.keys()]) tutup(k);
}

/* ------------------------------------------------------------------ skema */

function kolomTabel(tabel) {
  try {
    return aktif().prepare(`PRAGMA table_info(${tabel})`).all().map((r) => r.name);
  } catch (e) {
    return [];
  }
}

/** Tambah kolom hanya bila belum ada (jangan andalkan CREATE TABLE IF NOT EXISTS). */
function tambahKolom(tabel, kolom, definisi) {
  const h = aktif();
  const ada = kolomTabel(tabel);
  if (!ada.length || ada.includes(kolom)) return false;
  h.exec(`ALTER TABLE ${tabel} ADD COLUMN ${kolom} ${definisi}`);
  return true;
}

/**
 * Buat/lengkapi skema pada SATU handle secara eksplisit (tanpa bergantung konteks).
 * ATURAN migrasi (dari kejadian nyata): kolom baru ditambah lewat `tambah` di sini, dan
 * index yang memakai kolom baru dibuat SETELAH kolomnya ada — jangan di schema.sql.
 */
function skemaHandle(h) {
  h.exec(fs.readFileSync(BERKAS_SCHEMA, 'utf8'));
  const kolom = (t) => { try { return h.prepare(`PRAGMA table_info(${t})`).all().map((r) => r.name); } catch (e) { return []; } };
  const tambah = (t, k, def) => {
    const ada = kolom(t);
    if (!ada.length || ada.includes(k)) return false;
    h.exec(`ALTER TABLE ${t} ADD COLUMN ${k} ${def}`);
    return true;
  };
  tambah('nas', 'port', 'INTEGER NOT NULL DEFAULT 8728');
  tambah('pppoe_akun', 'router_id', 'TEXT');
  tambah('pppoe_akun', 'sinkron_at', 'TEXT');
  tambah('pppoe_akun', 'sinkron_pesan', 'TEXT');
  tambah('paket', 'router_id', 'TEXT');
  tambah('paket', 'sinkron_at', 'TEXT');
  tambah('sesi', 'sumber', "TEXT NOT NULL DEFAULT 'manual'");
  // Titik peta pelanggan (menu Peta).
  tambah('pelanggan', 'lat', 'REAL');
  tambah('pelanggan', 'lng', 'REAL');
  tambah('pelanggan', 'acs_serial', 'TEXT');
  // Sesi login disimpan di database UTAMA (satu tempat) dan tercatat milik pembeli mana.
  // Alasan (kejadian nyata): kalau sesi disimpan per database pembeli, membuka halaman pembeli
  // lain dengan cookie sendiri membuat server "tidak menemukan sesi" lalu MENGHAPUS cookie —
  // pengguna jadi ter-logout dari sesinya sendiri hanya karena mengunjungi halaman pembeli lain.
  tambah('sessions', 'pembeli', 'TEXT');
  // ---- 18 Des 2026: MODEL TERPUSAT DIHIDUPKAN LAGI (penyewa/pembeli) ----------------
  // Permintaan user: "terpusat tetapi akun pembeli dibuatkan Bapak (tanpa formulir daftar
  // publik)", "satu alamat, setelah login otomatis masuk ke akunnya sendiri", "kode lisensi
  // per pembeli dari lisensi.keyshanet.my.id, dicek berkala". Kolom lisensi per penyewa
  // disimpan di tabel master `pembeli` (bukan di database penyewa) supaya bisa dikelola
  // pemilik aplikasi tanpa masuk ke akun penyewa.
  tambah('pembeli', 'lisensi_kode', 'TEXT');
  tambah('pembeli', 'lisensi_sampai', 'TEXT');
  tambah('pembeli', 'lisensi_dicek_pada', 'TEXT');
  tambah('pembeli', 'lisensi_jaringan', "TEXT NOT NULL DEFAULT '0'");
  tambah('pembeli', 'lisensi_pesan', 'TEXT');
  h.exec('CREATE INDEX IF NOT EXISTS idx_sesi_sumber_status ON sesi(sumber, status)');

  // ---- 17 Des 2026: PERAN & PANEL `pemilik` DIHAPUS -------------------------------
  // Permintaan user: "Hapus akunnya sama sekali supaya terpusat di aplikasi lisensi".
  // Penjualan lisensi + pembeli terpusat sekarang hanya ada di aplikasi `lisensi-7x4q`.
  // Aman dijalankan berulang (idempoten).
  try {
    // Sesi milik akun tersebut dibersihkan lebih dulu, lalu akunnya dihapus.
    h.prepare("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role = 'pemilik')").run();
    h.prepare("DELETE FROM users WHERE role = 'pemilik'").run();
  } catch (e) { /* tabel belum ada pada instalasi sangat lama — abaikan */ }

  // ---- 18 Des 2026: MODE LISENSI DIHAPUS — SELALU `pembeli` -------------------------
  // Permintaan user: "mode dan pengaturan lisensi hapus karena aplikasi fokus hanya untuk
  // pembeli dan mode aplikasi wajib ke pembeli". Tidak ada lagi mode `uji` (uji coba), `mati`
  // (tanpa kunci), maupun `pemilik`; sakelar "milik saya sendiri" juga dihapus. Instalasi
  // LAMA yang nilainya masih mode lama akan langsung menuntut kode lisensi — ini memang
  // yang diminta (aturan pembeli berlaku untuk semua instalasi, termasuk server penjual).
  try {
    h.prepare("UPDATE pengaturan SET nilai = 'pembeli' WHERE kunci = 'lisensi_mode' AND nilai <> 'pembeli'").run();
    // Penanda lama yang sudah tidak dipakai (jangan dibaca kode baru).
    h.prepare("UPDATE pengaturan SET nilai = '0' WHERE kunci = 'lisensi_milik_sendiri'").run();
    // ALAMAT SERVER LISENSI: penjual punya server lisensi sendiri di jaringannya. Hanya nilai
    // yang PERSIS sama dengan alamat bawaan versi LAMA yang diganti — alamat yang diisi sendiri
    // oleh penjual/pembeli tidak pernah ditimpa.
    const lama = require('./config').URL_LISENSI_LAMA || [];
    const baru = require('./config').URL_LISENSI;
    if (lama.length && baru) {
      const ganti = h.prepare('UPDATE pengaturan SET nilai = ? WHERE kunci = ? AND nilai = ?');
      for (const alamat of lama) ganti.run(baru, 'lisensi_url', alamat);
    }
  } catch (e) { /* tabel pengaturan belum ada — abaikan */ }
  return true;
}

/** Daftar kode pembeli dari tabel master (aman walau tabelnya kosong/belum ada). */
function daftarKodePembeli() {
  try {
    return utama().prepare('SELECT kode, db_file FROM pembeli').all()
      .map((r) => String(r.kode || '').toLowerCase()).filter(Boolean);
  } catch (e) {
    return [];
  }
}

/** Semua baris penyewa (tabel master). Aman walau tabel belum ada / kosong. */
function daftarPembeli() {
  try {
    return utama().prepare('SELECT * FROM pembeli ORDER BY id').all();
  } catch (e) {
    return [];
  }
}

/** Satu baris penyewa berdasarkan kode (huruf besar/kecil dianggap sama). */
function ambilPembeli(kode) {
  const k = String(kode || '').trim().toLowerCase();
  if (!k) return null;
  try {
    return utama().prepare('SELECT * FROM pembeli WHERE lower(kode) = ?').get(k) || null;
  } catch (e) {
    return null;
  }
}

/** Siapkan database utama + SEMUA database pembeli (dipakai saat aplikasi menyala). */
function init() {
  // Ketergantungan melingkar (db <- settings) dihindari: penamaan file pembeli dihitung di sini.
  const m = utama();
  skemaHandle(m);
  handle.set(KODE_UTAMA, m);
  let jumlahPembeli = 0;
  for (const kode of daftarKodePembeli()) {
    try {
      const h = handle.get(kode) || siapkanHandle(berkasPembeli(kode));
      skemaHandle(h);
      handle.set(kode, h);
      jumlahPembeli++;
    } catch (e) {
      console.warn(`database pembeli "${kode}" gagal disiapkan: ${e.message}`);
    }
  }
  return { pembeli: jumlahPembeli };
}

/** Buat database pembeli baru (dipanggil panel pemilik) + isi skema. */
function buatPembeli(kode) {
  const k = String(kode || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!k) throw new Error('Kode pembeli tidak sah');
  const h = siapkanHandle(berkasPembeli(k));   // file baru (kalau ada, dipakai lagi)
  skemaHandle(h);
  handle.set(k, h);
  return berkasPembeli(k);
}

/* --------------------------------------------------------- proxy database */

function siapkan(sql) {
  const kode = kodeAktif();
  const kunci = `${kode}::${sql}`;
  let st = cacheStatement.get(kunci);
  if (!st) {
    st = aktif().prepare(sql);
    cacheStatement.set(kunci, st);
  }
  return st;
}

/**
 * Objek `db` yang dipakai seluruh aplikasi: setiap panggilan diarahkan ke database yang
 * aktif pada konteks permintaan (pembeli) atau database utama.
 */
const db = {
  get nama() { return kodeAktif(); },
  get utama() { return utama(); },
  get pembeli() { return handle.get(kodeAktif()) || aktif(); },
  get terbuka() { return [...handle.keys()]; },

  prepare(sql) { return aktif().prepare(sql); },
  siapkan,
  exec(sql) { return aktif().exec(sql); },
  pragma(...a) { return aktif().pragma(...a); },
  function(nama, fn) { return aktif().function(nama, fn); },
  transaction(fn) { return aktif().transaction(fn); },

  // ---- dukungan multi-pembeli ----
  // Catatan: `get utama()` di atas adalah handle database utama. Fungsi pembukaannya
  // diekspor dengan nama berbeda (handleUtama) supaya tidak menimpa getter tersebut.
  KODE_UTAMA,
  kodeAktif, aktif, handleUtama: utama, jalankanDalam, ambilHandle, berkasPembeli, buatPembeli,
  tutup, tutupSemua, daftarKodePembeli, daftarPembeli, ambilPembeli,
  init, migrasi, tambahKolom, kolomTabel, DIR_PEMBELI,
};

// Skema database utama + SEMUA database pembeli disiapkan saat modul ini pertama dimuat.
// Sama seperti versi sebelumnya: modul lain (dan uji) boleh langsung memakai tabel tanpa
// memanggil init() lebih dulu. `server.js` tetap memanggil `db.init()` lagi (idempoten)
// supaya jumlah database pembeli yang disiapkan tercatat di log.
init();

module.exports = db;
