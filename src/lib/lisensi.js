'use strict';
/**
 * Lisensi aplikasi (jual tahunan per pembeli).
 *
 * Dua sisi yang dipakai satu modul ini:
 *  1. SISI PEMILIK (mode `pemilik`) — aplikasi pemilik menjadi SERVER LISENSI.
 *     Menyimpan daftar lisensi tiap pembeli (`lisensi_terbit`), melayani aktivasi (`daftar`)
 *     dan pemeriksaan berkala (`cek`), serta memperpanjang masa berlaku setelah pembayaran.
 *  2. SISI PEMBELI (mode `pembeli`) — instalasi milik pembeli. Menyimpan kode aktivasi +
 *     masa berlaku hasil pemeriksaan terakhir, dan mengecek ulang berkala ke server lisensi
 *     (`lisensi_url`). Bila masa berlaku habis, aplikasi terkunci (lihat `src/middleware/lisensi.js`).
 *  3. MODE `uji` (BAWAAN instalasi baru) — instalasi hasil `git clone`/pasang sendiri langsung
 *     berjalan dalam masa uji coba (`lisensi_uji_hari`, bawaan 14 hari) dan WAJIB memasukkan kode
 *     lisensi dari penjual. Setelah masa uji habis, aplikasi terkunci sendiri (sama seperti masa
 *     berlaku habis). Aktivasi yang BERHASIL mengubah mode menjadi `pembeli`.
 *
 * ATURAN:
 *  - Saat masa berlaku habis: LOGIN DIBLOKIR, hanya halaman "akun berakhir" yang tampil.
 *    Data TIDAK pernah dihapus/diubah oleh modul ini.
 *  - Bila server lisensi tidak terjangkau, aplikasi masih boleh dipakai sampai masa tenggang
 *    (`lisensi_tenggang_hari`, bawaan 7 hari) — internet mati tidak boleh langsung mengunci
 *    pembayaran pelanggan di lapangan.
 *  - Keterbatasan yang jujur: lisensi ini dipasang di server pembeli, jadi pembeli yang
 *    berpengetahuan teknis tetap BISA mengakalinya (mengubah database/berkas kode). Ini
 *    pemeriksaan keadilan pemakaian, bukan pelindung anti-bajak yang mutlak. Jangan menjanjikan
 *    lebih dari ini ke pembeli.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const db = require('../db');
const set = require('./settings');
const h = require('./helpers');
const audit = require('./audit');
const cfg = require('../config');

const MODE = ['uji', 'mati', 'pemilik', 'pembeli'];
const KURUN = 'LIS';                  // awalan kode lisensi
const HARI = 86400000;

/* ------------------------------------------------------------- waktu */

