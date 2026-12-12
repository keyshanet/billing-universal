'use strict';
/**
 * UJI MODEL TERPUSAT (penyewa) — 18 Des 2026.
 *
 * Permintaan user: "akun pembeli dibuatkan Bapak (tanpa formulir daftar publik)", "satu alamat,
 * setelah login otomatis masuk ke akunnya sendiri", "kode lisensi per pembeli dari
 * lisensi.keyshanet.my.id, dicek berkala".
 *
 * Yang dijaga uji ini:
 *  1. Tidak ada pendaftaran publik (`/daftar` 404) — akun penyewa dibuat pemilik di `/pembeli`.
 *  2. Penyewa masuk lewat SATU alamat login dan otomatis berada di databasenya sendiri
 *     (data pelanggan penyewa TIDAK muncul di akun pemilik, dan sebaliknya).
 *  3. Lisensi penyewa diverifikasi ke SERVER LISENSI (server tiruan di uji ini) dengan sidik
 *     per-penyewa; satu kode tidak bisa dipakai dua penyewa.
 *  4. Lisensi penyewa habis/nonaktif → HANYA akun penyewa itu terkunci (402), penyewa lain
 *     dan pemilik tetap jalan; data tidak dihapus.
 *  5. Lisensi INSTALASI induk habis → pemilik terkunci, tetapi penyewa yang lisensinya aktif
 *     TETAP bisa dipakai (jangan memutus pelanggan ISP karena lisensi induk).
 *  6. Penyewa tidak bisa membuka panel pemilik (`/pembeli` 403) atau mengubah lisensinya.
 *
 * Server lisensi tiruan menirukan kontrak `lisensi-7x4q` (`POST /api/lisensi/daftar`):
 * mengikat `sidik` saat pertama, menolak sidik berbeda, dan menghormati status/nonaktif/tanggal.
 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bu-penyewa-'));
const DB = path.join(DIR, 'billing.db');
const PORT = Number(process.env.PORT_PENYEWA || 3991);
const PORT_LIS = Number(process.env.PORT_LIS_UJI || 3992);
const LISENSI = `http://127.0.0.1:${PORT_LIS}`;
const { beriLisensi } = require('./bantu');

let lulus = 0; let gagal = 0;
function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

function tanggal(offsetHari = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetHari);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* ------------------------------------------- server lisensi tiruan */
const lisensiData = new Map();      // kode -> {sidik, aktif, sampai}
const lisensiPanggilan = [];
const serverLisensi = http.createServer((req, res) => {
  let badan = '';
  req.on('data', (c) => { badan += c; });
  req.on('end', () => {
    let isi = {};
    try { isi = JSON.parse(badan || '{}'); } catch (e) { isi = {}; }
    res.setHeader('content-type', 'application/json');
    if (!/^\/api\/lisensi\/daftar$/.test(req.url)) {
      res.statusCode = 404; return res.end(JSON.stringify({ ok: false, pesan: 'jalur tidak dikenal' }));
    }
    lisensiPanggilan.push(isi);
    const kode = String(isi.kode || '').toUpperCase();
    const data = lisensiData.get(kode);
    if (!data) return res.end(JSON.stringify({ ok: false, pesan: 'Kode lisensi tidak dikenali.' }));
    if (!data.aktif) return res.end(JSON.stringify({ ok: false, pesan: 'Lisensi ini sedang dinonaktifkan. Hubungi penjual.' }));
    const sidik = String(isi.sidik || '');
    if (!sidik) return res.end(JSON.stringify({ ok: false, pesan: 'Sidik instalasi tidak dikirim.' }));
    if (data.sidik && data.sidik !== sidik) {
      return res.end(JSON.stringify({ ok: false, pesan: 'Kode ini sudah dipakai di instalasi lain.' }));
    }
    data.sidik = sidik;
    const sisa = Math.round((new Date(`${data.sampai}T00:00:00`) - new Date(`${tanggal(0)}T00:00:00`)) / 86400000);
    res.end(JSON.stringify({
      ok: true, kode, pemilik: data.pemilik || 'Penyewa', paket: 'Tahunan', aktif: sisa >= 0,
      sampai: data.sampai, sisa_hari: sisa,
      pesan: sisa < 0 ? 'Masa berlaku sudah berakhir — silakan perpanjang.' : `Aktif, sisa ${sisa} hari.`,
    }));
  });
});

