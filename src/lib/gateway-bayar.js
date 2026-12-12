'use strict';
/**
 * PEMBAYARAN ONLINE TAGIHAN PELANGGAN — terpisah dari gateway lisensi (`gateway.js`).
 *
 * Penyedia (Pengaturan → Pembayaran Online):
 *   manual   — pelanggan transfer, mengunggah bukti, admin memverifikasi (tidak butuh akun gateway)
 *   tripay   — buat transaksi + callback bertanda tangan HMAC-SHA256 (raw body)
 *   midtrans — Snap + notifikasi bertanda tangan SHA512(order_id+status_code+gross_amount+ServerKey)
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

const PENYEDIA = ['manual', 'tripay', 'midtrans'];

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
    instruksi: String(s.bayar_instruksi || '').trim(),
  };
}

function siap() {
  const k = konfig();
  if (!k.aktif) return false;
  if (k.penyedia === 'manual') return true;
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
async function buatTransaksi({ tagihan, pelanggan, nominal = null }) {
  const k = konfig();
  if (!k.aktif) return { ok: false, pesan: 'Pembayaran online belum diaktifkan admin.' };
  const jumlah = h.angka(nominal || tagihan.sisa || tagihan.nominal);
  if (!(jumlah > 0)) return { ok: false, pesan: 'Tidak ada sisa tagihan yang perlu dibayar.' };
  if (k.penyedia === 'manual') return buatManual({ tagihanId: tagihan.id, pelangganId: pelanggan.id, nominal: jumlah });

  const kode = kodeBaru();
  const info = k.penyedia === 'tripay'
    ? await buatTripay({ kode, nominal: jumlah, pelanggan, keterangan: `Tagihan ${tagihan.bulan}` })
    : await buatMidtrans({ kode, nominal: jumlah, pelanggan, keterangan: `Tagihan ${tagihan.bulan}` });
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
};
