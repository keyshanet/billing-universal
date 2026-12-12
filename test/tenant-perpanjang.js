'use strict';
/**
 * Uji MULTI-TENANT: satu server, banyak akun pembeli, perpanjangan PER TAHUN.
 *
 * Yang diuji (fokus: pembeli bisa memperpanjang SENDIRI dari alamat tenant-nya):
 *  1. penyedia membuat akun pembeli (database terpisah di data/pembeli/<kode>.db)
 *  2. pembeli masuk lewat /t/<kode>, datanya tidak bercampur dengan pembeli lain
 *  3. masa berlaku habis → pembeli terkunci (402), pembeli lain tetap normal
 *  4. dari halaman terkunci, tombol perpanjangan MEMBAWA kode akun otomatis
 *     `POST /t/<kode>/lisensi-bayar/buat` membuat tagihan atas nama tenant itu
 *  5. callback gateway memperpanjang akun → pembeli terbuka kembali sendiri
 *  6. perpanjangan manual dari panel pemilik juga jalan (tanpa gateway)
 *
 * Memakai gateway TIRUAN (Tripay) — tidak ada permintaan keluar ke internet.
 */
const { spawn } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bu-tenant-'));
const DB_UTAMA = path.join(DIR, 'utama.db');
const PORT = Number(process.env.PORT_TENANT || 3988);
const PORT_GW = Number(process.env.PORT_GW_TENANT || 3987);

let lulus = 0; let gagal = 0;
function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

