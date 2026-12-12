'use strict';
/**
 * PEMBAYARAN ONLINE TAGIHAN PELANGGAN — SATU-SATUNYA gateway pembayaran di aplikasi ini.
 * (Gateway untuk perpanjangan LISENSI sudah dihapus 18 Des 2026; pembayaran lisensi dikelola
 * aplikasi terpisah `lisensi-7x4q` milik penjual.)
 *
 * Penyedia (Pengaturan → Pembayaran Online):
 *   manual   — pelanggan transfer, mengunggah bukti, admin memverifikasi (tidak butuh akun gateway)
 *   duitku   — halaman pembayaran Duitku: pelanggan memilih sendiri metodenya (QRIS/VA/e-wallet).
 *              Buat transaksi  : POST {dasar}/merchant/v2/inquiry
 *                                signature V2 = HMAC_SHA256(merchantCode+merchantOrderId+amount+email+paymentMethod, apiKey)
 *              Daftar metode   : POST {dasar}/merchant/paymentmethod/getpaymentmethod
 *                                signature     = HMAC_SHA256(merchantcode+amount+datetime, apiKey)
 *              Callback        : signature = HMAC_SHA256(merchantCode+amount+merchantOrderId, apiKey)
 *                                (formula V1 lama = MD5(merchantCode+amount+merchantOrderId+apiKey) tetap diterima
 *                                 supaya akun yang belum pindah versi tidak gagal — keduanya butuh API key)
 *   tripay   — buat transaksi + callback bertanda tangan HMAC-SHA256 (raw body)
 *   midtrans — Snap + notifikasi bertanda tangan SHA512(order_id+status_code+gross_amount+ServerKey)
 *
 * KEJUJURAN: keempat penyedia baru diuji dengan server TIRUAN (tanda tangan dihitung ulang di
 * luar aplikasi), BELUM dengan kredensial asli.
 *
 * ATURAN:
 *  - Uang hanya "masuk" lewat `selesaikan()`; fungsi itu idempoten (`status` dicek dulu)
 *    dan memanggil `tagihan.bayar()` — satu-satunya jalur uang di aplikasi ini.
 *  - Kunci gateway hanya dipakai di server; jangan pernah dikirim ke browser.
 *  - Callback tanpa tanda tangan sah DITOLAK (401), termasuk nominal yang tidak cocok.
 */
const crypto = require('crypto');
const db = require('../db');
const set = require('./settings');
const h = require('./helpers');
const audit = require('./audit');

const PENYEDIA = ['manual', 'duitku', 'tripay', 'midtrans'];

function konfig() {
  const s = set.semua();
  const jenis = String(s.bayar_penyedia || 'manual').toLowerCase();
  return {
    aktif: String(s.bayar_aktif) === '1',
    penyedia: PENYEDIA.includes(jenis) ? jenis : 'manual',
    mode: String(s.bayar_mode || 'sandbox') === 'production' ? 'production' : 'sandbox',
    merchant: String(s.bayar_merchant || '').trim(),
    apiKey: String(s.bayar_api_key || '').trim(),
    privateKey: String(s.bayar_private_key || '').trim(),
    metode: String(s.bayar_metode || '').trim(),     // metode bawaan Duitku (kosong = QRIS)
    instruksi: String(s.bayar_instruksi || '').trim(),
  };
}

function siap() {
  const k = konfig();
  if (!k.aktif) return false;
  if (k.penyedia === 'manual') return true;
  if (k.penyedia === 'duitku') return Boolean(k.merchant && k.apiKey);
  if (k.penyedia === 'tripay') return Boolean(k.merchant && k.apiKey && k.privateKey);
  if (k.penyedia === 'midtrans') return Boolean(k.apiKey);
  return false;
}

function kodeBaru() {
  return `BY-${h.kodeAcak(10)}`;
}

/* ------------------------------------------------------------------- manual */

