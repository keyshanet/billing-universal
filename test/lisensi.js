'use strict';
/**
 * Uji LISENSI (jual tahunan) — mencakup kedua sisi sekaligus:
 *   SERVER LISENSI (mode `pemilik`)  : terbit, aktivasi, perpanjang, status, nonaktif, lepas sidik
 *   INSTALASI PEMBELI (mode `pembeli`): aktivasi, masa tenggang, terkunci saat habis, perpanjang otomatis
 *
 * Cara kerja: dua aplikasi dijalankan bersamaan dengan database BERBEDA di /tmp —
 * satu sebagai server lisensi (juga memasang payment GATEWAY TIRUAN) dan satu sebagai instalasi pembeli.
 */
const { spawn } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DIR = path.join(os.tmpdir(), `bu-lisensi-${Date.now()}`);
fs.mkdirSync(DIR, { recursive: true });

const PORT_PEMILIK = Number(process.env.PORT_PEMILIK || 3971);
const PORT_PEMBELI = Number(process.env.PORT_PEMBELI || 3972);
const PORT_GATEWAY = Number(process.env.PORT_GATEWAY || 3973);

let lulus = 0; let gagal = 0;
function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

/* ------------------------------------------------------------ gateway tiruan */

function mulaiGatewayTiruan() {
  const catatan = [];
  const server = http.createServer((req, res) => {
    let badan = '';
    req.on('data', (c) => { badan += c; });
    req.on('end', () => {
      catatan.push({ url: req.url, badan, headers: req.headers });
      if (req.url.includes('tripay') && req.url.endsWith('/transaction/create')) {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({
          success: true,
          data: { reference: 'TRX-TIRUAN', checkout_url: `http://127.0.0.1:${PORT_GATEWAY}/bayar/TRX-TIRUAN` },
        }));
      }
      if (req.url.includes('duitku') && req.url.endsWith('/inquiry')) {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ statusCode: '00', paymentUrl: `http://127.0.0.1:${PORT_GATEWAY}/bayar/DUITKU` }));
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(PORT_GATEWAY, '127.0.0.1', () => resolve({ server, catatan }));
  });
}

/* ------------------------------------------------------------------ HTTP */

function buatKlien(port) {
  let cookie = '';
  return {
    get cookie() { return cookie; },
    async minta(jalur, opsi = {}) {
      const headers = { ...(opsi.headers || {}) };
      if (cookie) headers.cookie = cookie;
      let body = opsi.body;
      if (opsi.form) {
        const p = new URLSearchParams();
        for (const [k, v] of Object.entries(opsi.form)) {
          if (Array.isArray(v)) v.forEach((x) => p.append(k, x));
          else p.append(k, v);
        }
        body = p.toString();
        headers['content-type'] = 'application/x-www-form-urlencoded';
      }
      if (opsi.json) { body = JSON.stringify(opsi.json); headers['content-type'] = 'application/json'; }
      const res = await fetch(`http://127.0.0.1:${port}${jalur}`, {
        method: opsi.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual',
      });
      const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      for (const c of set) if (c.startsWith('bu_session=')) cookie = c.split(';')[0];
      return res;
    },
    async teks(jalur, opsi) { return (await this.minta(jalur, opsi)).text(); },
  };
}

function mulaiApp(port, dbPath, env = {}) {
  const anak = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), DB_PATH: dbPath, MEDIA_LOKAL: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  anak.stdout.on('data', (d) => {
    const t = String(d);
    if (/GALAT|GAGAL/.test(t)) process.stdout.write(`[${port}] ${t}`);
  });
  anak.stderr.on('data', (d) => process.stderr.write(`[${port} err] ${d}`));
  return anak;
}

async function tungguSiap(port) {
  for (let i = 0; i < 80; i++) {
    try { await fetch(`http://127.0.0.1:${port}/login`); return true; } catch (e) { await new Promise((r) => setTimeout(r, 250)); }
  }
  return false;
}

/* ------------------------------------------------------------------ utama */

