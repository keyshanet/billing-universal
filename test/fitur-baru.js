'use strict';
/**
 * Uji fitur baru: WhatsApp otomatis, Bayar Online (manual + callback Tripay),
 * Peta pelanggan, dan ACS (GenieACS tiruan).
 *
 * Semua server tiruan dijalankan di port tinggi; aplikasi memakai database sementara
 * di folder tmp. Tidak ada permintaan keluar ke internet.
 */
const { spawn } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bu-fitur-'));
const DB = path.join(DIR, 'uji.db');
// DB_PATH juga dipakai PROSES UJI ini sendiri saat menghitung token halaman bayar
// (`tokenTagihan` memakai kunci dari database yang sama). Tanpa ini, modul aplikasi yang
// di-require dari uji akan membuka data/billing.db yang sebenarnya.
process.env.DB_PATH = DB;
const { beriLisensi } = require('./bantu');
beriLisensi(DB);
const PORT = Number(process.env.PORT_FITUR || 3996);
const PORT_WA = Number(process.env.PORT_WA_UJI || 3994);
const PORT_ACS = Number(process.env.PORT_ACS_UJI || 3995);
const PORT_DUITKU = Number(process.env.PORT_DUITKU_UJI || 3993);
// Aplikasi memakai alamat API Duitku ini (uji memakai server Duitku tiruan).
process.env.DUITKU_API_URL = `http://127.0.0.1:${PORT_DUITKU}`;

let lulus = 0; let gagal = 0;
function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

/* --------------------------------------------------------- server tiruan */

const waMasuk = [];
let waServer = null;
const acsTugas = [];
let acsServer = null;
const duitkuMasuk = [];
let duitkuServer = null;

function badan(req) {
  return new Promise((resolve) => {
    let isi = '';
    req.on('data', (c) => { isi += c; });
    req.on('end', () => resolve(isi));
  });
}

function mulaiWa() {
  waServer = http.createServer(async (req, res) => {
    const isi = await badan(req);
    let json = null;
    try { json = JSON.parse(isi); } catch (e) { /* form */ }
    waMasuk.push({ url: req.url, isi, json, auth: req.headers.authorization });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ status: true }));
  });
  return new Promise((r) => waServer.listen(PORT_WA, '127.0.0.1', r));
}

