'use strict';
/**
 * Klien protokol API RouterOS (biner, port 8728; 8729 TLS belum didukung).
 * Dipakai untuk MENULIS (secret & profil PPP) dan MEMBACA (sesi aktif, kesehatan)
 * data router MikroTik.
 *
 * Rujukan format (dokumentasi resmi MikroTik "API"):
 *  - Satu "sentence" = beberapa kata diakhiri kata berpanjang nol.
 *  - Setiap kata = panjang (1–5 byte) + isi kata.
 *      len <= 0x7F       -> 1 byte
 *      len <= 0x3FFF     -> 2 byte (len | 0x8000, big-endian)
 *      len <= 0x1FFFFF   -> 3 byte (len | 0xC00000)
 *      len <= 0xFFFFFFF  -> 4 byte (len | 0xE0000000)
 *      sisanya           -> 0xF0 + 4 byte panjang
 *  - Kata pertama balasan: !re (data) · !done (selesai) · !trap (galat) · !fatal.
 *  - Properti dikirim sebagai "=nama=nilai"; ".tag" untuk mencocokkan balasan.
 *  - Login RouterOS >= 6.43: "/login =name=… =password=…"; versi lama memakai
 *    tantangan MD5 (fallback di bawah).
 *
 * GOTCHA yang sudah kena (jangan diulang):
 *  1. handler socket 'data' TIDAK boleh dijaga flag "koneksi sudah settle" — pernah
 *     membuat semua balasan router diabaikan dan login selalu timeout.
 *  2. keObjek() WAJIB mempertahankan titik pada kata API (".tag") — kalau titiknya
 *     dibuang, pencocokan balasan per-tag gagal.
 *  3. Sebagian versi RouterOS menolak `.proplist` → perintah diulang tanpa proplist.
 */
const crypto = require('crypto');
const net = require('net');
const db = require('../db');
const set = require('./settings');

const PORT_API = 8728;

/* ------------------------------------------------------------ penyandian */