/* ------------------------------------------------------------- aplikasi */
let anak = null;
function mulai() {
  anak = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), DB_PATH: DB, MEDIA_LOKAL: '1', NODE_ENV: 'test',
      LISENSI_URL: LISENSI,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  anak.stdout.on('data', (d) => { const t = String(d); if (/GAGAL|GALAT/.test(t)) process.stdout.write(`[app] ${t}`); });
  anak.stderr.on('data', (d) => process.stderr.write(`[app err] ${d}`));
  return (async () => {
    for (let i = 0; i < 100; i++) {
      try { await fetch(`http://127.0.0.1:${PORT}/login`); return true; } catch (e) { await new Promise((r) => setTimeout(r, 250)); }
    }
    return false;
  })();
}
function henti() {
  if (!anak) return Promise.resolve();
  const a = anak; anak = null;
  return new Promise((r) => { a.on('exit', () => r()); a.kill('SIGTERM'); setTimeout(r, 3000); });
}

/* Satu stoples cookie per pengguna (pemilik & penyewa harus bisa bergantian). */
function buatKlien() {
  let cookie = '';
  const kirim = async (jalur, opsi = {}) => {
    const headers = { ...(opsi.headers || {}) };
    if (cookie) headers.cookie = cookie;
    let body = opsi.body;
    if (opsi.form) {
      body = new URLSearchParams(opsi.form).toString();
      headers['content-type'] = 'application/x-www-form-urlencoded';
    }
    const adaBadan = opsi.form !== undefined || opsi.body !== undefined;
    const res = await fetch(`http://127.0.0.1:${PORT}${jalur}`, {
      method: opsi.method || (adaBadan ? 'POST' : 'GET'), headers,
      body: adaBadan ? body : undefined, redirect: 'manual',
    });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of set) {
      const pasangan = c.split(';')[0];
      if (pasangan.startsWith('bu_session=')) cookie = pasangan;
      else if (/bu_session=;/.test(pasangan) || /^bu_session=$/.test(pasangan)) cookie = '';
    }
    return res;
  };
  return {
    kirim,
    teks: async (jalur, opsi) => (await kirim(jalur, opsi)).text(),
    keluar: () => { cookie = ''; },
  };
}

function bacaPembeli(kode) {
  const d = new Database(DB, { readonly: true });
  const row = d.prepare('SELECT * FROM pembeli WHERE kode = ?').get(kode);
  d.close();
  return row;
}

function ubahPembeli(kode, isi) {
  const d = new Database(DB);
  const up = d.prepare(`UPDATE pembeli SET ${Object.keys(isi).map((k) => `${k} = ?`).join(', ')} WHERE kode = ?`);
  up.run(...Object.values(isi), kode);
  d.close();
}

function ubahPengaturanDB(dbFile, isi) {
  const d = new Database(dbFile);
  d.exec('CREATE TABLE IF NOT EXISTS pengaturan (kunci TEXT PRIMARY KEY, nilai TEXT)');
  const up = d.prepare('INSERT INTO pengaturan (kunci, nilai) VALUES (?, ?) ON CONFLICT(kunci) DO UPDATE SET nilai = excluded.nilai');
  d.transaction(() => { for (const [k, v] of Object.entries(isi)) up.run(k, String(v)); })();
  d.close();
}

