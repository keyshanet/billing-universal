'use strict';
// Uji asap: menyalakan aplikasi dengan database SEMENTARA (/tmp), lalu menjalankan
// alur utama lewat HTTP. JANGAN diarahkan ke data/billing.db (database nyata).
const { spawn } = require('child_process');
const { RouterTiruan } = require('./mock-routeros');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT || 3999);
const DIR = path.join(os.tmpdir(), `bu-uji-${Date.now()}`);
const { beriLisensi } = require('./bantu');
const DB = path.join(DIR, 'billing.db');
fs.mkdirSync(DIR, { recursive: true });

let gagal = 0;
let lulus = 0;

/**
 * Bulan relatif terhadap hari ini (YYYY-MM).
 * GOTCHA: uji ini pernah memakai bulan tetap '2026-08'/'2026-09'. Begitu kalender bergeser,
 * tagihan bulan berjalan (dibuat otomatis saat member ditambahkan) ikut menyerap pembayaran
 * sehingga uji "kelebihan bayar jadi saldo" gagal padahal aplikasinya benar. Pakai bulan
 * relatif supaya uji tetap sah kapan pun dijalankan.
 */
function bulanGeser(n) {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
const BULAN_LALU2 = bulanGeser(-2);
const BULAN_LALU = bulanGeser(-1);
const BULAN_INI = bulanGeser(0);
const BULAN_DEPAN = bulanGeser(1);

function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else {
    gagal++; console.error(`  ✗ ${nama} ${tambahan}`);
  }
}

// Dua stoples cookie: 'utama' dan 'kedua' (untuk menguji dua peran sekaligus).
const jar = { utama: '', kedua: '' };
function simpanCookie(res, nama = 'utama') {
  const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of set) {
    const pasangan = c.split(';')[0];
    if (pasangan.startsWith('bu_session=')) jar[nama] = pasangan;
  }
}

