'use strict';
// Kumpulan helper format & konversi. Satu tempat supaya tampilan konsisten.
const crypto = require('crypto');

const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli',
  'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const BULAN_SINGKAT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function rupiah(n, denganRp = true) {
  const angka = Number(n) || 0;
  const teks = Math.abs(Math.round(angka)).toLocaleString('id-ID');
  return (angka < 0 ? '-' : '') + (denganRp ? 'Rp ' : '') + teks;
}

function angka(teks) {
  if (teks === null || teks === undefined) return 0;
  if (typeof teks === 'number') return teks;
  const bersih = String(teks).replace(/[^0-9,-]/g, '').replace(/\./g, '').replace(',', '.');
  const n = Number(bersih);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function keAngka(teks, bawaan = 0) {
  const n = Number(String(teks ?? '').trim());
  return Number.isFinite(n) ? n : bawaan;
}

// Format "2026-09-30" -> "30 Sep 2026"
function tanggalLabel(nilai) {
  if (!nilai) return '-';
  const s = String(nilai).slice(0, 10);
  const [y, m, d] = s.split('-');
  if (!y || !m || !d) return String(nilai);
  return `${Number(d)} ${BULAN_SINGKAT[Number(m) - 1] || m} ${y}`;
}

// "2026-09" -> "September 2026"
function bulanLabel(bulan) {
  if (!bulan) return '-';
  const [y, m] = String(bulan).split('-');
  if (!y || !m) return String(bulan);
  return `${BULAN[Number(m) - 1] || m} ${y}`;
}

function bulanSingkat(bulan) {
  if (!bulan) return '-';
  const [y, m] = String(bulan).split('-');
  if (!y || !m) return String(bulan);
  return `${BULAN_SINGKAT[Number(m) - 1] || m} ${y}`;
}

function waktuLalu(nilai) {
  if (!nilai) return '-';
  const t = new Date(String(nilai).replace(' ', 'T'));
  if (Number.isNaN(t.getTime())) return String(nilai);
  const detik = Math.floor((Date.now() - t.getTime()) / 1000);
  if (detik < 60) return 'baru saja';
  if (detik < 3600) return `${Math.floor(detik / 60)} menit lalu`;
  if (detik < 86400) return `${Math.floor(detik / 3600)} jam lalu`;
  if (detik < 86400 * 30) return `${Math.floor(detik / 86400)} hari lalu`;
  return tanggalLabel(nilai);
}

function durasi(detik) {
  let d = Math.max(0, Math.floor(Number(detik) || 0));
  const hari = Math.floor(d / 86400); d -= hari * 86400;
  const jam = Math.floor(d / 3600); d -= jam * 3600;
  const menit = Math.floor(d / 60);
  if (hari) return `${hari}d ${jam}j ${menit}m`;
  if (jam) return `${jam}j ${menit}m`;
  return `${menit}m`;
}

function ukuran(bytes) {
  const b = Number(bytes) || 0;
  const satuan = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let n = b;
  while (n >= 1024 && i < satuan.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 && i > 0 ? 2 : 1)} ${satuan[i]}`;
}

function kodeAcak(panjang = 8, hurufBesar = true) {
  const abjad = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let hasil = '';
  for (let i = 0; i < panjang; i++) {
    hasil += abjad[crypto.randomInt(abjad.length)];
  }
  return hurufBesar ? hasil : hasil.toLowerCase();
}

function kodeAngka(panjang = 8) {
  let hasil = String(crypto.randomInt(1, 10));
  for (let i = 1; i < panjang; i++) hasil += String(crypto.randomInt(0, 10));
  return hasil;
}

function tokenAcak(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

// Nomor WhatsApp -> format 628xxxx (untuk tautan wa.me)
function normalWa(nomor) {
  let n = String(nomor || '').replace(/[^0-9]/g, '');
  if (!n) return '';
  if (n.startsWith('0')) n = '62' + n.slice(1);
  else if (n.startsWith('8')) n = '62' + n;
  return n;
}

function varianWa(nomor) {
  const n = String(nomor || '').replace(/[^0-9]/g, '');
  if (!n) return [];
  const set = new Set([n]);
  if (n.startsWith('62')) set.add('0' + n.slice(2)).add(n.slice(2));
  else if (n.startsWith('0')) set.add('62' + n.slice(1)).add(n.slice(1));
  else if (n.startsWith('8')) set.add('62' + n).add('0' + n);
  return [...set];
}

function nomorSama(a, b) {
  const va = varianWa(a); const vb = varianWa(b);
  if (!va.length || !vb.length) return false;
  return va.some((x) => vb.includes(x));
}

function slug(teks) {
  return String(teks || '').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function barisCsv(kolom, pemisah = ',') {
  return kolom.map((v) => {
    const s = v === null || v === undefined ? '' : String(v);
    if (s.includes(pemisah) || s.includes('"') || s.includes('\n') || /^\s|\s$/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }).join(pemisah);
}

function pemisahDari(nilai) {
  if (nilai === 'tab' || nilai === '\\t') return '\t';
  if (nilai === ';') return ';';
  return ',';
}

function tulisCsv(daftar, kolom, pemisah = ',') {
  const baris = [barisCsv(kolom.map((k) => k.label ?? k), pemisah)];
  for (const d of daftar) {
    baris.push(barisCsv(kolom.map((k) => (typeof k === 'string' ? d[k] : d[k.kunci])), pemisah));
  }
  return baris.join('\r\n');
}

/**
 * Membaca CSV menjadi { kepala, baris }.
 * `baris` = array OBJEK yang dikunci judul kolom (inilah yang dipakai rute import:
 * `h.pilih(baris, 'nama')`). GOTCHA yang pernah kena: dulu `baris` berisi ARRAY per baris,
 * sehingga seluruh import pelanggan diam-diam menganggap nama selalu kosong dan menolak
 * semua baris ("Nama kosong — baris dilewati"). Jangan kembalikan array lagi.
 * `barisArray` tetap disediakan bila ada pemanggil yang butuh urutan kolom asli.
 */
function bacaCsv(teks) {
  const t = String(teks || '').replace(/^\uFEFF/, '');
  const pemisah = tebakPemisah(t);
  const baris = [];
  let sel = []; let nilai = ''; let kutip = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (kutip) {
      if (c === '"' && t[i + 1] === '"') { nilai += '"'; i++; }
      else if (c === '"') kutip = false;
      else nilai += c;
    } else if (c === '"') kutip = true;
    else if (c === pemisah) { sel.push(nilai); nilai = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      sel.push(nilai); nilai = '';
      if (sel.some((x) => String(x).trim() !== '')) baris.push(sel);
      sel = [];
    } else nilai += c;
  }
  sel.push(nilai);
  if (sel.some((x) => String(x).trim() !== '')) baris.push(sel);
  if (!baris.length) return { kepala: [], baris: [], barisArray: [] };
  const kepala = baris.shift().map((k) => String(k).trim().toLowerCase().replace(/\s+/g, '_'));
  const barisArray = baris;
  const objek = baris.map((sel) => {
    const o = {};
    kepala.forEach((k, i) => {
      if (!k) return;
      // Kolom kembar: nilai pertama yang tidak kosong yang dipakai.
      const nilai = sel[i] === undefined ? '' : sel[i];
      if (o[k] === undefined || (o[k] === '' && nilai !== '')) o[k] = nilai;
    });
    return o;
  });
  return { kepala, baris: objek, barisArray };
}

function tebakPemisah(teks) {
  const barisPertama = String(teks).split(/\r?\n/)[0] || '';
  let koma = 0; let titikKoma = 0; let tab = 0; let kutip = false;
  for (const c of barisPertama) {
    if (c === '"') kutip = !kutip;
    else if (!kutip && c === ',') koma++;
    else if (!kutip && c === ';') titikKoma++;
    else if (!kutip && c === '\t') tab++;
  }
  if (tab > koma && tab > titikKoma) return '\t';
  if (titikKoma > koma) return ';';
  return ',';
}

// Masa aktif voucher: "1d" / "7d" / "12 jam" / "30 hari" / "1w" -> jam
function keJamMasaAktif(teks) {
  if (teks === null || teks === undefined) return null;
  const s = String(teks).trim().toLowerCase();
  if (!s) return null;
  const m = s.match(/^([0-9]+(?:[.,][0-9]+)?)\s*(j|jam|h|hari|d|day|w|minggu|week)?$/);
  if (!m) return null;
  let n = Number(m[1].replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return null;
  const satuan = m[2] || 'jam';
  if (['d', 'day', 'hari'].includes(satuan)) n *= 24;
  else if (['w', 'minggu', 'week'].includes(satuan)) n *= 168;
  n = Math.round(n);
  if (n <= 0 || n > 8760) return null;
  return n;
}

// Sama seperti di atas, tetapi "0"/"tanpa batas"/"unlimited" = 0 (tanpa batas)
function keJamMasaAktifAtauBatas(teks) {
  const s = String(teks ?? '').trim().toLowerCase();
  if (['0', 'tanpa batas', 'unlimited', '-', '∞', 'none'].includes(s)) return 0;
  return keJamMasaAktif(teks);
}

function masaAktifLabel(jam) {
  const j = Number(jam) || 0;
  if (j === 0) return 'tanpa batas';
  if (j % 168 === 0) return `${j / 168} minggu`;
  if (j % 24 === 0) return `${j / 24} hari`;
  return `${j} jam`;
}

function tambahBulan(bulan) {
  const [y, m] = String(bulan).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, 1));
  t.setUTCMonth(t.getUTCMonth() + 1);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
}

function bulanIni(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function tanggalHariIni(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function jamSekarang(d = new Date()) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// Ambil id dari body (bisa berulang, dipakai aksi massal)
function idTerpilih(body) {
  if (!body) return [];
  const nilai = body.id;
  if (nilai === undefined || nilai === null) return [];
  const daftar = Array.isArray(nilai) ? nilai : [nilai];
  return daftar.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0);
}

function pilih(obj, ...kunci) {
  for (const k of kunci) {
    const v = obj ? obj[k] : undefined;
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return '';
}

module.exports = {
  BULAN, BULAN_SINGKAT,
  rupiah, angka, keAngka, tanggalLabel, bulanLabel, bulanSingkat, waktuLalu, durasi, ukuran,
  kodeAcak, kodeAngka, tokenAcak, normalWa, varianWa, nomorSama, slug,
  barisCsv, tulisCsv, bacaCsv, tebakPemisah, pemisahDari,
  keJamMasaAktif, keJamMasaAktifAtauBatas, masaAktifLabel,
  tambahBulan, bulanIni, tanggalHariIni, jamSekarang, idTerpilih, pilih,
};
