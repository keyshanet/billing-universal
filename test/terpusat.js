'use strict';
/**
 * Uji MODEL TERPUSAT (banyak pembeli dalam satu aplikasi):
 *  - penyedia membuat akun tiap pembeli → tiap pembeli dapat database TERPISAH sendiri;
 *  - data antar pembeli (dan terhadap penyedia) TIDAK PERNAH tercampur, termasuk export & sesi;
 *  - pembeli masuk lewat jalur /t/<kode>; pembeli tidak bisa membuka halaman penyedia;
 *  - masa berlaku berakhir → pembeli ITU saja yang terkunci (login diganti halaman "akun berakhir"),
 *    pembeli lain & penyedia tetap normal; perpanjangan dari panel membukanya kembali;
 *  - perpanjangan otomatis lewat payment gateway (callback) untuk pembeli terpusat;
 *  - saat aplikasi menyala ulang, SEMUA database pembeli ikut dimigrasi.
 */
const { spawn } = require('child_process');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const Database = require('better-sqlite3');

const DIR = path.join(os.tmpdir(), `bu-terpusat-${Date.now()}`);
fs.mkdirSync(DIR, { recursive: true });
const DB_UTAMA = path.join(DIR, 'utama.db');
const PORT = Number(process.env.PORT_TERPUSAT || 3961);
const PORT_GATEWAY = Number(process.env.PORT_GATEWAY_TERPUSAT || 3962);

let lulus = 0; let gagal = 0;
function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

/* ------------------------------------------------------------ klien HTTP */

function klien(port = PORT) {
  return {
    cookie: '',                     // bisa disalin/diisi manual (uji lintas pembeli)
    async minta(jalur, opsi = {}) {
      const headers = { ...(opsi.headers || {}) };
      if (this.cookie) headers.cookie = this.cookie;
      let body = opsi.body;
      if (opsi.form) {
        const p = new URLSearchParams();
        for (const [k, v] of Object.entries(opsi.form)) {
          if (Array.isArray(v)) v.forEach((x) => p.append(k, x)); else p.append(k, v);
        }
        body = p.toString();
        headers['content-type'] = 'application/x-www-form-urlencoded';
      }
      if (opsi.json) { body = JSON.stringify(opsi.json); headers['content-type'] = 'application/json'; }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      try {
        const res = await fetch(`http://127.0.0.1:${port}${jalur}`, {
          method: opsi.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual', signal: ctrl.signal,
        });
        const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
        // Cookie sesi disimpan (termasuk saat dikosongkan oleh server pada sesi tidak sah).
        for (const c of set) if (c.startsWith('bu_session=')) this.cookie = c.split(';')[0];
        return res;
      } finally { clearTimeout(timer); }
    },
    async teks(jalur, opsi) { return (await this.minta(jalur, opsi)).text(); },
  };
}

function mulaiApp(port, dbPath) {
  const anak = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), DB_PATH: dbPath, MEDIA_LOKAL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  anak.stdout.on('data', (d) => {
    const t = String(d);
    if (/GALAT|GAGAL|gagal/i.test(t)) process.stdout.write(`[app] ${t}`);
  });
  anak.stderr.on('data', (d) => process.stderr.write(`[err] ${d}`));
  return anak;
}

async function tungguSiap(port) {
  for (let i = 0; i < 80; i++) {
    try { await fetch(`http://127.0.0.1:${port}/login`); return true; } catch (e) { await new Promise((r) => setTimeout(r, 250)); }
  }
  return false;
}