let gw = null;
const gwMasuk = [];
function mulaiGateway() {
  gw = http.createServer((req, res) => {
    let isi = '';
    req.on('data', (c) => { isi += c; });
    req.on('end', () => {
      gwMasuk.push({ url: req.url, isi });
      res.setHeader('content-type', 'application/json');
      if (req.url.endsWith('/transaction/create')) {
        return res.end(JSON.stringify({ success: true, data: { reference: 'TRX-T', checkout_url: `http://127.0.0.1:${PORT_GW}/bayar/TRX-T` } }));
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return new Promise((r) => gw.listen(PORT_GW, '127.0.0.1', r));
}

let anak = null;
async function mulai() {
  anak = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_PATH: DB_UTAMA, MEDIA_LOKAL: '1', NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  anak.stdout.on('data', (d) => { const t = String(d); if (/GAGAL|GALAT/.test(t)) process.stdout.write(`[app] ${t}`); });
  anak.stderr.on('data', (d) => process.stderr.write(`[app err] ${d}`));
  for (let i = 0; i < 100; i++) {
    try { await fetch(`http://127.0.0.1:${PORT}/login`); return true; } catch (e) { await new Promise((r) => setTimeout(r, 250)); }
  }
  return false;
}
function henti() {
  if (!anak) return Promise.resolve();
  const a = anak; anak = null;
  return new Promise((r) => { a.on('exit', () => r()); a.kill('SIGTERM'); setTimeout(r, 3000); });
}

function klien() {
  let cookie = '';
  return {
    get cookie() { return cookie; },
    async minta(jalur, opsi = {}) {
      const headers = { ...(opsi.headers || {}) };
      if (cookie) headers.cookie = cookie;
      let body = opsi.body;
      if (opsi.form) { body = new URLSearchParams(opsi.form).toString(); headers['content-type'] = 'application/x-www-form-urlencoded'; }
      const res = await fetch(`http://127.0.0.1:${PORT}${jalur}`, {
        method: opsi.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual',
      });
      for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
        if (c.startsWith('bu_session=')) cookie = c.split(';')[0];
      }
      return res;
    },
    async teks(jalur, opsi) { return (await this.minta(jalur, opsi)).text(); },
  };
}

function tanggal(offsetHari = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetHari);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function bacaUtama(fn) {
  const d = new Database(DB_UTAMA, { readonly: true });
  try { return fn(d); } finally { d.close(); }
}
function ubahUtama(sql, ...param) {
  const d = new Database(DB_UTAMA);
  try { d.prepare(sql).run(...param); } finally { d.close(); }
}

async function main() {
  try {
    await mulaiGateway();
    const penyedia = klien();
    const alpha = klien();
    const beta = klien();
    cek('aplikasi siap', await mulai());

    console.log('1. Penyedia memasang aplikasi & mengaktifkan gateway');
    await penyedia.minta('/setup', { form: { nama_app: 'Billing Pusat', nama: 'Penyedia', email: 'penyedia@uji.test', no_wa: '081200000001', sandi: 'rahasia123' } });
    let res = await penyedia.minta('/pengaturan/simpan', {
      form: {
        bagian: 'integrasi', gateway_aktif: '1', gateway_jenis: 'tripay', gateway_mode: 'sandbox',
        gateway_merchant: 'T77777', gateway_api_key: 'API-T', gateway_private_key: 'PRIV-T',
        gateway_url: `http://127.0.0.1:${PORT_GW}/tripay`,
        mikrotik_host: '', mikrotik_port: '8728', mikrotik_user: '', mikrotik_password: '',
        mikrotik_nas_id: '',
      },
    });
    cek('gateway lisensi diaktifkan', res.status === 302, String(res.status));

    console.log('2. Membuat dua akun pembeli (satu server, database terpisah)');
    for (const [kode, nama, email] of [['alpha', 'Alpha Net', 'alpha@uji.test'], ['beta', 'Beta Net', 'beta@uji.test']]) {
      res = await penyedia.minta('/pemilik/pembeli', {
        form: { nama, kode, admin_email: email, admin_sandi: 'rahasia123', masa_bulan: '12', harga: '200000' },
      });
      cek(`akun pembeli ${kode} dibuat`, res.status === 302, String(res.status));
    }
    cek('database pembeli terpisah dibuat', ['alpha', 'beta'].every((k) => fs.existsSync(path.join(DIR, 'pembeli', `${k}.db`))),
      fs.readdirSync(path.join(DIR, 'pembeli')).join(','));
    cek('masa berlaku 1 tahun tersimpan',
      bacaUtama((d) => d.prepare("SELECT sampai, masa_bulan, harga FROM pembeli WHERE kode='alpha'").get()).sampai >= tanggal(300),
      JSON.stringify(bacaUtama((d) => d.prepare("SELECT sampai, masa_bulan, harga FROM pembeli WHERE kode='alpha'").get())));

    console.log('3. Pembeli masuk lewat alamatnya sendiri');
    res = await alpha.minta('/t/alpha/login', { form: { identitas: 'alpha@uji.test', sandi: 'rahasia123' } });
    cek('login pembeli alpha berhasil', res.status === 302 && res.headers.get('location').startsWith('/t/alpha'), String(res.headers.get('location')));
    let html = await alpha.teks('/t/alpha/dashboard');
    cek('dashboard pembeli alpha terbuka', html.includes('Dashboard'), html.slice(0, 80));
    cek('tautan di dalam pembeli berawalan /t/alpha', html.includes('/t/alpha/'), 'tidak ada prefix');
    res = await beta.minta('/t/beta/login', { form: { identitas: 'beta@uji.test', sandi: 'rahasia123' } });
    cek('login pembeli beta berhasil', res.status === 302);

    console.log('4. Masa berlaku alpha habis → hanya alpha yang terkunci');
    ubahUtama("UPDATE pembeli SET sampai = ? WHERE kode = 'alpha'", tanggal(-1));
    res = await alpha.minta('/t/alpha/dashboard');
    const badan = await res.text();
    cek('halaman alpha terkunci (402)', res.status === 402, String(res.status));
    cek('menampilkan "Masa berlaku aplikasi berakhir"', /Masa berlaku aplikasi berakhir/.test(badan), badan.slice(0, 160));
    cek('tombol Perpanjang sekarang tersedia', /\/t\/alpha\/lisensi-bayar/.test(badan), 'tautan perpanjang tidak ada');
    cek('tidak menampilkan form aktivasi kode (akun terpusat)', !/\/lisensi\/aktifkan/.test(badan), 'form aktivasi muncul');
    res = await beta.minta('/t/beta/dashboard');
    cek('pembeli beta TIDAK ikut terkunci', res.status === 200, String(res.status));

    console.log('5. Pembeli alpha memperpanjang SENDIRI dari alamatnya');
    res = await alpha.minta('/t/alpha/lisensi-bayar');
    html = await res.text();
    cek('halaman perpanjangan terbuka walau terkunci', res.status === 200, String(res.status));
    cek('kode akun alpha terisi otomatis', /value="alpha"/.test(html), html.slice(0, 200));
    cek('nama akun & masa berlaku tampil', /Alpha Net/.test(html) && /Berlaku sampai/.test(html), 'info akun tidak tampil');
    cek('tombol buat tagihan aktif (tidak disabled tanpa kode)', !/disabled[^>]*>💳/.test(html), 'tombol tagihan mati');

    res = await alpha.minta('/t/alpha/lisensi-bayar/buat', { form: { masa_bulan: '12' } });
    cek('permintaan tagihan dijawab 302', res.status === 302, String(res.status));
    const tagihan = bacaUtama((d) => d.prepare('SELECT * FROM lisensi_bayar ORDER BY id DESC LIMIT 1').get());
    cek('tagihan dibuat atas nama akun alpha', Boolean(tagihan) && tagihan.kode === 'alpha', JSON.stringify(tagihan && { kode: tagihan.kode }));
    cek('tagihan tidak mengait ke lisensi pasang-sendiri', tagihan && tagihan.lisensi_id === null, String(tagihan && tagihan.lisensi_id));
    cek('nominal = harga akun (200.000)', tagihan && Number(tagihan.nominal) === 200000, String(tagihan && tagihan.nominal));
    const tujuanGateway = gwMasuk[gwMasuk.length - 1];
    cek('gateway dipanggil untuk transaksi', Boolean(tujuanGateway), JSON.stringify(gwMasuk.map((g) => g.url)));

    console.log('6. Callback gateway memperpanjang otomatis');
    const badanCb = JSON.stringify({
      merchant_code: 'T77777', merchant_ref: tagihan.ref, amount: 200000, status: 'PAID',
    });
    const ttd = crypto.createHmac('sha256', 'PRIV-T').update(badanCb).digest('hex');
    res = await fetch(`http://127.0.0.1:${PORT}/callback/tripay`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-callback-signature': ttd }, body: badanCb,
    });
    const jawab = await res.json();
    cek('callback sah memperpanjang', res.status === 200 && jawab.ok === true, JSON.stringify(jawab));
    const setelah = bacaUtama((d) => d.prepare("SELECT sampai, status FROM pembeli WHERE kode='alpha'").get());
    cek('masa berlaku alpha menjadi ~1 tahun lagi', setelah.sampai >= tanggal(300) && setelah.status === 'aktif', JSON.stringify(setelah));
    res = await alpha.minta('/t/alpha/dashboard');
    cek('alpha terbuka kembali otomatis', res.status === 200, String(res.status));
    res = await fetch(`http://127.0.0.1:${PORT}/callback/tripay`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-callback-signature': ttd }, body: badanCb,
    });
    const ulang = await res.json();
    cek('callback berulang idempoten (tidak dobel)', /sudah lunas/.test(ulang.pesan), JSON.stringify(ulang));

    console.log('7. Perpanjangan manual dari panel pemilik (tanpa gateway)');
    const idAlpha = bacaUtama((d) => d.prepare("SELECT id FROM pembeli WHERE kode='alpha'").get()).id;
    ubahUtama("UPDATE pembeli SET sampai = ? WHERE kode = 'alpha'", tanggal(-5));
    res = await penyedia.minta(`/pemilik/pembeli/${idAlpha}/perpanjang`, { form: { masa_bulan: '12', keterangan: 'bayar tunai' } });
    cek('perpanjangan manual dijawab 302', res.status === 302, String(res.status));
    const manual = bacaUtama((d) => d.prepare("SELECT sampai FROM pembeli WHERE kode='alpha'").get());
    cek('masa berlaku diperpanjang dari panel', manual.sampai >= tanggal(300), manual.sampai);

    console.log('8. Halaman lisensi akun pembeli menampilkan sisa & tombol perpanjang');
    html = await alpha.teks('/t/alpha/lisensi');
    cek('status akun terpusat tampil', /terpusat/.test(html), html.slice(0, 120));
    cek('sisa hari tampil', /sisa/.test(html), 'tidak ada sisa hari');
    cek('tombol perpanjang per tahun ada', /\/t\/alpha\/lisensi-bayar/.test(html), 'tombol perpanjang tidak ada');
    cek('pembeli tidak melihat chip milik penyedia', !/Server lisensi/.test(html), 'bocor info penyedia');

    console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
  } finally {
    await henti();
    try { gw.close(); } catch (e) { /* diabaikan */ }
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* diabaikan */ }
  }
  process.exit(gagal ? 1 : 0);
}

main().catch((e) => { console.error('UJI GAGAL:', e && e.stack ? e.stack : e); henti().then(() => process.exit(1)); });
