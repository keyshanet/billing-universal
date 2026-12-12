'use strict';
/**
 * Payment gateway untuk pembayaran LISENSI (pembeli membayar ke penjual) — juga dipakai
 * perpanjangan otomatis. Mendukung Tripay, Duitku, dan mode "uji" (tanpa gateway).
 *
 * Rumus tanda tangan mengikuti dokumentasi resmi masing-masing penyedia:
 *  - Tripay  : buat transaksi  HMAC-SHA256(privateKey, merchantCode+merchantRef+amount)
 *              callback        header X-Callback-Signature = HMAC-SHA256(privateKey, badan permintaan mentah)
 *  - Duitku  : inquiry         HMAC-SHA256(merchantCode+merchantOrderId+paymentAmount)
 *              callback        MD5(merchantCode+amount+merchantOrderId+apiKey)
 * Keduanya diuji di test/lisensi.js memakai gateway tiruan + vektor tanda tangan yang dihitung
 * ulang dari rumus di atas (bukan sekadar percaya pada dirinya sendiri).
 *
 * ATURAN: kunci gateway hanya dipakai di sisi server. Jangan pernah mengirimkannya ke browser.
 */
const crypto = require('crypto');
const set = require('./settings');

const PENYEDIA = ['uji', 'tripay', 'duitku'];

function konfig() {
  const s = set.semua();
  const aktif = String(s.gateway_aktif) === '1';
  const jenis = String(s.gateway_jenis || 'uji').toLowerCase();
  return {
    aktif,
    jenis: PENYEDIA.includes(jenis) ? jenis : 'uji',
    mode: String(s.gateway_mode || 'sandbox') === 'production' ? 'production' : 'sandbox',
    merchant: String(s.gateway_merchant || '').trim(),
    apiKey: String(s.gateway_api_key || '').trim(),
    privateKey: String(s.gateway_private_key || '').trim(),
    url: String(s.gateway_url || '').trim(),
  };
}

/** Siap dipakai? Gateway harus aktif, penyedia dipilih, dan kredensialnya lengkap. */
function siap() {
  const k = konfig();
  if (!k.aktif) return false;
  if (k.jenis === 'uji') return true;
  if (k.jenis === 'tripay') return Boolean(k.merchant && k.privateKey);
  if (k.jenis === 'duitku') return Boolean(k.merchant && k.apiKey);
  return false;
}

function alamatDasar(k) {
  if (k.url) return k.url.replace(/\/+$/, '');
  if (k.jenis === 'tripay') {
    return k.mode === 'production' ? 'https://tripay.co.id/api' : 'https://tripay.co.id/api-sandbox';
  }
  if (k.jenis === 'duitku') {
    return k.mode === 'production' ? 'https://passport.duitku.com/webapi/api' : 'https://sandbox.duitku.com/webapi/api';
  }
  return '';
}

/* ------------------------------------------------------------ tanda tangan */

function ttdTripay(privateKey, merchantCode, merchantRef, amount) {
  return crypto.createHmac('sha256', String(privateKey))
    .update(`${merchantCode}${merchantRef}${amount}`).digest('hex');
}

/** Tanda tangan callback Tripay dihitung dari BADAN PERMINTAAN MENTAH (raw body). */
function ttdCallbackTripay(privateKey, badanMentah) {
  return crypto.createHmac('sha256', String(privateKey)).update(badanMentah).digest('hex');
}

function ttdDuitku(merchantCode, merchantOrderId, paymentAmount) {
  return crypto.createHmac('sha256', String(merchantCode))
    .update(`${merchantCode}${merchantOrderId}${paymentAmount}`).digest('hex');
}

function ttdCallbackDuitku(merchantCode, amount, merchantOrderId, apiKey) {
  return crypto.createHash('md5').update(`${merchantCode}${amount}${merchantOrderId}${apiKey}`).digest('hex');
}

/* -------------------------------------------------------------- transaksi */

/**
 * Buat transaksi pembayaran lisensi.
 * @returns {Promise<{ok:boolean, pesan?:string, ref:string, tautan?:string, penyedia?:string, mentah?:object}>}
 */