function tanggalHariIni(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function tambahHari(tanggal, hari) {
  const d = new Date(`${tanggal}T00:00:00`);
  d.setDate(d.getDate() + hari);
  return tanggalHariIni(d);
}

/** Selisih hari (bisa negatif bila sudah lewat). */
function selisihHari(tanggal, dari = new Date()) {
  if (!tanggal) return null;
  const a = new Date(`${String(tanggal).slice(0, 10)}T00:00:00`);
  const b = new Date(`${tanggalHariIni(dari)}T00:00:00`);
  if (Number.isNaN(a.getTime())) return null;
  return Math.round((a.getTime() - b.getTime()) / HARI);
}

/* ---------------------------------------------------- identitas instalasi */

/** Sidik instalasi: mengunci satu kode lisensi ke satu instalasi (host + folder database). */
function sidikApp() {
  let dasar = String(set.ambil('sidik_instalasi', '') || '').trim();
  if (!dasar) {
    dasar = crypto.randomBytes(16).toString('hex');
    set.simpan({ sidik_instalasi: dasar });
  }
  return crypto.createHash('sha256')
    .update(`${os.hostname()}|${path.resolve(cfg.DB_PATH)}|${dasar}`)
    .digest('hex').slice(0, 20);
}

/** Kunci rahasia untuk menandatangani balasan/nota (dibuat otomatis sekali). */
function kunciLisensi() {
  let kunci = String(set.ambil('lisensi_secret', '') || '').trim();
  if (!kunci) {
    kunci = crypto.randomBytes(32).toString('hex');
    set.simpan({ lisensi_secret: kunci });
  }
  return kunci;
}

/** Tanda tangan status lisensi (dipakai sebagai nota yang bisa diverifikasi pemilik). */
function tanda(kode, sampai, sidik) {
  return crypto.createHmac('sha256', kunciLisensi())
    .update(`${String(kode || '').toUpperCase()}|${String(sampai || '')}|${String(sidik || '')}`)
    .digest('hex').slice(0, 32);
}

function kodeLisensi() {
  for (let i = 0; i < 40; i++) {
    const kode = `${KURUN}-${h.kodeAcak(4)}-${h.kodeAcak(4)}-${h.kodeAcak(4)}`;
    if (!db.prepare('SELECT 1 FROM lisensi_terbit WHERE upper(kode) = upper(?)').get(kode)) return kode;
  }
  throw new Error('Gagal membuat kode lisensi unik');
}

/* ============================================================ SISI PEMILIK */

function mode() {
  const m = String(set.ambil('lisensi_mode', 'mati')).trim().toLowerCase();
  return MODE.includes(m) ? m : 'mati';
}

/* ------------------------------------------------- instalasi milik sendiri */

/**
 * Apakah instalasi ini MILIK PENJUAL SENDIRI (server kantornya sendiri), bukan instalasi
 * pembeli hasil `git clone`?
 *
 * Kenapa perlu: bawaan instalasi baru = mode `uji` (supaya clone baru tidak bebas tanpa
 * lisensi). Akibatnya server penjual sendiri ikut menampilkan "masa uji coba" dan pada
 * akhirnya terkunci — itu yang dikeluhkan pemilik aplikasi ("pemilik masih ada tampilan
 * uji coba?"). Instalasi milik sendiri sekarang dianggap BERLISENSI: bilah uji coba tidak
 * tampil dan aplikasi tidak pernah terkunci.
 *
 * Tanda yang dipakai (otomatis, tanpa perlu diisi):
 *  - pengaturan `lisensi_milik_sendiri` = '1' (sakelar satu klik di halaman Lisensi), ATAU
 *  - ada akun ber-peran `pemilik` (peran ini hanya ada di server penjual), ATAU
 *  - sudah ada lisensi yang DITERBITKAN (`lisensi_terbit`) — tanda jelas server penjual.
 *
 * PENTING: jangan memakai tabel `pembeli` sebagai tanda. Uji `test/uji-coba.js` memastikan
 * instalasi yang punya pembeli terpusat TETAP terkunci bila masa uji habis, dan pembeli yang
 * memakai fitur multi-pembeli tidak boleh otomatis bebas dari lisensi.
 * @returns {boolean}
 */
function milikSendiri() {
  if (String(set.ambil('lisensi_milik_sendiri', '0')) === '1') return true;
  try {
    if (db.prepare("SELECT 1 FROM users WHERE role = 'pemilik' LIMIT 1").get()) return true;
    if (db.prepare('SELECT 1 FROM lisensi_terbit LIMIT 1').get()) return true;
  } catch (e) { /* tabel belum siap pada instalasi sangat lama — abaikan */ }
  return false;
}

/* ---------------------------------------------------------------- uji coba */

/**
 * Info masa uji coba (dipakai mode `uji`).
 * Tanggal mulai dicatat OTOMATIS pada boot pertama (`pastikanUjiCoba`), supaya masa uji tidak
 * bisa diulang hanya dengan mengosongkan nilai pengaturan.
 * @returns {{mulai:string, hari:number, akhir:string, sisaHari:number, berjalan:boolean, belumMulai:boolean}}
 */
function ujiCoba() {
  const hari = Math.max(1, Number(set.ambil('lisensi_uji_hari', 14)) || 14);
  const mulai = String(set.ambil('lisensi_uji_mulai', '') || '').trim().slice(0, 10);
  if (!mulai) {
    return { mulai: '', hari, akhir: '', sisaHari: hari, berjalan: true, belumMulai: true };
  }
  const akhir = tambahHari(mulai, hari);
  const sisaHari = selisihHari(akhir);
  return { mulai, hari, akhir, sisaHari, berjalan: (sisaHari ?? -1) >= 0, belumMulai: false };
}

/** Catat mulai uji coba bila mode `uji` dan tanggalnya belum ada. Aman dipanggil berulang. */
function pastikanUjiCoba() {
  if (mode() !== 'uji') return ujiCoba();
  if (!String(set.ambil('lisensi_uji_mulai', '') || '').trim()) {
    set.simpan({ lisensi_uji_mulai: tanggalHariIni() });
    try {
      audit.sistem('LISENSI_UJI_MULAI', `Masa uji coba ${set.ambil('lisensi_uji_hari', 14)} hari dimulai.`);
    } catch (e) { /* log tidak boleh menggagalkan aplikasi */ }
  }
  return ujiCoba();
}

/** Daftar lisensi terbit + hitungan hari tersisa. */
function daftarTerbit(opsi = {}) {
  const where = ['1=1']; const param = [];
  if (opsi.q) {
    where.push('(l.pemilik LIKE ? OR l.kode LIKE ? OR l.kontak LIKE ? OR l.email LIKE ?)');
    const l = `%${opsi.q}%`; param.push(l, l, l, l);
  }
  if (opsi.status === 'aktif' || opsi.status === 'nonaktif') { where.push('l.status = ?'); param.push(opsi.status); }
  const baris = db.prepare(`SELECT l.*, (SELECT COUNT(*) FROM lisensi_bayar b WHERE b.lisensi_id = l.id) AS jumlah_bayar,
      (SELECT COALESCE(SUM(nominal),0) FROM lisensi_bayar b WHERE b.lisensi_id = l.id AND b.status = 'berhasil') AS total_dibayar
    FROM lisensi_terbit l WHERE ${where.join(' AND ')} ORDER BY l.id DESC`).all(...param);
  return baris.map((l) => ({ ...l, sisa_hari: selisihHari(l.sampai), terpasang: Boolean(l.sidik) }));
}

function ambilTerbit(id) {
  return db.prepare('SELECT * FROM lisensi_terbit WHERE id = ?').get(Number(id)) || null;
}

function ambilKode(kode) {
  return db.prepare('SELECT * FROM lisensi_terbit WHERE upper(kode) = upper(?)').get(String(kode || '').trim()) || null;
}

/** Terbitkan lisensi baru untuk seorang pembeli. Langsung aktif. */
function terbitkan(data) {
  const pemilik = String(data.pemilik || '').trim();
  if (!pemilik) throw new Error('Nama pembeli wajib diisi');
  const masaBulan = Math.max(1, Number(data.masa_bulan) || Number(set.ambil('lisensi_masa_bulan', 12)) || 12);
  const mulai = String(data.mulai || tanggalHariIni()).slice(0, 10);
  const sampai = String(data.sampai || '').slice(0, 10) || tambahHari(mulai, masaBulan * 30);
  const kode = String(data.kode || '').trim().toUpperCase() || kodeLisensi();
  if (ambilKode(kode)) throw new Error(`Kode ${kode} sudah dipakai`);
  const info = db.prepare(`INSERT INTO lisensi_terbit
      (kode, pemilik, kontak, email, paket, harga, masa_bulan, mulai, sampai, status, catatan)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'aktif', ?)`)
    .run(kode, pemilik, String(data.kontak || '').trim() || null, String(data.email || '').trim() || null,
      String(data.paket || 'Standar').trim(), h.angka(data.harga ?? set.ambil('lisensi_harga', 200000)),
      masaBulan, mulai, sampai, String(data.catatan || '').trim() || null);
  audit.sistem('LISENSI_TERBIT', `${kode} untuk ${pemilik} s/d ${sampai}`);
  return ambilTerbit(info.lastInsertRowid);
}

/**
 * Perpanjang masa berlaku `bulan` bulan. Dihitung dari tanggal yang LEBIH AKHIR antara
 * "hari ini" dan "masa berlaku sekarang" supaya perpanjangan lebih awal tidak memotong sisa masa.
 */
function perpanjang(id, bulan = null, { keterangan = '', user = null } = {}) {
  const l = ambilTerbit(id);
  if (!l) throw new Error('Lisensi tidak ditemukan');
  const n = Math.max(1, Number(bulan) || Number(l.masa_bulan) || 12);
  const dasar = (selisihHari(l.sampai) ?? 0) > 0 ? l.sampai : tanggalHariIni();
  const sampai = tambahHari(dasar, n * 30);
  db.prepare('UPDATE lisensi_terbit SET sampai = ?, status = ?, masa_bulan = ? WHERE id = ?')
    .run(sampai, 'aktif', n, l.id);
  const pesan = `Lisensi ${l.kode} (${l.pemilik}) diperpanjang ${n} bulan s/d ${sampai}. ${keterangan}`.trim();
  audit.sistem('LISENSI_PERPANJANG', pesan);
  if (user) audit.catat({ user }, 'LISENSI_PERPANJANG', pesan);
  return ambilTerbit(l.id);
}

function setStatus(id, status) {
  const l = ambilTerbit(id);
  if (!l) throw new Error('Lisensi tidak ditemukan');
  const baru = status === 'nonaktif' ? 'nonaktif' : 'aktif';
  db.prepare('UPDATE lisensi_terbit SET status = ? WHERE id = ?').run(baru, l.id);
  audit.sistem('LISENSI_STATUS', `${l.kode} → ${baru}`);
  return ambilTerbit(l.id);
}

/** Lepas pengikatan instalasi (dipakai bila pembeli pindah server). */
function lepasSidik(id, { user = null } = {}) {
  const l = ambilTerbit(id);
  if (!l) throw new Error('Lisensi tidak ditemukan');
  db.prepare('UPDATE lisensi_terbit SET sidik = NULL WHERE id = ?').run(l.id);
  audit.sistem('LISENSI_SIDIK_LEPAS', `${l.kode} dilepas dari instalasi ${l.sidik || '-'}`);
  if (user) audit.catat({ user }, 'LISENSI_SIDIK_LEPAS', l.kode);
  return ambilTerbit(l.id);
}

/** Ringkasan untuk panel pemilik. */
function ringkasPemilik() {
  const semua = daftarTerbit();
  const aktif = semua.filter((l) => l.status === 'aktif' && (l.sisa_hari ?? -1) >= 0);
  return {
    total: semua.length,
    aktif: aktif.length,
    terpasang: semua.filter((l) => l.terpasang).length,
    hampirHabis: semua.filter((l) => l.status === 'aktif' && l.sisa_hari !== null && l.sisa_hari >= 0 && l.sisa_hari <= 30).length,
    habis: semua.filter((l) => (l.sisa_hari ?? 1) < 0).length,
    pendapatan: Number(db.prepare("SELECT COALESCE(SUM(nominal),0) AS s FROM lisensi_bayar WHERE status = 'berhasil'").get().s || 0),
    menunggu: Number(db.prepare("SELECT COUNT(*) AS n FROM lisensi_bayar WHERE status = 'menunggu'").get().n || 0),
  };
}

/* ============================================ AKTIVASI / PEMERIKSAAN KODE */

/**
 * Aktivasi/pemeriksaan dari sisi server lisensi (dipakai endpoint API).
 * Hanya menyentuh `sidik` & `terakhir_cek` — TIDAK mengubah masa berlaku.
 * @returns {{ok:boolean, pesan?:string, lisensi?:object}}
 */
function periksaUntukAktivasi(kode, sidik, versi = '') {
  const l = ambilKode(kode);
  if (!l) return { ok: false, pesan: 'Kode lisensi tidak dikenali.' };
  if (l.status !== 'aktif') return { ok: false, pesan: 'Lisensi ini sedang dinonaktifkan. Hubungi penjual.' };
  const s = String(sidik || '').trim();
  if (!s) return { ok: false, pesan: 'Sidik instalasi tidak dikirim.' };
  if (l.sidik && l.sidik !== s) {
    return { ok: false, pesan: 'Kode ini sudah dipakai di instalasi lain. Minta penjual melepas pengikatannya bila Anda pindah server.' };
  }
  db.prepare(`UPDATE lisensi_terbit SET sidik = ?, terakhir_cek = datetime('now','localtime'), versi_terpasang = ?
      WHERE id = ?`).run(s, String(versi || '').slice(0, 20) || null, l.id);
  const baru = ambilTerbit(l.id);
  const sisa = selisihHari(baru.sampai);
  return {
    ok: true,
    lisensi: baru,
    aktif: (sisa ?? -1) >= 0 && baru.status === 'aktif',
    sisa_hari: sisa,
    pesan: sisa === null ? 'Masa berlaku tidak diisi.'
      : (sisa < 0 ? 'Masa berlaku sudah berakhir — silakan perpanjang.' : `Aktif, sisa ${sisa} hari.`),
  };
}

function balasanApi(hasil) {
  if (!hasil.ok) return { ok: false, pesan: hasil.pesan };
  return {
    ok: true,
    kode: hasil.lisensi.kode,
    pemilik: hasil.lisensi.pemilik,
    paket: hasil.lisensi.paket,
    aktif: hasil.aktif,
    sampai: hasil.lisensi.sampai,
    sisa_hari: hasil.sisa_hari,
    pesan: hasil.pesan,
    tanda: tanda(hasil.lisensi.kode, hasil.lisensi.sampai, hasil.lisensi.sidik),
  };
}

/* ============================================================ SISI PEMBELI */

/**
 * Status lisensi INSTALASI INI (dipakai penjaga login).
 * @returns {{mode:string, perluKunci:boolean, keadaan:string, sisaHari:number|null, pesan:string}}
 */
function status() {
  const m = mode();
  const dasar = {
    mode: m, perluKunci: false, keadaan: 'mati', sisaHari: null, pesan: '', kode: '', sampai: '', uji: null,
  };
  // Database PEMBELI terpusat (/t/<kode>): masa berlakunya dijaga `tenant.penjaga`, bukan lisensi
  // instalasi. Jangan pernah menampilkan/mengunci berdasarkan lisensi instalasi penyedia.
  if (typeof db.kodeAktif === 'function' && db.kodeAktif() !== 'utama') {
    return { ...dasar, mode: 'mati', keadaan: 'terpusat', uji: null };
  }
  if (m === 'mati' || m === 'pemilik') return dasar;

  // Instalasi MILIK PENJUAL SENDIRI dianggap berlisensi: tanpa bilah uji coba, tanpa kunci.
  if (milikSendiri()) {
    return {
      ...dasar, mode: 'pemilik', keadaan: 'mati',
      pesan: 'Instalasi milik sendiri — uji coba & kunci lisensi tidak berlaku.',
    };
  }

  const kode = String(set.ambil('lisensi_kode', '') || '').trim();
  const sampai = String(set.ambil('lisensi_berlaku_sampai', '') || '').trim().slice(0, 10);

  // Mode uji coba: belum ada kode lisensi → hitung sisa masa uji, lalu kunci sendiri.
  if (m === 'uji' && (!kode || !sampai)) {
    const u = pastikanUjiCoba();
    if (!u.berjalan) {
      return {
        ...dasar, perluKunci: true, keadaan: 'uji_berakhir', sisaHari: u.sisaHari, uji: u,
        pesan: `Masa uji coba berakhir pada ${u.akhir}. Masukkan kode lisensi untuk memakai aplikasi kembali.`,
      };
    }
    return {
      ...dasar, keadaan: 'uji_coba', sisaHari: u.sisaHari, uji: u,
      pesan: `Masa uji coba: sisa ${u.sisaHari} hari (berakhir ${u.akhir}). Masukkan kode lisensi untuk mengaktifkan.`,
    };
  }

  if (!kode || !sampai) {
    return {
      ...dasar, perluKunci: true, keadaan: 'belum_aktif', kode, sampai,
      pesan: 'Instalasi ini belum diaktifkan. Masukkan kode lisensi yang Anda terima, lalu coba lagi.',
    };
  }
  const sisa = selisihHari(sampai);
  if (sisa !== null && sisa >= 0) {
    return {
      ...dasar, keadaan: sisa <= 30 ? 'segera_berakhir' : 'aktif', sisaHari: sisa, kode, sampai,
      pesan: sisa <= 30 ? `Masa berlaku tinggal ${sisa} hari — sebaiknya perpanjang sekarang.` : `Aktif sampai ${sampai}.`,
    };
  }
  // Sudah lewat masa berlaku.
  // PENTING (pernah salah): masa tenggang HANYA berlaku bila kita BELUM berhasil menghubungi
  // server lisensi hari ini. Kalau server lisensi baru saja menjawab "habis", aplikasi harus
  // langsung terkunci — kalau tidak, lisensi yang sudah kedaluwarsa tetap bisa dipakai.
  // Tenggang ada untuk kasus internet/server lisensi tidak terjangkau, bukan untuk menunda.
  const tenggang = Math.max(0, Number(set.ambil('lisensi_tenggang_hari', 7)) || 0);
  const cekTerakhir = String(set.ambil('lisensi_cek_terakhir', '') || '').trim().slice(0, 10);
  const hariSejakCek = cekTerakhir ? selisihHari(cekTerakhir) : null;
  const baruDiperiksa = hariSejakCek !== null && hariSejakCek >= 0;   // berhasil diperiksa hari ini
  const lewatSejak = Math.abs(sisa ?? 0);                             // berapa hari sejak berakhir
  if (tenggang > 0 && !baruDiperiksa && lewatSejak <= tenggang) {
    return {
      ...dasar, keadaan: 'tenggang', sisaHari: sisa, kode, sampai,
      pesan: `Masa berlaku berakhir ${sampai}. Aplikasi masih dibuka sementara karena server lisensi belum `
        + `bisa dihubungi (tenggang ${tenggang} hari sejak ${cekTerakhir || 'belum pernah diperiksa'}).`,
    };
  }
  return {
    ...dasar, perluKunci: true, keadaan: 'berakhir', sisaHari: sisa, kode, sampai,
    pesan: `Masa berlaku berakhir pada ${sampai}. Silakan perpanjang untuk memakai aplikasi kembali.`,
  };
}

/** Simpan hasil pemeriksaan dari server lisensi ke pengaturan instalasi ini. */
function simpanHasil(data) {
  const isi = {
    lisensi_berlaku_sampai: String(data.sampai || '').slice(0, 10),
    lisensi_cek_terakhir: tanggalHariIni(),
    lisensi_nama_pembeli: String(data.pemilik || '').trim(),
    lisensi_pesan: String(data.pesan || '').trim(),
  };
  if (data.kode) isi.lisensi_kode = String(data.kode).toUpperCase();
  set.simpan(isi);
  return isi;
}

/**
 * Hubungi server lisensi untuk aktivasi/pemeriksaan.
 * @returns {Promise<{ok:boolean, pesan:string, data?:object}>}
 */
async function hubungiServer({ aksi = 'cek' } = {}) {
  const alamat = String(set.ambil('lisensi_url', '') || '').trim().replace(/\/+$/, '');
  const kode = String(set.ambil('lisensi_kode', '') || '').trim();
  if (!alamat) return { ok: false, pesan: 'Alamat server lisensi belum diisi (Pengaturan → Lisensi).' };
  if (!kode) return { ok: false, pesan: 'Kode lisensi belum diisi.' };
  const alamatApi = /\/api\/lisensi\/(cek|daftar)$/.test(alamat)
    ? alamat.replace(/\/(cek|daftar)$/, `/${aksi === 'daftar' ? 'daftar' : 'cek'}`)
    : `${alamat}/api/lisensi/${aksi === 'daftar' ? 'daftar' : 'cek'}`;
  let jawab;
  try {
    const res = await fetch(alamatApi, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kode, sidik: sidikApp(), versi: cfg.VERSI, aksi }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(12000) : undefined,
    });
    jawab = await res.json();
  } catch (e) {
    set.simpan({ lisensi_pesan: `Server lisensi tidak terjangkau: ${e.message}` });
    const ekor = mode() === 'pembeli' ? ' Aplikasi tetap bisa dipakai selama masa tenggang.' : ' Periksa alamat server lisensi, lalu coba lagi.';
    return { ok: false, pesan: `Server lisensi tidak terjangkau (${e.message}).${ekor}` };
  }
  if (!jawab || !jawab.ok) {
    const pesan = (jawab && jawab.pesan) || 'Server lisensi menolak permintaan.';
    set.simpan({ lisensi_pesan: pesan });
    return { ok: false, pesan, data: jawab };
  }
  simpanHasil(jawab);
  audit.sistem('LISENSI_CEK', `${jawab.kode} — ${jawab.pesan}`);
  return { ok: true, pesan: jawab.pesan, data: jawab };
}