/** Buat catatan pembayaran manual (menunggu bukti/verifikasi admin). */
function buatManual({ tagihanId, pelangganId, nominal, keterangan = '' }) {
  const kode = kodeBaru();
  db.prepare(`INSERT INTO bayar_online (tagihan_id, pelanggan_id, kode, penyedia, nominal, status, keterangan)
      VALUES (?, ?, ?, 'manual', ?, 'menunggu', ?)`)
    .run(Number(tagihanId), Number(pelangganId), kode, h.angka(nominal), keterangan || null);
  return { ok: true, kode, penyedia: 'manual', tautan: null, pesan: 'Silakan transfer lalu unggah bukti pembayaran.' };
}

/* ------------------------------------------------------------------ duitku */

function dasarDuitku(k) {
  // Alamat API Duitku. Bisa ditimpa lewat env `DUITKU_API_URL` HANYA untuk pengujian/lokal
  // (uji memakai server Duitku tiruan). Ini bukan fitur antarmuka — jangan ditampilkan.
  const timpa = String(process.env.DUITKU_API_URL || '').trim().replace(/\/+$/, '');
  if (timpa) return timpa;
  return k.mode === 'production'
    ? 'https://passport.duitku.com/webapi/api'
    : 'https://sandbox.duitku.com/webapi/api';
}

function waktuDuitku(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Tanda tangan "get payment method": HMAC_SHA256(merchantcode+amount+datetime, apiKey). */
function duitkuTandaMetode(k, amount, datetime) {
  return crypto.createHmac('sha256', k.apiKey).update(`${k.merchant}${amount}${datetime}`).digest('hex');
}

/** Tanda tangan transaksi V2: HMAC_SHA256(merchantCode+orderId+amount+email+paymentMethod, apiKey). */
function duitkuTandaInquiry(k, orderId, amount, email, metode) {
  return crypto.createHmac('sha256', k.apiKey).update(`${k.merchant}${orderId}${amount}${email}${metode}`).digest('hex');
}

/** Tanda tangan callback V2: HMAC_SHA256(merchantCode+amount+merchantOrderId, apiKey). */
function duitkuTandaCallback(k, merchantCode, amount, orderId) {
  return crypto.createHmac('sha256', k.apiKey).update(`${merchantCode}${amount}${orderId}`).digest('hex');
}

/** Tanda tangan callback V1 (lama, MD5) — masih dipakai sebagian akun Duitku. */
function duitkuTandaCallbackLama(k, merchantCode, amount, orderId) {
  return crypto.createHash('md5').update(`${merchantCode}${amount}${orderId}${k.apiKey}`).digest('hex');
}

const cacheMetode = { waktu: 0, daftar: [] };

/**
 * Daftar metode pembayaran Duitku yang AKTIF untuk akun ini (di-cache 10 menit).
 * Kosong = gagal/kredensial belum diisi — pemanggil harus tetap bisa jalan (pakai metode bawaan).
 * @returns {Promise<Array<{kode:string, nama:string, gambar:string, biaya:string}>>}
 */
async function metodeDuitku({ paksa = false } = {}) {
  const k = konfig();
  if (k.penyedia !== 'duitku' || !k.merchant || !k.apiKey) return [];
  if (!paksa && Date.now() - cacheMetode.waktu < 10 * 60000 && cacheMetode.daftar.length) return cacheMetode.daftar;
  const datetime = waktuDuitku();
  const jumlah = 10000;   // nominal contoh: Duitku memakai ini untuk menghitung biaya
  try {
    const res = await fetch(`${dasarDuitku(k)}/merchant/paymentmethod/getpaymentmethod`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        merchantcode: k.merchant, amount: jumlah, datetime,
        signature: duitkuTandaMetode(k, jumlah, datetime),
      }),
      signal: AbortSignal.timeout(15000),
    });
    const jawab = await res.json().catch(() => null);
    const daftar = (jawab && Array.isArray(jawab.paymentFee) ? jawab.paymentFee : [])
      .map((m) => ({
        kode: String(m.paymentMethod || '').toUpperCase(),
        nama: String(m.paymentName || m.paymentMethod || '').trim(),
        gambar: String(m.paymentImage || '').trim(),
        biaya: String(m.totalFee || '0'),
      }))
      .filter((m) => m.kode);
    if (daftar.length) cacheMetode.waktu = Date.now();
    cacheMetode.daftar = daftar;
    return daftar;
  } catch (e) {
    return cacheMetode.daftar;
  }
}