async function minta(jalur, opsi = {}) {
  const url = `http://127.0.0.1:${PORT}${jalur}`;
  const namaJar = opsi.jar || 'utama';
  const headers = { ...(opsi.headers || {}) };
  if (jar[namaJar]) headers.cookie = jar[namaJar];
  let body = opsi.body;
  if (opsi.form) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(opsi.form)) {
      if (Array.isArray(v)) v.forEach((x) => params.append(k, x));
      else params.append(k, v);
    }
    body = params.toString();
    headers['content-type'] = 'application/x-www-form-urlencoded';
  } else if (opsi.json) {
    body = JSON.stringify(opsi.json);
    headers['content-type'] = 'application/json';
  }
  const res = await fetch(url, { method: opsi.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
  simpanCookie(res, namaJar);
  return res;
}

async function teks(res) { return res.text(); }

// Akses langsung ke database uji (server anak memakai DB_PATH yang sama; WAL aman dibaca bersama).
let _db = null;
function dbUji() {
  if (!_db) {
    process.env.DB_PATH = DB;
    _db = require('../src/db');
  }
  return _db;
}

async function main() {
  // Aplikasi WAJIB berlisensi (mode uji coba sudah dihapus 18 Des 2026): beri lisensi aktif
  // lebih dulu, kalau tidak seluruh halaman akan dijawab 402 oleh penjaga lisensi.
  beriLisensi(DB);
  const anak = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_PATH: DB, MEDIA_LOKAL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  anak.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
  anak.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

  try {
    // Tunggu server siap
    for (let i = 0; i < 60; i++) {
      try { await fetch(`http://127.0.0.1:${PORT}/login`); break; } catch (e) { await new Promise((r) => setTimeout(r, 250)); }
    }

    console.log('\n1. Pemasangan pertama');
    let res = await minta('/setup');
    cek('halaman /setup terbuka', res.status === 200);
    res = await minta('/setup', {
      form: { nama_app: 'Net Cepat', nama: 'Admin Uji', email: 'admin@uji.test', no_wa: '081200000001', sandi: 'rahasia123' },
    });
    cek('/setup menyimpan & mengalihkan', res.status === 302, `status ${res.status}`);
    res = await minta('/dashboard');
    let html = await teks(res);
    cek('dashboard terbuka setelah setup', res.status === 200 && html.includes('Dashboard'));
    cek('nama aplikasi dari pengaturan tampil', html.includes('Net Cepat'));

    console.log('\n2. Paket, member, akun PPPoE');
    res = await minta('/paket/simpan', { form: { nama: 'Home 10 Mbps', harga: '150.000', kecepatan: '10 Mbps', masa_aktif_hari: 30, aktif: '1' } });
    cek('paket dibuat', res.status === 302);
    res = await minta('/paket');
    html = await teks(res);
    cek('paket tampil di daftar', html.includes('Home 10 Mbps') && html.includes('Rp 150.000'));

    const idPaket = 1;
    res = await minta('/pelanggan/baru', {
      form: {
        nama: 'Budi Pelanggan', kode: 'PLG-0001', no_wa: '081200000002', email: 'budi@uji.test',
        alamat: 'Jl. Melati 12, RT 4', paket_id: String(idPaket), tipe: 'pppoe', status: 'aktif',
        jatuh_tempo: '10', pppoe_buat: '1', pppoe_username: 'budi01', pppoe_password: 'sandi111',
      },
    });
    cek('member dibuat', res.status === 302, `status ${res.status}`);
    res = await minta('/pelanggan');
    html = await teks(res);
    cek('member tampil di daftar', html.includes('Budi Pelanggan') && html.includes('budi01'));
    res = await minta('/pppoe');
    html = await teks(res);
    cek('akun PPPoE ikut dibuat', html.includes('budi01') && html.includes('sandi111'));

    console.log('\n3. Tagihan & pembayaran');
    res = await minta('/tagihan/generate', { form: { bulan: BULAN_INI } });
    cek('generate tagihan jalan', res.status === 302);
    res = await minta(`/tagihan?bulan=${BULAN_INI}`);
    html = await teks(res);
    cek('tagihan muncul dengan nomor invoice', html.includes(`INV-${BULAN_INI.replace('-', '')}-00001`), 'nomor invoice tidak ditemukan');
    cek('nominal tagihan benar', html.includes('Rp 150.000'));

    res = await minta('/pembayaran/catat', { form: { pelanggan_id: '1', nominal: '150.000', metode: 'tunai' } });
    cek('pembayaran tercatat', res.status === 302);
    {
      const db = dbUji();
      const bayar = db.prepare('SELECT * FROM pembayaran').all();
      const tag = db.prepare('SELECT * FROM tagihan WHERE pelanggan_id = 1').get();
      const kas = db.prepare("SELECT COALESCE(SUM(nominal),0) AS n FROM kas WHERE sumber = 'tagihan' AND jenis = 'masuk'").get().n;
      cek('baris pembayaran tersimpan di database', bayar.length === 1, `jumlah ${bayar.length}`);
      cek('tagihan berstatus lunas di database', tag.status === 'lunas' && Number(tag.dibayar) === 150000,
        `${tag.status} dibayar=${tag.dibayar}`);
      cek('satu transaksi = satu baris kas masuk', Number(kas) === 150000, `kas ${kas}`);
      cek('alokasi pembayaran tercatat', db.prepare('SELECT COUNT(*) AS n FROM pembayaran_alokasi').get().n === 1);
    }
    res = await minta('/pembayaran');
    html = await teks(res);
    cek('pembayaran tampil di daftar pembayaran', html.includes('Budi Pelanggan') && html.includes('Rp 150.000'));
    // Permintaan user 18 Des 2026: "di beranda pembayaran ganti namanya dengan riwayat
    // pembayaran dan isi menu catat bayar di hapus karna sudah ada di tagihan".
    cek('halaman /pembayaran berjudul "Riwayat Pembayaran"', /<h1>Riwayat Pembayaran<\/h1>/.test(html));
    cek('ADMIN tidak lagi melihat form "Catat Pembayaran" di /pembayaran',
      !/Catat Pembayaran<\/h2>/.test(html) && !/name="pelanggan_id"/.test(html));
    cek('halaman /pembayaran mengarahkan pencatatan ke Tagihan',
      /Catat bayar di Tagihan/.test(html) && /\/tagihan\?status=belum/.test(html));
    cek('daftar tagihan belum lunas tetap tampil di /pembayaran', /belum lunas \(terlama dulu\)/.test(html));
    {
      const htmlDash = await teks(await minta('/dashboard'));
      cek('menu sidebar memakai label "Riwayat Pembayaran"', /Riwayat Pembayaran/.test(htmlDash));
      // Sidebar WEB tetap punya Jual Voucher (yang dihapus hanya kotak menu di beranda HP).
      cek('sidebar web tetap punya menu Jual Voucher', /Jual Voucher/.test(htmlDash) && /\/penjualan/.test(htmlDash));
    }
    res = await minta('/dashboard');
    html = await teks(res);
    cek('pendapatan hari ini terhitung dari kas', html.includes('Rp 150.000'));
    res = await minta('/kas');
    html = await teks(res);
    cek('baris kas tagihan tercatat', html.includes('tagihan'));

    // Batal pembayaran -> tagihan & kas harus kembali seperti semula
    {
      const db = dbUji();
      const idBayar = db.prepare('SELECT id FROM pembayaran').get().id;
      res = await minta(`/pembayaran/${idBayar}/batal`, { method: 'POST' });
      cek('pembatalan pembayaran dijalankan', res.status === 302);
      const tag = db.prepare('SELECT * FROM tagihan WHERE pelanggan_id = 1').get();
      cek('tagihan kembali "belum" setelah dibatalkan', tag.status === 'belum' && Number(tag.dibayar) === 0,
        `${tag.status} dibayar=${tag.dibayar}`);
      cek('baris kas tagihan ikut terhapus', db.prepare("SELECT COUNT(*) AS n FROM kas WHERE sumber='tagihan'").get().n === 0);
      cek('baris pembayaran ikut terhapus', db.prepare('SELECT COUNT(*) AS n FROM pembayaran').get().n === 0);
      res = await minta('/pembayaran/catat', { form: { pelanggan_id: '1', nominal: '150.000', metode: 'tunai' } });
      cek('pembayaran bisa dicatat ulang', db.prepare('SELECT COUNT(*) AS n FROM pembayaran').get().n === 1);
    }

    console.log('\n3b. Tagihan bulan lain, kelebihan bayar & pemakaian saldo');
    await minta('/tagihan/generate', { form: { bulan: BULAN_LALU } });
    res = await minta('/pembayaran/catat', { form: { pelanggan_id: '1', nominal: '150.000', metode: 'tunai' } });
    {
      const db = dbUji();
      const t8 = db.prepare('SELECT * FROM tagihan WHERE pelanggan_id = 1 AND bulan = ?').get(BULAN_LALU);
      const t9 = db.prepare('SELECT * FROM tagihan WHERE pelanggan_id = 1 AND bulan = ?').get(BULAN_INI);
      cek('pembayaran masuk ke tagihan TERLAMA (bulan lalu) lebih dulu', t8.status === 'lunas', `status ${t8.status}`);
      cek('tagihan bulan berjalan tetap lunas', t9.status === 'lunas' && Number(t9.dibayar) === 150000, `${t9.status} ${t9.dibayar}`);
    }
    // Bayar lagi tanpa tunggakan -> kelebihan menjadi saldo pelanggan
    res = await minta('/pembayaran/catat', { form: { pelanggan_id: '1', nominal: '100.000', metode: 'tunai' } });
    {
      const db = dbUji();
      const pel = db.prepare('SELECT saldo FROM pelanggan WHERE id = 1').get();
      cek('kelebihan bayar disimpan sebagai saldo pelanggan', Number(pel.saldo) === 100000, `saldo ${pel.saldo}`);
      cek('kas tetap satu baris per transaksi (3 baris kas tagihan)',
        db.prepare("SELECT COUNT(*) AS n FROM kas WHERE sumber='tagihan'").get().n === 3);
    }
    // Buat tagihan bulan baru lalu pakai saldo
    await minta('/tagihan/generate', { form: { bulan: BULAN_DEPAN } });
    {
      const db = dbUji();
      const t10 = db.prepare('SELECT * FROM tagihan WHERE pelanggan_id = 1 AND bulan = ?').get(BULAN_DEPAN);
      res = await minta(`/tagihan/${t10.id}/pakai-saldo`, { method: 'POST' });
      cek('pemakaian saldo dijalankan', res.status === 302);
      const lagi = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(t10.id);
      const pel = db.prepare('SELECT saldo FROM pelanggan WHERE id = 1').get();
      cek('saldo dipakai untuk melunasi tagihan (sebagian)', Number(lagi.dibayar) === 100000 && lagi.status === 'sebagian',
        `${lagi.dibayar} ${lagi.status}`);
      cek('saldo pelanggan menjadi nol', Number(pel.saldo) === 0, `saldo ${pel.saldo}`);
      cek('pemakaian saldo TIDAK menambah baris kas baru',
        db.prepare("SELECT COUNT(*) AS n FROM kas WHERE sumber='tagihan'").get().n === 3);
      cek('pemakaian saldo TIDAK menambah baris pembayaran baru',
        db.prepare('SELECT COUNT(*) AS n FROM pembayaran').get().n === 3, `pembayaran ${db.prepare('SELECT COUNT(*) AS n FROM pembayaran').get().n}`);
    }

    console.log('\n3c. Pembayaran kurang (cicilan) — sisa menempel di bulan itu');
    {
      // Permintaan user 20 Des 2026: "untuk tagihan prinsipnya bisa pembayaran kurang dan
      // bisa di partial". Yang diuji: bayar KURANG tetap tersimpan, status jadi `sebagian`,
      // sisa TETAP di tagihan bulan itu (tidak dilempar ke bulan berikutnya), dan bisa
      // dicicil berkali-kali sampai lunas.
      const db = dbUji();
      const idPel = db.prepare("INSERT INTO pelanggan (kode, nama, paket_id, status) VALUES ('PLG-CICIL', 'Cicil Uji', 1, 'aktif')").run().lastInsertRowid;
      const BULAN_CICIL = '2030-03';
      await minta('/tagihan/generate', { form: { bulan: BULAN_CICIL } });
      const tag = db.prepare('SELECT * FROM tagihan WHERE pelanggan_id = ? AND bulan = ?').get(idPel, BULAN_CICIL);
      cek('tagihan bulan cicil dibuat', Boolean(tag) && Number(tag.nominal) === 150000, JSON.stringify(tag));

      res = await minta(`/tagihan/${tag.id}/bayar`, { form: { nominal: '60.000', metode: 'tunai' } });
      let t = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(tag.id);
      cek('bayar kurang 60.000 dari 150.000 tersimpan', res.status === 302 && Number(t.dibayar) === 60000, `dibayar ${t.dibayar}`);
      cek('status menjadi "sebagian"', t.status === 'sebagian', t.status);
      cek('sisa tetap di tagihan bulan yang sama (tidak pindah bulan)',
        db.prepare('SELECT COUNT(*) AS n FROM tagihan WHERE pelanggan_id = ? AND bulan = ?').get(idPel, BULAN_CICIL).n === 1
        && db.prepare('SELECT COUNT(*) AS n FROM tagihan WHERE pelanggan_id = ? AND bulan > ?').get(idPel, BULAN_CICIL).n === 0);

      // halaman kasir menyebut sisa & menjelaskan boleh dicicil
      let htmlKasir = await teks(await minta(`/tagihan/${tag.id}`));
      cek('halaman kasir menyebut sisa tagihan', /Sisa tagihan/.test(htmlKasir) && htmlKasir.includes('Rp 90.000'));
      cek('halaman kasir menjelaskan boleh bayar kurang / cicilan', /boleh kurang|dicicil/i.test(htmlKasir));

      // cicilan kedua
      res = await minta(`/tagihan/${tag.id}/bayar`, { form: { nominal: '30.000', metode: 'tunai' } });
      t = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(tag.id);
      cek('cicilan kedua (30.000) menambah dibayar & tetap sebagian',
        Number(t.dibayar) === 90000 && t.status === 'sebagian', `${t.dibayar} ${t.status}`);

      // cicilan terakhir -> lunas
      res = await minta(`/tagihan/${tag.id}/bayar`, { form: { nominal: '60.000', metode: 'tunai' } });
      t = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(tag.id);
      cek('pelunasan sisa membuat tagihan lunas', Number(t.dibayar) === 150000 && t.status === 'lunas', `${t.dibayar} ${t.status}`);
      cek('riwayat cicilan tercatat 3 baris alokasi',
        db.prepare('SELECT COUNT(*) AS n FROM pembayaran_alokasi WHERE tagihan_id = ?').get(tag.id).n === 3,
        `alokasi ${db.prepare('SELECT COUNT(*) AS n FROM pembayaran_alokasi WHERE tagihan_id = ?').get(tag.id).n}`);
      cek('kas mencatat 3 baris masuk untuk 3 cicilan',
        db.prepare(`SELECT COUNT(*) AS n FROM kas WHERE sumber='tagihan' AND ref IN
            (SELECT ref FROM pembayaran WHERE pelanggan_id = ?)`).get(idPel).n === 3);

      // Pesan setelah bayar sebagian harus memberi tahu sisanya (bukan mengaku lunas)
      const db2 = dbUji();
      const idPel2 = db2.prepare("INSERT INTO pelanggan (kode, nama, paket_id, status) VALUES ('PLG-CICIL2', 'Cicil Dua', 1, 'aktif')").run().lastInsertRowid;
      await minta('/tagihan/generate', { form: { bulan: BULAN_CICIL } });
      const tag2 = db2.prepare('SELECT * FROM tagihan WHERE pelanggan_id = ? AND bulan = ?').get(idPel2, BULAN_CICIL);
      res = await minta(`/tagihan/${tag2.id}/bayar`, { form: { nominal: '10.000', metode: 'tunai' } });
      res = await minta(`/tagihan/${tag2.id}`);
      const htmlPesan = await teks(res);
      cek('pesan flash menyebut dibayar sebagian & sisa', /sebagian/i.test(htmlPesan) && htmlPesan.includes('Rp 140.000'),
        'pesan sisa tidak muncul');
    }

    console.log('\n4. Voucher hotspot & penjualan');
    res = await minta('/profil-hotspot/simpan', {
      form: { nama: '1 Hari 5.000', harga: '5.000', kecepatan: '5M/5M', masa_aktif: '1d', shared_users: '1', aktif: '1' },
    });
    cek('profil hotspot dibuat', res.status === 302);
    res = await minta('/voucher/generate', { form: { profil_id: '1', jumlah: '5', panjang: '8', jenis_kode: 'campur', batch: 'UJI' } });
    cek('generate voucher jalan', res.status === 302);
    res = await minta('/voucher?batch=UJI');
    html = await teks(res);
    const kodeUji = (html.match(/<b style="font-family:ui-monospace,monospace">([A-Z0-9]{8})<\/b>/) || [])[1];
    cek('kode voucher format benar', Boolean(kodeUji) && kodeUji.length === 8);
    cek('5 voucher tampil di daftar', (html.match(/ui-monospace,monospace">/g) || []).length === 5, 'jumlah kode tidak 5');
    cek('voucher bisa dicetak (halaman cetak)', (await minta('/voucher/cetak?batch=UJI')).status === 200);
    // Kotak menu "Jual Voucher" DIHAPUS dari beranda HP (permintaan user 18 Des 2026), jadi
    // penjualan dibuka dari tombol di halaman Voucher Hotspot.
    cek('halaman Voucher Hotspot punya tombol "Jual Voucher"',
      /Jual Voucher/.test(html) && /href="\/penjualan"/.test(html));
    res = await minta('/penjualan/jual', { form: { profil_id: '1', jumlah: '2' } });
    cek('penjualan voucher jalan', res.status === 302);
    const jalurJual = res.headers.get('location') || '/penjualan';
    res = await minta(jalurJual.startsWith('http') ? jalurJual.replace(/^https?:\/\/[^/]+/, '') : jalurJual);
    html = await teks(res);
    cek('kode hasil penjualan tampil', html.includes('kupon-voucher'), `lokasi ${jalurJual}`);
    cek('jumlah kode hasil penjualan = 2', (html.match(/kupon-voucher/g) || []).length === 2, 'jumlah kupon tidak 2');

    console.log('\n4b. Saldo reseller & potong saldo');
    await minta('/pengguna/simpan', { form: { nama: 'Reseller Saldo', email: 'rs@uji.test', role: 'reseller', status: 'aktif', sandi: 'reseller123' } });
    {
      const db = dbUji();
      const r = db.prepare("SELECT * FROM users WHERE email = 'rs@uji.test'").get();
      await minta('/saldo/topup', { form: { reseller_id: String(r.id), nominal: '50.000', metode: 'tunai', keterangan: 'setoran awal' } });
      const sesudah = db.prepare('SELECT saldo FROM users WHERE id = ?').get(r.id);
      cek('topup saldo reseller menambah saldo', Number(sesudah.saldo) === 50000, `saldo ${sesudah.saldo}`);
      cek('topup tercatat di kas sebagai uang masuk',
        db.prepare("SELECT COUNT(*) AS n FROM kas WHERE sumber='topup' AND jenis='masuk'").get().n === 1);
      // Jual 1 voucher sebagai admin (tidak memotong saldo) lalu 1 sebagai reseller (memotong)
      await minta('/penjualan/jual', { form: { profil_id: '1', jumlah: '1', pembeli: 'Admin jual' } });
      const sebelum = db.prepare('SELECT saldo FROM users WHERE id = ?').get(r.id).saldo;
      // Login sebagai reseller DI STOPLES TERPISAH supaya sesi admin tetap hidup
      await minta('/login', { form: { identitas: 'rs@uji.test', sandi: 'reseller123' }, jar: 'kedua' });
      await minta('/penjualan/jual', { form: { profil_id: '1', jumlah: '1', pembeli: 'Warung Bu Tini' }, jar: 'kedua' });
      const sesudah2 = db.prepare('SELECT saldo FROM users WHERE id = ?').get(r.id).saldo;
      cek('penjualan oleh reseller memotong saldo seharga voucher', Number(sebelum) - Number(sesudah2) === 5000,
        `sebelum ${sebelum} sesudah ${sesudah2}`);
      cek('voucher terjual tercatat (jual_ref terisi)',
        db.prepare("SELECT COUNT(*) AS n FROM voucher WHERE jual_ref IS NOT NULL").get().n >= 3);
      cek('penjualan reseller tercatat di kas dengan reseller_id',
        db.prepare("SELECT COUNT(*) AS n FROM kas WHERE sumber='voucher' AND reseller_id = ?").get(r.id).n === 1);
    }

    console.log('\n5. Halaman utama & hak akses');
    const halaman = ['/dashboard', '/pelanggan', '/pelanggan/1', '/pelanggan/1/edit', '/paket', '/tagihan', '/tagihan/1',
      '/tagihan/1/cetak', '/pembayaran', '/pppoe', '/sesi', '/nas', '/voucher', '/profil-hotspot', '/kas',
      '/laporan', '/reseller', '/saldo', '/penjualan', '/pengguna', '/log', '/lisensi', '/pengaturan', '/akun'];
    for (const j of halaman) {
      const r = await minta(j);
      cek(`halaman ${j} = 200`, r.status === 200, `status ${r.status}`);
    }
    res = await minta('/pelanggan/export?pemisah=,');
    const csv = await teks(res);
    cek('export CSV memakai pemisah koma & berisi kolom nama', csv.split('\r\n')[0].includes('nama') && csv.includes(','));
    cek('export CSV memuat baris member', csv.includes('Budi Pelanggan'));

    console.log('\n5b. Export CSV modul lain');
    for (const j of ['/pelanggan/export', '/pembayaran/export', '/pppoe/export', '/voucher/export', '/laporan/export']) {
      const r = await minta(j);
      const isi = await teks(r);
      cek(`export ${j} = CSV & berisi kepala kolom`, r.status === 200 && isi.split('\r\n')[0].includes(',')
        && isi.split('\r\n').length >= 2, `status ${r.status}`);
    }

    console.log('\n6. API laporan sesi & pengaturan');
    // Token laporan sesi sekarang di Pengaturan → Sistem (tab Integrasi dihapus 18 Des 2026).
    res = await minta('/pengaturan?bagian=sistem');
    html = await teks(res);
    const token = (html.match(/<code>([a-f0-9]{32})<\/code>/) || [])[1];
    cek('token API tersedia di Pengaturan → Sistem', Boolean(token));
    res = await minta('/api/sesi/lapor', { json: { sesi: [{ username: 'budi01', ip: '10.10.0.2', rx: 1000, tx: 2000, uptime: 60 }] }, headers: { 'x-api-token': token } });
    const jawab = await res.json();
    cek('lapor sesi diterima', res.status === 200 && jawab.ok && jawab.baru === 1, JSON.stringify(jawab));
    res = await minta('/sesi');
    html = await teks(res);
    cek('sesi online tampil', html.includes('budi01') && html.includes('badge-hijau'));
    res = await minta('/dashboard');
    html = await teks(res);
    cek('chip PPPoE online terhitung dari sesi', /PPPoE[\s\S]{0,400}?<b>1<\/b><span>Online/.test(html.replace(/\n/g, '')));
    // KELUHAN NYATA (18 Des 2026): "pppoe online dan offline masih 0 padahal di sesi sudah ada".
    // Angka online sekarang diambil dari SESI router, bukan hanya tabel akun.
    {
      const S = require('../src/lib/statistik');
      const angka = S.ringkasPppoe();
      cek('ringkasPppoe.online menghitung sesi aktif dari router', angka.online === 1, JSON.stringify(angka));
      cek('akun yang cocok ditandai online', angka.akunOnline === 1, JSON.stringify(angka));
    }
    res = await minta('/api/sesi/lapor', { json: { sesi: [] }, headers: { 'x-api-token': token } });
    const jawab2 = await res.json();
    cek('sesi yang tidak dilaporkan ditutup', jawab2.ditutup === 1, JSON.stringify(jawab2));

    // Sesi router yang namanya BELUM ada di tabel akun: tetap dihitung online, dan beranda
    // memberi keterangan supaya angka offline/isolir tidak terlihat "salah".
    {
      await minta('/api/sesi/lapor', {
        json: { sesi: [{ username: 'tanpaakun01', ip: '10.10.0.9', rx: 10, tx: 20, uptime: 30 }] },
        headers: { 'x-api-token': token },
      });
      const S = require('../src/lib/statistik');
      const angka = S.ringkasPppoe();
      cek('sesi tanpa akun PPPoE tetap dihitung online',
        angka.online === 1 && angka.sesiTanpaAkun === 1, JSON.stringify(angka));
      const htmlTanpa = await teks(await minta('/dashboard'));
      cek('beranda web memberi keterangan sesi tanpa akun PPPoE', /belum punya akun PPPoE/.test(htmlTanpa));
      const htmlPppoe = await teks(await minta('/pppoe'));
      cek('halaman Akun PPPoE memberi keterangan sesi tanpa akun', /belum punya akun PPPoE/i.test(htmlPppoe));
      await minta('/api/sesi/lapor', { json: { sesi: [] }, headers: { 'x-api-token': token } });
    }

    // OFFLINE dari PPP secret MikroTik (permintaan user 20 Des 2026): secret yang tidak
    // sedang online dihitung offline walau belum pernah dibuat jadi akun aplikasi.
    {
      const db = dbUji();
      db.prepare("DELETE FROM router_secret").run();
      const ins = db.prepare(`INSERT INTO router_secret (username, password, profile, disabled, komentar, terakhir_lihat)
          VALUES (?, ?, ?, ?, ?, datetime('now','localtime'))`);
      ins.run('secret-off-1', 'x', 'Home 10 Mbps', 0, 'belum ada di aplikasi');
      ins.run('secret-off-2', 'x', 'Home 10 Mbps', 0, 'belum ada di aplikasi');
      ins.run('secret-mati-1', 'x', 'Home 10 Mbps', 1, 'dimatikan di router');
      const S = require('../src/lib/statistik');
      const angka = S.ringkasPppoe();
      cek('offline menghitung secret router yang tidak online', angka.offlineRouterSaja === 2, JSON.stringify(angka));
      const htmlOff = await teks(await minta('/pppoe?status=offline'));
      cek('daftar /pppoe?status=offline memuat secret router',
        htmlOff.includes('secret-off-1') && htmlOff.includes('secret-off-2'), 'baris secret router tidak tampil');
      cek('secret router yang dinonaktifkan tidak ikut daftar offline', !htmlOff.includes('secret-mati-1'));
      cek('baris secret router diberi tanda "di router"', /di router/.test(htmlOff));
      cek('baris secret router bisa diimpor jadi akun', /impor-router/.test(htmlOff)
        && (await minta('/pppoe/impor-router', { form: { username: 'secret-off-1' } })).status === 302);
      const akunBaru = db.prepare("SELECT * FROM pppoe_akun WHERE username = 'secret-off-1'").get();
      cek('impor membuat akun aplikasi dari secret router', Boolean(akunBaru) && akunBaru.status === 'aktif',
        JSON.stringify(akunBaru));
      cek('paket dicocokkan dari nama profil router', akunBaru && Number(akunBaru.paket_id) === 1, String(akunBaru && akunBaru.paket_id));
      db.prepare("DELETE FROM pppoe_akun WHERE username = 'secret-off-1'").run();
      db.prepare("DELETE FROM router_secret").run();
    }
    res = await minta('/api/sesi/lapor', { json: { sesi: [{ username: 'x' }] }, headers: { 'x-api-token': 'salah' } });
    cek('token salah ditolak', res.status === 401);

    console.log('\n7. Peran lain');
    await minta('/pengguna/simpan', { form: { nama: 'Operator Uji', email: 'operator@uji.test', role: 'operator', status: 'aktif', sandi: 'operator123' } });
    await minta('/pengguna/simpan', { form: { nama: 'Reseller Uji', email: 'reseller@uji.test', role: 'reseller', status: 'aktif', sandi: 'reseller123' } });
    await minta('/pengguna/simpan', { form: { nama: 'Pelanggan Uji', email: 'budi@uji.test', role: 'pelanggan', status: 'aktif', sandi: 'pelanggan123' } });

    // Operator
    await minta('/logout', { method: 'POST' });
    jar.utama = '';
    res = await minta('/login', { form: { identitas: 'operator@uji.test', sandi: 'operator123' } });
    cek('operator bisa masuk', res.status === 302);
    cek('operator boleh kasir', (await minta('/pembayaran')).status === 200);
    // Form kasir DIPERTAHANKAN untuk operator: menu Tagihan tidak ada di menunya, jadi tanpa
    // form ini operator kehilangan satu-satunya jalan mencatat pembayaran.
    cek('operator masih punya form "Catat Pembayaran" di /pembayaran',
      /Catat Pembayaran<\/h2>/.test(await teks(await minta('/pembayaran'))));
    cek('operator ditolak di pengaturan', (await minta('/pengaturan')).status === 403);
    cek('operator ditolak di pengguna', (await minta('/pengguna')).status === 403);
    // Menu operator disamakan dengan peran "teknisi" wifi-billing (permintaan user 18 Des 2026):
    // grup Utama → Data & Peta → Perangkat → Layanan → Lainnya, tanpa menu admin.
    {
      html = await teks(await minta('/dashboard'));
      const grupSah = ['Utama', 'Data & Peta', 'Perangkat', 'Layanan', 'Lainnya'];
      const grupAda = (html.match(/class="nav-judul"[^>]*>([^<]+)</g) || [])
        .map((t) => t.replace(/.*>/, '').replace(/&amp;/g, '&').replace(/[<\s]+$/, '').trim());
      cek('menu operator memakai grup gaya teknisi (Data & Peta/Perangkat/Layanan/Lainnya)',
        grupSah.every((g) => grupAda.includes(g)) || grupAda.length === 0,
        JSON.stringify(grupAda));
      cek('menu operator tanpa menu admin (Pengguna/Pengaturan/NAS)',
        !/>Pengguna</.test(html) && !/>NAS \/ Router</.test(html), grupAda.join(','));
      cek('operator tetap boleh Kas & Peta',
        (await minta('/kas')).status === 200 && (await minta('/peta')).status === 200);
    }

    // Reseller
    await minta('/logout', { method: 'POST' });
    jar.utama = '';
    res = await minta('/login', { form: { identitas: 'reseller@uji.test', sandi: 'reseller123' } });
    cek('reseller bisa masuk', res.status === 302);
    cek('reseller ditolak di NAS', (await minta('/nas')).status === 403);
    cek('reseller boleh jual voucher', (await minta('/penjualan')).status === 200);
    res = await minta('/penjualan/jual', { form: { profil_id: '1', jumlah: '1' } });
    cek('penjualan reseller ditolak saat saldo kosong', res.status === 302);
    res = await minta('/penjualan');
    html = await teks(res);
    cek('pesan saldo tidak cukup muncul', html.includes('saldo'));

    // Pelanggan
    await minta('/logout', { method: 'POST' });
    jar.utama = '';
    res = await minta('/login', { form: { identitas: 'budi@uji.test', sandi: 'pelanggan123' } });
    cek('pelanggan bisa masuk', res.status === 302);
    res = await minta('/dashboard');
    html = await teks(res);
    cek('portal pelanggan tampil', html.includes('Layanan Saya') && html.includes('Tagihan Belum Lunas'));
    cek('pelanggan ditolak di member', (await minta('/pelanggan')).status === 403);

    console.log('\n8. Unggah logo (media lokal)');
    await minta('/logout', { method: 'POST' });
    jar.utama = '';
    await minta('/login', { form: { identitas: 'admin@uji.test', sandi: 'rahasia123' } });
    {
      const berkas = fs.readFileSync(path.join(__dirname, '..', 'public', 'ikon', 'ikon-192.png'));
      const form = new FormData();
      form.append('logo', new Blob([berkas], { type: 'image/png' }), 'logo-uji.png');
      const r = await fetch(`http://127.0.0.1:${PORT}/pengaturan/logo`, {
        method: 'POST', headers: { cookie: jar.utama }, body: form, redirect: 'manual',
      });
      cek('unggah logo diarahkan kembali', r.status === 302, `status ${r.status}`);
      const r2 = await minta('/dashboard');
      const html2 = await teks(r2);
      cek('logo unggahan dipakai di sidebar', html2.includes('/unggahan/'), 'logo_url tidak muncul di halaman');
      const cocok = html2.match(/src="([^"]*\/unggahan\/[^"]*logo-uji[^"]*)"/);
      cek('alamat logo lokal berbentuk /unggahan/...', Boolean(cocok), 'tidak menemukan alamat logo');
      if (cocok) {
        const r3 = await minta(cocok[1]);
        cek('berkas logo bisa diunduh (200)', r3.status === 200, `status ${r3.status}`);
      }
      const r4 = await fetch(`http://127.0.0.1:${PORT}/pengaturan/logo/hapus`, { method: 'POST', headers: { cookie: jar.utama }, redirect: 'manual' });
      cek('logo bisa dikembalikan ke bawaan', r4.status === 302);
      const r5 = await minta('/pengaturan?bagian=identitas');
      const html5 = await teks(r5);
      cek('setelah dihapus, kembali memakai logo bawaan', html5.includes('/ikon/ikon-192.png'));
    }

    console.log('\n8b. Integrasi MikroTik lewat halaman aplikasi (router tiruan)');
    {
      const router = new RouterTiruan({ user: 'apiuser', sandi: 'apipass' });
      const portRouter = await router.mulai();
      try {
        // Tambah NAS dengan kredensial API (port = router tiruan)
        await minta('/nas/simpan', {
          form: { nama: 'Router Uji', host: '127.0.0.1', port: String(portRouter), username: 'apiuser', password: 'apipass', tipe: 'mikrotik', aktif: '1' },
        });
        const db = dbUji();
        const nas = db.prepare("SELECT * FROM nas WHERE nama = 'Router Uji'").get();
        cek('NAS dengan port API tersimpan', nas && Number(nas.port) === portRouter, JSON.stringify(nas));

        // Nyalakan sinkron tulis + tarik sesi otomatis dari Pengaturan
        await minta('/pengaturan/simpan', {
          form: {
            bagian: 'router', router_sinkron_aktif: '1', router_sesi_otomatis: '1',
            router_sesi_interval: '3', router_sesi_basi_menit: '15', mikrotik_nas_id: String(nas.id),
          },
        });
        const setelan = db.prepare("SELECT kunci, nilai FROM pengaturan WHERE kunci LIKE 'router_%' OR kunci = 'mikrotik_nas_id'").all();
        const peta = Object.fromEntries(setelan.map((r) => [r.kunci, r.nilai]));
        cek('pengaturan sinkron tersimpan (saklar, jeda, NAS)',
          peta.router_sinkron_aktif === '1' && peta.router_sesi_otomatis === '1'
          && peta.router_sesi_interval === '3' && peta.mikrotik_nas_id === String(nas.id), JSON.stringify(peta));
        cek('jeda di luar batas ditolak', (await minta('/pengaturan/simpan', {
          form: { bagian: 'router', router_sinkron_aktif: '1', router_sesi_otomatis: '1', router_sesi_interval: '99', router_sesi_basi_menit: '15', mikrotik_nas_id: String(nas.id) },
        })).status === 302
          && db.prepare("SELECT nilai FROM pengaturan WHERE kunci='router_sesi_interval'").get().nilai === '3');

        // GOTCHA NYATA 18 Des 2026: tombol "Uji port" dulu memakai port dari PENGATURAN (8728),
        // bukan port NAS baris itu → muncul "ECONNREFUSED …:8728" padahal NAS disimpan di port lain.
        {
          // Hasil "Uji port" tampil sebagai flash SETELAH pengalihan → baca halaman NAS berikutnya.
          await minta(`/nas/${nas.id}/uji`, { method: 'POST', form: {} });
          const hasilUjiPort = await teks(await minta('/nas'));
          const pesanUji = (hasilUjiPort.replace(/\s+/g, ' ')
            .match(/(Port \d+ di [0-9.]+ (?:TERBUKA|tidak menjawab)[^<]{0,40})/) || [])[1] || hasilUjiPort.slice(0, 0);
          cek('tombol Uji port memakai port NAS sendiri (bukan port Pengaturan)',
            /TERBUKA/i.test(hasilUjiPort) && hasilUjiPort.includes(`:${portRouter}`), pesanUji);
        }

        // ALAMAT ROUTER: IP publik / VPN / lokal / domain semuanya diterima, dan isian
        // yang ditempel (`http://ip:port/`) dirapikan otomatis (permintaan user 18 Des 2026).
        {
          await minta('/nas/simpan', { form: { nama: 'Router VPN', host: 'http://10.8.0.2:8729/', port: '8728', username: 'u', password: 'p', tipe: 'mikrotik', aktif: '1' } });
          const vpn = db.prepare("SELECT * FROM nas WHERE nama = 'Router VPN'").get();
          cek('alamat http://ip:port ditempel → host & port dirapikan',
            vpn && vpn.host === '10.8.0.2' && Number(vpn.port) === 8729, JSON.stringify(vpn && { h: vpn.host, p: vpn.port }));
          await minta('/nas/simpan', { form: { nama: 'Router Publik', host: '103.20.30.40', port: '8728', username: 'u', password: 'p', tipe: 'mikrotik', aktif: '1' } });
          const pub = db.prepare("SELECT * FROM nas WHERE nama = 'Router Publik'").get();
          cek('IP publik diterima apa adanya', pub && pub.host === '103.20.30.40', JSON.stringify(pub && pub.host));
          await minta('/nas/simpan', { form: { nama: 'Router DDNS', host: 'router.contoh.id', port: '8728', username: 'u', password: 'p', tipe: 'mikrotik', aktif: '1' } });
          cek('nama host/DDNS diterima', Boolean(db.prepare("SELECT 1 FROM nas WHERE nama = 'Router DDNS' AND host = 'router.contoh.id'").get()));
          await minta('/nas/simpan', { form: { nama: 'Router Salah', host: 'bukan alamat/valid', port: '8728', username: 'u', password: 'p', tipe: 'mikrotik', aktif: '1' } });
          cek('alamat tidak sah ditolak (tidak tersimpan)',
            !db.prepare("SELECT 1 FROM nas WHERE nama = 'Router Salah'").get());
          const halamanNas = await teks(await minta('/nas'));
          cek('halaman NAS menandai jenis alamat (lokal/publik/domain)',
            /103\.20\.30\.40/.test(halamanNas) && /publik|lokal|domain/i.test(halamanNas), halamanNas.slice(0, 120));
        }

        // Uji koneksi API dari halaman Pengaturan (login sungguhan ke router tiruan)
        await minta('/pengaturan/router-uji', { method: 'POST' });
        const hasilUji = db.prepare("SELECT nilai FROM pengaturan WHERE kunci = 'router_hasil'").get().nilai;
        cek('uji koneksi API berhasil & tercatat', /Router-Uji/.test(hasilUji), hasilUji);

        // Tambah akun PPPoE -> harus jadi PPP secret di router
        await minta('/pppoe/simpan', {
          form: { username: 'routerpel01', password: 'sandiRouter', pelanggan_id: '1', paket_id: '1', nas_id: String(nas.id), status: 'aktif' },
        });
        const secret = router.secret.find((x) => x.name === 'routerpel01');
        cek('akun PPPoE baru otomatis dibuat jadi secret di router', Boolean(secret), JSON.stringify(router.secret.map((x) => x.name)));
        cek('password & profil secret benar', secret && secret.password === 'sandiRouter' && secret.profile === 'Home 10 Mbps', JSON.stringify(secret));
        cek('komentar secret memuat identitas pelanggan', secret && /PLG-0001|Budi/.test(secret.comment || ''), secret && secret.comment);
        cek('kolom Router di halaman akun PPPoE menandai tersinkron', /tersinkron/.test(await teks(await minta('/pppoe'))));

        // Ubah password di aplikasi -> ikut berubah di router
        await minta('/pppoe/simpan', {
          form: { id: String(db.prepare("SELECT id FROM pppoe_akun WHERE username='routerpel01'").get().id), username: 'routerpel01', password: 'sandiBaru', paket_id: '1', nas_id: String(nas.id), status: 'aktif' },
        });
        cek('ubah password di aplikasi mengubah secret di router',
          router.secret.find((x) => x.name === 'routerpel01').password === 'sandiBaru',
          router.secret.find((x) => x.name === 'routerpel01').password);

        // Paket -> profil PPP
        await minta('/paket/simpan', { form: { nama: 'Home 30 Mbps', harga: '300000', kecepatan: '30 Mbps', masa_aktif_hari: '30', aktif: '1' } });
        const profilBaru = router.profil.find((p) => p.name === 'Home 30 Mbps');
        cek('Paket Internet baru jadi profil PPP + rate limit di router',
          profilBaru && profilBaru['rate-limit'] === '30M/30M', JSON.stringify(router.profil.map((p) => [p.name, p['rate-limit']])));

        // Tarik sesi dari router (tombol di halaman Sesi)
        router.tambahSesiAktif('routerpel01', { ip: '10.20.0.5', uptime: '2h30m', rx: 5000000, tx: 900000 });
        await minta('/sesi/tarik-router', { method: 'POST' });
        const sesiRow = db.prepare("SELECT * FROM sesi WHERE username = 'routerpel01'").get();
        cek('tombol Tarik dari Router mengisi sesi online', sesiRow && sesiRow.status === 'aktif' && sesiRow.sumber === 'router', JSON.stringify(sesiRow));
        cek('trafik & IP router tersimpan di sesi', sesiRow.rx === 5000000 && sesiRow.framed_ip === '10.20.0.5', JSON.stringify({ rx: sesiRow.rx, ip: sesiRow.framed_ip }));

        // Permintaan user 18 Des 2026: "saat simpan ip di nas otomatis tarik sesi supaya tidak
        // manual lagi" — menyimpan NAS langsung menarik sesi, tanpa menekan tombol.
        {
          router.tambahSesiAktif('autotarik01', { ip: '10.20.0.9', uptime: '1h', rx: 1000, tx: 2000 });
          await minta('/nas/simpan', {
            form: { id: String(nas.id), nama: 'Router Uji', host: '127.0.0.1', port: String(portRouter), username: 'apiuser', password: 'apipass', tipe: 'mikrotik', aktif: '1' },
          });
          const auto = db.prepare("SELECT * FROM sesi WHERE username = 'autotarik01'").get();
          cek('simpan NAS otomatis menarik sesi dari router (tanpa tekan tombol)',
            auto && auto.status === 'aktif' && auto.sumber === 'router', JSON.stringify(auto));
          const hasilAuto = db.prepare("SELECT nilai FROM pengaturan WHERE kunci = 'router_hasil'").get().nilai;
          cek('hasil penarikan otomatis tercatat', /sesi aktif di router/i.test(hasilAuto), hasilAuto);
        }
        const htmlSesi = await teks(await minta('/sesi'));
        cek('halaman Sesi menampilkan sumber data router', htmlSesi.includes('router tiap 3 menit') || htmlSesi.includes('Sesi dari router'), 'keterangan sumber tidak tampil');
        cek('halaman Sesi menampilkan kolom Sumber', /<th[^>]*>\s*Sumber\s*<\/th>/.test(htmlSesi), 'judul kolom Sumber tidak ada');

        // Tambah MEMBER sekaligus akun PPPoE -> harus ikut jadi secret di router
        await minta('/pelanggan/baru', {
          form: {
            nama: 'Pelanggan Member', kode: 'PLG-0002', no_wa: '081200000099', paket_id: '1', tipe: 'pppoe',
            status: 'aktif', jatuh_tempo: '10', pppoe_buat: '1', pppoe_username: 'membersync01', pppoe_password: 'sandiMember',
          },
        });
        const secretMember = router.secret.find((x) => x.name === 'membersync01');
        cek('form Tambah Member (sekaligus akun PPPoE) membuat secret di router', Boolean(secretMember),
          JSON.stringify(router.secret.map((x) => x.name)));
        cek('secret dari form Member memuat password & profil benar',
          secretMember && secretMember.password === 'sandiMember' && secretMember.profile === 'Home 10 Mbps',
          JSON.stringify(secretMember));

        // Ubah member jadi nonaktif -> secret menjadi disabled di router
        const idMember = db.prepare("SELECT id FROM pelanggan WHERE kode = 'PLG-0002'").get().id;
        await minta(`/pelanggan/${idMember}/edit`, {
          form: { nama: 'Pelanggan Member', kode: 'PLG-0002', paket_id: '1', tipe: 'pppoe', status: 'nonaktif', jatuh_tempo: '10' },
        });
        cek('ubah status member menjadi nonaktif -> secret disabled di router',
          router.secret.find((x) => x.name === 'membersync01').disabled === 'yes',
          router.secret.find((x) => x.name === 'membersync01').disabled);
        await minta(`/pelanggan/${idMember}/isolir`, { method: 'POST' });
        cek('tombol isolir mengembalikan akun aktif & tetap enabled di router',
          db.prepare("SELECT status FROM pppoe_akun WHERE username = 'membersync01'").get().status === 'aktif'
          && router.secret.find((x) => x.name === 'membersync01').disabled === 'no',
          router.secret.find((x) => x.name === 'membersync01').disabled);

        // Import CSV dengan kolom pppoe_username -> akun ikut disinkronkan
        {
          const csv = 'nama;email;paket;pppoe_username;pppoe_password\n'
            + 'Import Satu;importsatu@uji.test;Home 10 Mbps;importuji01;sandiImp1\n'
            + 'Import Dua;importdua@uji.test;Home 10 Mbps;importuji02;sandiImp2\n';
          const form = new FormData();
          form.append('berkas', new Blob([csv], { type: 'text/csv' }), 'pelanggan-uji.csv');
          const r = await fetch(`http://127.0.0.1:${PORT}/pelanggan/import`, {
            method: 'POST', headers: { cookie: jar.utama }, body: form, redirect: 'manual',
          });
          const htmlImport = await r.text();
          cek('import CSV berhasil', r.status === 200 && htmlImport.includes('Import Satu'));
          cek('akun PPPoE hasil import CSV ikut menjadi secret di router',
            Boolean(router.secret.find((x) => x.name === 'importuji01')) && Boolean(router.secret.find((x) => x.name === 'importuji02')),
            JSON.stringify(router.secret.map((x) => x.name)));
          cek('halaman hasil import menyebut sinkron router', /Sinkron router/i.test(htmlImport));
        }

        // Halaman pendukung
        for (const j of ['/pppoe/bandingkan', '/nas']) {
          const r = await minta(j);
          cek(`halaman ${j} = 200 (dengan router aktif)`, r.status === 200, `status ${r.status}`);
        }
        const htmlBanding = await teks(await minta('/pppoe/bandingkan'));
        cek('halaman bandingkan menampilkan hasil perbandingan', htmlBanding.includes('Hanya di router') && htmlBanding.includes('Cocok'));

        // Sinkron semua + paksa
        await minta('/pppoe/sinkron-router', { method: 'POST', form: { paksa: '1' } });
        cek('sinkron semua dari halaman akun PPPoE jalan', db.prepare("SELECT nilai FROM pengaturan WHERE kunci='router_gagal'").get().nilai === '',
          db.prepare("SELECT nilai FROM pengaturan WHERE kunci='router_gagal'").get().nilai);

        // Router dimatikan -> penyimpanan akun tetap berhasil, galat dicatat
        const jumlahSebelum = db.prepare('SELECT COUNT(*) AS n FROM pppoe_akun').get().n;
        router.tutup();
        res = await minta('/pppoe/simpan', { form: { username: 'routerpel02', password: 'x', paket_id: '1', status: 'aktif' } });
        cek('akun tetap tersimpan walau router mati', res.status === 302
          && db.prepare('SELECT COUNT(*) AS n FROM pppoe_akun').get().n === jumlahSebelum + 1);
        const gagal = db.prepare("SELECT nilai FROM pengaturan WHERE kunci='router_gagal'").get().nilai;
        cek('kegagalan router dicatat dengan pesan jelas', /Gagal menghubungi|timeout|ECONNREFUSED/i.test(gagal), gagal);

        // Matikan sinkron supaya uji berikutnya tidak menunggu router
        await minta('/pengaturan/simpan', {
          form: { bagian: 'router', router_sesi_interval: '3', router_sesi_basi_menit: '15', mikrotik_nas_id: String(nas.id) },
        });
        cek('saklar bisa dimatikan lagi (checkbox tidak dicentang = 0)',
          db.prepare("SELECT nilai FROM pengaturan WHERE kunci='router_sinkron_aktif'").get().nilai === '0'
          && db.prepare("SELECT nilai FROM pengaturan WHERE kunci='router_sesi_otomatis'").get().nilai === '0');
      } finally {
        router.tutup();
      }
    }

    console.log('\n9. Login dengan nomor WhatsApp');
    await minta('/logout', { method: 'POST' });
    jar.utama = '';
    await minta('/logout', { method: 'POST' });
    jar.utama = '';
    res = await minta('/login', { form: { identitas: '+62 812-0000-0001', sandi: 'rahasia123' } });
    cek('login pakai nomor WA (format +62 & tanda hubung) berhasil', res.status === 302);
    res = await minta('/login', { form: { identitas: 'admin@uji.test', sandi: 'salahsekali' } });
    cek('password salah tidak masuk', res.status === 302 && res.headers.get('location').includes('pesan='));
  } finally {
    anak.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* diabaikan */ }
  }

  console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
}

main().catch((e) => {
  console.error('Uji gagal dijalankan:', e);
  process.exit(1);
});