/** Simpan kode aktivasi + langsung coba aktivasi ke server lisensi. */
async function aktifkan(kode) {
  const bersih = String(kode || '').trim().toUpperCase();
  if (!bersih) return { ok: false, pesan: 'Kode lisensi tidak boleh kosong.' };
  // PENTING: mode TIDAK diubah sebelum aktivasi berhasil. Kalau diubah lebih dulu, salah ketik
  // kode/alamat server akan langsung mengunci instalasi yang sedang masa uji coba.
  set.simpan({ lisensi_kode: bersih });
  const hasil = await hubungiServer({ aksi: 'daftar' });
  if (!hasil.ok) {
    return { ok: false, pesan: hasil.pesan, data: hasil.data };
  }
  set.simpan({ lisensi_mode: 'pembeli' });
  return { ok: true, pesan: `Lisensi aktif untuk ${hasil.data.pemilik || 'pembeli'} sampai ${hasil.data.sampai}.`, data: hasil.data };
}

/* ============================ PERPANJANGAN LEWAT SERVER LISENSI (terpisah) */

/**
 * Alamat SERVER LISENSI (aplikasi `lisensi-7x4q` milik penjual).
 * PENTING (permintaan user 17 Des 2026: "hanya pemilik yang tahu alamat webnya"):
 * alamat ini HANYA dipakai di sisi server. Jangan pernah mengirimkannya ke browser
 * (jangan ditaruh di view, href, JSON, atau pesan galat).
 */