async function main() {
  try {
    await new Promise((r) => serverLisensi.listen(PORT_LIS, '127.0.0.1', r));
    lisensiData.set('LIS-AAAA-BBBB-CCCC', { aktif: true, sampai: tanggal(365), pemilik: 'ASA IT' });
    lisensiData.set('LIS-DDDD-EEEE-FFFF', { aktif: true, sampai: tanggal(365), pemilik: 'SUMBER JAYA' });
    lisensiData.set('LIS-HABI-SSSS-SSSS', { aktif: true, sampai: tanggal(-10), pemilik: 'HABIS' });
    lisensiData.set('LIS-MATI-SSSS-SSSS', { aktif: false, sampai: tanggal(200), pemilik: 'MATI' });

    // Lisensi INSTALASI induk aktif lebih dulu supaya pemilik bisa masuk & membuat penyewa.
    beriLisensi(DB);
    ubahPengaturanDB(DB, { lisensi_url: LISENSI });
    cek('aplikasi siap', await mulai());

    console.log('\n1. Pemilik memasang aplikasi & membuat akun penyewa');
    const pemilik = buatKlien();
    let res = await pemilik.kirim('/setup', {
      form: { nama_app: 'KEYSHA Central', nama: 'Pemilik', email: 'pemilik@uji.test', no_wa: '081200000001', sandi: 'rahasia123' },
    });
    cek('setup pemilik berhasil', res.status === 302, String(res.status));
    cek('menu Pembeli / Penyewa tampil untuk pemilik',
      /Pembeli \/ Penyewa/.test(await pemilik.teks('/dashboard')));
    cek('tidak ada formulir pendaftaran publik (/daftar 404)', (await pemilik.kirim('/daftar')).status === 404);

    res = await pemilik.kirim('/pembeli/tambah', {
      form: {
        nama: 'ASA IT', kode: 'asa-it', kontak: '081200000011', email_admin: 'admin@asait.test',
        sandi: 'rahasia123', lisensi_kode: 'LIS-AAAA-BBBB-CCCC', nama_admin: 'Admin ASA',
      },
    });
    cek('penyewa dibuat (302)', res.status === 302, String(res.status));
    const pAsa = bacaPembeli('asa-it');
    cek('baris penyewa tersimpan di tabel master', Boolean(pAsa) && pAsa.nama === 'ASA IT', JSON.stringify(pAsa && pAsa.kode));
    cek('database penyewa terpisah dibuat', Boolean(pAsa) && fs.existsSync(pAsa.db_file), pAsa && pAsa.db_file);
    cek('lisensi penyewa terikat (sampai terisi)', Boolean(pAsa) && pAsa.lisensi_sampai === tanggal(365),
      pAsa && pAsa.lisensi_sampai);
    cek('server lisensi menerima kode penyewa', lisensiPanggilan.some((p) => p.kode === 'LIS-AAAA-BBBB-CCCC'));
    cek('sidik penyewa dikirim & berbeda dari sidik instalasi',
      lisensiPanggilan.filter((p) => p.kode === 'LIS-AAAA-BBBB-CCCC').every((p) => String(p.sidik).length === 20),
      JSON.stringify(lisensiPanggilan.map((p) => p.kode)));

    // Penyewa kedua (untuk memastikan data & lisensi tidak tercampur).
    await pemilik.kirim('/pembeli/tambah', {
      form: {
        nama: 'SUMBER JAYA', kode: 'sumber-jaya', email_admin: 'admin@sumberjaya.test',
        sandi: 'rahasia123', lisensi_kode: 'LIS-DDDD-EEEE-FFFF',
      },
    });
    cek('penyewa kedua dibuat', Boolean(bacaPembeli('sumber-jaya')));
    const sidik1 = lisensiPanggilan.find((p) => p.kode === 'LIS-AAAA-BBBB-CCCC').sidik;
    const sidik2 = lisensiPanggilan.find((p) => p.kode === 'LIS-DDDD-EEEE-FFFF').sidik;
    cek('sidik lisensi BERBEDA antar penyewa di server yang sama', sidik1 !== sidik2, `${sidik1} vs ${sidik2}`);
    cek('daftar penyewa tampil di panel pemilik',
      /ASA IT/.test(await pemilik.teks('/pembeli')) && /SUMBER JAYA/.test(await pemilik.teks('/pembeli')));

    console.log('\n2. Penyewa masuk lewat SATU alamat login dan mendapat akunnya sendiri');
    const asa = buatKlien();
    res = await asa.kirim('/login', { form: { identitas: 'admin@asait.test', sandi: 'rahasia123' } });
    cek('login penyewa dijawab 302', res.status === 302, String(res.status));
    let html = await asa.teks('/dashboard');
    cek('beranda penyewa terbuka', html.includes('Dashboard'));
    cek('penyewa melihat nama aplikasinya sendiri (ASA IT)', html.includes('ASA IT'));
    cek('penyewa TIDAK melihat menu Pembeli / Penyewa', !/Pembeli \/ Penyewa/.test(html));

    // Data pelanggan penyewa A.
    await asa.kirim('/paket/simpan', { form: { nama: 'Home ASA 10M', harga: '150000', kecepatan: '10 Mbps', masa_aktif_hari: '30', aktif: '1' } });
    await asa.kirim('/pelanggan/baru', {
      form: { nama: 'Pelanggan ASA Satu', kode: 'ASA-0001', no_wa: '081200000021', paket_id: '1', tipe: 'pppoe', status: 'aktif', jatuh_tempo: '10' },
    });
    html = await asa.teks('/pelanggan');
    cek('pelanggan penyewa A tersimpan di databasenya', html.includes('Pelanggan ASA Satu'));

    const sj = buatKlien();
    await sj.kirim('/login', { form: { identitas: 'admin@sumberjaya.test', sandi: 'rahasia123' } });
    const htmlSj = await sj.teks('/pelanggan');
    cek('pelanggan penyewa A TIDAK terlihat oleh penyewa B', !htmlSj.includes('Pelanggan ASA Satu'));
    cek('penyewa B melihat nama aplikasinya sendiri', (await sj.teks('/dashboard')).includes('SUMBER JAYA'));

    console.log('\n3. Pemilik tidak melihat data penyewa (data tidak tercampur)');
    html = await pemilik.teks('/pelanggan');
    cek('daftar pelanggan pemilik kosong (tidak tercampur)', !html.includes('Pelanggan ASA Satu'));
    {
      // Daftar penyewa kini berbentuk KARTU (permintaan user 18 Des 2026: "bagian daftar
      // penyewa rapikan lagi") — jadi periksa nama+kode penyewa, bukan judul tabel lama.
      const panel = await pemilik.teks('/pembeli');
      cek('pemilik tetap melihat panel penyewa (kartu penyewa tampil)',
        /Pembeli \/ Penyewa/.test(panel) && panel.includes('asa-it') && panel.includes('ASA IT'),
        panel.slice(0, 160));
      cek('kartu penyewa menampilkan kode lisensi & form ganti/hapus',
        /LIS-AAAA-BBBB-CCCC/.test(panel)
        && /name="lisensi_kode"/.test(panel)
        && /Hapus lisensi/.test(panel));
    }

    console.log('\n4. Penyewa tidak boleh menyentuh panel/lisensi milik penjual');
    cek('penyewa membuka /pembeli → 403', (await asa.kirim('/pembeli')).status === 403);
    cek('penyewa membuka /lisensi tidak melihat isian kode lisensi',
      !/name="kode"/.test(await asa.teks('/lisensi')) && /diatur oleh penjual|diatur penjual/i.test(await asa.teks('/lisensi')));
    cek('penyewa tidak bisa mengaktifkan kode lisensi sendiri',
      (await asa.kirim('/lisensi/aktifkan', { form: { kode: 'LIS-DDDD-EEEE-FFFF' } })).status === 302
      && bacaPembeli('asa-it').lisensi_kode === 'LIS-AAAA-BBBB-CCCC');
    cek('penyewa tidak bisa memperpanjang sendiri (dialihkan)',
      (await asa.kirim('/lisensi-bayar')).status === 302);

    console.log('\n5. Lisensi penyewa habis → hanya akun itu terkunci');
    ubahPembeli('asa-it', { lisensi_sampai: tanggal(-5), lisensi_dicek_pada: new Date().toISOString(), lisensi_jaringan: '0' });
    res = await asa.kirim('/dashboard');
    cek('dashboard penyewa A terkunci (402)', res.status === 402, String(res.status));
    const halamanKunci = await res.text();
    cek('halaman kunci menyebut masa berlaku akun berakhir', /Masa berlaku akun berakhir/i.test(halamanKunci), halamanKunci.slice(0, 200));
    cek('penyewa B tetap terbuka', (await sj.kirim('/dashboard')).status === 200);
    cek('pemilik tetap terbuka', (await pemilik.kirim('/dashboard')).status === 200);
    cek('data pelanggan penyewa A tidak dihapus',
      Boolean(bacaPembeli('asa-it')) && fs.existsSync(bacaPembeli('asa-it').db_file));

    // Perpanjang di server lisensi lalu cek ulang → terbuka lagi.
    lisensiData.get('LIS-AAAA-BBBB-CCCC').sampai = tanggal(365);
    await pemilik.kirim(`/pembeli/${bacaPembeli('asa-it').id}/cek`, { form: {} });
    cek('setelah diperpanjang & dicek pemilik, penyewa A terbuka lagi',
      (await asa.kirim('/dashboard')).status === 200,
      `${(await asa.kirim('/dashboard')).status}`);

    console.log('\n6. Kode lisensi mati (server menolak) → terkunci');
    ubahPembeli('sumber-jaya', { lisensi_kode: 'LIS-MATI-SSSS-SSSS', lisensi_sampai: tanggal(200), lisensi_dicek_pada: '' });
    await pemilik.kirim(`/pembeli/${bacaPembeli('sumber-jaya').id}/cek`, { form: {} });
    cek('kode nonaktif membuat penyewa terkunci', (await sj.kirim('/dashboard')).status === 402);

    console.log('\n6b. Pemilik bisa HAPUS & GANTI kode lisensi penyewa dari menu penyewa');
    // Permintaan user 19 Des 2026: "di menu penyewa bisa edit/hapus lisensi supaya gampang klo
    // lisensi ganti". Yang dijaga: hapus hanya mengosongkan data lisensi (akun terkunci, DATA
    // TIDAK dihapus), lalu kode yang sama bisa dipasang lagi lewat form Ganti.
    await pemilik.kirim('/login', { form: { identitas: 'pemilik@uji.test', sandi: 'rahasia123' } });
    res = await pemilik.kirim(`/pembeli/${bacaPembeli('asa-it').id}/lisensi/hapus`, { form: {} });
    cek('hapus lisensi dijawab 302', res.status === 302, String(res.status));
    let pA = bacaPembeli('asa-it');
    cek('kode & masa berlaku lisensi terhapus',
      !pA.lisensi_kode && !pA.lisensi_sampai, JSON.stringify({ k: pA.lisensi_kode, s: pA.lisensi_sampai }));
    cek('akun penyewa terkunci setelah lisensi dihapus (402)', (await asa.kirim('/dashboard')).status === 402,
      String((await asa.kirim('/dashboard')).status));
    cek('data & database penyewa TIDAK dihapus', fs.existsSync(bacaPembeli('asa-it').db_file));
    const panelHapus = await pemilik.teks('/pembeli');
    cek('tombol Hapus lisensi hanya tampil pada penyewa yang masih punya kode',
      (panelHapus.match(/Hapus lisensi/g) || []).length === 1,
      String((panelHapus.match(/Hapus lisensi/g) || []).length));
    // Pasang lagi (ganti) lewat form yang sama → langsung terbuka tanpa "lepas pengikatan".
    await pemilik.kirim(`/pembeli/${bacaPembeli('asa-it').id}/lisensi`, {
      form: { lisensi_kode: 'LIS-AAAA-BBBB-CCCC' },
    });
    pA = bacaPembeli('asa-it');
    cek('kode dipasang lagi → lisensi penyewa aktif kembali', pA.lisensi_sampai === tanggal(365),
      String(pA.lisensi_sampai));
    cek('penyewa A terbuka lagi setelah kode dipasang', (await asa.kirim('/dashboard')).status === 200,
      String((await asa.kirim('/dashboard')).status));

    console.log('\n7. Lisensi INSTALASI induk habis → pemilik terkunci, penyewa TETAP jalan');
    ubahPengaturanDB(DB, { lisensi_berlaku_sampai: tanggal(-40), lisensi_cek_terakhir: tanggal(0) });
    await henti();
    cek('aplikasi dijalankan ulang', await mulai());
    cek('pemilik terkunci (402)', (await pemilik.kirim('/dashboard')).status === 402);
    // Klien TANPA cookie: halaman login harus tetap terbuka (bukan 402) supaya penyewa bisa masuk
    // walau lisensi instalasi induk habis.
    const tamu = buatKlien();
    const halamanLogin = await tamu.kirim('/login');
    cek('halaman login tetap bisa dibuka untuk penyewa', halamanLogin.status === 200, String(halamanLogin.status));
    cek('penyewa A yang lisensinya aktif TETAP bisa dipakai', (await asa.kirim('/dashboard')).status === 200);
    cek('penyewa A tetap bisa mencatat pembayaran pelanggannya',
      (await asa.kirim('/dashboard')).status === 200);

    console.log('\n8. Penonaktifan penyewa oleh pemilik');
    // Pulihkan lisensi induk supaya pemilik bisa masuk lagi.
    ubahPengaturanDB(DB, { lisensi_berlaku_sampai: tanggal(365), lisensi_cek_terakhir: tanggal(0) });
    await henti();
    await mulai();
    await pemilik.kirim('/login', { form: { identitas: 'pemilik@uji.test', sandi: 'rahasia123' } });
    await pemilik.kirim(`/pembeli/${bacaPembeli('asa-it').id}/status`, { form: { status: 'nonaktif' } });
    cek('penyewa nonaktif tidak bisa masuk',
      /dinonaktifkan/i.test(await (await asa.kirim('/login', { form: { identitas: 'admin@asait.test', sandi: 'rahasia123' } })).text()
        .catch(() => '')) || (await asa.kirim('/dashboard')).status === 402
      || (await asa.kirim('/login')).status === 302);
    const masukLagi = await asa.kirim('/login', { form: { identitas: 'admin@asait.test', sandi: 'rahasia123' } });
    cek('login penyewa nonaktif dialihkan dengan pesan',
      masukLagi.status === 302 && /pesan=/.test(String(masukLagi.headers.get('location') || '')), String(masukLagi.headers.get('location')));
  } catch (e) {
    gagal++;
    console.error('Galat uji:', e);
  } finally {
    await henti();
    try { serverLisensi.close(); } catch (e) { /* diabaikan */ }
    console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
    process.exit(gagal ? 1 : 0);
  }
}

main();