/** Alamat email untuk Duitku (wajib). Diambil dari data pelanggan, lalu email admin. */
function emailPembayar(pelanggan) {
  const email = String((pelanggan && pelanggan.email) || '').trim();
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return email;
  const admin = String(set.ambil('email_admin', '') || '').trim();
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(admin)) return admin;
  return 'pelanggan@billing-lokal.id';
}

/**
 * Buat transaksi Duitku (halaman pembayaran Duitku).
 * @param {object} o
 * @param {string} o.kode      merchantOrderId (kode internal, unik)
 * @param {number} o.nominal
 * @param {object} o.pelanggan
 * @param {string} o.keterangan
 * @param {string} o.publik     alamat publik aplikasi (tanpa garis miring akhir)
 * @param {string} o.metode     kode metode Duitku (mis. QRIS/VA)
 * @param {string} o.kembali    jalur halaman kembali setelah bayar
 */
async function buatDuitku({ kode, nominal, pelanggan, keterangan, publik, metode, kembali }) {
  const k = konfig();
  const email = emailPembayar(pelanggan);
  const jumlah = h.angka(nominal);
  const metodePakai = String(metode || k.metode || 'QRIS').trim().toUpperCase();
  const badan = {
    merchantCode: k.merchant,
    paymentAmount: jumlah,
    paymentMethod: metodePakai,
    merchantOrderId: kode,
    productDetails: (keterangan || 'Tagihan internet').slice(0, 250),
    email,
    phoneNumber: String((pelanggan && pelanggan.no_wa) || '').replace(/[^0-9+]/g, ''),
    customerVaName: String((pelanggan && pelanggan.nama) || 'Pelanggan').slice(0, 20),
    itemDetails: [{ name: (keterangan || 'Tagihan internet').slice(0, 50), price: jumlah, quantity: 1 }],
    callbackUrl: `${publik}/callback/bayar/duitku`,
    returnUrl: `${publik}${kembali || '/bayar'}`,
    expiryPeriod: 60 * 24,        // menit (24 jam)
    signatureVersion: '2',
    signature: duitkuTandaInquiry(k, kode, jumlah, email, metodePakai),
  };
  try {
    const res = await fetch(`${dasarDuitku(k)}/merchant/v2/inquiry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(badan),
      signal: AbortSignal.timeout(20000),
    });
    const jawab = await res.json().catch(() => null);
    if (!jawab || String(jawab.statusCode || '') !== '00' || !jawab.paymentUrl) {
      return {
        ok: false,
        pesan: `Duitku menolak: ${(jawab && (jawab.statusMessage || jawab.Message)) || 'sebab tidak disebutkan'}`,
      };
    }
    return {
      ok: true, penyedia: 'duitku', ref: jawab.reference || null, tautan: jawab.paymentUrl,
      metode: metodePakai, pesan: 'Transaksi dibuat. Lanjutkan pembayaran di halaman Duitku.',
    };
  } catch (e) {
    return { ok: false, pesan: `Duitku tidak terjangkau: ${e.message}` };
  }
}

/* ------------------------------------------------------------------- tripay */

function tripayTanda(badanMentah, k) {
  return crypto.createHmac('sha256', k.privateKey).update(badanMentah).digest('hex');
}

async function buatTripay({ kode, nominal, pelanggan, keterangan }) {
  const k = konfig();
  const dasar = k.mode === 'production' ? 'https://tripay.co.id/api' : 'https://tripay.co.id/api-sandbox';
  const badan = {
    method: 'QRIS',
    merchant_ref: kode,
    amount: h.angka(nominal),
    customer_name: pelanggan.nama || 'Pelanggan',
    customer_email: pelanggan.email || '',
    customer_phone: pelanggan.no_wa || '',
    order_items: [{ sku: 'TAGIHAN', name: keterangan || 'Tagihan internet', price: h.angka(nominal), quantity: 1 }],
    expired_time: Math.floor(Date.now() / 1000) + 24 * 3600,
  };
  try {
    const res = await fetch(`${dasar}/transaction/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${k.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(badan),
      signal: AbortSignal.timeout(20000),
    });
    const jawab = await res.json();
    if (!jawab || !jawab.success || !jawab.data || !jawab.data.checkout_url) {
      return { ok: false, pesan: `Tripay menolak: ${(jawab && jawab.message) || 'tidak diketahui'}` };
    }
    return {
      ok: true, penyedia: 'tripay', ref: jawab.data.reference || null,
      tautan: jawab.data.checkout_url, pesan: 'Transaksi dibuat. Lanjutkan pembayaran di halaman gateway.',
    };
  } catch (e) {
    return { ok: false, pesan: `Tripay tidak terjangkau: ${e.message}` };
  }
}