function alamatServer() {
  return String(set.ambil('lisensi_url', '') || '').trim().replace(/\/+$/, '');
}

/** Panggil API server lisensi (server-ke-server). Selalu mengembalikan objek, tidak melempar. */
async function panggilServer(jalur, isi = {}) {
  const alamat = alamatServer();
  if (!alamat) return { ok: false, pesan: 'Penjual belum mengatur alamat server lisensi. Hubungi penjual.' };
  try {
    const res = await fetch(`${alamat}${jalur}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(isi),
      signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
    });
    const jawab = await res.json().catch(() => null);
    if (!jawab || typeof jawab !== 'object') {
      return { ok: false, pesan: 'Balasan server lisensi tidak terbaca. Coba lagi atau hubungi penjual.' };
    }
    return jawab;
  } catch (e) {
    return { ok: false, pesan: `Server lisensi tidak terjangkau (${e.message}). Coba lagi nanti atau hubungi penjual.` };
  }
}

/**
 * Minta tagihan perpanjangan ke server lisensi.
 * @returns {Promise<{ok:boolean, pesan:string, ref?:string, tautan?:string, nominal?:number, masa_bulan?:number}>}
 */
async function perpanjangLewatServer({ masaBulan = null } = {}) {
  const kode = String(set.ambil('lisensi_kode', '') || '').trim();
  if (!kode) return { ok: false, pesan: 'Kode lisensi belum diisi, jadi perpanjangan tidak bisa dibuat.' };
  const isi = { kode, sidik: sidikApp() };
  const bulan = Number(masaBulan);
  if (bulan > 0) isi.masa_bulan = bulan;
  return panggilServer('/api/bayar/buat', isi);
}

/** Status satu tagihan perpanjangan di server lisensi. */
async function statusTagihanServer(ref) {
  if (!ref) return { ok: false, pesan: 'Nomor tagihan kosong.' };
  return panggilServer('/api/bayar/status', { ref });
}

module.exports = {
  MODE, mode, HARI,
  tanggalHariIni, tambahHari, selisihHari,
  milikSendiri,
  ujiCoba, pastikanUjiCoba,
  sidikApp, kunciLisensi, tanda, kodeLisensi,
  daftarTerbit, ambilTerbit, ambilKode, terbitkan, perpanjang, setStatus, lepasSidik, ringkasPemilik,
  periksaUntukAktivasi, balasanApi,
  status, simpanHasil, hubungiServer, aktifkan,
  alamatServer, panggilServer, perpanjangLewatServer, statusTagihanServer,
};