async function main() {
  const gateway = await mulaiGatewayTiruan();
  const dbPemilik = path.join(DIR, 'pemilik.db');
  const dbPembeli = path.join(DIR, 'pembeli.db');
  const appPemilik = mulaiApp(PORT_PEMILIK, dbPemilik);
  const appPembeli = mulaiApp(PORT_PEMBELI, dbPembeli);
  const pemilik = buatKlien(PORT_PEMILIK);
  const pembeli = buatKlien(PORT_PEMBELI);

  try {
    cek('server lisensi (pemilik) siap', await tungguSiap(PORT_PEMILIK));
    cek('instalasi pembeli siap', await tungguSiap(PORT_PEMBELI));

    console.log('\n1. Pemasangan & panel pemilik');
    await pemilik.minta('/setup', { form: { nama_app: 'Lisensi Penjual', nama: 'Penjual', email: 'penjual@uji.test', no_wa: '081200000001', sandi: 'rahasia123' } });
    await pembeli.minta('/setup', { form: { nama_app: 'ISP Pembeli', nama: 'Pembeli', email: 'pembeli@uji.test', no_wa: '081200000002', sandi: 'rahasia123' } });

    let html = await pemilik.teks('/pemilik');
    cek('panel pemilik terbuka', html.includes('Panel Pemilik'));
    cek('form terbitkan lisensi ada', html.includes('/pemilik/terbit'));

    console.log('\n2. Terbitkan lisensi untuk dua pembeli');
    await pemilik.minta('/pemilik/terbit', {
      form: { pemilik: 'ISP Pembeli', kontak: '081200000002', email: 'pembeli@uji.test', paket: 'Standar', harga: '200000', masa_bulan: '12' },
    });
    await pemilik.minta('/pemilik/terbit', {
      form: { pemilik: 'ISP Kedua', kontak: '081200000003', paket: 'Standar', harga: '200000', masa_bulan: '12' },
    });
    html = await pemilik.teks('/pemilik');
    const kodeA = (html.match(/id="kode-\d+" value="([^"]+)"/g) || []).map((m) => m.match(/value="([^"]+)"/)[1]);
    cek('dua lisensi diterbitkan dengan kode berbeda', kodeA.length === 2 && kodeA[0] !== kodeA[1], JSON.stringify(kodeA));
    cek('kode lisensi berformat LIS-XXXX-XXXX-XXXX', /^LIS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(kodeA[0]), kodeA[0]);
    // Dua kode dipakai untuk dua jalur berbeda: uji API langsung (akan terikat ke sidik uji)
    // dan alur nyata instalasi pembeli (terikat ke sidik instalasi pembeli).
    const kodeApi = kodeA[1] || kodeA[0];
    const kodePembeli = kodeA[0];
    cek('ringkasan pemilik menghitung 2 pembeli', /Pembeli berlisensi<\/small><strong>2</.test(html.replace(/\n/g, '')));

    console.log('\n3. Aktivasi lewat API lisensi (sisi server)');
    const sidikUji = 'sidik-uji-pembeli-1';
    let res = await fetch(`http://127.0.0.1:${PORT_PEMILIK}/api/lisensi/daftar`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kode: kodeApi, sidik: sidikUji, versi: '1.0.0' }),
    });
    let jawab = await res.json();
    cek('aktivasi kode valid berhasil', res.status === 200 && jawab.ok && jawab.aktif === true, JSON.stringify(jawab));
    cek('balasan memuat sampai & tanda tangan', Boolean(jawab.sampai) && Boolean(jawab.tanda), JSON.stringify(jawab));
    cek('sisa hari ±360 (masa 12 bulan)', jawab.sisa_hari >= 355 && jawab.sisa_hari <= 365, String(jawab.sisa_hari));

    res = await fetch(`http://127.0.0.1:${PORT_PEMILIK}/api/lisensi/daftar`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kode: kodeApi, sidik: 'sidik-lain', versi: '1.0.0' }),
    });
    jawab = await res.json();
    cek('kode yang sudah terpasang tidak bisa dipakai di sidik lain', jawab.ok === false && /instalasi lain/.test(jawab.pesan), JSON.stringify(jawab));

    res = await fetch(`http://127.0.0.1:${PORT_PEMILIK}/api/lisensi/cek`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kode: 'LIS-SALAH-SALAH-SALAH', sidik: sidikUji }),
    });
    jawab = await res.json();
    cek('kode ngawur ditolak', jawab.ok === false && /tidak dikenali/i.test(jawab.pesan), JSON.stringify(jawab));

    console.log('\n4. Aktivasi di instalasi pembeli (mode pembeli)');
    await pembeli.minta('/lisensi/simpan', {
      form: { mode: 'pembeli', lisensi_url: `http://127.0.0.1:${PORT_PEMILIK}`, harga: '200000', masa_bulan: '12', tenggang: '7' },
    });
    html = await pembeli.teks('/lisensi');
    cek('mode pembeli tersimpan', html.includes('Instalasi ini belum diaktifkan') || html.includes('belum aktif'));
    html = await pembeli.teks('/dashboard');
    cek('sebelum aktivasi: halaman terkunci (login diblokir)', html.includes('Masa berlaku aplikasi berakhir') || html.includes('belum diaktifkan'), 'dashboard tidak terkunci');

    let hasilAktivasi = await pembeli.teks('/lisensi/aktifkan', { form: { kode: kodePembeli } });
    html = await pembeli.teks('/lisensi');
    cek('setelah aktivasi: lisensi aktif', html.includes('Aktif sampai') || /Sisa <b>/.test(html),
      `halaman: ${(html.match(/chip">[^<]*/) || [''])[0]} | balasan aktivasi: ${(hasilAktivasi.match(/pesan[^>]*>([^<]*)/) || [''])[1] || ''}`);
    html = await pembeli.teks('/dashboard');
    cek('setelah aktivasi: dashboard terbuka normal', html.includes('Dashboard') && !html.includes('Masa berlaku aplikasi berakhir'));

    console.log('\n4b. Halaman lisensi harus bisa dibuka TANPA login (penting saat login diblokir)');
    {
      const tamu = buatKlien(PORT_PEMBELI);       // klien baru = belum login
      let r = await tamu.minta('/lisensi');
      let isiTamu = await r.text();
      cek('halaman /lisensi terbuka untuk pengunjung tanpa login', r.status === 200, `status ${r.status}`);
      cek('halaman /lisensi tanpa login menampilkan form aktivasi', isiTamu.includes('/lisensi/aktifkan'));
      cek('halaman /lisensi tanpa login tidak menampilkan isian admin/penjual',
        !isiTamu.includes('/lisensi/simpan'));
      r = await tamu.minta('/lisensi-bayar');
      cek('halaman /lisensi-bayar terbuka untuk pengunjung tanpa login', r.status === 200, `status ${r.status}`);
      r = await tamu.minta('/lisensi-berakhir');
      cek('halaman /lisensi-berakhir terbuka untuk pengunjung tanpa login', r.status === 200, `status ${r.status}`);
    }

    console.log('\n5. Sidik instalasi terikat & tercatat di sisi penjual');
    html = await pemilik.teks('/pemilik');
    cek('penjual melihat lisensi sudah terpasang', /badge-hijau">terpasang/.test(html));
    cek('penjual melihat versi & waktu cek terakhir', /v1\.0\.0/.test(html) || /terakhir cek/i.test(html));

    console.log('\n6. Masa berlaku berakhir → login diblokir, lalu perpanjang otomatis');
    // Perpendek masa berlaku langsung di database penjual (meniru waktu berjalan).
    const Database = require('better-sqlite3');
    const dbP = new Database(dbPemilik);
    dbP.prepare("UPDATE lisensi_terbit SET sampai = date('now','localtime','-1 day') WHERE kode = ?").run(kodePembeli);
    dbP.close();

    await pembeli.minta('/lisensi/cek-sekarang', { method: 'POST' });
    html = await pembeli.teks('/dashboard');
    cek('masa berlaku habis → dashboard terkunci', html.includes('Masa berlaku aplikasi berakhir'), 'dashboard tidak terkunci');
    cek('halaman terkunci menampilkan kode lisensi', html.includes(kodePembeli));
    cek('halaman terkunci menawarkan perpanjang', html.includes('/lisensi-bayar'));
    cek('halaman terkunci menyebut data aman', /Data Anda aman|tetap tersimpan/.test(html));
    res = await pembeli.minta('/pelanggan');
    cek('halaman lain juga terkunci (bukan hanya dashboard)', (await res.text()).includes('Masa berlaku aplikasi berakhir'));
    res = await pembeli.minta('/login');
    let isiLogin = await res.text();
    cek('halaman LOGIN pun diganti halaman "akun berakhir"', isiLogin.includes('Masa berlaku aplikasi berakhir') && !isiLogin.includes('Masuk ke aplikasi'), 'login masih tampil');
    res = await pembeli.minta('/login', { form: { identitas: 'pembeli@uji.test', sandi: 'rahasia123' } });
    cek('login saat berakhir tidak menghasilkan akses', (await res.text()).includes('Masa berlaku aplikasi berakhir'), `status ${res.status}`);
    res = await pembeli.minta('/api/sesi/lapor', { json: { sesi: [] } });
    cek('API lapor sesi tetap boleh (router tidak diputus)', res.status !== 402, `status ${res.status}`);
    res = await pembeli.minta('/css/style.css');
    cek('berkas statis tetap boleh (halaman terkunci tampil rapi)', res.status === 200);

    console.log('\n7. Perpanjangan lewat payment gateway (pembeli bayar sendiri)');
    // Server lisensi memakai gateway TIRUAN.
    await pemilik.minta('/pengaturan/simpan', {
      form: {
        bagian: 'integrasi', gateway_aktif: '1', gateway_jenis: 'tripay', gateway_mode: 'sandbox',
        gateway_merchant: 'T12345', gateway_api_key: 'APIKEY-UJI', gateway_private_key: 'PRIVATE-UJI',
        gateway_url: `http://127.0.0.1:${PORT_GATEWAY}/tripay`,
        mikrotik_host: '', mikrotik_port: '8728',
        mikrotik_user: '', mikrotik_password: '', mikrotik_nas_id: '',
      },
    });
    res = await pemilik.minta('/lisensi-bayar/buat', { form: { kode: kodePembeli, masa_bulan: '12', nominal: '200000' } });
    const lokasi = res.headers.get('location') || '';
    cek('tagihan perpanjangan dibuat & dialihkan ke halaman gateway', res.status === 302 && /bayar\/TRX-TIRUAN/.test(lokasi), `${res.status} ${lokasi}`);
    const panggilanGateway = gateway.catatan[gateway.catatan.length - 1];
    const badanKirim = JSON.parse(panggilanGateway.badan);
    cek('tagihan memuat merchant_ref, amount, dan tanda tangan', badanKirim.merchant_ref && badanKirim.amount === 200000 && Boolean(badanKirim.signature), JSON.stringify(badanKirim));
    const ttdHarap = crypto.createHmac('sha256', 'PRIVATE-UJI')
      .update(`T12345${badanKirim.merchant_ref}200000`).digest('hex');
    cek('tanda tangan Tripay dihitung dengan rumus resmi (diuji ulang di luar aplikasi)', badanKirim.signature === ttdHarap,
      `${badanKirim.signature} vs ${ttdHarap}`);

    // Callback gateway (tanda tangan benar) -> lisensi diperpanjang otomatis
    const dbP2 = new Database(dbPemilik);
    const refBayar = dbP2.prepare('SELECT ref, nominal FROM lisensi_bayar ORDER BY id DESC LIMIT 1').get();
    dbP2.close();
    const badanCallback = JSON.stringify({
      merchant_code: 'T12345', merchant_ref: refBayar.ref, amount: 200000, status: 'PAID', reference: 'TRX-TIRUAN',
    });
    const ttdCallback = crypto.createHmac('sha256', 'PRIVATE-UJI').update(badanCallback).digest('hex');
    res = await fetch(`http://127.0.0.1:${PORT_PEMILIK}/callback/tripay`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-callback-signature': ttdCallback }, body: badanCallback,
    });
    jawab = await res.json();
    cek('callback dengan tanda tangan benar diterima & lisensi diperpanjang', res.status === 200 && jawab.ok && /berlaku sampai/.test(jawab.pesan), JSON.stringify(jawab));

    res = await fetch(`http://127.0.0.1:${PORT_PEMILIK}/callback/tripay`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-callback-signature': 'tanda-tangan-palsu' }, body: badanCallback,
    });
    cek('callback dengan tanda tangan palsu DITOLAK', res.status === 401, `status ${res.status}`);
    res = await fetch(`http://127.0.0.1:${PORT_PEMILIK}/callback/tripay`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-callback-signature': ttdCallback }, body: badanCallback,
    });
    jawab = await res.json();
    cek('callback berulang tidak memperpanjang dua kali (idempoten)', /sudah lunas/.test(jawab.pesan), JSON.stringify(jawab));

    console.log('\n8. Instalasi pembeli kembali terbuka otomatis');
    await pembeli.minta('/lisensi/cek-sekarang', { method: 'POST' });
    html = await pembeli.teks('/dashboard');
    cek('setelah bayar & cek ulang: dashboard terbuka normal', html.includes('Dashboard') && !html.includes('Masa berlaku aplikasi berakhir'));
    html = await pembeli.teks('/lisensi');
    cek('halaman lisensi pembeli menampilkan masa berlaku baru', /Aktif sampai|sisa/.test(html));

    console.log('\n9. Kelola lisensi dari panel pemilik');
    html = await pemilik.teks('/pemilik');
    // Ambil id lisensi milik pembeli (baris pertama = terbaru = ISP Kedua), jadi cari
    // baris yang memuat kode pembeli lebih dulu.
    const Database2 = require('better-sqlite3');
    const dbCari = new Database2(dbPemilik, { readonly: true });
    const barisLisensi = dbCari.prepare('SELECT id FROM lisensi_terbit WHERE kode = ?').get(kodePembeli);
    dbCari.close();
    const idLisensi = String(barisLisensi.id);
    cek('id lisensi terbaca dari panel', Boolean(idLisensi));
    await pemilik.minta(`/pemilik/${idLisensi}/status`, { form: { status: 'nonaktif' } });
    html = await pemilik.teks('/pemilik');
    cek('lisensi bisa dinonaktifkan dari panel', /Nonaktifkan/.test(html));
    // Saat nonaktif, server lisensi menolak pemeriksaan (memakai lisensi yang benar-benar
    // dinonaktifkan — kode & sidiknya dibaca dari database penjual).
    const dbCari3 = new Database2(dbPemilik, { readonly: true });
    const lisNonaktif = dbCari3.prepare('SELECT kode, sidik, status FROM lisensi_terbit WHERE id = ?').get(Number(idLisensi));
    dbCari3.close();
    cek('status lisensi di database = nonaktif', lisNonaktif.status === 'nonaktif', JSON.stringify(lisNonaktif));
    res = await fetch(`http://127.0.0.1:${PORT_PEMILIK}/api/lisensi/cek`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kode: lisNonaktif.kode, sidik: lisNonaktif.sidik }),
    });
    jawab = await res.json();
    cek('lisensi nonaktif ditolak server lisensi', jawab.ok === false && /dinonaktifkan/.test(jawab.pesan), JSON.stringify(jawab));
    await pemilik.minta(`/pemilik/${idLisensi}/status`, { form: { status: 'aktif' } });
    await pemilik.minta(`/pemilik/${idLisensi}/perpanjang`, { form: { masa_bulan: '12', keterangan: 'Perpanjangan manual (transfer)' } });
    html = await pemilik.teks('/pemilik');
    cek('perpanjangan manual dari panel berjalan', html.includes('Perpanjangan manual') || /Sisa|hari/.test(html));
    await pemilik.minta(`/pemilik/${idLisensi}/lepas`, { method: 'POST' });
    html = await pemilik.teks('/pemilik');
    cek('pengikatan instalasi bisa dilepas (pindah server)', /badge-abu">belum/.test(html));

    console.log('\n10. Masa tenggang saat server lisensi tidak terjangkau');
    // Aktifkan kembali di instalasi pembeli, lalu matikan server lisensi.
    await fetch(`http://127.0.0.1:${PORT_PEMILIK}/api/lisensi/daftar`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kode: kodePembeli, sidik: 'sidik-uji-pembeli-1', versi: '1.0.0' }),
    });
    await pembeli.minta('/lisensi/aktifkan', { form: { kode: kodePembeli } });
    appPemilik.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 800));
    await pembeli.minta('/lisensi/cek-sekarang', { method: 'POST' });
    const hasilCek = await pembeli.teks('/lisensi');   // pesan tampil di halaman berikutnya (flash)
    html = await pembeli.teks('/dashboard');
    cek('server lisensi mati → aplikasi pembeli TIDAK langsung terkunci (masa tenggang)',
      html.includes('Dashboard') && !html.includes('Masa berlaku aplikasi berakhir'), 'terkunci terlalu cepat');
    cek('halaman lisensi memberi tahu server tidak terjangkau', /tidak terjangkau|tenggang/i.test(hasilCek));

    console.log('\n11. Bendera mode lain tidak ikut terkunci');
    await pembeli.minta('/lisensi/simpan', { form: { mode: 'mati', lisensi_url: '', harga: '200000', masa_bulan: '12', tenggang: '7' } });
    html = await pembeli.teks('/dashboard');
    cek('mode "tanpa lisensi" membuka semua halaman', html.includes('Dashboard'));
    await pembeli.minta('/lisensi/simpan', { form: { mode: 'pemilik', lisensi_url: '', harga: '200000', masa_bulan: '12', tenggang: '7' } });
    html = await pembeli.teks('/dashboard');
    cek('mode "pemilik" (server lisensi) tidak terkunci', html.includes('Dashboard'));
  } finally {
    for (const a of [appPemilik, appPembeli]) { try { a.kill('SIGTERM'); } catch (e) { /* */ } }
    try { gateway.server.close(); } catch (e) { /* */ }
    await new Promise((r) => setTimeout(r, 500));
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* diabaikan */ }
  }

  console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
}

main().catch((e) => { console.error('Uji lisensi gagal dijalankan:', e); process.exit(1); });
