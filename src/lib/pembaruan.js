'use strict';
/**
 * Pembaruan aplikasi dari repositori Git (mis. GitHub).
 *
 * Pembeli yang memasang aplikasi ini lewat `git clone` cukup menekan tombol "Perbarui" di
 * Pengaturan → Sistem. Perintah yang dijalankan TETAP (tidak ada masukan pengguna yang masuk ke
 * baris perintah):
 *
 *   git -c safe.directory=<folder> fetch / pull --ff-only
 *   npm install --omit=dev      (HANYA bila package.json / package-lock.json ikut berubah)
 *
 * ATURAN KESELAMATAN (jangan dilanggar):
 *  - Hanya berjalan di folder aplikasi sendiri; nama folder TIDAK berasal dari pengguna.
 *  - Folder dengan perubahan lokal DITOLAK — jangan pernah menimpa berkas yang mungkin diubah pembeli.
 *  - `data/` (database + unggahan lokal) diabaikan Git → pembaruan TIDAK menyentuh data pelanggan.
 *  - `pull --ff-only`: kalau riwayat bercabang, berhenti dan laporkan (jangan merge otomatis).
 *  - Setelah kode berubah, aplikasi perlu dijalankan ulang (skema dimigrasi saat boot).
 *  - Keterbatasan jujur: pembeli yang paham teknis tetap bisa mengubah kode di servernya sendiri.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const cfg = require('../config');

const BATAS = { pendek: 15000, git: 60000, tarik: 180000, npm: 420000 };

function jalan(perintah, argumen, folder, timeout) {
  const r = spawnSync(perintah, argumen, {
    cwd: folder,
    timeout,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', LC_ALL: 'C' },
  });
  if (r.error) {
    const pesan = r.error.code === 'ENOENT'
      ? `${perintah} tidak terpasang di server ini`
      : r.error.message;
    return { ok: false, keluaran: '', galat: pesan };
  }
  return {
    ok: r.status === 0,
    kode: r.status,
    keluaran: String(r.stdout || '').trim(),
    galat: String(r.stderr || '').trim(),
  };
}

function git(folder, ...arg) {
  return jalan('git', ['-c', `safe.directory=${folder}`, ...arg], folder, BATAS.git);
}

/** Apakah proses ini dijalankan systemd (Restart=always) sehingga bisa mulai ulang sendiri? */
function bisaMulaiUlang() {
  return Boolean(process.env.INVOCATION_ID) || String(process.env.PEMBARUAN_MULAI_ULANG || '') === '1';
}

/**
 * Keadaan repositori aplikasi (tanpa menghubungi jaringan).
 * @param {string} folder folder aplikasi (bawaan: folder aplikasi ini)
 */
function info(folder = cfg.AKAR) {
  const dir = path.resolve(folder);
  const hasil = {
    folder: dir,
    versi: cfg.VERSI,
    adaGit: false,
    repo: false,
    cabang: '',
    komit: '',
    komitPenuh: '',
    tanggal: '',
    pesanKomit: '',
    remote: '',
    upstream: '',
    kotor: [],
    bisaTarik: false,
    bisaMulaiUlang: bisaMulaiUlang(),
    pesan: '',
  };
  const v = jalan('git', ['--version'], dir, BATAS.pendek);
  if (!v.ok) {
    hasil.pesan = v.galat || 'Git tidak tersedia.';
    return hasil;
  }
  hasil.adaGit = true;
  // Wajib punya `.git` SENDIRI: jangan sampai menarik repositori induk yang bukan aplikasi ini.
  if (!fs.existsSync(path.join(dir, '.git'))) {
    hasil.pesan = 'Folder aplikasi ini bukan hasil git clone, jadi pembaruan otomatis tidak tersedia. '
      + 'Pasang ulang dengan "git clone <alamat repo> <folder>", atau perbarui dengan menyalin berkas baru.';
    return hasil;
  }
  hasil.repo = true;
  hasil.cabang = git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').keluaran || '';
  hasil.komitPenuh = git(dir, 'rev-parse', 'HEAD').keluaran || '';
  hasil.komit = hasil.komitPenuh.slice(0, 7);
  hasil.tanggal = git(dir, 'log', '-1', '--format=%cI').keluaran || '';
  hasil.pesanKomit = git(dir, 'log', '-1', '--format=%s').keluaran || '';
  hasil.remote = git(dir, 'config', '--get', 'remote.origin.url').keluaran || '';
  const u = git(dir, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}');
  hasil.upstream = u.ok && u.keluaran && !u.keluaran.includes('@{u}') ? u.keluaran : '';
  // Komit TERBARU yang sudah diketahui secara lokal (hasil `git fetch` terakhir). Dipakai
  // kartu "Pembaruan Sistem" untuk kolom "Versi Terbaru" tanpa harus menghubungi jaringan.
  const terbaru = git(dir, 'rev-parse', '--short=7', hasil.upstream || `origin/${hasil.cabang || 'HEAD'}`);
  hasil.komitRemote = terbaru.ok ? terbaru.keluaran : '';

  const status = git(dir, 'status', '--porcelain', '--untracked-files=no');
  hasil.kotor = status.ok && status.keluaran
    ? status.keluaran.split('\n').map((b) => b.trim()).filter(Boolean).slice(0, 20)
    : [];
  hasil.bisaTarik = Boolean(hasil.remote) && hasil.kotor.length === 0;
  if (!hasil.remote) {
    hasil.pesan = 'Remote "origin" belum diatur di folder ini, jadi pembaruan otomatis tidak bisa dijalankan.';
  } else if (hasil.kotor.length) {
    hasil.pesan = `Ada perubahan lokal pada ${hasil.kotor.length} berkas (${hasil.kotor.join('; ')}). `
      + 'Pembaruan otomatis ditolak supaya perubahan Anda tidak tertimpa — simpan dulu (mis. "git stash") '
      + 'atau kembalikan dengan "git checkout -- .".';
  }
  return hasil;
}

