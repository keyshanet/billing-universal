'use strict';
/**
 * Uji MODE UJI COBA (instalasi baru / hasil `git clone`).
 *
 * Yang diuji:
 *  - instalasi baru langsung berjalan dalam masa uji coba (bawaan `lisensi_mode = uji`)
 *  - hitungan mulai otomatis & sisa hari tampil
 *  - setelah masa uji habis: LOGIN & semua halaman terkunci (HTTP 402), hanya halaman lisensi
 *    + aktivasi yang terbuka
 *  - aktivasi GAGAL tidak boleh memindahkan mode (supaya salah ketik tidak langsung mengunci)
 *  - setelah lisensi aktif (mode `pembeli`) aplikasi terbuka kembali
 *  - mode `mati` (instalasi penjual) TIDAK pernah terkunci
 *  - mode & peran `pemilik` sudah DIHAPUS (17 Des 2026) — nilai lama tidak mengunci apa pun
 *
 * Database di folder sementara — TIDAK menyentuh data/billing.db.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bu-ujicoba-'));
const DB = path.join(DIR, 'uji.db');
const PORT = Number(process.env.PORT_UJI || 3985);
const AKAR = 10 * 86400000;      // salah ketik tanggal: 10 hari lalu

let lulus = 0; let gagal = 0;
function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

function tanggal(offsetHari = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetHari);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

let anak = null;
async function mulai() {
  anak = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_PATH: DB, MEDIA_LOKAL: '1', NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  anak.stdout.on('data', (d) => { const t = String(d); if (/GAGAL|GALAT/.test(t)) process.stdout.write(`[app] ${t}`); });
  anak.stderr.on('data', (d) => process.stderr.write(`[app err] ${d}`));
  for (let i = 0; i < 80; i++) {
    try { await fetch(`http://127.0.0.1:${PORT}/login`); return true; } catch (e) { await new Promise((r) => setTimeout(r, 250)); }
  }
  return false;
}
function henti() {
  if (!anak) return Promise.resolve();
  const a = anak; anak = null;
  return new Promise((r) => { a.on('exit', () => r()); a.kill('SIGTERM'); setTimeout(r, 3000); });
}
async function ulang() { await henti(); return mulai(); }

function setPengaturan(obj) {
  const d = new Database(DB);
  const up = d.prepare('INSERT INTO pengaturan (kunci, nilai) VALUES (?, ?) ON CONFLICT(kunci) DO UPDATE SET nilai = excluded.nilai');
  d.transaction(() => { for (const [k, v] of Object.entries(obj)) up.run(k, String(v)); })();
  d.close();
}
function bacaPengaturan(kunci) {
  const d = new Database(DB, { readonly: true });
  const b = d.prepare('SELECT nilai FROM pengaturan WHERE kunci = ?').get(kunci);
  d.close();
  return b ? b.nilai : null;
}

let cookie = '';
async function minta(jalur, opsi = {}) {
  const headers = { ...(opsi.headers || {}) };
  if (cookie) headers.cookie = cookie;
  let body = opsi.body;
  if (opsi.form) {
    body = new URLSearchParams(opsi.form).toString();
    headers['content-type'] = 'application/x-www-form-urlencoded';
  }
  const res = await fetch(`http://127.0.0.1:${PORT}${jalur}`, {
    method: opsi.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual',
  });
  const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of set) if (c.startsWith('bu_session=')) cookie = c.split(';')[0];
  return res;
}
async function teks(jalur, opsi) { return (await minta(jalur, opsi)).text(); }

async function main() {
  try {
    cek('aplikasi siap (instalasi baru)', await mulai());

    console.log('\n1. Instalasi baru = masa uji coba');
    let res = await minta('/login');
    cek('halaman login terbuka (belum terkunci)', res.status === 302 || res.status === 200, String(res.status));
    let html = await teks('/setup');
    cek('halaman setup menyebut masa uji coba', /masa uji coba 14 hari/i.test(html), html.slice(0, 300));
    cek('mode bawaan = uji', bacaPengaturan('lisensi_mode') === 'uji', String(bacaPengaturan('lisensi_mode')));
    cek('tanggal mulai uji coba dicatat otomatis', bacaPengaturan('lisensi_uji_mulai') === tanggal(0), String(bacaPengaturan('lisensi_uji_mulai')));
    cek('alamat server lisensi terisi bawaan', /vibecoder\.co\.id/.test(String(bacaPengaturan('lisensi_url'))), String(bacaPengaturan('lisensi_url')));

    await minta('/setup', {
      form: { nama_app: 'ISP Uji', nama: 'Admin Uji', email: 'admin@uji.test', no_wa: '081200000009', sandi: 'rahasia123' },
    });
    html = await teks('/dashboard');
    cek('dashboard terbuka selama masa uji', html.includes('Masa uji coba'), html.slice(0, 200));
    cek('sisa hari tampil', /sisa 14 hari/.test(html), (html.match(/sisa \d+ hari/) || [])[0]);
    html = await teks('/lisensi');
    cek('halaman lisensi menampilkan mode uji coba', /uji coba/i.test(html) && /sisa 14 hari/.test(html));

    console.log('\n2. Masa uji habis → terkunci');
    await henti();
    setPengaturan({ lisensi_uji_mulai: tanggal(-30), lisensi_uji_hari: '14' });
    cek('dijalankan ulang', await mulai());
    res = await minta('/login');
    let badan = await res.text();
    cek('/login dijawab 402 (terkunci)', res.status === 402, String(res.status));
    cek('halaman "Masa uji coba berakhir"', /Masa uji coba berakhir/i.test(badan), badan.slice(0, 300));
    cek('form aktivasi tersedia tanpa login', badan.includes('/lisensi/aktifkan') && /Alamat server lisensi/.test(badan));

    res = await minta('/dashboard');
    cek('/dashboard terkunci (402)', res.status === 402, String(res.status));
    res = await minta('/lisensi');
    cek('/lisensi tetap terbuka saat terkunci', res.status === 200, String(res.status));
    res = await minta('/setup');
    cek('/setup tetap terbuka (sudah ada admin → 302)', res.status === 302, String(res.status));

    console.log('\n3. Aktivasi gagal TIDAK boleh mengunci/mengubah mode');
    res = await minta('/lisensi/aktifkan', { form: { kode: 'LIS-AAAA-BBBB-CCCC', server: 'http://127.0.0.1:9/tidak-ada' } });
    cek('permintaan aktivasi dijawab (302)', res.status === 302, String(res.status));
    cek('mode masih uji (tidak dipindah ke pembeli)', bacaPengaturan('lisensi_mode') === 'uji', String(bacaPengaturan('lisensi_mode')));
    res = await minta('/login');
    cek('masih terkunci setelah aktivasi gagal', res.status === 402, String(res.status));

    console.log('\n4. Lisensi aktif (mode pembeli) → terbuka lagi');
    await henti();
    setPengaturan({
      lisensi_mode: 'pembeli',
      lisensi_kode: 'LIS-AAAA-BBBB-CCCC',
      lisensi_berlaku_sampai: tanggal(365),
      lisensi_cek_terakhir: tanggal(0),
    });
    cek('dijalankan ulang', await mulai());
    res = await minta('/login');
    cek('/login terbuka', res.status !== 402, String(res.status));
    res = await minta('/dashboard');
    html = await res.text();
    cek('dashboard terbuka', res.status === 200, String(res.status));
    cek('bilah uji coba tidak muncul lagi', !/class="bilah-lisensi/.test(html),
      (html.match(/.{0,80}bilah-lisensi.{0,80}/) || [])[0] || '');
    cek('chip "sisa" lisensi tampil', /sisa/i.test(await teks('/lisensi')));

    console.log('\n5. Instalasi penjual (mode mati/pemilik) tidak pernah terkunci');
    await henti();
    setPengaturan({ lisensi_mode: 'mati', lisensi_kode: '', lisensi_berlaku_sampai: '', lisensi_uji_mulai: tanggal(-400) });
    cek('dijalankan ulang (mode mati)', await mulai());
    cek('/login terbuka walau uji coba jauh lewat', (await minta('/login')).status !== 402);
    await henti();
    // Mode `pemilik` lama (aplikasi ini jadi server lisensi) sudah tidak ada. Nilai tersimpan
    // 'pemilik' harus diperlakukan seperti 'mati' → tidak mengunci apa pun (migrasi juga
    // mengubahnya menjadi 'mati'; lihat src/db.js).
    setPengaturan({ lisensi_mode: 'pemilik' });
    cek('dijalankan ulang (mode pemilik lama)', await mulai());
    cek('/login terbuka walau mode tersimpan masih "pemilik"', (await minta('/login')).status !== 402);

    console.log('\n5b. Instalasi MILIK PENJUAL SENDIRI: uji coba tidak berlaku (14 Des 2026)');
    // Keluhan pemilik aplikasi: "kenapa pemilik masih ada tampilan uji coba?" — instalasi
    // hasil git clone di server kantornya berjalan mode `uji`, sehingga bilah uji coba muncul
    // dan akhirnya terkunci. Sekarang instalasi milik sendiri dianggap BERLISENSI.
    await henti();
    setPengaturan({
      lisensi_mode: 'uji', lisensi_uji_mulai: tanggal(-400), lisensi_milik_sendiri: '1',
      lisensi_kode: '', lisensi_berlaku_sampai: '',
    });
    cek('dijalankan ulang (uji coba habis, milik sendiri)', await mulai());
    cek('instalasi milik sendiri TIDAK terkunci', (await minta('/login')).status !== 402);
    await minta('/login', { form: { identitas: 'admin@uji.test', sandi: 'rahasia123' } });
    html = await (await minta('/dashboard')).text();
    cek('bilah uji coba TIDAK tampil di instalasi milik sendiri', !/class="bilah-lisensi/.test(html),
      (html.match(/.{0,80}bilah-lisensi.{0,80}/) || [])[0] || '');
    const halaman = await (await minta('/lisensi')).text();
    cek('halaman lisensi menyebut "milik sendiri"', /milik sendiri/i.test(halaman));
    // Dimatikan lagi → uji coba kembali mengunci (supaya sakelar ini tidak "nyangkut").
    await henti();
    setPengaturan({ lisensi_milik_sendiri: '0' });
    cek('dijalankan ulang (sakelar dimatikan)', await mulai());
    cek('uji coba kembali mengunci bila sakelar dimatikan', (await minta('/login')).status === 402);

    console.log('\n6. Peran & panel `pemilik` SUDAH DIHAPUS (17 Des 2026)');
    await henti();
    setPengaturan({ lisensi_mode: 'mati' });
    await mulai();
    cookie = '';
    await minta('/login', { form: { identitas: 'admin@uji.test', sandi: 'rahasia123' } });
    cek('halaman /pemilik sudah tidak ada (404)', (await minta('/pemilik')).status === 404);
    cek('menu Panel Pemilik tidak tampil di beranda', !/Panel Pemilik/.test(await (await minta('/dashboard')).text()));
    const lisensiHtml = await (await minta('/lisensi')).text();
    cek('tombol "Panel Pemilik" hilang dari halaman lisensi', !/Panel Pemilik/.test(lisensiHtml));
    cek('mode "pemilik" tidak bisa dipilih lagi', !/value="pemilik"/.test(lisensiHtml));
    res = await minta('/pengguna/simpan', {
      form: { nama: 'AkunPemilik', email: 'pemilik@uji.test', role: 'pemilik', sandi: 'rahasia123' },
    });
    const htmlPengguna = await (await minta('/pengguna')).text();
    cek('peran "pemilik" tidak bisa dibuat lewat form pengguna',
      !/role="pemilik"|>\s*pemilik\s*</i.test(htmlPengguna), `status ${res.status}`);

    console.log('\n6b. Migrasi: akun `pemilik` dihapus & instalasi ditandai milik sendiri');
    // Skenario nyata: server kantor penjual dulu punya akun ber-peran `pemilik`. Setelah update,
    // akun itu dihapus TAPI instalasi harus tetap bebas kunci (lisensi_milik_sendiri = '1'
    // dipasang migrasi SEBELUM akunnya dihapus).
    await henti();
    const D = require('better-sqlite3');
    const dbx = new D(DB);
    dbx.prepare("INSERT INTO users (nama, email, no_wa, password, role, status) VALUES (?, ?, ?, ?, 'pemilik', 'aktif')")
      .run('Pemilik Lama', 'lama@uji.test', '081299999999', 'x');
    dbx.prepare("UPDATE pengaturan SET nilai = 'pemilik' WHERE kunci = 'lisensi_mode'").run();
    dbx.prepare("UPDATE pengaturan SET nilai = '0' WHERE kunci = 'lisensi_milik_sendiri'").run();
    dbx.close();
    cek('dijalankan ulang (migrasi berjalan)', await mulai());
    const cekDb = new D(DB, { readonly: true });
    cek('akun ber-peran pemilik dihapus migrasi',
      Number(cekDb.prepare("SELECT COUNT(*) n FROM users WHERE role = 'pemilik'").get().n) === 0);
    cek('instalasi ditandai milik sendiri SEBELUM akun dihapus',
      String(cekDb.prepare("SELECT nilai FROM pengaturan WHERE kunci = 'lisensi_milik_sendiri'").get().nilai) === '1');
    cek('mode tersimpan "pemilik" diubah menjadi "mati"',
      String(cekDb.prepare("SELECT nilai FROM pengaturan WHERE kunci = 'lisensi_mode'").get().nilai) === 'mati');
    cekDb.close();
    cek('instalasi tetap terbuka setelah migrasi', (await minta('/login')).status !== 402);

    console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
  } finally {
    await henti();
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* diabaikan */ }
  }
  process.exit(gagal ? 1 : 0);
}

main().catch((e) => { console.error('UJI GAGAL:', e && e.stack ? e.stack : e); henti().then(() => process.exit(1)); });
