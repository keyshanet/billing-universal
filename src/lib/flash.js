'use strict';
// Pesan sekali-tampil (flash) disimpan di memori, dikunci oleh token cookie sesi.
const simpanan = new Map();

function taruh(token, jenis, pesan) {
  if (!token) return;
  const isi = simpanan.get(token) || [];
  isi.push({ jenis, pesan });
  simpanan.set(token, isi.slice(-5));
}

function ambil(token) {
  if (!token) return [];
  const isi = simpanan.get(token) || [];
  simpanan.delete(token);
  return isi;
}

function bersihkan(token) {
  simpanan.delete(token);
}

module.exports = { taruh, ambil, bersihkan };
