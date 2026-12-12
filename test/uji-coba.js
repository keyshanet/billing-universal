'use strict';
/**
 * Uji LISENSI WAJIB (instalasi baru / hasil `git clone`).
 *
 * Sejak 18 Des 2026 mode & pengaturan lisensi DIHAPUS (permintaan user: "aplikasi fokus hanya
 * untuk pembeli dan mode aplikasi wajib ke pembeli"). Yang dijaga uji ini:
 *  1. instalasi baru langsung TERKUNCI (HTTP 402) sampai kode lisensi dimasukkan;
 *  2. halaman Lisensi HANYA meminta kode lisensi — tidak ada pilihan mode, masa uji coba,
 *     harga/masa/tenggang, maupun alamat server lisensi;
 *  3. `/setup` tetap terbuka (supaya admin pertama bisa dibuat) dan `/lisensi*` tetap terbuka;
 *  4. aktivasi yang GAGAL tidak membuka aplikasi; aktivasi BERHASIL membuka aplikasi;
 *  5. mode lama di database (`uji`/`mati`/`pemilik`) dipaksa menjadi `pembeli` oleh migrasi —
 *     tidak ada lagi instalasi yang bebas tanpa kode lisensi;
 *  6. alamat server lisensi bawaan versi lama diganti ke alamat server lisensi milik penjual
 *     (nilai yang diisi sendiri TIDAK ditimpa);
 *  7. panel/peran `pemilik` tetap tidak ada (404) — jangan dihidupkan kembali.
 *
 * Server lisensi tiruan dipakai supaya uji tidak bergantung jaringan.
 * Database di folder sementara — TIDAK menyentuh data/billing.db.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Database = require('better-sqlite3');
const cfg = require('../src/config');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bu-lisensi-wajib-'));
const DB = path.join(DIR, 'uji.db');
const PORT = Number(process.env.PORT_UJI || 3985);
const PORT_LISENSI = Number(process.env.PORT_LISENSI_UJI || 3986);
const ALAMAT_LISENSI = `http://127.0.0.1:${PORT_LISENSI}`;

let lulus = 0; let gagal = 0;
function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

function tanggal(offsetHari = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetHari);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* ------------------------------------------------ server lisensi tiruan */
const permintaanServer = [];
let kodeSah = 'LIS-UJI1-UJI1-UJI1';
const serverLisensi = http.createServer((req, res) => {
  let badan = '';
  req.on('data', (c) => { badan += c; });
  req.on('end', () => {
    let isi = {};
    try { isi = JSON.parse(badan || '{}'); } catch (e) { isi = {}; }
    permintaanServer.push({ jalur: req.url, isi });
    res.setHeader('content-type', 'application/json');
    if (!/\/api\/lisensi\/(daftar|cek)$/.test(req.url)) {
      res.statusCode = 404; return res.end(JSON.stringify({ ok: false, pesan: 'jalur tidak dikenal' }));
    }
    if (String(isi.kode || '').toUpperCase() !== kodeSah) {
      return res.end(JSON.stringify({ ok: false, pesan: 'Kode lisensi tidak dikenal.' }));
    }
    res.end(JSON.stringify({
      ok: true, kode: kodeSah, pemilik: 'ASA IT', paket: 'Tahunan', aktif: true,
      sampai: tanggal(365), sisa_hari: 365, pesan: 'Lisensi aktif.',
    }));
  });
});

