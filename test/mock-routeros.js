'use strict';
/**
 * Router MikroTik TIRUAN untuk pengujian: melayani protokol API RouterOS asli
 * (biner, port 8728) di localhost, sehingga `src/lib/mikrotik.js` benar-benar diuji
 * tanpa memerlukan perangkat sungguhan.
 *
 * Menyimpan "database" router: /ppp/secret, /ppp/profile, /ppp/active, /system/*.
 * Mendukung perintah: print, add, set, remove (pola /jalur/perintah), plus .proplist
 * (dan sengaja MENOLAK .proplist untuk jalur tertentu supaya jalur cadangan teruji).
 */
const net = require('net');

function sandiPanjang(len) {
  if (len <= 0x7f) return Buffer.from([len]);
  if (len <= 0x3fff) return Buffer.from([(len | 0x8000) >> 8, len & 0xff]);
  if (len <= 0x1fffff) return Buffer.from([((len | 0xc00000) >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
  if (len <= 0xfffffff) {
    return Buffer.from([(((len | 0xe0000000) >>> 24) & 0xff), (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
  }
  const b = Buffer.alloc(5); b[0] = 0xf0; b.writeUInt32BE(len, 1); return b;
}

function kata(k) {
  const isi = Buffer.from(String(k), 'utf8');
  return Buffer.concat([sandiPanjang(isi.length), isi]);
}

function sentence(kataList) {
  return Buffer.concat([...kataList.map(kata), Buffer.from([0])]);
}

function bacaSentence(buf) {
  const hasil = [];
  let pos = 0;
  for (;;) {
    const b0 = buf[pos];
    if (b0 === undefined) return null;
    let panjang; let geser;
    if (b0 <= 0x7f) { panjang = b0; geser = pos + 1; }
    else if ((b0 & 0xc0) === 0x80) { if (buf.length < pos + 2) return null; panjang = ((b0 & 0x3f) << 8) | buf[pos + 1]; geser = pos + 2; }
    else if ((b0 & 0xe0) === 0xc0) { if (buf.length < pos + 3) return null; panjang = ((b0 & 0x1f) << 16) | (buf[pos + 1] << 8) | buf[pos + 2]; geser = pos + 3; }
    else return null;
    pos = geser;
    if (panjang === 0) return { kata: hasil, sisa: buf.slice(pos) };
    if (buf.length < pos + panjang) return null;
    hasil.push(buf.slice(pos, pos + panjang).toString('utf8'));
    pos += panjang;
  }
}

class RouterTiruan {
  constructor({ user = 'admin', sandi = 'rahasia', tolakProplist = [], gagalLogin = false } = {}) {
    this.user = user;
    this.sandi = sandi;
    this.tolakProplist = tolakProplist;   // jalur yang menolak .proplist (menguji jalur cadangan)
    this.gagalLogin = gagalLogin;
    this.identitas = { name: 'Router-Uji' };
    this.resource = {
      uptime: '1d2h3m4s', version: '7.15.2', 'board-name': 'hEX S', 'cpu-load': '7',
      'free-memory': '123456789', 'total-memory': '268435456',
    };
    this.secret = [];    // { '.id', name, password, service, profile, disabled, comment }
    this.profil = [];    // { '.id', name, 'rate-limit', comment }
    this.aktif = [];     // { '.id', name, service, address, uptime, 'bytes-in', 'bytes-out' }
    this.urutan = 100;
    this.perintahDiterima = [];  // catatan untuk assertion
    this.server = null;
  }

  idBaru() { this.urutan++; return `*${this.urutan.toString(16).toUpperCase()}`; }

  /** Tambah sesi aktif (meniru pelanggan yang sedang terhubung). */
  tambahSesiAktif(username, { ip = '10.10.0.2', uptime = '1h2m3s', rx = 1000, tx = 2000 } = {}) {
    const ada = this.aktif.find((a) => a.name === username);
    if (ada) { ada.address = ip; ada.uptime = uptime; ada['bytes-in'] = rx; ada['bytes-out'] = tx; return ada; }
    const baris = { '.id': this.idBaru(), name: username, service: 'pppoe', address: ip, uptime, 'bytes-in': rx, 'bytes-out': tx };
    this.aktif.push(baris);
    return baris;
  }

  hapusSesiAktif(username) {
    this.aktif = this.aktif.filter((a) => a.name !== username);
  }

  mulai() {
    return new Promise((resolve) => {
      this.server = net.createServer((socket) => this.layani(socket));
      this.server.listen(0, '127.0.0.1', () => resolve(this.server.address().port));
    });
  }

  tutup() { if (this.server) { try { this.server.close(); } catch (e) { /* */ } this.server = null; } }

  layani(socket) {
    let sisa = Buffer.alloc(0);
    let sudahLogin = false;
    socket.on('data', (buf) => {
      sisa = Buffer.concat([sisa, buf]);
      for (;;) {
        const p = bacaSentence(sisa);
        if (!p) break;
        sisa = p.sisa;
        const balas = this.proses(p.kata, { sudahLogin, tandaiLogin: () => { sudahLogin = true; } });
        for (const s of [].concat(balas).flat()) socket.write(s);
      }
    });
    socket.on('error', () => { /* diabaikan */ });
  }

  /** Ubah kata API jadi { perintah, properti, tag }. */
  urai(kataList) {
    const perintah = kataList.find((k) => k.startsWith('/')) || '';
    const properti = {};
    let tag = null;
    kataList.forEach((k) => {
      if (k.startsWith('=')) {
        const isi = k.slice(1);
        const i = isi.indexOf('=');
        if (i > 0) properti[isi.slice(0, i)] = isi.slice(i + 1);
      } else if (k.startsWith('.tag=')) tag = k.slice(5);
    });
    return { perintah, properti, tag };
  }

  proses(kataList, keadaan) {
    const { perintah, properti, tag } = this.urai(kataList);
    this.perintahDiterima.push({ perintah, properti });
    const kirim = (jenis, data) => {
      const kk = [jenis];
      Object.entries(data || {}).forEach(([k, v]) => kk.push(`=${k}=${v === null || v === undefined ? '' : v}`));
      if (tag) kk.push(`.tag=${tag}`);
      return sentence(kk);
    };
    const done = (data) => {
      const kk = ['!done'];
      if (data && data.ret) kk.push(`=ret=${data.ret}`);
      if (tag) kk.push(`.tag=${tag}`);
      return sentence(kk);
    };
    // RouterOS sungguhan mengirim !trap lalu !done pada galat — tiruan harus sama,
    // kalau tidak klien akan menunggu selamanya (uji pernah macet 5 detik karena ini).
    const trap = (pesan) => [
      sentence(['!trap', `=message=${pesan}`, ...(tag ? [`.tag=${tag}`] : [])]),
      sentence(['!done', ...(tag ? [`.tag=${tag}`] : [])]),
    ];

    // ---- login ----
    if (perintah === '/login') {
      if (this.gagalLogin) return [trap('invalid user name or password')];
      keadaan.tandaiLogin();
      return [done({})];
    }

    if (!keadaan.sudahLogin) return [trap('not logged in')];

    // .proplist ditolak untuk jalur yang didaftarkan (menguji jalur cadangan)
    const jalur = perintah.replace(/\/(print|add|set|remove)$/, '');
    if (properti['.proplist'] !== undefined && this.tolakProplist.includes(jalur)) {
      return [trap('unknown parameter .proplist')];
    }

    const daftarUntuk = (j) => {
      if (j === '/ppp/secret') return this.secret;
      if (j === '/ppp/profile') return this.profil;
      if (j === '/ppp/active') return this.aktif;
      return null;
    };

    if (perintah.endsWith('/print')) {
      if (['/system/resource', '/system/identity'].includes(jalur)) {
        const data = jalur === '/system/identity' ? this.identitas : this.resource;
        const pilih = properti['.proplist'] ? properti['.proplist'].split(',') : null;
        const baris = { '.id': '*1' };
        Object.entries(data).forEach(([k, v]) => { if (!pilih || pilih.includes(k)) baris[k] = v; });
        return [kirim('!re', baris), done({})];
      }
      const daftar = daftarUntuk(jalur);
      if (!daftar) return trap('no such command');
      const pilih = properti['.proplist'] ? properti['.proplist'].split(',') : null;
      const balas = [];
      daftar.forEach((baris) => {
        const t = {};
        Object.entries(baris).forEach(([k, v]) => { if (!pilih || pilih.includes(k) || k === '.id') t[k] = v; });
        balas.push(kirim('!re', t));
      });
      balas.push(done({}));
      return balas;
    }

    if (perintah.endsWith('/add')) {
      const daftar = daftarUntuk(jalur);
      if (!daftar) return [trap('no such command')];
      const isi = { '.id': this.idBaru(), ...properti };
      if (jalur === '/ppp/secret') {
        if (!isi.password) isi.password = '';
        if (!isi.service) isi.service = 'pppoe';
        if (!isi.disabled) isi.disabled = 'no';
      }
      if (daftar.some((x) => x.name === isi.name)) return [trap('already have such entry')];
      daftar.push(isi);
      return [done({ ret: isi['.id'] })];
    }

    if (perintah.endsWith('/set')) {
      const daftar = daftarUntuk(jalur);
      if (!daftar) return [trap('no such command')];
      const cari = daftar.find((x) => x['.id'] === properti['.id']);
      if (!cari) return [trap('no such item')];
      Object.entries(properti).forEach(([k, v]) => { if (k !== '.id') cari[k] = v; });
      return [done({})];
    }

    if (perintah.endsWith('/remove')) {
      const daftar = daftarUntuk(jalur);
      if (!daftar) return [trap('no such command')];
      const i = daftar.findIndex((x) => x['.id'] === properti['.id']);
      if (i < 0) return [trap('no such item')];
      daftar.splice(i, 1);
      return [done({})];
    }

    return [trap('no such command')];
  }
}

module.exports = { RouterTiruan };