/** GenieACS tiruan: GET /devices, POST /devices/:id/tasks */
function mulaiAcs() {
  acsServer = http.createServer(async (req, res) => {
    const isi = await badan(req);
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && req.url.startsWith('/devices/')) {
      const daftar = [{
        _id: 'ONU-001',
        _lastInform: new Date().toISOString(),
        InternetGatewayDevice: {
          DeviceInfo: { SerialNumber: { _value: 'SN123456' }, ModelName: { _value: 'HG8245' }, Manufacturer: { _value: 'Huawei' } },
          LANDevice: { 1: { WLANConfiguration: {
            1: { SSID: { _value: 'WiFi Lama' }, KeyPassphrase: { _value: 'lama12345' } },
            5: { SSID: { _value: 'WiFi Lama 5G' }, KeyPassphrase: { _value: 'lama12345' } },
          } } },
          WANDevice: { 1: { WANConnectionDevice: { 1: { WANIPConnection: { 1: { ExternalIPAddress: { _value: '10.20.0.5' } } } } } } },
        },
      }];
      return res.end(JSON.stringify(daftar));
    }
    if (req.method === 'POST' && /^\/devices\/[^/]+\/tasks/.test(req.url)) {
      let json = null;
      try { json = JSON.parse(isi); } catch (e) { /* diabaikan */ }
      acsTugas.push({ url: req.url, body: json });
      return res.end('{}');
    }
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((r) => acsServer.listen(PORT_ACS, '127.0.0.1', r));
}

/**
 * Duitku tiruan: /merchant/paymentmethod/getpaymentmethod & /merchant/v2/inquiry.
 * Tanda tangan dihitung ULANG di sini (di luar aplikasi) supaya rumus HMAC-SHA256 benar-benar
 * diuji — bukan sekadar "server menjawab apa saja".
 */
function mulaiDuitku() {
  duitkuServer = http.createServer(async (req, res) => {
    const isi = await badan(req);
    let json = null;
    try { json = JSON.parse(isi); } catch (e) { /* diabaikan */ }
    duitkuMasuk.push({ url: req.url, body: json });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/merchant/paymentmethod/getpaymentmethod') {
      const harap = crypto.createHmac('sha256', 'DK-API-UJI')
        .update(`${json.merchantcode}${json.amount}${json.datetime}`).digest('hex');
      if (String(json.signature || '') !== harap) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ responseCode: '02', responseMessage: 'Wrong Signature' }));
      }
      return res.end(JSON.stringify({
        responseCode: '00',
        responseMessage: 'SUCCESS',
        paymentFee: [
          { paymentMethod: 'QRIS', paymentName: 'QRIS', paymentImage: 'https://img/qris.png', totalFee: '0' },
          { paymentMethod: 'VA', paymentName: 'MAYBANK VA', paymentImage: 'https://img/va.png', totalFee: '0' },
        ],
      }));
    }
    if (req.url === '/merchant/v2/inquiry') {
      const harap = crypto.createHmac('sha256', 'DK-API-UJI')
        .update(`${json.merchantCode}${json.merchantOrderId}${json.paymentAmount}${json.email}${json.paymentMethod}`)
        .digest('hex');
      if (String(json.signature || '') !== harap || String(json.signatureVersion) !== '2') {
        res.statusCode = 400;
        return res.end(JSON.stringify({ statusCode: '02', statusMessage: 'Wrong Signature' }));
      }
      return res.end(JSON.stringify({
        merchantCode: json.merchantCode,
        reference: `DKREF-${json.merchantOrderId}`,
        paymentUrl: `http://127.0.0.1:${PORT_DUITKU}/topup/topupdirectv2.aspx?ref=${json.merchantOrderId}`,
        statusCode: '00',
        statusMessage: 'SUCCESS',
      }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((r) => duitkuServer.listen(PORT_DUITKU, '127.0.0.1', r));
}

/* --------------------------------------------------------------- aplikasi */

let anak = null;
async function mulai() {
  anak = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_PATH: DB, MEDIA_LOKAL: '1', NODE_ENV: 'test' },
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

let cookie = '';
async function minta(jalur, opsi = {}) {
  const headers = { ...(opsi.headers || {}) };
  if (cookie && !opsi.tanpaCookie) headers.cookie = cookie;
  let body = opsi.body;
  if (opsi.form) {
    body = new URLSearchParams(opsi.form).toString();
    headers['content-type'] = 'application/x-www-form-urlencoded';
  }
  const res = await fetch(`http://127.0.0.1:${PORT}${jalur}`, {
    method: opsi.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual',
  });
  for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
    if (c.startsWith('bu_session=')) cookie = c.split(';')[0];
  }
  const teks = opsi.baca === false ? '' : await res.text();
  return { res, teks };
}

function bacaDB(fn) {
  const d = new Database(DB, { readonly: true });
  try { return fn(d); } finally { d.close(); }
}

function bulanIni() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

async function main() {
  try {
    await mulaiWa();
    await mulaiAcs();
    cek('aplikasi & server tiruan siap', await mulai());

    console.log('1. Pemasangan & data dasar');
    await minta('/setup', { form: { nama_app: 'ISP Uji Fitur', nama: 'Admin', email: 'admin@uji.test', no_wa: '081200000001', sandi: 'rahasia123' } });
    let r = await minta('/paket/simpan', {
      form: { nama: 'Paket 20M', harga: '200000', kecepatan: '20M/20M', masa_aktif_hari: '30', aktif: '1' },
    });
    cek('paket dibuat', r.res.status === 302, String(r.res.status));
    r = await minta('/pelanggan/baru', {
      form: {
        nama: 'Budi Uji', kode: 'PLG001', no_wa: '081200000002', alamat: 'Jl. Uji 1',
        tipe: 'pppoe', status: 'aktif', paket_id: '1', jatuh_tempo: '10',
      },
    });
    cek('pelanggan dibuat', r.res.status === 302, String(r.res.status));
    const pel = bacaDB((d) => d.prepare('SELECT * FROM pelanggan WHERE kode = ?').get('PLG001'));
    cek('pelanggan tersimpan', Boolean(pel) && pel.nama === 'Budi Uji', JSON.stringify(pel && pel.nama));

    console.log('2. WhatsApp otomatis');
    r = await minta('/pengaturan/simpan', {
      form: {
        bagian: 'wa', wa_otomatis_aktif: '1', wa_penyedia: 'custom',
        wa_api_url: `http://127.0.0.1:${PORT_WA}/kirim`, wa_token: 'token-uji',
        wa_otomatis_tagihan: '1', wa_otomatis_bayar: '1', wa_jam_kirim: '23:59',
      },
    });
    cek('pengaturan WhatsApp tersimpan', r.res.status === 302, String(r.res.status));
    r = await minta('/tagihan/generate', { form: { bulan: bulanIni() } });
    cek('generate tagihan jalan', r.res.status === 302, String(r.res.status));
    const antri = bacaDB((d) => d.prepare("SELECT * FROM wa_pesan WHERE status = 'antri'").all());
    cek('pesan tagihan masuk antrean WA', antri.length >= 1, `antre ${antri.length}`);
    cek('antrean memuat nomor 62…', antri.length > 0 && /^62/.test(antri[0].tujuan), antri.length ? antri[0].tujuan : '');
    r = await minta('/pengaturan/wa-kirim', { method: 'POST' });
    cek('tombol kirim antrean dijawab 302', r.res.status === 302, String(r.res.status));
    cek('gateway WA tiruan menerima pesan', waMasuk.length >= 1, `masuk ${waMasuk.length}`);
    const waIsi = waMasuk.length ? String(waMasuk[0].isi) : '';
    cek('pesan berisi nama pelanggan & nominal', /Budi Uji/.test(waIsi) && /200\.000/.test(waIsi), waIsi.slice(0, 160));
    cek('token dikirim di header Authorization', waMasuk.length > 0 && waMasuk[0].auth === 'token-uji', waMasuk.length ? String(waMasuk[0].auth) : '');
    const terkirim = bacaDB((d) => d.prepare("SELECT COUNT(*) AS n FROM wa_pesan WHERE status = 'terkirim'").get().n);
    cek('status pesan jadi terkirim', Number(terkirim) >= 1, String(terkirim));

    console.log('3. Peta pelanggan');
    r = await minta('/peta/titik', { form: { id: String(pel.id), lat: '-6.200000', lng: '106.816666' } });
    cek('simpan titik dijawab 302', r.res.status === 302, String(r.res.status));
    const pel2 = bacaDB((d) => d.prepare('SELECT lat, lng FROM pelanggan WHERE id = ?').get(pel.id));
    cek('koordinat tersimpan', Math.abs(Number(pel2.lat) + 6.2) < 0.0001 && Math.abs(Number(pel2.lng) - 106.816666) < 0.0001, JSON.stringify(pel2));
    r = await minta('/peta');
    cek('halaman peta memuat data titik', r.teks.includes('-6.2') && /leaflet/i.test(r.teks), r.teks.slice(0, 120));
    r = await minta('/peta/data.json');
    const data = JSON.parse(r.teks);
    cek('JSON peta berisi pelanggan', data.ok && data.titik.some((t) => t.id === pel.id), r.teks.slice(0, 160));
    r = await minta('/peta/titik', { form: { id: String(pel.id), lat: '999', lng: '0' } });
    cek('lintang tidak sah ditolak (data tidak berubah)', r.res.status === 302
      && Math.abs(Number(bacaDB((d) => d.prepare('SELECT lat FROM pelanggan WHERE id = ?').get(pel.id)).lat) + 6.2) < 0.0001);

    console.log('4. Bayar online (manual)');
    r = await minta('/pengaturan/simpan', {
      form: { bagian: 'bayar', bayar_aktif: '1', bayar_penyedia: 'manual', bayar_instruksi: 'Transfer ke BCA 123' },
    });
    cek('pengaturan bayar online tersimpan', r.res.status === 302, String(r.res.status));
    const cari = await minta('/bayar?q=PLG001', { tanpaCookie: true });
    cek('halaman publik /bayar terbuka tanpa login', cari.res.status === 200, String(cari.res.status));
    const mToken = cari.teks.match(/\/bayar\/t\/(\d+\.[a-f0-9]{24})/);
    cek('tautan tagihan memakai token bertanda tangan', Boolean(mToken), cari.teks.slice(0, 200));
    const token = mToken ? mToken[1] : '';
    const detail = await minta(`/bayar/t/${token}`, { tanpaCookie: true });
    cek('halaman tagihan publik terbuka', detail.res.status === 200 && /Budi Uji/.test(detail.teks), String(detail.res.status));
    const tokenSalah = await minta('/bayar/t/1.deadbeefdeadbeefdeadbeef', { tanpaCookie: true });
    cek('token palsu ditolak (404)', tokenSalah.res.status === 404, String(tokenSalah.res.status));
    r = await minta(`/bayar/t/${token}/buat`, { method: 'POST', form: {}, tanpaCookie: true });
    cek('buat transaksi manual dijawab 302', r.res.status === 302, String(r.res.status));
    const trx = bacaDB((d) => d.prepare("SELECT * FROM bayar_online WHERE status = 'menunggu' ORDER BY id DESC LIMIT 1").get());
    cek('transaksi menunggu dibuat', Boolean(trx) && Number(trx.nominal) === 200000, JSON.stringify(trx && { n: trx.nominal, s: trx.status }));
    r = await minta('/pembayaran-online');
    cek('admin melihat transaksi di halaman verifikasi', r.teks.includes(trx.kode), r.teks.slice(0, 120));
    r = await minta(`/pembayaran-online/${trx.id}/lunas`, { method: 'POST', form: {} });
    cek('verifikasi admin dijawab 302', r.res.status === 302, String(r.res.status));
    const tgh = bacaDB((d) => d.prepare("SELECT * FROM tagihan WHERE pelanggan_id = ?").get(pel.id));
    cek('tagihan menjadi lunas', tgh.status === 'lunas' && Number(tgh.dibayar) === 200000, `${tgh.status} ${tgh.dibayar}`);
    const kas = bacaDB((d) => d.prepare("SELECT COUNT(*) AS n FROM kas WHERE sumber = 'tagihan'").get().n);
    cek('kas masuk tercatat satu baris', Number(kas) === 1, String(kas));
    const waBayar = bacaDB((d) => d.prepare("SELECT * FROM wa_pesan WHERE jenis = 'pembayaran'").get());
    cek('WA ucapan terima kasih masuk antrean', Boolean(waBayar), JSON.stringify(waBayar && waBayar.jenis));
    const notif = bacaDB((d) => d.prepare("SELECT * FROM notifikasi WHERE jenis = 'pembayaran'").get());
    cek('notifikasi pembayaran dibuat', Boolean(notif), JSON.stringify(notif && notif.judul));

    console.log('5. Callback gateway Tripay (tanda tangan)');
    const kodeTrx = 'BY-UJITRIPAY1';
    const tgh2 = bacaDB((d) => d.prepare("SELECT * FROM tagihan WHERE pelanggan_id = ?").get(pel.id));
    // Buat tagihan baru supaya ada yang bisa dibayar lewat callback.
    await minta('/tagihan/generate', { form: { bulan: '2099-01' } });
    const tghBaru = bacaDB((d) => d.prepare('SELECT * FROM tagihan WHERE pelanggan_id = ? AND bulan = ?').get(pel.id, '2099-01'));
    cek('tagihan uji callback tersedia', Boolean(tghBaru) && Number(tghBaru.dibayar) === 0, JSON.stringify(tghBaru && tghBaru.status));
    const dW = new Database(DB);
    dW.prepare(`INSERT INTO bayar_online (tagihan_id, pelanggan_id, kode, penyedia, nominal, status)
        VALUES (?, ?, ?, 'tripay', ?, 'menunggu')`).run(tghBaru.id, pel.id, kodeTrx, Number(tghBaru.nominal));
    dW.close();
    await minta('/pengaturan/simpan', {
      form: { bagian: 'bayar', bayar_aktif: '1', bayar_penyedia: 'tripay', bayar_private_key: 'PK-UJI', bayar_api_key: 'API-UJI', bayar_merchant: 'T0001', bayar_mode: 'sandbox' },
    });
    const badanCb = JSON.stringify({ reference: 'TRX-UJI', merchant_ref: kodeTrx, status: 'PAID', total_amount: Number(tghBaru.nominal) });
    const tanda = crypto.createHmac('sha256', 'PK-UJI').update(badanCb).digest('hex');
    let cb = await fetch(`http://127.0.0.1:${PORT}/callback/bayar/tripay`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-callback-signature': tanda }, body: badanCb,
    });
    let jawab = await cb.json();
    cek('callback bertanda tangan sah diterima', cb.status === 200 && jawab.ok === true, JSON.stringify(jawab));
    const tghCb = bacaDB((d) => d.prepare('SELECT * FROM tagihan WHERE id = ?').get(tghBaru.id));
    cek('tagihan callback menjadi lunas', tghCb.status === 'lunas', tghCb.status);
    cb = await fetch(`http://127.0.0.1:${PORT}/callback/bayar/tripay`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-callback-signature': 'palsu' }, body: badanCb,
    });
    cek('callback bertanda tangan palsu ditolak (401)', cb.status === 401, String(cb.status));
    const tghCb2 = bacaDB((d) => d.prepare('SELECT * FROM tagihan WHERE id = ?').get(tghBaru.id));
    cek('tagihan tidak berubah oleh callback palsu', tghCb2.status === 'lunas' && Number(tghCb2.dibayar) === Number(tghBaru.nominal),
      `${tghCb2.status} ${tghCb2.dibayar}`);

    console.log('5b. Pembayaran Duitku (pelanggan pilih metode sendiri)');
    await mulaiDuitku();
    await minta('/pengaturan/simpan', {
      form: {
        bagian: 'bayar', bayar_aktif: '1', bayar_penyedia: 'duitku',
        bayar_merchant: 'D0001', bayar_api_key: 'DK-API-UJI', bayar_mode: 'sandbox', bayar_metode: 'QRIS',
      },
    });
    // Tagihan baru untuk pembayaran Duitku.
    await minta('/tagihan/generate', { form: { bulan: '2099-02' } });
    const tghDk = bacaDB((d) => d.prepare('SELECT * FROM tagihan WHERE pelanggan_id = ? AND bulan = ?').get(pel.id, '2099-02'));
    cek('tagihan uji Duitku tersedia', Boolean(tghDk) && Number(tghDk.dibayar) === 0);
    const tokenDk = require('../src/routes/pembayaran-online').tokenTagihan(tghDk.id);
    r = await minta(`/bayar/t/${tokenDk}`);
    cek('halaman tagihan menampilkan pilihan metode Duitku',
      /name="metode"/.test(r.teks) && /QRIS/.test(r.teks) && /MAYBANK VA/.test(r.teks), r.teks.slice(0, 200));
    cek('daftar metode diminta dengan tanda tangan yang benar',
      duitkuMasuk.some((m) => m.url === '/merchant/paymentmethod/getpaymentmethod'), JSON.stringify(duitkuMasuk.map((m) => m.url)));
    r = await minta(`/bayar/t/${tokenDk}/buat`, { form: { metode: 'VA' } });
    const inq = duitkuMasuk.filter((m) => m.url === '/merchant/v2/inquiry').pop();
    cek('transaksi Duitku dibuat (dialihkan ke halaman pembayaran Duitku)',
      r.res.status === 302 && /topupdirectv2/.test(r.res.headers.get('location') || ''), String(r.res.headers.get('location')));
    cek('metode pilihan pelanggan dikirim ke Duitku', Boolean(inq) && inq.body.paymentMethod === 'VA', JSON.stringify(inq && inq.body.paymentMethod));
    cek('nominal transaksi Duitku = sisa tagihan', Boolean(inq) && Number(inq.body.paymentAmount) === Number(tghDk.nominal),
      String(inq && inq.body.paymentAmount));
    cek('URL callback Duitku memakai alamat publik aplikasi',
      Boolean(inq) && /^http:\/\/127\.0\.0\.1:\d+\/callback\/bayar\/duitku$/.test(String(inq.body.callbackUrl)),
      String(inq && inq.body.callbackUrl));
    const trxDk = bacaDB((d) => d.prepare('SELECT * FROM bayar_online WHERE tagihan_id = ? ORDER BY id DESC').get(tghDk.id));
    cek('transaksi Duitku tercatat menunggu', Boolean(trxDk) && trxDk.penyedia === 'duitku' && trxDk.status === 'menunggu',
      JSON.stringify(trxDk && { p: trxDk.penyedia, s: trxDk.status }));

    // Callback Duitku: tanda tangan V2 (HMAC-SHA256 merchantCode+amount+orderId).
    const cbDk = new URLSearchParams({
      merchantCode: 'D0001', amount: String(tghDk.nominal), merchantOrderId: trxDk.kode,
      resultCode: '00', reference: 'DKREF-1', productDetail: 'Tagihan',
      signature: crypto.createHmac('sha256', 'DK-API-UJI').update(`D0001${tghDk.nominal}${trxDk.kode}`).digest('hex'),
    });
    let cbD = await fetch(`http://127.0.0.1:${PORT}/callback/bayar/duitku`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: cbDk.toString(),
    });
    let jawabD = await cbD.json();
    cek('callback Duitku bertanda tangan sah diterima', cbD.status === 200 && jawabD.ok === true, JSON.stringify(jawabD));
    const tghDkLunas = bacaDB((d) => d.prepare('SELECT * FROM tagihan WHERE id = ?').get(tghDk.id));
    cek('tagihan Duitku menjadi lunas', tghDkLunas.status === 'lunas', tghDkLunas.status);
    cbD = await fetch(`http://127.0.0.1:${PORT}/callback/bayar/duitku`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ merchantCode: 'D0001', amount: '1', merchantOrderId: trxDk.kode, resultCode: '00', signature: 'palsu' }).toString(),
    });
    cek('callback Duitku bertanda tangan palsu ditolak (401)', cbD.status === 401, String(cbD.status));

    // Tanda tangan callback V1 lama (MD5) tetap diterima untuk akun yang belum pindah versi.
    await minta('/tagihan/generate', { form: { bulan: '2099-03' } });
    const tghDk2 = bacaDB((d) => d.prepare('SELECT * FROM tagihan WHERE pelanggan_id = ? AND bulan = ?').get(pel.id, '2099-03'));
    const dW2 = new Database(DB);
    dW2.prepare(`INSERT INTO bayar_online (tagihan_id, pelanggan_id, kode, penyedia, nominal, status)
        VALUES (?, ?, 'BY-UJIDUITKU2', 'duitku', ?, 'menunggu')`).run(tghDk2.id, pel.id, Number(tghDk2.nominal));
    dW2.close();
    const ttdLama = crypto.createHash('md5').update(`D0001${tghDk2.nominal}BY-UJIDUITKU2DK-API-UJI`).digest('hex');
    const cbLama = await fetch(`http://127.0.0.1:${PORT}/callback/bayar/duitku`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        merchantCode: 'D0001', amount: String(tghDk2.nominal), merchantOrderId: 'BY-UJIDUITKU2',
        resultCode: '00', reference: 'DKREF-2', signature: ttdLama,
      }).toString(),
    });
    cek('callback Duitku versi lama (MD5) juga diterima', cbLama.status === 200, String(cbLama.status));

    console.log('6. ACS (GenieACS tiruan)');
    r = await minta('/pengaturan/simpan', {
      form: { bagian: 'acs', acs_aktif: '1', acs_url: `http://127.0.0.1:${PORT_ACS}`, acs_timeout: '5000' },
    });
    cek('pengaturan ACS tersimpan', r.res.status === 302, String(r.res.status));
    r = await minta('/acs?live=1');
    cek('daftar perangkat terbaca dari ACS', r.teks.includes('SN123456') && r.teks.includes('ONU-001'), r.teks.slice(0, 160));
    r = await minta('/acs/ONU-001/wifi', {
      form: { ssid: 'WiFi Baru', sandi: 'rahasia123', band: 'semua' },
    });
    cek('kirim ubah WiFi dijawab 302', r.res.status === 302, String(r.res.status));
    const tugasWifi = acsTugas.find((t) => t.body && t.body.name === 'setParameterValues');
    cek('tugas setParameterValues terkirim', Boolean(tugasWifi), JSON.stringify(acsTugas.map((t) => t.body && t.body.name)));
    const nilaiWifi = tugasWifi ? tugasWifi.body.parameterValues : [];
    cek('SSID index 1 (2,4G) & index 5 (5G) diubah', nilaiWifi.some((v) => /WLANConfiguration\.1\.SSID$/.test(v[0]) && v[1] === 'WiFi Baru')
      && nilaiWifi.some((v) => /WLANConfiguration\.5\.SSID$/.test(v[0])), JSON.stringify(nilaiWifi));
    cek('password WiFi ikut dikirim', nilaiWifi.some((v) => /KeyPassphrase$/.test(v[0]) && v[1] === 'rahasia123'), JSON.stringify(nilaiWifi));
    r = await minta('/acs/ONU-001/tugas', { form: { jenis: 'reboot' } });
    const tugasReboot = acsTugas.find((t) => t.body && t.body.name === 'reboot');
    cek('perintah reboot terkirim', Boolean(tugasReboot), JSON.stringify(acsTugas.map((t) => t.body && t.body.name)));
    r = await minta('/acs/sinkron', { method: 'POST', form: {} });
    const ont = bacaDB((d) => d.prepare('SELECT * FROM ont WHERE serial = ?').get('ONU-001'));
    cek('sinkron menyimpan perangkat ke data aplikasi', Boolean(ont) && ont.ssid === 'WiFi Lama', JSON.stringify(ont && ont.ssid));
    r = await minta('/acs/tautkan', { form: { ont_id: String(ont.id), pelanggan_id: String(pel.id) } });
    cek('perangkat bisa ditautkan ke pelanggan', r.res.status === 302
      && Number(bacaDB((d) => d.prepare('SELECT pelanggan_id FROM ont WHERE id = ?').get(ont.id)).pelanggan_id) === pel.id);

    console.log('7. Notifikasi & menu');
    r = await minta('/notifikasi');
    cek('halaman notifikasi terbuka', r.res.status === 200, String(r.res.status));
    r = await minta('/dashboard');
    cek('lonceng notifikasi tampil di halaman', r.teks.includes('/notifikasi'), r.teks.slice(0, 80));
    cek('menu Peta, ACS, NAS, Pembayaran Online ada (RADIUS sudah dihapus)',
      ['/peta', '/acs', '/nas', '/pembayaran-online'].every((u) => r.teks.includes(`href="${u}"`) || r.teks.includes(`"${u}"`)),
      'menu tidak lengkap');
    cek('menu RADIUS sudah tidak ada', !r.teks.includes('href="/radius"'), 'menu RADIUS masih tampil');

    console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
  } finally {
    await henti();
    try { if (duitkuServer) duitkuServer.close(); } catch (e) { /* diabaikan */ }
    try { waServer.close(); } catch (e) { /* diabaikan */ }
    try { acsServer.close(); } catch (e) { /* diabaikan */ }
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* diabaikan */ }
  }
  process.exit(gagal ? 1 : 0);
}


main().catch((e) => { console.error('UJI GAGAL:', e && e.stack ? e.stack : e); henti().then(() => process.exit(1)); });