/* ------------------------------------------------------------ aplikasi uji */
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
    await new Promise((r) => serverLisensi.listen(PORT_LISENSI, '127.0.0.1', r));
    cek('aplikasi siap (instalasi baru)', await mulai());

    console.log('\n1. Instalasi baru = TERKUNCI sampai kode lisensi dimasukkan');
    cek('/login dijawab 402 (terkunci)', (await minta('/login')).status === 402);
    let res = await minta('/dashboard');
    cek('/dashboard terkunci (402)', res.status === 402, String(res.status));
    let html = await res.text();
    cek('halaman menampilkan form aktivasi', html.includes('/lisensi/aktifkan'), html.slice(0, 200));
    cek('halaman terkunci TIDAK meminta alamat server lisensi', !/Alamat server lisensi/i.test(html));
    cek('/setup tetap terbuka (dibuat admin pertama)', (await minta('/setup')).status === 200);
    cek('/lisensi tetap terbuka saat terkunci', (await minta('/lisensi')).status === 200);

    console.log('\n2. Mode lisensi tersimpan selalu "pembeli"');
    cek('lisensi_mode = pembeli', bacaPengaturan('lisensi_mode') === 'pembeli', String(bacaPengaturan('lisensi_mode')));
    cek('alamat server lisensi terisi bawaan penjual', Boolean(String(bacaPengaturan('lisensi_url') || '').trim()), String(bacaPengaturan('lisensi_url')));
    cek('tidak ada lagi pencatatan masa uji coba', !bacaPengaturan('lisensi_uji_mulai'));

    console.log('\n3. Halaman Lisensi HANYA meminta kode lisensi');
    html = await teks('/lisensi');
    cek('isian kode lisensi ada', /id="kode"/.test(html));
    cek('tidak ada pilihan mode aplikasi', !/name="mode"/.test(html) && !/value="uji"/.test(html));
    cek('tidak ada isian masa uji coba / harga / tenggang',
      !/name="uji_hari"/.test(html) && !/name="harga"/.test(html) && !/name="tenggang"/.test(html));
    cek('tidak ada centang "milik saya sendiri"', !/name="milik_sendiri"/.test(html));
    cek('alamat server lisensi tidak ditampilkan', !/name="lisensi_url"/.test(html) && !/127\.0\.0\.1:\d+/.test(html));
    cek('tidak ada teks "uji coba" di halaman lisensi', !/uji coba/i.test(html));

    console.log('\n4. Aktivasi gagal tidak membuka aplikasi');
    setPengaturan({ lisensi_url: ALAMAT_LISENSI });
    await ulang();
    res = await minta('/lisensi/aktifkan', { form: { kode: 'LIS-SALA-HKODE-X' } });
    cek('permintaan aktivasi dijawab (302)', res.status === 302);
    cek('aplikasi masih terkunci setelah aktivasi gagal', (await minta('/dashboard')).status === 402);
    cek('kode salah tidak mengubah alamat server lisensi', bacaPengaturan('lisensi_url') === ALAMAT_LISENSI);

    console.log('\n5. Aktivasi berhasil membuka aplikasi');
    res = await minta('/lisensi/aktifkan', { form: { kode: kodeSah } });
    cek('aktivasi diproses', res.status === 302);
    cek('server lisensi menerima permintaan "daftar"',
      permintaanServer.some((p) => /\/api\/lisensi\/daftar$/.test(p.jalur) && p.isi.kode === kodeSah),
      JSON.stringify(permintaanServer.slice(-2)));
    html = await teks('/lisensi');
    cek('halaman lisensi melaporkan aktif', /aktif/i.test(html) && /ASA IT/.test(html));
    cek('kode lisensi tampil', html.includes(kodeSah));
    res = await minta('/setup', {
      form: { nama_app: 'Net Uji', nama: 'Admin', email: 'admin@uji.test', no_wa: '081200000009', sandi: 'rahasia123' },
    });
    cek('setup admin pertama tersimpan', res.status === 302, String(res.status));
    cek('/dashboard terbuka setelah lisensi aktif', (await minta('/dashboard')).status === 200);
    cek('bilah "masa uji coba" tidak pernah tampil', !/class="bilah-lisensi/.test(await teks('/dashboard')));

    console.log('\n6. Lisensi kedaluwarsa mengunci lagi (tanpa tenggang bila baru diperiksa)');
    setPengaturan({ lisensi_berlaku_sampai: tanggal(-40), lisensi_cek_terakhir: tanggal(0) });
    await ulang();
    cek('/login terkunci lagi setelah masa berlaku habis', (await minta('/login')).status === 402);
    cek('halaman lisensi menyebut berakhir', /berakhir/i.test(await teks('/lisensi')));

    console.log('\n7. Mode lama di database dipaksa menjadi "pembeli" (migrasi)');
    setPengaturan({ lisensi_mode: 'mati', lisensi_kode: '', lisensi_berlaku_sampai: '' });
    await ulang();
    cek('lisensi_mode lama "mati" diubah menjadi pembeli', bacaPengaturan('lisensi_mode') === 'pembeli');
    cek('instalasi yang dulu "mati" kini TERKUNCI (wajib kode)', (await minta('/login')).status === 402);

    setPengaturan({ lisensi_mode: 'uji', lisensi_kode: '', lisensi_berlaku_sampai: '', lisensi_uji_mulai: tanggal(-90) });
    await ulang();
    cek('lisensi_mode lama "uji" diubah menjadi pembeli', bacaPengaturan('lisensi_mode') === 'pembeli');
    cek('masa uji coba lama TIDAK membuka aplikasi', (await minta('/login')).status === 402);

    setPengaturan({ lisensi_mode: 'pemilik' });
    await ulang();
    cek('lisensi_mode lama "pemilik" diubah menjadi pembeli', bacaPengaturan('lisensi_mode') === 'pembeli');

    console.log('\n8. Alamat server lisensi lama diganti ke alamat penjual');
    setPengaturan({ lisensi_url: 'https://amir88.vibecoder.co.id/billing-universal' });
    await ulang();
    cek('alamat bawaan versi lama diganti', bacaPengaturan('lisensi_url') === cfg.URL_LISENSI,
      String(bacaPengaturan('lisensi_url')));
    setPengaturan({ lisensi_url: 'http://192.168.1.50:3099' });
    await ulang();
    cek('alamat yang diisi sendiri TIDAK ditimpa migrasi', bacaPengaturan('lisensi_url') === 'http://192.168.1.50:3099',
      String(bacaPengaturan('lisensi_url')));

    console.log('\n9. Panel & peran "pemilik" tetap tidak ada');
    setPengaturan({ lisensi_url: ALAMAT_LISENSI, lisensi_kode: kodeSah, lisensi_berlaku_sampai: tanggal(365) });
    await ulang();
    cek('halaman /pemilik 404', (await minta('/pemilik')).status === 404);
    cek('menu Panel Pemilik tidak tampil', !/Panel Pemilik/.test(await teks('/lisensi')));
  } catch (e) {
    gagal++;
    console.error('Galat uji:', e);
  } finally {
    await henti();
    try { serverLisensi.close(); } catch (e) { /* diabaikan */ }
    console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
    process.exit(gagal ? 1 : 0);
  }
}

main();