/* ----------------------------------------------------------------- midtrans */

function midtransTanda(orderId, statusCode, gross, serverKey) {
  return crypto.createHash('sha512').update(`${orderId}${statusCode}${gross}${serverKey}`).digest('hex');
}

async function buatMidtrans({ kode, nominal, pelanggan, keterangan }) {
  const k = konfig();
  const dasar = k.mode === 'production'
    ? 'https://app.midtrans.com/snap/v1/transactions'
    : 'https://app.sandbox.midtrans.com/snap/v1/transactions';
  const dasarAuth = Buffer.from(`${k.apiKey}:`).toString('base64');
  try {
    const res = await fetch(dasar, {
      method: 'POST',
      headers: { Authorization: `Basic ${dasarAuth}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        transaction_details: { order_id: kode, gross_amount: h.angka(nominal) },
        item_details: [{ id: 'TAGIHAN', price: h.angka(nominal), quantity: 1, name: (keterangan || 'Tagihan internet').slice(0, 50) }],
        customer_details: { first_name: pelanggan.nama || 'Pelanggan', phone: pelanggan.no_wa || '', email: pelanggan.email || '' },
      }),
      signal: AbortSignal.timeout(20000),
    });
    const jawab = await res.json();
    if (!jawab || !jawab.redirect_url) {
      return { ok: false, pesan: `Midtrans menolak: ${(jawab && (jawab.status_message || jawab.error_messages)) || 'tidak diketahui'}` };
    }
    return { ok: true, penyedia: 'midtrans', ref: jawab.token || null, tautan: jawab.redirect_url, pesan: 'Transaksi dibuat.' };
  } catch (e) {
    return { ok: false, pesan: `Midtrans tidak terjangkau: ${e.message}` };
  }
}

/* ---------------------------------------------------------------- pembuatan */

/**
 * Buat transaksi pembayaran online untuk satu tagihan.
 * @returns {Promise<{ok:boolean, kode?:string, tautan?:string, pesan:string}>}
 */
async function buatTransaksi({ tagihan, pelanggan, nominal = null, publik = '', metode = '', kembali = '' }) {
  const k = konfig();
  if (!k.aktif) return { ok: false, pesan: 'Pembayaran online belum diaktifkan admin.' };
  const jumlah = h.angka(nominal || tagihan.sisa || tagihan.nominal);
  if (!(jumlah > 0)) return { ok: false, pesan: 'Tidak ada sisa tagihan yang perlu dibayar.' };
  if (k.penyedia === 'manual') return buatManual({ tagihanId: tagihan.id, pelangganId: pelanggan.id, nominal: jumlah });

  const kode = kodeBaru();
  const keterangan = `Tagihan ${tagihan.bulan}`;
  let info;
  if (k.penyedia === 'duitku') {
    // Duitku butuh alamat publik (callback & halaman kembali). Tanpa alamat publik yang benar
    // callback tidak akan pernah sampai; lebih baik menolak dengan pesan jelas.
    const alamat = String(publik || '').replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(alamat)) {
      return { ok: false, pesan: 'Alamat publik aplikasi tidak diketahui, jadi pembayaran Duitku tidak bisa dibuat. Hubungi admin.' };
    }
    info = await buatDuitku({
      kode, nominal: jumlah, pelanggan, keterangan, publik: alamat,
      metode: String(metode || '').trim(), kembali,
    });
  } else if (k.penyedia === 'tripay') {
    info = await buatTripay({ kode, nominal: jumlah, pelanggan, keterangan });
  } else {
    info = await buatMidtrans({ kode, nominal: jumlah, pelanggan, keterangan });
  }
  if (!info.ok) return { ok: false, pesan: info.pesan };
  db.prepare(`INSERT INTO bayar_online (tagihan_id, pelanggan_id, kode, penyedia, ref, nominal, status, tautan_bayar)
      VALUES (?, ?, ?, ?, ?, ?, 'menunggu', ?)`)
    .run(tagihan.id, pelanggan.id, kode, info.penyedia, info.ref || null, jumlah, info.tautan || null);
  return { ok: true, kode, penyedia: info.penyedia, tautan: info.tautan, pesan: info.pesan };
}

/* --------------------------------------------------------------- callback */

/**
 * Verifikasi callback gateway.
 * @returns {{ok:boolean, pesan:string, ref?:string, kode?:string, berhasil?:boolean, nominal?:number}}
 */
function verifikasiCallback(penyedia, body, mentah, headers = {}) {
  const k = konfig();
  if (penyedia === 'tripay') {
    const tanda = headers['x-callback-signature'] || headers['X-Callback-Signature'] || '';
    const badan = typeof mentah === 'string' ? mentah : JSON.stringify(body || {});
    const harap = tripayTanda(badan, k);
    if (!tanda || String(tanda).length !== harap.length
      || !crypto.timingSafeEqual(Buffer.from(String(tanda)), Buffer.from(harap))) {
      return { ok: false, pesan: 'Tanda tangan callback Tripay tidak sah.' };
    }
    const status = String((body && body.status) || '').toUpperCase();
    return {
      ok: true, ref: String((body && body.reference) || ''), kode: String((body && body.merchant_ref) || ''),
      berhasil: status === 'PAID', nominal: Number(body && (body.total_amount || body.amount)) || null, status,
    };
  }
  if (penyedia === 'duitku') {
    const b = body || {};
    if (!k.merchant || !k.apiKey) return { ok: false, pesan: 'Kredensial Duitku belum lengkap.' };
    const merchantCode = String(b.merchantCode || '');
    const orderId = String(b.merchantOrderId || '');
    const amountMentah = String(b.amount === undefined ? '' : b.amount);
    const tanda = String(b.signature || '').trim().toLowerCase();
    if (!tanda || !orderId || !amountMentah) return { ok: false, pesan: 'Callback Duitku tidak lengkap.' };
    const harap = duitkuTandaCallback(k, merchantCode, amountMentah, orderId);
    const harapLama = duitkuTandaCallbackLama(k, merchantCode, amountMentah, orderId);
    const cocok = (uji) => uji.length === tanda.length
      && crypto.timingSafeEqual(Buffer.from(uji), Buffer.from(tanda));
    if (!cocok(harap) && !cocok(harapLama)) {
      return { ok: false, pesan: 'Tanda tangan callback Duitku tidak sah.' };
    }
    if (merchantCode !== k.merchant) return { ok: false, pesan: 'Merchant code callback Duitku tidak cocok.' };
    const hasil = String(b.resultCode || '');
    return {
      ok: true, pesan: `Callback Duitku ${hasil || 'diterima'}.`,
      ref: String(b.reference || ''), kode: orderId,
      berhasil: hasil === '00', nominal: Number(amountMentah) || null, status: hasil,
    };
  }
  if (penyedia === 'midtrans') {
    const b = body || {};
    const harap = midtransTanda(String(b.order_id || ''), String(b.status_code || ''), String(b.gross_amount || ''), k.apiKey);
    if (!b.signature_key || String(b.signature_key) !== harap) {
      return { ok: false, pesan: 'Tanda tangan notifikasi Midtrans tidak sah.' };
    }
    const status = String(b.transaction_status || '').toLowerCase();
    const berhasil = (status === 'settlement' || status === 'capture') && String(b.fraud_status || 'accept') === 'accept';
    return {
      ok: true, ref: String(b.transaction_id || ''), kode: String(b.order_id || ''),
      berhasil, nominal: Number(b.gross_amount) || null, status,
    };
  }
  return { ok: false, pesan: `Callback untuk penyedia "${penyedia}" tidak dikenali.` };
}

/* ------------------------------------------------------------- penyelesaian */

/**
 * Tandai satu transaksi LUNAS dan catat uangnya (idempoten).
 * @returns {{ok:boolean, pesan:string, sudah?:boolean}}
 */
function selesaikan(kode, { ref = null, keterangan = '' } = {}) {
  const row = db.prepare('SELECT * FROM bayar_online WHERE kode = ?').get(String(kode || ''));
  if (!row) return { ok: false, pesan: 'Transaksi tidak ditemukan.' };
  if (row.status === 'lunas') return { ok: true, sudah: true, pesan: 'Transaksi ini sudah lunas sebelumnya.' };
  if (row.status === 'batal') return { ok: false, pesan: 'Transaksi sudah dibatalkan.' };

  const tagihan = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(row.tagihan_id);
  const pelanggan = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(row.pelanggan_id);
  if (!tagihan || !pelanggan) return { ok: false, pesan: 'Tagihan/pelanggan untuk transaksi ini sudah tidak ada.' };

  const T = require('./tagihan');
  const nominal = h.angka(row.nominal);
  let hasil;
  try {
    hasil = T.bayar({
      pelangganId: pelanggan.id,
      tagihanId: tagihan.id,
      nominal,
      metode: row.penyedia === 'manual' ? 'transfer' : row.penyedia,
      keterangan: `Bayar online ${row.kode}${ref ? ` (ref ${ref})` : ''}${keterangan ? ` — ${keterangan}` : ''}`,
      user: null,
    });
  } catch (e) {
    return { ok: false, pesan: `Gagal mencatat pembayaran: ${e.message}` };
  }
  db.prepare("UPDATE bayar_online SET status = 'lunas', dibayar_at = ?, ref = COALESCE(?, ref) WHERE id = ?")
    .run(h.tanggalHariIni(), ref || null, row.id);
  try {
    audit.sistem('BAYAR_ONLINE', `${row.kode} lunas ${h.rupiah(nominal)} (${row.penyedia}) untuk ${pelanggan.nama}`);
  } catch (e) { /* diabaikan */ }
  try {
    require('./wa-otomatis').pembayaranDiterima({
      pelangganId: pelanggan.id, nominal, bulan: tagihan.bulan, ref: hasil.ref,
    });
  } catch (e) { /* WA tidak boleh menggagalkan pencatatan */ }
  try {
    require('./notifikasi').tambah({
      jenis: 'pembayaran',
      judul: `Pembayaran online diterima: ${h.rupiah(nominal)}`,
      isi: `${pelanggan.nama} — tagihan ${h.bulanLabel(tagihan.bulan)} (${row.penyedia}).`,
      tautan: `/tagihan/${tagihan.id}`,
    });
  } catch (e) { /* diabaikan */ }
  return { ok: true, pesan: `Pembayaran ${h.rupiah(nominal)} untuk ${pelanggan.nama} dicatat lunas.` };
}

function tandaiBatal(kode, keterangan = '') {
  db.prepare("UPDATE bayar_online SET status = 'batal', keterangan = COALESCE(?, keterangan) WHERE kode = ? AND status = 'menunggu'")
    .run(keterangan || null, String(kode || ''));
}

module.exports = {
  PENYEDIA, konfig, siap, buatTransaksi, verifikasiCallback, selesaikan, tandaiBatal,
  kodeBaru, tripayTanda, midtransTanda,
  // Duitku (dipakai juga oleh uji untuk menghitung ulang tanda tangan)
  dasarDuitku, waktuDuitku, metodeDuitku, emailPembayar,
  duitkuTandaMetode, duitkuTandaInquiry, duitkuTandaCallback, duitkuTandaCallbackLama,
};
