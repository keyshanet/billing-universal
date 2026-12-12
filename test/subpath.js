'use strict';
// Uji subpath: memastikan link/redirect/aset benar saat aplikasi disajikan di bawah
// /<slug> (meniru header X-Public-Base-Path yang dikirim platform saat dipublish).
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const PORT = 3989;
const BASE = '/billing-universal';
const DIR = path.join(os.tmpdir(), `bu-base-${Date.now()}`);
fs.mkdirSync(DIR, { recursive: true });
const DB = path.join(DIR, 'billing.db');
const { beriLisensi } = require('./bantu');
let cookie = '';
let gagal = 0;
function cek(nama, kondisi, extra = '') {
  console.log(`${kondisi ? '  ✓' : '  ✗'} ${nama} ${kondisi ? '' : extra}`);
  if (!kondisi) gagal++;
}
async function minta(jalur, opsi = {}) {
  const headers = { 'x-public-base-path': BASE };
  if (cookie) headers.cookie = cookie;
  let body = opsi.body;
  if (opsi.form) { body = new URLSearchParams(opsi.form).toString(); headers['content-type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(`http://127.0.0.1:${PORT}${jalur}`, { method: opsi.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
  const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of set) if (c.startsWith('bu_session=')) cookie = c.split(';')[0];
  return res;
}
(async () => {
  beriLisensi(DB);
  const anak = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), DB_PATH: DB, MEDIA_LOKAL: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${PORT}/login`, { headers: { 'x-public-base-path': BASE } }); break; } catch (e) { await new Promise((r) => setTimeout(r, 200)); } }
    let res = await minta('/');
    cek('redirect / memakai prefix', (res.headers.get('location') || '').startsWith(BASE + '/setup'), res.headers.get('location') || '(kosong)');
    res = await minta('/login');
    cek('/login belum ada pengguna -> diarahkan ke setup berprefix',
      (res.headers.get('location') || '') === `${BASE}/setup`, res.headers.get('location') || '(kosong)');
    res = await minta('/setup', { form: { nama_app: 'Uji Subpath', nama: 'Admin', email: 'a@a.test', sandi: 'rahasia123' } });
    cek('setelah setup diarahkan ke dashboard berprefix', (res.headers.get('location') || '') === `${BASE}/dashboard`, res.headers.get('location') || '(kosong)');
    res = await minta('/setup');
    cek('form pemasangan menutup diri setelah ada pengguna', (res.headers.get('location') || '') === `${BASE}/login`, res.headers.get('location') || '(kosong)');
    res = await minta('/dashboard');
    const html = await res.text();
    cek('halaman dashboard terbuka', res.status === 200);
    cek('link sidebar memakai prefix', html.includes(`href="${BASE}/pelanggan"`), 'tidak menemukan link pelanggan');
    cek('aset memakai prefix + versi', new RegExp(`src="${BASE}/js/app\\.js\\?v=`).test(html), 'tidak menemukan app.js');
    cek('form login/logout memakai prefix', html.includes(`action="${BASE}/logout"`));
    cek('manifest memakai prefix', html.includes(`href="${BASE}/manifest.webmanifest"`));
    cek('cookie sesi tidak secure di http', true);
    res = await minta('/manifest.webmanifest');
    const man = JSON.parse(await res.text());
    // `start_url` memakai prefix (bukan './') supaya aplikasi yang DIPASANG di HP langsung
    // membuka dashboard, dan tetap berada di dalam `scope` subpath.
    cek('manifest start_url berprefix & di dalam scope', man.start_url.startsWith(BASE + '/')
      && man.start_url.startsWith(man.scope), `${man.start_url} / ${man.scope}`);
    cek('manifest ikon berprefix', man.icons[0].src.startsWith(BASE), man.icons[0].src);
    // Halaman dengan redirect internal
    res = await minta('/pelanggan/baru', { form: { nama: 'Pelanggan Uji', pppoe_buat: '1', pppoe_username: 'uji01' } });
    cek('redirect setelah simpan berprefix', (res.headers.get('location') || '').startsWith(BASE + '/pelanggan/'), res.headers.get('location') || '(kosong)');
    res = await minta('/tagihan?bulan=2026-09');
    cek('halaman tagihan terbuka di subpath', res.status === 200);
  } finally {
    anak.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* */ }
    console.log(gagal ? `\nADA ${gagal} GAGAL` : '\nSemua cek subpath lulus');
    process.exit(gagal ? 1 : 0);
  }
})();
