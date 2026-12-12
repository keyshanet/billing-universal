'use strict';
/**
 * Uji MIGRASI: aplikasi versi baru harus tetap bisa menyala di atas database
 * instalasi LAMA (yang belum punya kolom/index baru), tanpa kehilangan data.
 *
 * Latar belakang (kejadian nyata): `schema.sql` sempat membuat index
 * `idx_sesi_sumber_status ON sesi(sumber, status)`. Instalasi lama sudah punya tabel `sesi`
 * TANPA kolom `sumber`, sehingga `db.exec(schema.sql)` gagal "no such column: sumber"
 * SEBELUM migrasi kolom dijalankan → aplikasi tidak bisa menyala (502) dan hanya terlihat
 * dari log data/aplikasi.log. Uji ini mencegah kelas bug itu terulang.
 *
 * Cara kerja: bangun database dari test/skema-v1.sql (skema beku), isi sedikit data,
 * lalu jalankan `db.init()` seperti saat aplikasi menyala, dan periksa hasilnya.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const DIR = path.join(os.tmpdir(), `bu-migrasi-${Date.now()}`);
fs.mkdirSync(DIR, { recursive: true });
const DB_FILE = path.join(DIR, 'billing.db');
process.env.DB_PATH = DB_FILE;

const Database = require('better-sqlite3');

let lulus = 0; let gagal = 0;
function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

function siapkanDbLama() {
  const db = new Database(DB_FILE);
  db.pragma('journal_mode = WAL');
  db.exec(fs.readFileSync(path.join(__dirname, 'skema-v1.sql'), 'utf8'));
  // Data milik "user" pada instalasi lama — harus tetap utuh setelah migrasi.
  db.prepare("INSERT INTO users (nama, email, password, role) VALUES ('Admin Lama', 'lama@uji.test', 'x', 'admin')").run();
  const paketId = db.prepare("INSERT INTO paket (nama, harga, kecepatan) VALUES ('Home 10 Mbps', 150000, '10 Mbps')").run().lastInsertRowid;
  const pelId = db.prepare("INSERT INTO pelanggan (kode, nama, paket_id) VALUES ('PLG-0001', 'Pelanggan Lama', ?)").run(paketId).lastInsertRowid;
  db.prepare("INSERT INTO pppoe_akun (username, password, pelanggan_id, paket_id) VALUES ('lama01', 'sandiLama', ?, ?)").run(pelId, paketId);
  db.prepare("INSERT INTO sesi (username, rx, tx, status) VALUES ('lama01', 111, 222, 'aktif')").run();
  db.prepare("INSERT INTO nas (nama, host, username) VALUES ('Router Lama', '192.168.88.1', 'admin')").run();
  const kolomSesi = db.prepare('PRAGMA table_info(sesi)').all().map((r) => r.name);
  const kolomNas = db.prepare('PRAGMA table_info(nas)').all().map((r) => r.name);
  db.close();
  return { kolomSesi, kolomNas };
}

async function main() {
  console.log('\n1. Database instalasi lama (skema v1)');
  const { kolomSesi, kolomNas } = siapkanDbLama();
  cek('tabel sesi versi lama belum punya kolom sumber', !kolomSesi.includes('sumber'), kolomSesi.join(','));
  cek('tabel nas versi lama belum punya kolom port', !kolomNas.includes('port'), kolomNas.join(','));
  cek('berkas database lama dibuat', fs.existsSync(DB_FILE));

  console.log('\n2. Aplikasi versi baru menyala di atas database lama');
  let db = null; let galat = null;
  try {
    db = require('../src/db');          // db.init() jalan saat modul dimuat (seperti saat boot)
  } catch (e) {
    galat = e;
  }
  cek('db.init() TIDAK gagal di database lama', !galat, galat ? galat.message : '');

  console.log('\n3. Hasil migrasi');
  if (!galat) {
    const kolomSesi2 = db.prepare('PRAGMA table_info(sesi)').all().map((r) => r.name);
    const kolomNas2 = db.prepare('PRAGMA table_info(nas)').all().map((r) => r.name);
    const kolomPppoe = db.prepare('PRAGMA table_info(pppoe_akun)').all().map((r) => r.name);
    const kolomPaket = db.prepare('PRAGMA table_info(paket)').all().map((r) => r.name);
    cek('kolom sesi.sumber ditambahkan', kolomSesi2.includes('sumber'));
    cek('kolom nas.port ditambahkan', kolomNas2.includes('port'));
    cek('kolom pppoe_akun.router_id/sinkron_at/sinkron_pesan ditambahkan',
      ['router_id', 'sinkron_at', 'sinkron_pesan'].every((k) => kolomPppoe.includes(k)), kolomPppoe.join(','));
    cek('kolom paket.router_id/sinkron_at ditambahkan',
      ['router_id', 'sinkron_at'].every((k) => kolomPaket.includes(k)), kolomPaket.join(','));
    const index = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_sesi_sumber_status'").get();
    cek('index idx_sesi_sumber_status dibuat SETELAH kolomnya ada', Boolean(index));
    cek('index lama idx_sesi_username_status tetap ada',
      Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_sesi_username_status'").get()));

    console.log('\n4. Data lama tetap utuh');
    cek('pengguna lama masih ada', db.prepare("SELECT COUNT(*) AS n FROM users WHERE email='lama@uji.test'").get().n === 1);
    cek('pelanggan & paket lama masih ada',
      db.prepare("SELECT COUNT(*) AS n FROM pelanggan WHERE kode='PLG-0001'").get().n === 1
      && db.prepare("SELECT COUNT(*) AS n FROM paket WHERE nama='Home 10 Mbps'").get().n === 1);
    const sesiLama = db.prepare("SELECT * FROM sesi WHERE username='lama01'").get();
    cek('sesi lama tetap ada dengan trafik utuh', sesiLama && sesiLama.rx === 111 && sesiLama.tx === 222, JSON.stringify(sesiLama));
    cek('sesi lama diberi sumber "manual" (bukan menutupi penarikan router)', sesiLama.sumber === 'manual', sesiLama.sumber);
    cek('akun PPPoE lama tetap ada', db.prepare("SELECT COUNT(*) AS n FROM pppoe_akun WHERE username='lama01'").get().n === 1);

    console.log('\n5. Modul aplikasi bisa dipakai di database hasil migrasi');
    const set = require('../src/lib/settings');
    set.seed();
    cek('pengaturan ter-seed tanpa kehilangan nilai', Boolean(set.ambil('nama_app')));
    const RS = require('../src/lib/router-sync');
    const status = RS.status();
    // Kredensial diambil dari NAS lama yang sudah ada (host + username terisi).
    cek('modul sinkron router membaca database hasil migrasi tanpa galat',
      Boolean(status) && status.host === '192.168.88.1' && status.port === 8728 && status.adaKredensial === true,
      JSON.stringify(status));
    cek('hitungan sesi sumber router bekerja di kolom baru',
      typeof db.prepare("SELECT COUNT(*) AS n FROM sesi WHERE sumber = 'router'").get().n === 'number');
    const T = require('../src/lib/tagihan');
    const t = T.pastikanTagihan(1, '2026-09');
    cek('tagihan bisa dibuat di database hasil migrasi', Boolean(t) && Number(t.nominal) === 150000, JSON.stringify(t && t.nominal));

    console.log('\n6. Migrasi aman dijalankan berulang (idempoten)');
    db.init();
    db.init();
    cek('init() tiga kali tidak menghasilkan duplikasi kolom',
      db.prepare('PRAGMA table_info(sesi)').all().filter((r) => r.name === 'sumber').length === 1);
    cek('data tetap utuh setelah init() berulang',
      db.prepare("SELECT COUNT(*) AS n FROM pelanggan").get().n === 1
      && db.prepare("SELECT COUNT(*) AS n FROM users").get().n === 1);
  }

  console.log('\n7. Pembersihan');
  try { db && db.close(); } catch (e) { /* diabaikan */ }
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* diabaikan */ }

  console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
}

main().catch((e) => {
  console.error('Uji migrasi gagal dijalankan:', e);
  process.exit(1);
});
