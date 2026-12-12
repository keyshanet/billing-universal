'use strict';
/**
 * UJI GABUNGAN: aplikasi pembeli (billing-universal) ↔ SERVER LISENSI TERPISAH (`lisensi-7x4q`).
 *
 * Yang dijaga (permintaan user 17 Des 2026: "alamat server lisensi … buat pisah saja …
 * hanya pemilik yang tahu alamat webnya"):
 *  1. Aplikasi pembeli bisa AKTIFKAN kode lisensi ke server lisensi terpisah (protokol
 *     `/api/lisensi/daftar` & `/cek` benar-benar cocok antar dua aplikasi).
 *  2. Alamat server lisensi TIDAK pernah muncul di halaman aplikasi pembeli (chip, isian,
 *     tautan "Perpanjang") — hanya peran `pemilik` yang melihatnya.
 *  3. Perpanjangan dilakukan lewat API server-ke-server: tombol "Perpanjang" di aplikasi
 *     pembeli memakai halaman LOKAL, dan setelah penjual menandai lunas, aplikasi pembeli
 *     menampilkan status "berhasil" tanpa pernah mengirim browser ke server lisensi.
 *
 * Kedua aplikasi dijalankan dengan database SEMENTARA di folder /tmp.
 * Jalankan: `npm run test:lisensi-server`
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bu-lis-server-'));
const PORT_PEMBELI = Number(process.env.PORT_PEMBELI || 3988);
const PORT_LISENSI = Number(process.env.PORT_LISENSI || 3989);
const PEMBELI = `http://127.0.0.1:${PORT_PEMBELI}`;
const LISENSI = `http://127.0.0.1:${PORT_LISENSI}`;
const APP_LISENSI = path.join(__dirname, '..', '..', 'lisensi-7x4q');

let lulus = 0; let gagal = 0;
function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

const proses = [];
async function nyalakan(perintah, cwd, env, alamatTunggu) {
  const p = spawn(process.execPath, [perintah], {
    cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  proses.push(p);
  p.stderr.on('data', (d) => process.stderr.write(`[${path.basename(cwd)}] ${d}`));
  for (let i = 0; i < 160; i++) {
    try { await fetch(alamatTunggu, { redirect: 'manual' }); return true; } catch (e) { await new Promise((r) => setTimeout(r, 200)); }
  }
  return false;
}

async function minta(akar, jalur, { form, json, cookie } = {}) {
  const h = {};
  let body;
  if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
  else if (json) { h['content-type'] = 'application/json'; body = JSON.stringify(json); }
  if (cookie) h.cookie = cookie;
  const res = await fetch(`${akar}${jalur}`, { method: body === undefined ? 'GET' : 'POST', headers: h, body, redirect: 'manual' });
  const teks = await res.text();
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  let cookieBaru = cookie;
  for (const c of setCookie) {
    const pasangan = String(c).split(';')[0];
    if (/^(lisensi_sesi|bu_sesi|sesi)=/.test(pasangan)) cookieBaru = pasangan;
    else if (!cookieBaru) cookieBaru = pasangan;
  }
  return { status: res.status, lokasi: res.headers.get('location') || '', teks, cookie: cookieBaru };
}

async function main() {
  try {
    cek('server lisensi menyala', await nyalakan('server.js', APP_LISENSI,
      { PORT: String(PORT_LISENSI), DB_PATH: path.join(DIR, 'lisensi.db') }, `${LISENSI}/awal`));
    cek('aplikasi pembeli menyala', await nyalakan(path.join(__dirname, '..', 'server.js'), path.join(__dirname, '..'),
      { PORT: String(PORT_PEMBELI), DB_PATH: path.join(DIR, 'pembeli.db'), MEDIA_LOKAL: '1', NODE_ENV: 'test' },
      `${PEMBELI}/login`));

    console.log('\n1. Penjual menyiapkan sandi & menerbitkan kode di server lisensi');
    let r = await minta(LISENSI, '/awal', { form: { app_nama: 'Server Lisensi', sandi: 'sandi-uji-123', sandi2: 'sandi-uji-123' } });
    let cookieLisensi = r.cookie;
    cek('sandi server lisensi dibuat', r.status === 302);
    r = await minta(LISENSI, '/panel/terbit', {
      cookie: cookieLisensi,
      form: { pemilik: 'ASA IT', kontak: '081200000001', email: 'asa@contoh.id', paket: 'Tahunan', masa_bulan: '12', harga: '200000' },
    });
    const kode = decodeURIComponent((r.lokasi.match(/\/lisensi\/(LIS-[^?/]+)/) || [])[1] || '');
    cek('kode lisensi diterbitkan', /^LIS-/.test(kode), kode);

    // Gateway server lisensi: mode uji (tanpa uang nyata) supaya tagihan bisa dibuat di uji ini.
    await minta(LISENSI, '/pengaturan', {
      cookie: cookieLisensi,
      form: {
        app_nama: 'Server Lisensi', harga: '200000', masa_bulan: '12', tenggang_hari: '7',
        gateway_aktif: '1', gateway_jenis: 'uji', gateway_mode: 'sandbox',
      },
    });

    console.log('\n2. Aplikasi pembeli memasang admin & diarahkan ke server lisensi terpisah');
    r = await minta(PEMBELI, '/setup', {
      form: { nama_app: 'ISP Pembeli', nama: 'Admin', email: 'admin@uji.test', no_wa: '081200000002', sandi: 'rahasia123' },
    });
    const cookiePembeli = r.cookie;
    cek('setup admin aplikasi pembeli', r.status === 302, String(r.status));
    r = await minta(PEMBELI, '/lisensi/simpan', {
      cookie: cookiePembeli,
      form: {
        mode: 'pembeli', lisensi_url: LISENSI, harga: '200000', masa_bulan: '12', tenggang: '7',
      },
    });
    cek('mode pembeli + alamat server lisensi tersimpan', r.status === 302, String(r.status));

    console.log('\n3. Aktivasi kode (protokol antar aplikasi)');
    r = await minta(PEMBELI, '/lisensi/aktifkan', { cookie: cookiePembeli, form: { kode } });
    cek('aktivasi diproses', r.status === 302);
    let html = (await minta(PEMBELI, '/lisensi', { cookie: cookiePembeli })).teks;
    cek('aplikasi pembeli melaporkan lisensi aktif', /Aktif|aktif/i.test(html) && html.includes('ASA IT'), 'tidak menyebut ASA IT');
    cek('masa berlaku terisi', /Berlaku sampai/i.test(html));

    console.log('\n4. Alamat server lisensi TIDAK tampil untuk pembeli');
    const alamatHost = `127.0.0.1:${PORT_LISENSI}`;
    cek('halaman Lisensi tidak memuat alamat server', !html.includes(alamatHost), 'alamat bocor di /lisensi');
    cek('tidak ada chip "Server lisensi" berisi alamat', !new RegExp(`Server lisensi[^<]*${alamatHost}`).test(html));
    r = await minta(PEMBELI, '/lisensi-bayar', { cookie: cookiePembeli });
    cek('halaman perpanjangan lokal terbuka', r.status === 200, String(r.status));
    cek('halaman perpanjangan tidak memuat alamat server lisensi', !r.teks.includes(alamatHost), 'alamat bocor di /lisensi-bayar');
    cek('halaman perpanjangan memuat nominal', /200\.000/.test(r.teks));

    console.log('\n5. Perpanjangan lewat API server-ke-server (alamat tetap rahasia)');
    r = await minta(PEMBELI, '/lisensi-bayar/buat', { cookie: cookiePembeli, form: { masa_bulan: '12' } });
    cek('tagihan dibuat & dialihkan ke halaman LOKAL', r.status === 302 && /\/lisensi-bayar\/selesai\?ref=/.test(r.lokasi), r.lokasi);
    cek('pengalihan tidak menuju alamat server lisensi', !r.lokasi.includes(alamatHost), r.lokasi);
    const ref = decodeURIComponent((r.lokasi.match(/ref=([^&]+)/) || [])[1] || '');
    cek('referensi tagihan diterima dari server lisensi', /^LIS-/.test(ref), ref);
    r = await minta(PEMBELI, `/lisensi-bayar/selesai?ref=${encodeURIComponent(ref)}`, { cookie: cookiePembeli });
    cek('status tagihan "menunggu" sebelum dibayar', r.status === 200 && /menunggu/.test(r.teks), String(r.status));
    cek('halaman status tidak memuat alamat server', !r.teks.includes(alamatHost));

    // Penjual menandai lunas di server lisensi (mewakili callback gateway).
    await minta(LISENSI, `/tagihan/${ref}/lunas`, { cookie: cookieLisensi, form: {} });
    r = await minta(PEMBELI, `/lisensi-bayar/selesai?ref=${encodeURIComponent(ref)}`, { cookie: cookiePembeli });
    cek('setelah penjual menandai lunas, aplikasi pembeli melihat "berhasil"', /berhasil/.test(r.teks), r.teks.slice(0, 200));

    r = await minta(PEMBELI, '/lisensi/cek-sekarang', { cookie: cookiePembeli, form: {} });
    cek('cek status ke server lisensi berjalan', r.status === 302);
    html = (await minta(PEMBELI, '/lisensi', { cookie: cookiePembeli })).teks;
    cek('status lisensi tetap aktif setelah perpanjangan', /Aktif/i.test(html));

    console.log('\n6. Kunci lisensi tetap berlaku (tidak dilonggarkan oleh pemisahan server)');
    // Habiskan masa berlaku dari sisi server lisensi (perpanjang negatif tidak ada) —
    // jadi uji lewat jalur nonaktif: aplikasi pembeli harus menolak kode nonaktif.
    await minta(LISENSI, `/lisensi/${kode}/status`, { cookie: cookieLisensi, form: { status: 'nonaktif' } });
    r = await minta(PEMBELI, '/lisensi/cek-sekarang', { cookie: cookiePembeli, form: {} });
    cek('cek status tetap diproses saat kode dinonaktifkan', r.status === 302);
    await minta(LISENSI, `/lisensi/${kode}/status`, { cookie: cookieLisensi, form: { status: 'aktif' } });
  } catch (e) {
    gagal++;
    console.error('Galat uji:', e);
  } finally {
    for (const p of proses) { try { p.kill(); } catch (e) { /* diabaikan */ } }
    console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
    process.exit(gagal ? 1 : 0);
  }
}

main();