function sandiPanjang(len) {
  if (len <= 0x7f) return Buffer.from([len]);
  if (len <= 0x3fff) return Buffer.from([(len | 0x8000) >> 8, len & 0xff]);
  if (len <= 0x1fffff) {
    return Buffer.from([((len | 0xc00000) >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
  }
  if (len <= 0xfffffff) {
    return Buffer.from([(((len | 0xe0000000) >>> 24) & 0xff), (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
  }
  const b = Buffer.alloc(5);
  b[0] = 0xf0;
  b.writeUInt32BE(len, 1);
  return b;
}

function sandiSentence(kata) {
  const bagian = [];
  kata.forEach((k) => {
    const isi = Buffer.from(String(k), 'utf8');
    bagian.push(sandiPanjang(isi.length), isi);
  });
  bagian.push(Buffer.from([0]));
  return Buffer.concat(bagian);
}

function bacaPanjang(buf, pos) {
  const b0 = buf[pos];
  if (b0 === undefined) return null;
  if (b0 <= 0x7f) return { panjang: b0, pos: pos + 1 };
  if ((b0 & 0xc0) === 0x80) {
    if (buf.length < pos + 2) return null;
    return { panjang: ((b0 & 0x3f) << 8) | buf[pos + 1], pos: pos + 2 };
  }
  if ((b0 & 0xe0) === 0xc0) {
    if (buf.length < pos + 3) return null;
    return { panjang: ((b0 & 0x1f) << 16) | (buf[pos + 1] << 8) | buf[pos + 2], pos: pos + 3 };
  }
  if ((b0 & 0xf0) === 0xe0) {
    if (buf.length < pos + 4) return null;
    const nil = ((b0 & 0x0f) * 0x1000000) + (buf[pos + 1] << 16) + (buf[pos + 2] << 8) + buf[pos + 3];
    return { panjang: nil, pos: pos + 4 };
  }
  if (b0 === 0xf0) {
    if (buf.length < pos + 5) return null;
    return { panjang: buf.readUInt32BE(pos + 1), pos: pos + 5 };
  }
  throw new Error(`Byte kontrol API RouterOS tidak dikenal (0x${b0.toString(16)})`);
}

function bacaSentence(buf) {
  const kata = [];
  let pos = 0;
  for (;;) {
    const kurung = bacaPanjang(buf, pos);
    if (!kurung) return null;
    pos = kurung.pos;
    if (kurung.panjang === 0) return { kata, sisa: buf.slice(pos) };
    if (buf.length < pos + kurung.panjang) return null;
    kata.push(buf.slice(pos, pos + kurung.panjang).toString('utf8'));
    pos += kurung.panjang;
  }
}

/** "=name=andi" -> {name:'andi'} · ".tag=x" -> {'.tag':'x'} (titik dipertahankan). */
function keObjek(kata) {
  const out = {};
  kata.forEach((k) => {
    const awalan = k.charAt(0);
    if (awalan !== '=' && awalan !== '.') return;
    const isi = k.slice(1);
    const pisah = isi.indexOf('=');
    const nama = pisah === -1 ? isi : isi.slice(0, pisah);
    const nilai = pisah === -1 ? '' : isi.slice(pisah + 1);
    out[awalan === '.' ? `.${nama}` : nama] = nilai;
  });
  return out;
}

/* ---------------------------------------------------------------- klien */

class KlienApi {
  constructor({ host, port = PORT_API, timeout = 8000 } = {}) {
    this.host = host;
    this.port = Number(port) || PORT_API;
    this.timeout = timeout;
    this.socket = null;
    this.sisa = Buffer.alloc(0);
    this.antre = [];
    this.urutanTag = 0;
    this.galatKoneksi = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      if (!this.host) return reject(new Error('Host/IP router belum diisi.'));
      const socket = net.connect({ host: this.host, port: this.port });
      this.socket = socket;
      let selesai = false;
      const gagal = (e) => {
        if (selesai) return;
        selesai = true;
        this.tutup();
        reject(e);
      };
      socket.setTimeout(this.timeout);
      socket.on('timeout', () => gagal(new Error(
        `Tidak ada jawaban dari ${this.host}:${this.port} (timeout ${Math.round(this.timeout / 1000)} detik).`)));
      socket.on('error', (e) => gagal(new Error(`Gagal menghubungi ${this.host}:${this.port} — ${e.code || e.message}.`)));
      socket.on('close', () => {
        this.galatKoneksi = this.galatKoneksi || new Error('Koneksi ke router ditutup.');
        this.sisaAntre(this.galatKoneksi);
        gagal(this.galatKoneksi);
      });
      // TIDAK dijaga flag "selesai": router bisa mengirim data sebelum/kapan saja.
      socket.on('data', (buf) => this.terima(buf));
      socket.on('connect', () => {
        selesai = true;
        resolve(this);
      });
    });
  }

  /** Login cara baru (>= 6.43) dulu, lalu fallback tantangan MD5 (versi lama). */
  async login(user, sandi) {
    const nama = String(user || '').trim();
    const rahasia = String(sandi || '');
    try {
      await this.jalankan(['/login', `=name=${nama}`, `=password=${rahasia}`]);
      return this;
    } catch (e) {
      if (!/password|name|login/i.test(e.message)) throw e;
    }
    const awal = await this.jalankan(['/login']);
    const tantangan = (awal.balasan.find((r) => r.ret) || {}).ret;
    if (!tantangan) throw new Error('Login ke router gagal: tantangan MD5 tidak diterima.');
    const hash = crypto.createHash('md5')
      .update(Buffer.concat([Buffer.from([0]), Buffer.from(rahasia, 'utf8'), Buffer.from(tantangan, 'hex')]))
      .digest('hex');
    await this.jalankan(['/login', `=name=${nama}`, `=response=00${hash}`]);
    return this;
  }

  jalankan(kata) {
    return new Promise((resolve, reject) => {
      if (!this.socket || this.socket.destroyed) return reject(new Error('Belum terhubung ke router.'));
      const tag = `bu${++this.urutanTag}`;
      const permintaan = {
        tag,
        baris: [],
        balasan: [],
        trap: null,
        selesai: false,
        waktu: setTimeout(() => {
          if (permintaan.selesai) return;
          permintaan.selesai = true;
          this.antre = this.antre.filter((a) => a !== permintaan);
          reject(new Error(`Perintah ${kata[0]} tidak selesai dalam ${Math.round(this.timeout / 1000)} detik.`));
        }, this.timeout),
      };
      permintaan.tolak = reject;
      this.antre.push(permintaan);
      try {
        this.socket.write(sandiSentence(kata.concat([`.tag=${tag}`])));
      } catch (e) {
        clearTimeout(permintaan.waktu);
        reject(e);
        return;
      }
      permintaan.selesaiTangani = () => {
        if (permintaan.selesai) return;
        permintaan.selesai = true;
        clearTimeout(permintaan.waktu);
        this.antre = this.antre.filter((a) => a !== permintaan);
        if (permintaan.trap) {
          const pesan = permintaan.trap.message || permintaan.trap.category || 'galat tidak diketahui';
          const e = new Error(`Router menolak ${kata[0]}: ${pesan}`);
          e.trap = permintaan.trap;
          reject(e);
        } else {
          resolve({ baris: permintaan.baris, balasan: permintaan.balasan });
        }
      };
    });
  }

  /** Cetak daftar item. `.proplist` diulang tanpa proplist bila ditolak router. */
  async print(jalur, proplist) {
    const bersih = String(jalur).replace(/\/$/, '');
    if (proplist && proplist.length) {
      try {
        const hasil = await this.jalankan([`${bersih}/print`, `=.proplist=${proplist.join(',')}`]);
        return hasil.baris;
      } catch (e) {
        if (!/proplist|unknown|no such|invalid/i.test(e.message)) throw e;
      }
    }
    const hasil = await this.jalankan([`${bersih}/print`]);
    return hasil.baris;
  }

  /** Tambah item baru: add('/ppp/secret', {name:'x', password:'y'}). */
  async add(jalur, properti) {
    const kata = [`${String(jalur).replace(/\/$/, '')}/add`];
    for (const [k, v] of Object.entries(properti || {})) {
      if (v === undefined || v === null) continue;
      kata.push(`=${k}=${v}`);
    }
    const hasil = await this.jalankan(kata);
    const balasan = hasil.balasan[0] || {};
    return { id: balasan.ret || null, balasan };
  }

  /** Ubah item: set('/ppp/secret', '*1', {password:'y'}). */
  async set(jalur, id, properti) {
    const kata = [`${String(jalur).replace(/\/$/, '')}/set`, `=.id=${id}`];
    for (const [k, v] of Object.entries(properti || {})) {
      if (v === undefined || v === null) continue;
      kata.push(`=${k}=${v}`);
    }
    return this.jalankan(kata);
  }

  /** Hapus item berdasarkan .id. */
  async hapus(jalur, id) {
    return this.jalankan([`${String(jalur).replace(/\/$/, '')}/remove`, `=.id=${id}`]);
  }

  terima(buf) {
    this.sisa = Buffer.concat([this.sisa, buf]);
    for (;;) {
      let petikan;
      try {
        petikan = bacaSentence(this.sisa);
      } catch (e) {
        this.sisaAntre(e);
        this.galatKoneksi = e;
        this.tutup();
        return;
      }
      if (!petikan) return;
      this.sisa = petikan.sisa;
      this.tangani(petikan.kata);
    }
  }

  tangani(kata) {
    const kepala = kata[0] || '';
    const data = keObjek(kata);
    const tag = data['.tag'];
    let sasaran = tag ? this.antre.find((a) => a.tag === tag) : null;
    if (!sasaran && this.antre.length === 1) sasaran = this.antre[0];
    if (!sasaran) return;

    if (kepala === '!re') sasaran.baris.push(data);
    else if (kepala === '!trap' || kepala === '!fatal') {
      sasaran.trap = data;
      if (kepala === '!fatal') {
        this.galatKoneksi = new Error(`Router menutup koneksi: ${data.message || 'sebab tidak disebutkan'}`);
        sasaran.selesaiTangani();
        this.tutup();
      }
    } else if (kepala === '!done' || kepala === '!empty') {
      sasaran.balasan.push(data);
      sasaran.selesaiTangani();
    }
  }

  sisaAntre(e) {
    this.antre.slice().forEach((a) => {
      clearTimeout(a.waktu);
      a.selesai = true;
      this.antre = this.antre.filter((x) => x !== a);
      if (a.tolak) a.tolak(e);
    });
  }

  tutup() {
    if (this.socket) {
      try { this.socket.destroy(); } catch (e) { /* diabaikan */ }
      this.socket = null;
    }
  }
}

/* ------------------------------------------------------- kredensial router */

/**
 * Sumber kredensial API, berurutan:
 *  1) NAS yang dipilih admin (pengaturan `mikrotik_nas_id`),
 *  2) NAS yang host-nya sama dengan `mikrotik_host` di Pengaturan,
 *  3) NAS bertipe mikrotik yang aktif (pertama),
 *  4) isian di Pengaturan (`mikrotik_host/user/password`) bila username-nya terisi.
 * @returns {{host:string, port:number, username:string, password:string, nas:object|null, sumber:string}}
 */
function kredensial(cfg = set.semua()) {
  const portIsian = Number(cfg.mikrotik_port) || PORT_API;
  const id = Number(cfg.mikrotik_nas_id) || null;
  let nas = null;
  if (id) nas = db.prepare('SELECT * FROM nas WHERE id = ?').get(id) || null;
  if (!nas) {
    const host = String(cfg.mikrotik_host || '').trim();
    if (host) nas = db.prepare('SELECT * FROM nas WHERE host = ? ORDER BY aktif DESC, id LIMIT 1').get(host) || null;
  }
  if (!nas) {
    nas = db.prepare("SELECT * FROM nas WHERE tipe = 'mikrotik' AND aktif = 1 ORDER BY id LIMIT 1").get() || null;
  }
  if (nas && nas.host && nas.username) {
    return {
      host: nas.host,
      port: Number(nas.port) || portIsian,
      username: nas.username,
      password: nas.password || '',
      nas,
      sumber: `NAS "${nas.nama}"`,
    };
  }
  return {
    host: String(cfg.mikrotik_host || '').trim(),
    port: portIsian,
    username: String(cfg.mikrotik_user || '').trim(),
    password: String(cfg.mikrotik_password || ''),
    nas: nas || null,
    sumber: nas ? `isian Pengaturan (NAS "${nas.nama}" belum lengkap)` : 'isian Pengaturan',
  };
}

/** Buka koneksi + login. Pemanggil WAJIB menutupnya (`klien.tutup()`). */
async function bukaKlien(cfg = set.semua(), { timeout = 8000, kred = null } = {}) {
  const k = kred || kredensial(cfg);
  if (!k.host) throw new Error('Host/IP router belum diisi (Pengaturan → Integrasi atau menu NAS / Router).');
  if (!k.username) {
    throw new Error(`Username API belum diisi untuk ${k.sumber} — isi di menu NAS / Router atau Pengaturan → Integrasi.`);
  }
  const klien = new KlienApi({ host: k.host, port: k.port, timeout });
  await klien.connect();
  await klien.login(k.username, k.password);
  return { klien, kred: k };
}

/** Jalankan tugas dengan klien yang otomatis ditutup. */
async function denganKlien(cfg, opsi, tugas) {
  const { klien, kred: k } = await bukaKlien(cfg, opsi);
  try {
    return await tugas(klien, k);
  } finally {
    klien.tutup();
  }
}

/* ------------------------------------------------------- baca data router */

const PROP_SECRET = ['name', 'password', 'service', 'profile', 'disabled', 'comment'];
const PROP_AKTIF = ['name', 'service', 'address', 'uptime', 'bytes-in', 'bytes-out', 'caller-id'];
const PROP_PROFIL = ['name', 'rate-limit', 'local-address', 'remote-address', 'only-one', 'comment'];

/** Daftar PPP secret (akun PPPoE di router), termasuk .id untuk operasi tulis. */
async function daftarSecret(cfg = set.semua(), opsi = {}) {
  return denganKlien(cfg, opsi, async (klien) => klien.print('/ppp/secret', PROP_SECRET));
}

/** Daftar profil PPP di router. */
async function daftarProfil(cfg = set.semua(), opsi = {}) {
  return denganKlien(cfg, opsi, async (klien) => klien.print('/ppp/profile', PROP_PROFIL));
}

/** Sesi PPP aktif di router (/ppp/active). */
async function sesiPppAktif(cfg = set.semua(), opsi = {}) {
  return denganKlien(cfg, opsi, async (klien) => klien.print('/ppp/active', PROP_AKTIF));
}

/** Kesehatan & identitas router (dipakai tombol "Uji koneksi"). */
async function kesehatan(cfg = set.semua(), { timeout = 6000 } = {}) {
  return denganKlien(cfg, { timeout }, async (klien, k) => {
    const ambil = async (jalur, proplist) => {
      const baris = await klien.print(jalur, proplist);
      return baris[0] || {};
    };
    const resource = await ambil('/system/resource',
      ['uptime', 'version', 'board-name', 'cpu-load', 'cpu-count', 'free-memory', 'total-memory']);
    let identitas = {};
    try { identitas = await ambil('/system/identity', ['name']); } catch (e) { /* opsional */ }
    return { host: k.host, port: k.port, sumber: k.sumber, resource, identitas };
  });
}

/** RouterOS menulis uptime seperti "1w2d3h4m5s" atau "1d03:04:05" atau "01:02:03". */
function uptimeKeDetik(teks) {
  const s = String(teks || '').trim();
  if (!s) return 0;
  let total = 0;
  let sisa = s;
  const jam = sisa.match(/(\d+):(\d+):(\d+)/);
  if (jam) {
    total += Number(jam[1]) * 3600 + Number(jam[2]) * 60 + Number(jam[3]);
    sisa = sisa.replace(jam[0], ' ');
  }
  const satuan = { w: 604800, d: 86400, h: 3600, m: 60, s: 1 };
  for (const m of sisa.matchAll(/(\d+)\s*([wdhms])/gi)) {
    total += Number(m[1]) * (satuan[m[2].toLowerCase()] || 0);
  }
  return total;
}

/**
 * Satu nilai kecepatan -> potongan rate-limit RouterOS ("10M", "512k", "1G").
 * @returns {string|null}
 */
function satuRate(nilai) {
  const m = String(nilai || '').trim().match(/^(\d+(?:[.,]\d+)?)\s*(gbps|g|mbps|mb|m|kbps|kb|k)?$/i);
  if (!m) return null;
  const angka = Number(m[1].replace(',', '.'));
  if (!Number.isFinite(angka) || angka <= 0) return null;
  const s = String(m[2] || 'm').toLowerCase();
  const ekor = s.startsWith('g') ? 'G' : (s.startsWith('k') ? 'k' : 'M');
  return `${angka}${ekor}`;
}

/**
 * Teks kecepatan dari paket -> format rate-limit RouterOS.
 *  "10 Mbps" / "10M" -> "10M/10M"   ·   "10M/5M" -> "10M/5M" (dipakai apa adanya)
 * @returns {string|null} null bila tidak bisa dibaca (jangan kirim nilai kosong ke router)
 */
function rateLimit(teks) {
  const s = String(teks || '').trim();
  if (!s) return null;
  if (s.includes('/')) {
    const [a, b] = s.split('/');
    const na = satuRate(a);
    if (!na) return null;
    const nb = satuRate(b) || na;
    return `${na}/${nb}`;
  }
  const n = satuRate(s);
  return n ? `${n}/${n}` : null;
}

module.exports = {
  KlienApi, PORT_API,
  sandiSentence, bacaSentence, keObjek,
  kredensial, bukaKlien, denganKlien,
  daftarSecret, daftarProfil, sesiPppAktif, kesehatan,
  uptimeKeDetik, rateLimit,
  PROP_SECRET, PROP_AKTIF, PROP_PROFIL,
};
