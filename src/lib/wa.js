'use strict';
/**
 * Pengiriman pesan WhatsApp.
 *
 * Penyedia (dipilih di Pengaturan → WhatsApp):
 *   log      — hanya dicatat di `wa_pesan` (bawaan; aman untuk uji coba tanpa biaya)
 *   fonnte   — https://api.fonnte.com/send (field form: target, message; header Authorization)
 *   wablas   — https://console.wablas.com/api/send-message (field form: phone, message)
 *   custom   — POST JSON {target, message, token} ke `wa_api_url`
 *
 * Tanpa API (penyedia `log` atau token kosong), pesan TIDAK diklaim terkirim: statusnya
 * `antri` dengan keterangan, dan aplikasi tetap menyediakan tautan `wa.me` untuk dikirim
 * manual. Kejujuran ini penting — jangan pernah melaporkan "terkirim" bila tidak ada
 * gateway yang benar-benar menerima pesan.
 */
const set = require('./settings');
const h = require('./helpers');

const TIMEOUT = 20000;

function penyedia() {
  const p = String(set.ambil('wa_penyedia', 'log') || 'log').toLowerCase();
  return ['log', 'fonnte', 'wablas', 'custom'].includes(p) ? p : 'log';
}

function konfig() {
  return {
    penyedia: penyedia(),
    token: String(set.ambil('wa_token', '') || '').trim(),
    url: String(set.ambil('wa_api_url', '') || '').trim(),
    pengirim: String(set.ambil('wa_pengirim', '') || '').trim(),
    otomatis: String(set.ambil('wa_otomatis_aktif', '0')) === '1',
  };
}

/** Siap mengirim lewat API? (penyedia `log` selalu tidak, memang hanya mencatat) */
function siapKirim() {
  const k = konfig();
  if (!k.otomatis || k.penyedia === 'log') return false;
  if (k.penyedia === 'custom') return Boolean(k.token && k.url);
  return Boolean(k.token);
}

/** Tautan wa.me sebagai jalur manual (selalu tersedia). */
function tautan(nomor, pesan) {
  const n = h.normalWa(nomor);
  if (!n) return '';
  return `https://wa.me/${n}?text=${encodeURIComponent(String(pesan || ''))}`;
}

/**
 * Kirim satu pesan lewat API.
 * @returns {Promise<{ok:boolean, info:string, penyedia:string}>}
 */
async function kirimApi(nomor, pesan) {
  const k = konfig();
  const tujuan = h.normalWa(nomor);
  if (!tujuan) return { ok: false, info: 'Nomor WhatsApp tidak sah/kosong.', penyedia: k.penyedia };
  if (!siapKirim()) {
    return {
      ok: false, penyedia: k.penyedia,
      info: k.penyedia === 'log'
        ? 'Penyedia WhatsApp = "catat saja" (belum ada gateway). Pesan tidak dikirim.'
        : 'WhatsApp otomatis belum siap (saklar/token belum diisi).',
    };
  }

  let url = k.url;
  const headers = {};
  let body;
  if (k.penyedia === 'fonnte') {
    url = url || 'https://api.fonnte.com/send';
    headers.Authorization = k.token;
    const f = new URLSearchParams({ target: tujuan, message: pesan });
    if (k.pengirim) f.set('sender', k.pengirim);
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = f.toString();
  } else if (k.penyedia === 'wablas') {
    url = url || 'https://console.wablas.com/api/send-message';
    headers.Authorization = k.token;
    const f = new URLSearchParams({ phone: tujuan, message: pesan });
    if (k.pengirim) f.set('sender', k.pengirim);
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = f.toString();
  } else {
    headers['Content-Type'] = 'application/json';
    headers.Authorization = k.token;
    body = JSON.stringify({ target: tujuan, phone: tujuan, message: pesan, token: k.token, sender: k.pengirim });
  }

  try {
    const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(TIMEOUT) });
    const teks = (await res.text()).slice(0, 400);
    if (!res.ok) return { ok: false, penyedia: k.penyedia, info: `Gateway menjawab HTTP ${res.status}: ${teks}` };
    // Fonnte/Wablas bisa HTTP 200 tetapi isinya menyatakan gagal.
    let jawab = null;
    try { jawab = JSON.parse(teks); } catch (e) { /* bukan JSON */ }
    if (jawab && (jawab.status === false || jawab.status === 'false')) {
      const sebab = jawab.reason || jawab.message || teks;
      return { ok: false, penyedia: k.penyedia, info: `Gateway menolak: ${String(sebab).slice(0, 200)}` };
    }
    return { ok: true, penyedia: k.penyedia, info: 'Pesan terkirim lewat API WhatsApp.' };
  } catch (e) {
    return { ok: false, penyedia: k.penyedia, info: `Gagal menghubungi gateway (${e.message}).` };
  }
}

module.exports = { penyedia, konfig, siapKirim, kirimApi, tautan };
