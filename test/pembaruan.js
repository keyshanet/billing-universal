'use strict';
/**
 * Uji PEMBARUAN dari Git (tombol "Perbarui" di Pengaturan → Sistem).
 *
 * Memakai repositori Git SUNGGUHAN di folder sementara:
 *   remote bare  ←  kerja (membuat versi baru)  →  app (meniru instalasi pembeli hasil clone)
 *
 * Yang diuji: deteksi bukan-repo, cek pembaruan, tarik pembaruan (berkas berubah),
 * penolakan bila ada perubahan lokal, dan `pull --ff-only` (tanpa merge otomatis).
 * Tidak menyentuh folder aplikasi asli maupun database produksi.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Pembaruan = require('../src/lib/pembaruan');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bu-pembaruan-'));
const REMOTE = path.join(DIR, 'remote.git');
const KERJA = path.join(DIR, 'kerja');
const APP = path.join(DIR, 'app');
const PLAIN = path.join(DIR, 'bukan-repo');

let lulus = 0; let gagal = 0;
function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

function git(cwd, ...arg) {
  const r = spawnSync('git', ['-c', 'user.name=Uji', '-c', 'user.email=uji@contoh.test', ...arg], {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (r.status !== 0) throw new Error(`git ${arg.join(' ')} gagal: ${r.stderr || r.error}`);
  return String(r.stdout || '').trim();
}

function tulis(folder, nama, isi) {
  fs.writeFileSync(path.join(folder, nama), isi);
}

function baca(folder, nama) {
  return fs.readFileSync(path.join(folder, nama), 'utf8');
}

try {
  console.log('1. Menyiapkan repositori sungguhan (remote + kerja + clone pembeli)');
  fs.mkdirSync(PLAIN, { recursive: true });
  tulis(PLAIN, 'catatan.txt', 'folder biasa, bukan hasil git clone');
  git(DIR, 'init', '--bare', REMOTE);
  git(DIR, 'clone', REMOTE, KERJA);
  git(KERJA, 'checkout', '-b', 'main');
  tulis(KERJA, 'versi.txt', 'v1');
  tulis(KERJA, 'package.json', JSON.stringify({ name: 'uji-pembaruan', version: '1.0.0', private: true }, null, 2));
  git(KERJA, 'add', '-A');
  git(KERJA, 'commit', '-m', 'versi 1');
  git(KERJA, 'push', '-u', 'origin', 'main');
  git(REMOTE, 'symbolic-ref', 'HEAD', 'refs/heads/main');   // clone berikutnya memakai cabang main
  git(DIR, 'clone', REMOTE, APP);
  cek('remote, kerja, dan clone pembeli siap', fs.existsSync(path.join(APP, 'versi.txt')));

  console.log('\n2. Folder BUKAN hasil clone → tidak boleh diklaim repo');
  let info = Pembaruan.info(PLAIN);
  cek('git terdeteksi ada', info.adaGit === true, JSON.stringify(info));
  cek('bukan repo', info.repo === false);
  cek('pesan menjelaskan cara pasang dari GitHub', /git clone/.test(info.pesan), info.pesan);
  let hasil = Pembaruan.tarik(PLAIN);
  cek('tarik di folder bukan repo ditolak', hasil.ok === false, JSON.stringify(hasil));

  console.log('\n3. Info repositori hasil clone');
  info = Pembaruan.info(APP);
  cek('terdeteksi sebagai repo', info.repo === true, JSON.stringify(info));
  cek('remote origin terbaca', /remote\.git$/.test(info.remote), info.remote);
  cek('cabang terbaca', info.cabang === 'main', info.cabang);
  cek('komit pendek 7 karakter', /^[0-9a-f]{7}$/.test(info.komit), info.komit);
  cek('folder bersih & bisa ditarik', info.kotor.length === 0 && info.bisaTarik === true, JSON.stringify(info.kotor));

  console.log('\n4. Cek pembaruan (menghubungi remote)');
  hasil = Pembaruan.cek(APP);
  cek('cek berhasil', hasil.ok === true && hasil.ketinggalan === 0, JSON.stringify(hasil));
  cek('pesan "sudah versi terbaru"', /terbaru/.test(hasil.pesan), hasil.pesan);

  // Versi baru dibuat di repo kerja lalu di-push.
  tulis(KERJA, 'versi.txt', 'v2 — perbaikan');
  tulis(KERJA, 'fitur-baru.txt', 'berkas baru dari pembaruan');
  git(KERJA, 'add', '-A');
  git(KERJA, 'commit', '-m', 'versi 2');
  git(KERJA, 'push', 'origin', 'main');

  hasil = Pembaruan.cek(APP);
  cek('pembaruan terdeteksi (1 komit)', hasil.ok === true && hasil.ketinggalan === 1, JSON.stringify(hasil));

  console.log('\n5. Tarik pembaruan');
  hasil = Pembaruan.tarik(APP);
  cek('tarik berhasil', hasil.ok === true, JSON.stringify(hasil));
  cek('berkas ikut diperbarui', baca(APP, 'versi.txt') === 'v2 — perbaikan', baca(APP, 'versi.txt'));
  cek('berkas baru masuk', fs.existsSync(path.join(APP, 'fitur-baru.txt')));
  cek('daftar berkas berubah dilaporkan', (hasil.berubah || []).includes('versi.txt'), JSON.stringify(hasil.berubah));
  cek('package.json tidak berubah → npm TIDAK dijalankan', hasil.npm && hasil.npm.dijalankan === false, JSON.stringify(hasil.npm));
  cek('menandai perlu mulai ulang', hasil.perluMulaiUlang === true);

  hasil = Pembaruan.tarik(APP);
  cek('tarik kedua: sudah terbaru', hasil.ok === true && /terbaru/.test(hasil.pesan), hasil.pesan);

  console.log('\n5b. Manifest dependensi berubah → npm install ikut dijalankan');
  tulis(KERJA, 'package.json', JSON.stringify({ name: 'uji-pembaruan', version: '1.0.1', private: true }, null, 2));
  git(KERJA, 'add', '-A');
  git(KERJA, 'commit', '-m', 'naikkan versi paket');
  git(KERJA, 'push', 'origin', 'main');
  hasil = Pembaruan.tarik(APP);
  cek('pembaruan dengan package.json berhasil', hasil.ok === true, JSON.stringify(hasil).slice(0, 300));
  cek('npm install dijalankan', hasil.npm && hasil.npm.dijalankan === true, JSON.stringify(hasil.npm));
  cek('npm install berhasil', hasil.npm && hasil.npm.ok === true, JSON.stringify(hasil.npm));

  console.log('\n6. Perubahan lokal menolak pembaruan (jangan menimpa berkas pembeli)');
  tulis(KERJA, 'versi.txt', 'v3');
  git(KERJA, 'add', '-A');
  git(KERJA, 'commit', '-m', 'versi 3');
  git(KERJA, 'push', 'origin', 'main');
  tulis(APP, 'versi.txt', 'diubah pemilik server');
  info = Pembaruan.info(APP);
  cek('perubahan lokal terdeteksi', info.kotor.some((b) => b.includes('versi.txt')), JSON.stringify(info.kotor));
  cek('bisaTarik false saat kotor', info.bisaTarik === false);
  hasil = Pembaruan.tarik(APP);
  cek('tarik ditolak', hasil.ok === false && /perubahan lokal/i.test(hasil.pesan), hasil.pesan);
  cek('berkas lokal TIDAK tertimpa', baca(APP, 'versi.txt') === 'diubah pemilik server', baca(APP, 'versi.txt'));

  console.log('\n7. Setelah dikembalikan, pembaruan jalan lagi');
  git(APP, 'checkout', '--', 'versi.txt');
  hasil = Pembaruan.tarik(APP);
  cek('pembaruan terpasang', hasil.ok === true, JSON.stringify(hasil));
  cek('isi v3 terpasang', baca(APP, 'versi.txt') === 'v3', baca(APP, 'versi.txt'));
  cek('commit berubah', hasil.sebelum !== hasil.sesudah);

  console.log('\n8. Tombol mulai ulang hanya aktif di systemd');
  delete process.env.INVOCATION_ID;
  delete process.env.PEMBARUAN_MULAI_ULANG;
  cek('tanpa systemd → tidak bisa mulai ulang', Pembaruan.bisaMulaiUlang() === false);
  process.env.INVOCATION_ID = 'uji-systemd';
  cek('systemd terdeteksi → boleh mulai ulang', Pembaruan.bisaMulaiUlang() === true);
  delete process.env.INVOCATION_ID;

  console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
} catch (e) {
  console.error('UJI GAGAL:', e && e.stack ? e.stack : e);
  process.exit(1);
} finally {
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* diabaikan */ }
}