async function buatTransaksi({ ref, nominal, keterangan, email = '', nama = '', metode = '' }) {
  const k = konfig();
  if (!siap()) {
    return {
      ok: false, ref, penyedia: k.jenis,
      pesan: 'Payment gateway belum siap (Pengaturan → Integrasi: aktifkan gateway & isi kredensial). '
        + 'Sementara itu perpanjangan bisa dicatat manual oleh penjual.',
    };
  }
  if (k.jenis === 'uji') {
    // Mode uji: tanpa gateway sungguhan — transaksi dianggap tertunda, diselesaikan
    // lewat tombol simulasi (dipakai saat uji & saat penjual belum punya akun gateway).
    return { ok: true, ref, penyedia: 'uji', tautan: null, pesan: 'Mode uji: tidak ada tautan pembayaran sungguhan.' };
  }
  const dasar = alamatDasar(k);
  const body = k.jenis === 'tripay'
    ? {
      method: 'QRIS',
      merchant_ref: ref,
      amount: Number(nominal),
      customer_name: nama || 'Pembeli Lisensi',
      customer_email: email || 'pembeli@contoh.id',
      order_items: [{ sku: 'LISENSI', name: keterangan || 'Perpanjangan lisensi', price: Number(nominal), quantity: 1 }],
      callback_url: `${alamatCallback()}/callback/tripay`,
      return_url: `${alamatCallback()}/lisensi-bayar/selesai?ref=${encodeURIComponent(ref)}`,
    }
    : {
      merchantCode: k.merchant,
      paymentAmount: Number(nominal),
      merchantOrderId: ref,
      productDetails: keterangan || 'Perpanjangan lisensi',
      email: email || 'pembeli@contoh.id',
      customerVaName: nama || 'Pembeli Lisensi',
      callbackUrl: `${alamatCallback()}/callback/duitku`,
      returnUrl: `${alamatCallback()}/lisensi-bayar/selesai?ref=${encodeURIComponent(ref)}`,
      expiryPeriod: 60 * 24,
    };
  const judul = k.jenis === 'tripay' ? 'Tripay' : 'Duitku';
  const url = k.jenis === 'tripay' ? `${dasar}/transaction/create` : `${dasar}/merchant/v2/inquiry`;
  const headers = { 'content-type': 'application/json' };
  if (k.jenis === 'tripay') {
    headers.authorization = `Bearer ${k.apiKey}`;
    body.signature = ttdTripay(k.privateKey, k.merchant, ref, Number(nominal));
  } else {
    body.signature = ttdDuitku(k.merchant, ref, Number(nominal));
  }
  try {
    const res = await fetch(url, {
      method: 'POST', headers, body: JSON.stringify(body),
      signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
    });
    const jawab = await res.json().catch(() => ({}));
    const sukses = k.jenis === 'tripay' ? Boolean(jawab.success) : (jawab.statusCode === '00' || Boolean(jawab.paymentUrl));
    if (!sukses) {
      return {
        ok: false, ref, penyedia: k.jenis, mentah: jawab,
        pesan: `${judul} menolak permintaan: ${jawab.message || jawab.statusMessage || 'sebab tidak disebutkan'}`,
      };
    }
    const tautan = k.jenis === 'tripay'
      ? (jawab.data && (jawab.data.checkout_url || jawab.data.pay_url))
      : jawab.paymentUrl;
    return { ok: true, ref, penyedia: k.jenis, tautan: tautan || null, mentah: jawab };
  } catch (e) {
    return { ok: false, ref, penyedia: k.jenis, pesan: `Gagal menghubungi ${judul}: ${e.message}` };
  }
}

/**
 * Alamat dasar aplikasi ini untuk URL callback (dipakai gateway).
 * Menghormati subpath platform (`req.BASE`) bila diberikan.
 */
let alamatDasarApp = '';
function setAlamatDasar(alamat) { alamatDasarApp = String(alamat || '').replace(/\/+$/, ''); }
function alamatCallback() {
  return alamatDasarApp || String(set.ambil('gateway_url', '') || '').replace(/\/+$/, '') || 'http://127.0.0.1';
}

/**
 * Periksa keaslian callback dari gateway.
 * @param {'tripay'|'duitku'} penyedia
 * @param {object} badan data callback yang sudah diurai
 * @param {string} mentah badan permintaan mentah (Tripay) / query string (Duitku)
 * @param {object} header
 * @returns {{ok:boolean, pesan:string, ref?:string, nominal?:number, berhasil?:boolean, mentah?:object}}
 */
function verifikasiCallback(penyedia, badan, mentah, header = {}) {
  const k = konfig();
  const b = badan || {};
  if (penyedia === 'tripay') {
    if (!k.privateKey) return { ok: false, pesan: 'Private key Tripay belum diisi.' };
    const ttd = String(header['x-callback-signature'] || header['X-Callback-Signature'] || '').trim();
    if (!ttd) return { ok: false, pesan: 'Header X-Callback-Signature tidak ada.' };
    const harap = ttdCallbackTripay(k.privateKey, mentah || '');
    if (harap !== ttd) return { ok: false, pesan: 'Tanda tangan callback Tripay tidak cocok.' };
    const ref = String(b.merchant_ref || '').trim();
    const nominal = Number(b.amount || 0);
    const status = String(b.status || '').toUpperCase();
    const berhasil = ['PAID', 'SETTLED'].includes(status);
    if (!k.merchant || String(b.merchant_code || '') !== k.merchant) {
      return { ok: false, pesan: 'Merchant code callback tidak cocok.' };
    }
    return { ok: true, pesan: `Callback Tripay ${status || 'diterima'}.`, ref, nominal, berhasil, mentah: b };
  }
  if (penyedia === 'duitku') {
    if (!k.apiKey || !k.merchant) return { ok: false, pesan: 'Kredensial Duitku belum lengkap.' };
    const ref = String(b.merchantOrderId || '').trim();
    const nominal = Number(b.amount || 0);
    const harap = ttdCallbackDuitku(String(b.merchantCode || ''), nominal, ref, k.apiKey);
    const ttd = String(b.signature || '').trim();
    if (!ttd) return { ok: false, pesan: 'Signature callback Duitku tidak ada.' };
    if (harap.toLowerCase() !== ttd.toLowerCase()) return { ok: false, pesan: 'Tanda tangan callback Duitku tidak cocok.' };
    if (String(b.merchantCode || '') !== k.merchant) return { ok: false, pesan: 'Merchant code callback tidak cocok.' };
    const hasil = String(b.resultCode || '');
    const berhasil = hasil === '00';
    return { ok: true, pesan: `Callback Duitku ${hasil || 'diterima'}.`, ref, nominal, berhasil, mentah: b };
  }
  return { ok: false, pesan: `Penyedia ${penyedia} tidak dikenal.` };
}

module.exports = {
  PENYEDIA, konfig, siap, alamatDasar, setAlamatDasar, alamatCallback,
  ttdTripay, ttdCallbackTripay, ttdDuitku, ttdCallbackDuitku,
  buatTransaksi, verifikasiCallback,
};
