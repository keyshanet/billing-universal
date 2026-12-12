'use strict';
// Unggahan berkas (logo, bukti transfer).
// - Ada token platform (APP_MEDIA_TOKEN / berkas .vibecoder-media-token) -> media proxy platform.
// - Tanpa token (pemasangan sendiri di server pembeli) -> disimpan di public/unggahan/.
const fs = require('fs');
const path = require('path');
const http = require('http');
const cfg = require('../config');

const DIR_LOKAL = path.join(cfg.AKAR, 'public', 'unggahan');
const EKSTENSI_GAMBAR = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg'];

function bacaToken() {
  if (process.env.APP_MEDIA_TOKEN) return process.env.APP_MEDIA_TOKEN.trim();
  try {
    const berkas = path.join(cfg.AKAR, '.vibecoder-media-token');
    if (fs.existsSync(berkas)) return fs.readFileSync(berkas, 'utf8').trim();
  } catch (e) { /* diabaikan */ }
  return '';
}

function pakaiProxy() {
  // MEDIA_LOKAL=1 memaksa penyimpanan lokal (dipakai pemasangan tanpa platform & saat diuji).
  if (process.env.MEDIA_LOKAL === '1') return false;
  return Boolean(bacaToken());
}

function namaAman(nama) {
  const ext = path.extname(String(nama || '')).toLowerCase().slice(0, 10);
  const dasar = path.basename(String(nama || 'berkas'), ext)
    .replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 60) || 'berkas';
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${dasar}${ext}`;
}

function kirimProxy(namaBerkas, isi) {
  return new Promise((resolve, reject) => {
    const opsi = {
      host: '127.0.0.1',
      port: 4310,
      method: 'POST',
      path: `/api/app-media/upload?filename=${encodeURIComponent(namaBerkas)}`,
      headers: {
        'X-App-Media-Token': bacaToken(),
        'Content-Type': 'application/octet-stream',
        'Content-Length': isi.length,
      },
    };
    const req = http.request(opsi, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json && json.ok && json.url) resolve(json.url);
          else reject(new Error(json && json.error ? json.error : 'Unggahan ditolak media proxy'));
        } catch (e) {
          reject(new Error('Balasan media proxy tidak dikenali'));
        }
      });
    });
    req.on('error', (e) => reject(new Error(`Media proxy tidak terjangkau: ${e.message}`)));
    req.setTimeout(60000, () => req.destroy(new Error('Media proxy timeout')));
    req.write(isi);
    req.end();
  });
}

// simpanBerkas(file, { base }) -> { url, lokal }
async function simpanBerkas(file, opsi = {}) {
  if (!file || !file.buffer || !file.buffer.length) throw new Error('Berkas kosong');
  const nama = namaAman(file.originalname);
  if (pakaiProxy()) {
    const url = await kirimProxy(nama, file.buffer);
    return { url, lokal: false };
  }
  if (!fs.existsSync(DIR_LOKAL)) fs.mkdirSync(DIR_LOKAL, { recursive: true });
  fs.writeFileSync(path.join(DIR_LOKAL, nama), file.buffer);
  const base = opsi.base || '';
  return { url: `${base}/unggahan/${nama}`, lokal: true };
}

function hapusBerkasLokal(url) {
  try {
    if (!url || !String(url).includes('/unggahan/')) return false;
    const nama = path.basename(String(url));
    const berkas = path.join(DIR_LOKAL, nama);
    if (fs.existsSync(berkas)) { fs.unlinkSync(berkas); return true; }
  } catch (e) { /* diabaikan */ }
  return false;
}

// Membaca ukuran gambar dari header berkas (tanpa pustaka tambahan) untuk catatan ke pengguna.
function ukuranGambar(buffer, nama) {
  const ext = path.extname(String(nama || '')).toLowerCase();
  try {
    if (ext === '.png' && buffer.length > 24 && buffer.toString('ascii', 1, 4) === 'PNG') {
      return { lebar: buffer.readUInt32BE(16), tinggi: buffer.readUInt32BE(20) };
    }
    if (['.jpg', '.jpeg'].includes(ext)) {
      let i = 2;
      while (i < buffer.length - 9) {
        if (buffer[i] !== 0xFF) { i++; continue; }
        const penanda = buffer[i + 1];
        const panjang = buffer.readUInt16BE(i + 2);
        if (penanda >= 0xC0 && penanda <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(penanda)) {
          return { tinggi: buffer.readUInt16BE(i + 5), lebar: buffer.readUInt16BE(i + 7) };
        }
        i += 2 + panjang;
      }
    }
  } catch (e) { /* diabaikan */ }
  return null;
}

module.exports = { simpanBerkas, hapusBerkasLokal, ukuranGambar, pakaiProxy, bacaToken, EKSTENSI_GAMBAR };