/** Cek pembaruan yang tersedia (menghubungi remote — butuh jaringan). */
function cek(folder = cfg.AKAR) {
  const i = info(folder);
  if (!i.repo) return { ok: false, pesan: i.pesan || 'Folder ini bukan repositori Git.' };
  if (!i.remote) return { ok: false, pesan: i.pesan };
  const f = git(i.folder, 'fetch', '--quiet', 'origin');
  if (!f.ok) {
    return {
      ok: false,
      pesan: `Tidak bisa menghubungi repositori (${i.remote}): ${f.galat || f.keluaran || 'gagal'}. `
        + 'Periksa koneksi internet server ini.',
    };
  }
  const rujukan = i.upstream || (i.cabang ? `origin/${i.cabang}` : 'origin/HEAD');
  const hitung = git(i.folder, 'rev-list', '--count', `HEAD..${rujukan}`);
  if (!hitung.ok) {
    return { ok: false, pesan: `Cabang "${rujukan}" tidak ditemukan di remote: ${hitung.galat || ''}`.trim() };
  }
  const ketinggalan = Number(hitung.keluaran) || 0;
  const komitTerbaru = git(i.folder, 'rev-parse', '--short=7', rujukan);
  return {
    ok: true,
    ketinggalan,
    rujukan,
    komitTerbaru: komitTerbaru.ok ? komitTerbaru.keluaran : '',
    pesan: ketinggalan === 0
      ? 'Aplikasi sudah versi terbaru.'
      : `Ada ${ketinggalan} pembaruan di ${rujukan} yang belum terpasang.`,
  };
}

/**
 * Tarik pembaruan: `git pull --ff-only` + `npm install` bila manifest dependensi berubah.
 * @returns {{ok:boolean, pesan:string, sebelum?:string, sesudah?:string, berubah?:string[],
 *            npm?:object, perluMulaiUlang?:boolean, keluaran?:string}}
 */
function tarik(folder = cfg.AKAR) {
  const i = info(folder);
  if (!i.repo) return { ok: false, pesan: i.pesan || 'Folder ini bukan repositori Git.' };
  if (!i.remote) return { ok: false, pesan: i.pesan };
  if (i.kotor.length) {
    return { ok: false, pesan: i.pesan || 'Ada perubahan lokal; pembaruan dibatalkan.' };
  }
  const sebelum = i.komitPenuh;
  let tarik = git(i.folder, 'pull', '--ff-only', '--no-rebase');
  if (!tarik.ok && i.cabang) {
    // Cadangan bila cabang belum punya upstream.
    tarik = git(i.folder, 'pull', '--ff-only', '--no-rebase', 'origin', i.cabang);
  }
  if (!tarik.ok) {
    return {
      ok: false,
      pesan: `Pembaruan gagal: ${tarik.galat || tarik.keluaran || 'tidak diketahui'}. `
        + 'Bila riwayat bercabang, selesaikan manual di server (git pull) — data tidak terpengaruh.',
      keluaran: tarik.keluaran,
    };
  }
  const sesudah = git(i.folder, 'rev-parse', 'HEAD').keluaran || '';
  if (sesudah === sebelum) {
    return { ok: true, sebelum, sesudah, berubah: [], pesan: 'Aplikasi sudah versi terbaru — tidak ada yang berubah.' };
  }
  const diff = git(i.folder, 'diff', '--name-only', sebelum, sesudah);
  const berubah = diff.ok && diff.keluaran ? diff.keluaran.split('\n').map((b) => b.trim()).filter(Boolean) : [];

  // Dependensi ikut berubah? Perbarui paket (tanpa paket pengembang).
  let npm = { dijalankan: false };
  const perluNpm = berubah.some((b) => b === 'package.json' || b === 'package-lock.json');
  if (perluNpm && fs.existsSync(path.join(i.folder, 'package.json'))) {
    const n = jalan('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], i.folder, BATAS.npm);
    npm = { dijalankan: true, ok: n.ok, pesan: n.ok ? 'Dependensi diperbarui.' : `npm install gagal: ${n.galat}` };
  }
  const jumlah = berubah.length;
  return {
    ok: true,
    sebelum,
    sesudah,
    berubah,
    npm,
    perluMulaiUlang: true,
    pesan: `Pembaruan terpasang (${jumlah} berkas berubah, ${sesudah.slice(0, 7)}).`
      + (npm.dijalankan && !npm.ok ? ' PERHATIAN: ' + npm.pesan : '')
      // Aplikasi yang dijalankan systemd memulai ulang dirinya sendiri (lihat rute
      // /pengaturan/pembaruan/tarik); tanpa systemd admin harus menjalankannya ulang manual.
      + ' Kode baru dipakai setelah aplikasi dijalankan ulang.',
  };
}

module.exports = { info, cek, tarik, bisaMulaiUlang, BATAS };