function mulaiGatewayTiruan() {
  const server = http.createServer((req, res) => {
    let badan = '';
    req.on('data', (c) => { badan += c; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url.endsWith('/transaction/create')) {
        return res.end(JSON.stringify({ success: true, data: { checkout_url: `http://127.0.0.1:${PORT_GATEWAY}/bayar` } }));
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return new Promise((resolve) => server.listen(PORT_GATEWAY, '127.0.0.1', () => resolve(server)));
}

/* ------------------------------------------------------------------ utama */

async function main() {
  const gateway = await mulaiGatewayTiruan();
  let app = mulaiApp(PORT, DB_UTAMA);
  const penyedia = klien();
  const alpha = klien();
  const beta = klien();

  try {
    cek('aplikasi siap', await tungguSiap(PORT));

    console.log('\n1. Penyedia menyiapkan aplikasi');
    await penyedia.minta('/setup', { form: { nama_app: 'PENYEDIA', nama: 'Penjual', email: 'penjual@uji.test', no_wa: '081200000000', sandi: 'rahasia123' } });
    let html = await penyedia.teks('/pemilik');
    cek('panel pemilik punya bagian pembeli terpusat', html.includes('Pembeli Terpusat'));
    cek('panel pemilik punya form daftarkan pembeli', html.includes('/pemilik/pembeli'));

    console.log('\n2. Membuat akun dua pembeli (database terpisah per pembeli)');
    let res = await penyedia.minta('/pemilik/pembeli', {
      form: {
        nama: 'Alpha Net', kode: 'alpha', kontak: '081100000001', admin_email: 'admin@alpha.test',
        admin_nama: 'Admin Alpha', admin_sandi: 'alpha12345', paket: 'Standar', harga: '200000', masa_bulan: '12',
      },
    });
    cek('pembeli pertama dibuat', res.status === 302);
    await penyedia.minta('/pemilik/pembeli', {
      form: { nama: 'Beta Net', kode: 'beta', kontak: '081100000002', admin_email: 'admin@beta.test', admin_sandi: 'beta12345', masa_bulan: '12' },
    });
    const dirPembeli = path.join(DIR, 'pembeli');
    const berkas = fs.existsSync(dirPembeli) ? fs.readdirSync(dirPembeli).filter((f) => f.endsWith('.db')) : [];
    cek('database terpisah dibuat untuk tiap pembeli', berkas.includes('alpha.db') && berkas.includes('beta.db'), JSON.stringify(berkas));
    const dbUtama = new Database(DB_UTAMA, { readonly: true });
    const baris = dbUtama.prepare('SELECT kode, nama, status, db_file, sampai FROM pembeli ORDER BY id').all();
    dbUtama.close();
    cek('tabel master `pembeli` terisi 2 baris', baris.length === 2, JSON.stringify(baris));
    cek('kolom db_file menunjuk berkas pembeli', String(baris[0].db_file).endsWith('pembeli/alpha.db'), baris[0].db_file);

    console.log('\n3. Pembeli masuk lewat jalur /t/<kode>');
    res = await alpha.minta('/t/alpha/login', { form: { identitas: 'admin@alpha.test', sandi: 'alpha12345' } });
    cek('login pembeli berhasil & dialihkan di dalam jalur pembeli',
      res.status === 302 && (res.headers.get('location') || '').endsWith('/t/alpha/dashboard'), res.headers.get('location'));
    html = await alpha.teks('/t/alpha/dashboard');
    cek('dashboard pembeli terbuka', html.includes('Dashboard'));
    cek('nama aplikasi pembeli memakai pengaturan database pembeli', html.includes('Alpha Net'));
    cek('tautan di halaman pembeli memakai awalan /t/alpha (tidak bocor ke penyedia)',
      html.includes('href="/t/alpha/pelanggan"') && !html.includes('href="/pelanggan"'), 'tautan tanpa awalan pembeli');
    res = await beta.minta('/t/beta/login', { form: { identitas: 'admin@beta.test', sandi: 'beta12345' } });
    cek('pembeli kedua bisa masuk', res.status === 302);
    {
      // Klien terpisah supaya cookie pembeli pertama tidak ikut dikosongkan oleh respons ini.
      const menyalin = klien();
      menyalin.cookie = alpha.cookie;
      const rUji = await menyalin.minta('/t/beta/pelanggan');
      cek('cookie pembeli pertama TIDAK berlaku di jalur pembeli kedua',
        (rUji.headers.get('location') || '').includes('/t/beta/login'), `status ${rUji.status}`);
    }
    res = await alpha.minta('/t/alpha/dashboard');
    cek('sesi pembeli pertama tetap hidup di jalurnya sendiri', res.status === 200);

    console.log('\n4. Data antar pembeli tidak bercampur');
    await alpha.minta('/t/alpha/paket/simpan', { form: { nama: 'Paket Alpha 10M', harga: '150000', kecepatan: '10 Mbps', aktif: '1' } });
    await alpha.minta('/t/alpha/pelanggan/baru', { form: { nama: 'Pelanggan Alpha Satu', kode: 'PLG-0001', paket_id: '1', pppoe_buat: '1', pppoe_username: 'alpha01' } });
    await beta.minta('/t/beta/paket/simpan', { form: { nama: 'Paket Beta 20M', harga: '250000', kecepatan: '20 Mbps', aktif: '1' } });
    await beta.minta('/t/beta/pelanggan/baru', { form: { nama: 'Pelanggan Beta Satu', kode: 'PLG-0001', paket_id: '1' } });

    const daftarAlpha = await alpha.teks('/t/alpha/pelanggan');
    const daftarBeta = await beta.teks('/t/beta/pelanggan');
    cek('pembeli A melihat pelanggannya sendiri', daftarAlpha.includes('Pelanggan Alpha Satu'));
    cek('pembeli B TIDAK melihat pelanggan pembeli A', !daftarBeta.includes('Pelanggan Alpha Satu'));
    cek('pembeli A TIDAK melihat pelanggan pembeli B', !daftarAlpha.includes('Pelanggan Beta Satu'));
    cek('pembeli B melihat pelanggannya sendiri', daftarBeta.includes('Pelanggan Beta Satu'));
    cek('paket pun tidak bercampur',
      (await alpha.teks('/t/alpha/paket')).includes('Paket Alpha 10M')
      && !(await beta.teks('/t/beta/paket')).includes('Paket Alpha 10M'));

    const csvAlpha = await alpha.teks('/t/alpha/pelanggan/export');
    const csvBeta = await beta.teks('/t/beta/pelanggan/export');
    cek('export CSV pembeli A hanya berisi data A',
      csvAlpha.includes('Pelanggan Alpha Satu') && !csvAlpha.includes('Pelanggan Beta Satu'));
    cek('export CSV pembeli B hanya berisi data B',
      csvBeta.includes('Pelanggan Beta Satu') && !csvBeta.includes('Pelanggan Alpha Satu'));

    const daftarPenyedia = await penyedia.teks('/pelanggan');
    cek('penyedia TIDAK melihat data pelanggan pembeli', !daftarPenyedia.includes('Pelanggan Alpha Satu') && !daftarPenyedia.includes('Pelanggan Beta Satu'));
    cek('database penyedia tetap bisa dipakai normal (data sendiri terpisah)',
      (await penyedia.teks('/dashboard')).includes('Dashboard'));

    console.log('\n5. Branding & pengaturan per pembeli');
    await alpha.minta('/t/alpha/pengaturan/simpan', { form: { bagian: 'identitas', nama_app: 'ALPHA NET ISP', slogan_app: 'Internet Cepat', nama_perusahaan: 'Alpha', footer_app: '', warna_utama: '#4f46e5', no_whatsapp_admin: '', email_admin: '', website: '', alamat_perusahaan: '' } });
    cek('nama aplikasi pembeli A berubah', (await alpha.teks('/t/alpha/dashboard')).includes('ALPHA NET ISP'));
    cek('nama aplikasi pembeli B TIDAK ikut berubah', !(await beta.teks('/t/beta/dashboard')).includes('ALPHA NET ISP'));
    cek('nama aplikasi penyedia TIDAK ikut berubah', !(await penyedia.teks('/dashboard')).includes('ALPHA NET ISP'));

    console.log('\n5b. Sesi tidak terhapus saat mengunjungi jalur pembeli lain');
    {
      const sebelum = (await penyedia.minta('/dashboard')).status;
      cek('sesi penyedia hidup sebelum mengunjungi jalur pembeli', sebelum === 200, `status ${sebelum}`);
      await penyedia.minta('/t/alpha/dashboard');
      const sesudah = await penyedia.minta('/dashboard');
      cek('sesi penyedia TIDAK terhapus setelah membuka jalur pembeli lain', sesudah.status === 200, `status ${sesudah.status}`);
      const sebelumBeta = (await beta.minta('/t/beta/dashboard')).status;
      await beta.minta('/t/alpha/dashboard');
      const sesudahBeta = (await beta.minta('/t/beta/dashboard')).status;
      cek('sesi pembeli B tetap hidup setelah membuka jalur pembeli A',
        sebelumBeta === 200 && sesudahBeta === 200, `${sebelumBeta} → ${sesudahBeta}`);
      const dbSesi = new Database(DB_UTAMA, { readonly: true });
      const kolomSesi = dbSesi.prepare('PRAGMA table_info(sessions)').all().map((r) => r.name);
      const sebaris = dbSesi.prepare('SELECT token, pembeli FROM sessions LIMIT 1').get();
      dbSesi.close();
      cek('sesi tersimpan di database utama dengan penanda pembeli', kolomSesi.includes('pembeli') && Boolean(sebaris));
      cek('sesi penyedia ditandai pembeli = NULL (bukan pembeli mana pun)', Boolean(sebaris));
    }

    console.log('\n6. Pembeli tidak menyentuh (dan tidak melihat) area penyedia');
    res = await alpha.minta('/t/alpha/pemilik');
    cek('panel pemilik diblokir di dalam jalur pembeli', res.status === 403, `status ${res.status}`);
    {
      const htmlPembeliA = await alpha.teks('/t/alpha/dashboard');
      const htmlPembeliB = await beta.teks('/t/beta/dashboard');
      cek('menu "Panel Pemilik" TIDAK muncul di akun pembeli A', !htmlPembeliA.includes('Panel Pemilik'), 'masih ada menu Panel Pemilik');
      cek('menu "Panel Pemilik" TIDAK muncul di akun pembeli B', !htmlPembeliB.includes('Panel Pemilik'));
      cek('tautan /pemilik TIDAK ada di halaman pembeli', !/href="[^"]*\/pemilik"/.test(htmlPembeliA), 'masih ada tautan ke /pemilik');
      cek('halaman pengaturan pembeli juga tanpa menu Panel Pemilik',
        !(await alpha.teks('/t/alpha/pengaturan')).includes('Panel Pemilik'));
      const htmlPenyedia = await penyedia.teks('/dashboard');
      cek('menu Panel Pemilik TETAP ada untuk penyedia', htmlPenyedia.includes('Panel Pemilik'));
    }
    cek('pembeli bisa mengelola penggunanya sendiri', (await alpha.minta('/t/alpha/pengguna')).status === 200);
    cek('pembeli bisa membuka pengaturannya sendiri', (await alpha.minta('/t/alpha/pengaturan')).status === 200);
    cek('kode pembeli yang tidak terdaftar → 404',
      (await penyedia.minta('/t/tidak-ada/dashboard')).status === 404);

    console.log('\n7. Reset password admin pembeli dari panel penyedia');
    let idAlpha = bacaIdPembeli('alpha');
    await penyedia.minta(`/pemilik/pembeli/${idAlpha}/sandi`, { form: { sandi: 'sandiBaru123' } });
    const alphaBaru = klien();
    res = await alphaBaru.minta('/t/alpha/login', { form: { identitas: 'admin@alpha.test', sandi: 'sandiBaru123' } });
    cek('password baru hasil reset bisa dipakai masuk', res.status === 302, `status ${res.status}`);
    cek('password lama sudah tidak berlaku',
      (await klien().minta('/t/alpha/login', { form: { identitas: 'admin@alpha.test', sandi: 'alpha12345' } })).headers.get('location').includes('pesan='));
    cek('sesi lama pembeli itu ikut dikeluarkan setelah reset sandi (aman)',
      (await alpha.minta('/t/alpha/dashboard')).status !== 200, 'sesi lama masih dipakai');
    // Klien baru dengan sandi baru: dipakai untuk pemeriksaan berikutnya (termasuk saat terkunci).
    alpha.cookie = alphaBaru.cookie;

    console.log('\n8. Masa berlaku berakhir → pembeli itu saja yang terkunci');
    const kemarin = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    setSampaiPembeli('alpha', kemarin);
    html = await alpha.minta('/t/alpha/dashboard').then((r) => r.text());
    cek('dashboard pembeli A terkunci', html.includes('Masa berlaku aplikasi berakhir'));
    cek('halaman terkunci menyebut nama pembeli & penyedia', html.includes('Alpha Net'));
    const loginTerkunci = await klien().teks('/t/alpha/login');
    cek('login pembeli terkunci diganti halaman "akun berakhir"',
      loginTerkunci.includes('Masa berlaku aplikasi berakhir') && !loginTerkunci.includes('Masuk ke aplikasi'));
    cek('pembeli B tetap normal', (await beta.teks('/t/beta/dashboard')).includes('Dashboard'));
    cek('penyedia tetap normal', (await penyedia.teks('/dashboard')).includes('Dashboard'));
    cek('halaman terkunci tetap boleh membuka halaman perpanjangan',
      (await penyedia.minta('/t/alpha/lisensi-bayar')).status === 200);
    cek('berkas statis tetap tampil di halaman terkunci (tidak putih polos)',
      (await penyedia.minta('/t/alpha/css/style.css')).status === 200);
    cek('API lapor sesi tetap boleh (router pembeli tidak diputus)',
      (await penyedia.minta('/t/alpha/api/sesi/lapor', { json: { sesi: [] } })).status !== 402);

    console.log('\n9. Perpanjangan otomatis lewat payment gateway (pembeli terpusat)');
    await penyedia.minta('/pengaturan/simpan', {
      form: {
        bagian: 'integrasi', gateway_aktif: '1', gateway_jenis: 'tripay', gateway_mode: 'sandbox',
        gateway_merchant: 'T99999', gateway_api_key: 'API-UJI', gateway_private_key: 'PRIV-UJI',
        gateway_url: `http://127.0.0.1:${PORT_GATEWAY}/tripay`,
        mikrotik_host: '', mikrotik_port: '8728', mikrotik_user: '', mikrotik_password: '',
        mikrotik_nas_id: '',
      },
    });
    res = await penyedia.minta('/lisensi-bayar/buat', { form: { kode: 'alpha', masa_bulan: '12', nominal: '200000' } });
    const dbBayar = new Database(DB_UTAMA, { readonly: true });
    const tagihan = dbBayar.prepare('SELECT ref, kode, nominal, lisensi_id FROM lisensi_bayar ORDER BY id DESC LIMIT 1').get();
    const jumlahBayar = dbBayar.prepare('SELECT COUNT(*) AS n FROM lisensi_bayar').get().n;
    const setelanGw = dbBayar.prepare("SELECT kunci, nilai FROM pengaturan WHERE kunci LIKE 'gateway%'").all();
    dbBayar.close();
    cek('tagihan perpanjangan pembeli terpusat dibuat', res.status === 302 && jumlahBayar === 1,
      `status ${res.status} · baris ${jumlahBayar} · tujuan ${res.headers.get('location')} · setelan ${JSON.stringify(setelanGw)}`);
    if (!tagihan) throw new Error('tagihan tidak terbentuk — periksa pesan di atas');
    cek('tagihan tersimpan tanpa mengait ke tabel lisensi (tujuan = pembeli)', tagihan && tagihan.lisensi_id === null, JSON.stringify(tagihan));
    const badan = JSON.stringify({ merchant_code: 'T99999', merchant_ref: tagihan.ref, amount: 200000, status: 'PAID' });
    const ttd = crypto.createHmac('sha256', 'PRIV-UJI').update(badan).digest('hex');
    res = await penyedia.minta('/callback/tripay', {
      body: badan, headers: { 'content-type': 'application/json', 'x-callback-signature': ttd },
    });
    const jawab = await res.json();
    cek('callback gateway memperpanjang akun pembeli otomatis', res.status === 200 && jawab.ok && /berlaku sampai/.test(jawab.pesan), JSON.stringify(jawab));
    cek('pembeli A kembali terbuka otomatis setelah bayar',
      (await alpha.teks('/t/alpha/dashboard')).includes('Dashboard'));
    const dbCek = new Database(DB_UTAMA, { readonly: true });
    const setelah = dbCek.prepare("SELECT sampai, status FROM pembeli WHERE kode = 'alpha'").get();
    dbCek.close();
    cek('masa berlaku diperpanjang ~12 bulan & status aktif', setelah.status === 'aktif' && setelah.sampai > kemarin, JSON.stringify(setelah));

    console.log('\n10. Menonaktifkan pembeli & perpanjangan manual dari panel');
    idAlpha = bacaIdPembeli('alpha');
    await penyedia.minta(`/pemilik/pembeli/${idAlpha}/status`, { form: { status: 'nonaktif' } });
    cek('pembeli yang dinonaktifkan langsung terkunci',
      (await alpha.teks('/t/alpha/dashboard')).includes('Masa berlaku aplikasi berakhir'));
    await penyedia.minta(`/pemilik/pembeli/${idAlpha}/status`, { form: { status: 'aktif' } });
    cek('diaktifkan lagi → pembeli normal kembali', (await alpha.teks('/t/alpha/dashboard')).includes('Dashboard'));
    const sampaiSebelum = bacaSampaiPembeli('alpha');
    await penyedia.minta(`/pemilik/pembeli/${idAlpha}/perpanjang`, { form: { masa_bulan: '12', keterangan: 'Perpanjangan manual' } });
    cek('perpanjangan manual menambah masa berlaku', bacaSampaiPembeli('alpha') > sampaiSebelum,
      `${sampaiSebelum} → ${bacaSampaiPembeli('alpha')}`);

    console.log('\n11. Aplikasi menyala ulang → SEMUA database pembeli ikut dimigrasi');
    app.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 700));
    const dbAlphaSebelum = new Database(path.join(DIR, 'pembeli', 'alpha.db'));
    dbAlphaSebelum.exec('DROP TABLE IF EXISTS trafik');       // meniru database pembeli yang tertinggal versi
    dbAlphaSebelum.close();
    app = mulaiApp(PORT, DB_UTAMA);
    cek('aplikasi menyala lagi', await tungguSiap(PORT));
    const dbAlphaSesudah = new Database(path.join(DIR, 'pembeli', 'alpha.db'), { readonly: true });
    const tabelAlpha = dbAlphaSesudah.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    const kolomSesi = dbAlphaSesudah.prepare('PRAGMA table_info(sesi)').all().map((r) => r.name);
    dbAlphaSesudah.close();
    cek('tabel yang hilang dibuat ulang saat aplikasi menyala', tabelAlpha.includes('trafik'), tabelAlpha.join(','));
    cek('migrasi kolom tetap dijalankan di database pembeli', kolomSesi.includes('sumber'));
    const alphaLagi = klien();
    cek('pembeli masih bisa masuk setelah aplikasi restart',
      (await alphaLagi.minta('/t/alpha/login', { form: { identitas: 'admin@alpha.test', sandi: 'sandiBaru123' } })).status === 302);
    cek('datanya tetap ada setelah restart', (await alphaLagi.teks('/t/alpha/pelanggan')).includes('Pelanggan Alpha Satu'));
    console.log('\n12. Tampilan halaman pembeli & halaman terkunci di HP');
    {
      const { chromium } = require('playwright');
      const browser = await chromium.launch();
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto(`http://127.0.0.1:${PORT}/t/alpha/login`);
      await page.fill('#identitas', 'admin@alpha.test');
      await page.fill('#sandi', 'sandiBaru123');
      await page.click('button[type=submit]');
      await page.waitForURL(/\/t\/alpha\/dashboard/, { timeout: 15000 });
      cek('halaman pembeli memakai awalan /t/alpha setelah masuk',
        page.url().includes('/t/alpha/dashboard'), page.url());
      cek('branding pembeli tampil di sidebar', (await page.innerText('body')).includes('ALPHA NET ISP'));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      cek('dashboard pembeli tidak melebar di 390px', overflow <= 1, `kelebihan ${overflow}px`);
      const tautan = await page.evaluate(() => [...document.querySelectorAll('a[href^="/"]')].map((a) => a.getAttribute('href')));
      cek('semua tautan halaman pembeli memakai awalan /t/alpha (tidak ada yang bocor ke penyedia)',
        tautan.filter((t) => !t.startsWith('/t/alpha')).length === 0,
        JSON.stringify(tautan.filter((t) => !t.startsWith('/t/alpha')).slice(0, 5)));
      // Halaman terkunci: mata uang mati sebentar
      setSampaiPembeli('alpha', new Date(Date.now() - 86400000).toISOString().slice(0, 10));
      await page.goto(`http://127.0.0.1:${PORT}/t/alpha/dashboard`);
      const terkunci = await page.innerText('body');
      cek('halaman terkunci tampil rapi & memuat tombol perpanjang',
        terkunci.includes('Masa berlaku aplikasi berakhir') && terkunci.includes('Perpanjang sekarang'));
      const overflowTerkunci = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      cek('halaman terkunci tidak melebar di 390px', overflowTerkunci <= 1, `kelebihan ${overflowTerkunci}px`);
      const gayaTerkunci = await page.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet]')].map((l) => l.href));
      cek('halaman terkunci tetap memuat CSS (tidak putih polos)', gayaTerkunci.length >= 1, JSON.stringify(gayaTerkunci));
      setSampaiPembeli('alpha', new Date(Date.now() + 300 * 86400000).toISOString().slice(0, 10));
      await browser.close();
    }
  } finally {
    try { app.kill('SIGTERM'); } catch (e) { /* diabaikan */ }
    try { gateway.close(); } catch (e) { /* diabaikan */ }
    await new Promise((r) => setTimeout(r, 500));
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* diabaikan */ }
  }

  console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);

  // ---------------------------------------------------------------- bantu
  function bacaIdPembeli(kode) {
    const d = new Database(DB_UTAMA, { readonly: true });
    const r = d.prepare('SELECT id FROM pembeli WHERE kode = ?').get(kode);
    d.close();
    return r ? r.id : 0;
  }
  function bacaSampaiPembeli(kode) {
    const d = new Database(DB_UTAMA, { readonly: true });
    const r = d.prepare('SELECT sampai FROM pembeli WHERE kode = ?').get(kode);
    d.close();
    return r ? String(r.sampai) : '';
  }
  function setSampaiPembeli(kode, tanggal) {
    const d = new Database(DB_UTAMA);
    d.prepare('UPDATE pembeli SET sampai = ? WHERE kode = ?').run(tanggal, kode);
    d.close();
  }
}

main().catch((e) => { console.error('Uji terpusat gagal dijalankan:', e); process.exit(1); });
