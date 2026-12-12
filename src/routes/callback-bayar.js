'use strict';
/**
 * Callback gateway PEMBAYARAN ONLINE (dipasang paling awal di `server.js`,
 * sebelum sesi & penjaga lisensi, karena gateway tidak membawa cookie login).
 *
 * Tanda tangan diverifikasi dengan kunci di Pengaturan → Pembayaran Online:
 *  - Duitku  : `signature` = HMAC-SHA256(merchantCode + amount + merchantOrderId, apiKey)
 *              (formula V1 lama MD5(merchantCode+amount+merchantOrderId+apiKey) juga diterima)
 *  - Tripay  : header `X-Callback-Signature` = HMAC-SHA256(privateKey, BADAN MENTAH)
 *  - Midtrans: `signature_key` = SHA512(order_id + status_code + gross_amount + ServerKey)
 * Callback tanpa tanda tangan sah ditolak 401 dan TIDAK mengubah status apa pun.
 */
const express = require('express');
const db = require('../db');
const h = require('../lib/helpers');
const GB = require('../lib/gateway-bayar');
const audit = require('../lib/audit');

const router = express.Router();

function terima(penyedia, req, res) {
  const mentah = req.rawBody || JSON.stringify(req.body || {});
  const verifikasi = GB.verifikasiCallback(penyedia, req.body || {}, mentah, req.headers || {});
  if (!verifikasi.ok) {
    try { audit.sistem('BAYAR_CALLBACK_DITOLAK', `${penyedia}: ${verifikasi.pesan}`); } catch (e) { /* diabaikan */ }
    return res.status(401).json({ ok: false, pesan: verifikasi.pesan });
  }
  const kode = String(verifikasi.kode || '').trim();
  const baris = kode ? db.prepare('SELECT * FROM bayar_online WHERE kode = ?').get(kode) : null;
  if (!baris) {
    try { audit.sistem('BAYAR_CALLBACK_ASING', `${penyedia}: kode ${kode || '-'} tidak dikenal`); } catch (e) { /* diabaikan */ }
    return res.status(404).json({ ok: false, pesan: 'Referensi tidak dikenal.' });
  }
  if (verifikasi.nominal && Number(verifikasi.nominal) < h.angka(baris.nominal)) {
    try { audit.sistem('BAYAR_CALLBACK_NOMINAL', `${kode}: tagihan ${baris.nominal} vs callback ${verifikasi.nominal}`); } catch (e) { /* diabaikan */ }
    return res.status(400).json({ ok: false, pesan: 'Nominal pembayaran kurang dari tagihan.' });
  }
  if (!verifikasi.berhasil) {
    GB.tandaiBatal(kode, `Callback ${penyedia}: ${verifikasi.status || 'tidak berhasil'}`);
    return res.json({ ok: true, pesan: 'Callback diterima (belum lunas).' });
  }
  const hasil = GB.selesaikan(kode, { ref: verifikasi.ref });
  return res.json({ ok: hasil.ok, pesan: hasil.pesan });
}

router.post('/callback/bayar/duitku', (req, res) => terima('duitku', req, res));
router.post('/callback/bayar/tripay', (req, res) => terima('tripay', req, res));
router.post('/callback/bayar/midtrans', (req, res) => terima('midtrans', req, res));

module.exports = router;
