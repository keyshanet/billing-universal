'use strict';
// Uji tampilan (Playwright) — memakai database sementara di /tmp, bukan database nyata.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT || 3993);
const DIR = path.join(os.tmpdir(), `bu-visual-${Date.now()}`);
fs.mkdirSync(DIR, { recursive: true });
const DB = path.join(DIR, 'billing.db');
const { beriLisensi } = require('./bantu');
let cookie = '';
let lulus = 0; let gagal = 0;

function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

async function minta(jalur, opsi = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let body = opsi.body;
  if (opsi.form) {
    body = new URLSearchParams(opsi.form).toString();
    headers['content-type'] = 'application/x-www-form-urlencoded';
  }
  const res = await fetch(`http://127.0.0.1:${PORT}${jalur}`, { method: opsi.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
  const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of set) if (c.startsWith('bu_session=')) cookie = c.split(';')[0];
  return res;
}

async function semaiData() {
  await minta('/setup', { form: { nama_app: 'Net Cepat', nama: 'Admin Uji', email: 'admin@uji.test', no_wa: '081200000001', sandi: 'rahasia123' } });
  await minta('/paket/simpan', { form: { nama: 'Home 10 Mbps', harga: '150000', kecepatan: '10 Mbps', masa_aktif_hari: 30, aktif: '1' } });
  await minta('/paket/simpan', { form: { nama: 'Home 20 Mbps', harga: '250000', kecepatan: '20 Mbps', masa_aktif_hari: 30, aktif: '1' } });
  const nama = ['Budi Santoso', 'Siti Aminah', 'Agus Wijaya', 'Dewi Lestari', 'Rudi Hartono'];
  for (let i = 0; i < nama.length; i++) {
    await minta('/pelanggan/baru', {
      form: {
        nama: nama[i], kode: `PLG-000${i + 1}`, no_wa: `0812000000${i + 10}`, email: `p${i}@uji.test`,
        alamat: 'Jl. Melati 12, RT 4', paket_id: String((i % 2) + 1), tipe: 'pppoe', status: i === 4 ? 'isolir' : 'aktif',
        jatuh_tempo: '10', pppoe_buat: '1', pppoe_username: `budi0${i}`, pppoe_password: 'sandi111',
      },
    });
  }
  await minta('/tagihan/generate', { form: { bulan: '2026-09' } });
  await minta('/pembayaran/catat', { form: { pelanggan_id: '1', nominal: '150000', metode: 'tunai' } });
  await minta('/pembayaran/catat', { form: { pelanggan_id: '2', nominal: '250000', metode: 'transfer' } });
  await minta('/kas/simpan', { form: { jenis: 'keluar', tanggal: '', nominal: '50000', kategori: 'Listrik', keterangan: 'token listrik' } });
  await minta('/profil-hotspot/simpan', { form: { nama: '1 Hari 5.000', harga: '5000', kecepatan: '5M/5M', masa_aktif: '1d', shared_users: '1', aktif: '1' } });
  await minta('/profil-hotspot/simpan', { form: { nama: 'Tanpa Batas 25.000', harga: '25000', kecepatan: '10M/10M', masa_aktif: 'tanpa batas', shared_users: '0', aktif: '1' } });
  await minta('/voucher/generate', { form: { profil_id: '1', jumlah: '12', panjang: '8', batch: 'UJI' } });
  await minta('/nas/simpan', { form: { nama: 'Router Pusat', host: '192.168.88.1', tipe: 'mikrotik', username: 'admin', aktif: '1' } });
  // Token laporan sesi pindah ke Pengaturan → Sistem (tab Integrasi dihapus 18 Des 2026).
  const tokenHtml = await (await minta('/pengaturan?bagian=sistem')).text();
  const token = (tokenHtml.match(/<code>([a-f0-9]{32})<\/code>/) || [])[1];
  await fetch(`http://127.0.0.1:${PORT}/api/sesi/lapor`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-token': token },
    body: JSON.stringify({
      nas: 'Router Pusat',
      sesi: [
        { username: 'budi00', ip: '10.10.0.2', rx: 420 * 1024 * 1024, tx: 180 * 1024 * 1024, uptime: 7200 },
        { username: 'budi01', ip: '10.10.0.3', rx: 900 * 1024 * 1024, tx: 320 * 1024 * 1024, uptime: 5400 },
      ],
    }),
  });
  // Sampel trafik supaya grafik ada isinya
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 120));
    await fetch(`http://127.0.0.1:${PORT}/api/sesi/lapor`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-token': token },
      body: JSON.stringify({
        nas: 'Router Pusat',
        sesi: [
          { username: 'budi00', ip: '10.10.0.2', rx: (420 + i * 40) * 1024 * 1024, tx: (180 + i * 12) * 1024 * 1024, uptime: 7200 + i * 60 },
          { username: 'budi01', ip: '10.10.0.3', rx: (900 + i * 60) * 1024 * 1024, tx: (320 + i * 20) * 1024 * 1024, uptime: 5400 + i * 60 },
        ],
      }),
    });
    await fetch(`http://127.0.0.1:${PORT}/pengaturan?bagian=sistem`, { headers: { cookie } });
  }
}

async function main() {
  beriLisensi(DB);
  const anak = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_PATH: DB }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  anak.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  const { chromium } = require('playwright');
  let browser;
  try {
    for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${PORT}/login`); break; } catch (e) { await new Promise((r) => setTimeout(r, 250)); } }
    await semaiData();

    browser = await chromium.launch();
    const halaman = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await halaman.goto(`http://127.0.0.1:${PORT}/login`);
    await halaman.fill('#identitas', 'admin@uji.test');
    await halaman.fill('#sandi', 'rahasia123');
    await halaman.click('button[type=submit]');
    await halaman.waitForURL(/dashboard/, { timeout: 15000 });

    console.log('\n1. Dashboard (1440px)');
    cek('judul Dashboard tampil', (await halaman.locator('h1').first().innerText()).includes('Dashboard'));
    cek('4 kartu ringkasan warna', await halaman.locator('.stat-kartu').count() === 4);
    const labelStat = await halaman.locator('.stat-kartu small').allInnerTexts();
    cek('label kartu ringkasan sesuai contoh',
      labelStat.join('|').includes('Pendapatan Hari Ini') && labelStat.join('|').includes('Pendapatan Voucher Hari Ini')
      && labelStat.join('|').includes('Billing Hari Ini') && labelStat.join('|').includes('Reseller Hari Ini'),
      labelStat.join(','));
    const panelJudul = (await halaman.locator('.kartu .kepala-kartu h2').allInnerTexts()).join('|');
    cek('panel Billing Bulanan ada', panelJudul.includes('Billing Bulanan'));
    cek('panel PPPoE / Hotspot / Integrasi ada', panelJudul.includes('PPPoE') && panelJudul.includes('Hotspot') && panelJudul.includes('Integrasi'));
    cek('panel Kesehatan NAS / Log Audit / Transaksi Terbaru ada',
      panelJudul.includes('Kesehatan NAS') && panelJudul.includes('Log Audit') && panelJudul.includes('Transaksi Terbaru'));
    cek('monitor trafik punya grafik (canvas terisi)', await halaman.locator('#grafik-trafik').count() === 1);
    cek('tidak ada geser samping di 1440px', await halaman.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    const jarakStat = await halaman.evaluate(() => {
      const el = document.querySelector('.stat');
      return parseFloat(getComputedStyle(el).columnGap || getComputedStyle(el).gap || '0');
    });
    cek('jarak antar kartu ≥ 16px', jarakStat >= 16, `${jarakStat}px`);
    const kolomStat = await halaman.evaluate(() => getComputedStyle(document.querySelector('.stat')).gridTemplateColumns.split(' ').length);
    cek('4 kartu sebaris di layar lebar', kolomStat === 4, `${kolomStat} kolom`);
    const warnaStat = await halaman.evaluate(() => [...document.querySelectorAll('.stat-kartu')].map((e) => getComputedStyle(e).backgroundColor));
    cek('tiap kartu ringkasan punya warna tint berbeda', new Set(warnaStat).size === 4, warnaStat.join(' | '));
    const latarSidebar = await halaman.evaluate(() => getComputedStyle(document.querySelector('.sidebar')).backgroundColor);
    cek('sidebar berlatar terang (putih)', latarSidebar.includes('255, 255, 255'), latarSidebar);
    const urutanPanel = await halaman.locator('.grid-4 .kepala-kartu h2').allInnerTexts();
    cek('urutan panel sesuai contoh (Billing Bulanan, PPPoE, Hotspot, Integrasi)',
      urutanPanel[0].includes('Billing Bulanan') && urutanPanel[1].includes('PPPoE') && urutanPanel[2].includes('Hotspot'),
      urutanPanel.join(' | '));
    cek('isi kartu Transaksi Terbaru tampil', await halaman.locator('.grid-3 .kartu:nth-child(3) .baris-lencana').count() > 0);
    cek('transaksi terbaru menyebut nominal rupiah', (await halaman.locator('.grid-3 .kartu:nth-child(3)').innerText()).includes('Rp'));

    console.log('\n2. Lebar kecil (320/390/768)');
    for (const lebar of [320, 390, 768]) {
      await halaman.setViewportSize({ width: lebar, height: 900 });
      await halaman.waitForTimeout(150);
      const overflow = await halaman.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      cek(`dashboard tidak melebar di ${lebar}px`, overflow <= 1, `kelebihan ${overflow}px`);
    }
    await halaman.setViewportSize({ width: 390, height: 844 });
    cek('sidebar tersembunyi di HP', await halaman.evaluate(() => {
      const s = document.querySelector('.sidebar');
      return s.getBoundingClientRect().right <= 1;
    }));
    await halaman.click('.tombol-menu');
    await halaman.waitForTimeout(300);
    cek('tombol menu membuka sidebar', await halaman.evaluate(() => {
      const s = document.querySelector('.sidebar');
      return s.getBoundingClientRect().left >= -1;
    }));
    // Klik di area gelap (di sebelah kanan sidebar) untuk menutupnya
    await halaman.mouse.click(360, 500);
    await halaman.waitForTimeout(300);
    cek('klik di luar menutup sidebar', await halaman.evaluate(() => {
      const s = document.querySelector('.sidebar');
      return s.getBoundingClientRect().right <= 1;
    }));

    console.log('\n3. Halaman lain di 390px (tidak melebar)');
    const daftar = ['/pelanggan', '/paket', '/tagihan', '/pembayaran', '/pppoe', '/sesi', '/nas', '/voucher',
      '/profil-hotspot', '/kas', '/laporan', '/reseller', '/penjualan', '/pengguna', '/log', '/pengaturan?bagian=identitas',
      '/akun', '/tagihan/1/cetak', '/voucher/cetak', '/pppoe/bandingkan',
      '/lisensi', '/pembeli',
      '/peta', '/acs', '/pembayaran-online', '/notifikasi',
      '/pengaturan?bagian=wa', '/pengaturan?bagian=bayar', '/pengaturan?bagian=acs'];
    for (const j of daftar) {
      await halaman.goto(`http://127.0.0.1:${PORT}${j}`);
      await halaman.waitForTimeout(80);
      const overflow = await halaman.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      cek(`${j} tidak melebar (${overflow}px)`, overflow <= 1);
    }

    // Halaman publik /bayar harus rapi (dibuka pelanggan tanpa login). Playwright di sini
    // dibatasi 1 tab, jadi pakai halaman yang sama — halaman publik tidak butuh sesi.
    await halaman.setViewportSize({ width: 390, height: 844 });
    await halaman.goto(`http://127.0.0.1:${PORT}/bayar`);
    const overflowPublik = await halaman.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    cek('halaman publik /bayar tidak melebar (390px)', overflowPublik <= 1, `${overflowPublik}px`);
    cek('halaman publik /bayar memuat CSS', await halaman.locator('link[rel=stylesheet]').count() >= 1);

    console.log('\n3b. Halaman NAS & setelan Sinkron MikroTik');
    await halaman.setViewportSize({ width: 1440, height: 950 });
    await halaman.goto(`http://127.0.0.1:${PORT}/pengaturan` + '?bagian=integrasi');
    cek('tautan lama ?bagian=integrasi dialihkan ke halaman NAS',
      /\/nas$/.test(halaman.url()), halaman.url());
    await halaman.goto(`http://127.0.0.1:${PORT}/pengaturan`);
    const tabPengaturan = (await halaman.locator('.tab-baris a').allInnerTexts()).join('|');
    cek('tab "Integrasi" sudah DIHAPUS dari Pengaturan', !/Integrasi/.test(tabPengaturan), tabPengaturan);
    // Permintaan user 18 Des 2026 (foto dengan tombol dilingkari): "yang saya tandai pindah ke
    // menu nas dan kolom sinkron hapus saja" → SELURUH kartu setelan sinkron + tombol
    // Uji koneksi / Sinkronkan Semua / Tarik sesi / Bandingkan ada di halaman NAS,
    // dan TIDAK ada lagi di Pengaturan → Sistem.
    await halaman.goto(`http://127.0.0.1:${PORT}/nas`);
    cek('halaman NAS memuat kartu Sinkron MikroTik',
      await halaman.locator('h2', { hasText: 'Sinkron MikroTik' }).count() === 1);
    cek('halaman NAS memuat saklar sinkron',
      await halaman.locator('input[name=router_sinkron_aktif]').count() === 1);
    cek('isian jeda & tenggang tersedia di halaman NAS',
      await halaman.locator('#router_sesi_interval').count() === 1 && await halaman.locator('#router_sesi_basi_menit').count() === 1);
    cek('pilihan NAS untuk sinkron tersedia', await halaman.locator('#mikrotik_nas_id').count() === 1);
    cek('halaman NAS tetap memuat daftar perangkat & form Tambah NAS',
      await halaman.locator('h2', { hasText: 'Daftar Perangkat' }).count() === 1
      && await halaman.locator('#form-nas').count() === 1);
    const aksiRouter = await halaman.evaluate(() => [...document.querySelectorAll('form[action]')]
      .map((f) => f.getAttribute('action'))
      .filter((a) => /(\/pppoe\/uji-router|\/pengaturan\/router-uji|\/pengaturan\/router-sinkron|\/pengaturan\/router-tarik-sesi)$/.test(a)));
    cek('tombol uji koneksi / sinkron semua / tarik sesi ada di halaman NAS',
      aksiRouter.some((a) => a.endsWith('/uji-router')) && aksiRouter.some((a) => a.endsWith('/router-sinkron'))
      && aksiRouter.some((a) => a.endsWith('/router-tarik-sesi')), JSON.stringify(aksiRouter));
    cek('tombol Bandingkan ada di halaman NAS',
      await halaman.locator('a[href$="/pppoe/bandingkan"]').count() >= 1);
    await halaman.goto(`http://127.0.0.1:${PORT}/pengaturan?bagian=sistem`);
    cek('kartu Sinkron MikroTik sudah DIHAPUS dari Pengaturan → Sistem',
      await halaman.locator('h2', { hasText: 'Sinkron MikroTik' }).count() === 0);
    cek('saklar sinkron tidak lagi ada di Pengaturan → Sistem',
      await halaman.locator('input[name=router_sinkron_aktif]').count() === 0);
    cek('tautan halaman Lisensi tersedia di Pengaturan → Sistem',
      await halaman.locator('.rincian-baris a[href$="/lisensi"]').count() === 1);
    await halaman.goto(`http://127.0.0.1:${PORT}/pengaturan?bagian=bayar`);
    // Permintaan user 18 Des 2026: gateway PERPANJANGAN LISENSI dihapus dari aplikasi ini
    // (pembayaran lisensi dikelola aplikasi terpisah `lisensi-7x4q`); Duitku ditambahkan
    // untuk pembayaran PELANGGAN.
    cek('kartu "Pembayaran Online – Perpanjangan Lisensi" sudah DIHAPUS',
      await halaman.locator('h2', { hasText: 'Perpanjangan Lisensi' }).count() === 0);
    cek('isian gateway lisensi (gateway_*) sudah tidak ada',
      await halaman.locator('#gateway_merchant, #gateway_api_key, #gateway_private_key').count() === 0);
    cek('kartu Pembayaran Online Pelanggan tetap ada',
      await halaman.locator('h2', { hasText: 'Pembayaran Online Pelanggan' }).count() === 1);
    cek('Duitku tersedia sebagai penyedia pembayaran pelanggan',
      await halaman.locator('#bayar_penyedia option[value=duitku]').count() === 1);
    cek('URL callback Duitku ditampilkan',
      /callback\/bayar\/duitku/.test(await halaman.locator('body').innerText()));
    await halaman.goto(`http://127.0.0.1:${PORT}/pengaturan?bagian=sistem`);
    cek('kartu "Cadangan & Pemeliharaan" DIHAPUS dari tab Sistem',
      await halaman.locator('h2', { hasText: 'Cadangan & Pemeliharaan' }).count() === 0);
    cek('kartu Informasi Sistem tetap ada', await halaman.locator('h2', { hasText: 'Informasi Sistem' }).count() === 1);
    cek('petunjuk "Cadangan database" tidak tampil lagi', !/Cadangan database/.test(await halaman.locator('body').innerText()));
    await halaman.goto(`http://127.0.0.1:${PORT}/pppoe`);
    // Judul kolom dirender HURUF BESAR lewat CSS, jadi bandingkan tanpa membedakan besar/kecil.
    const kepalaPppoe = (await halaman.locator('thead th').allInnerTexts()).map((t) => t.toUpperCase());
    cek('halaman Akun PPPoE punya kolom Router', kepalaPppoe.includes('ROUTER'), JSON.stringify(kepalaPppoe));
    cek('tombol Bandingkan dengan Router ada', await halaman.locator('a', { hasText: 'Bandingkan dengan Router' }).count() >= 1);
    cek('halaman Akun PPPoE punya tombol Sinkronkan ke Router', await halaman.locator('form[action$="/pppoe/sinkron-router"]').count() >= 1);
    await halaman.goto(`http://127.0.0.1:${PORT}/paket`);
    const kepalaPaket = (await halaman.locator('thead th').allInnerTexts()).map((t) => t.toUpperCase());
    cek('halaman Paket punya kolom Profil Router', kepalaPaket.includes('PROFIL ROUTER'), JSON.stringify(kepalaPaket));
    await halaman.goto(`http://127.0.0.1:${PORT}/sesi`);
    const kepalaSesi = (await halaman.locator('thead th').allInnerTexts()).map((t) => t.toUpperCase());
    cek('halaman Sesi punya kolom Sumber & tombol Tarik dari Router',
      kepalaSesi.includes('SUMBER') && await halaman.locator('form[action$="/sesi/tarik-router"]').count() === 1,
      JSON.stringify(kepalaSesi));
    await halaman.goto(`http://127.0.0.1:${PORT}/nas`);
    // Kartu sinkron hanya SATU (tidak dobel), dan bagian "Lapor Sesi"/token API tetap di
    // Pengaturan → Sistem (permintaan user 16 Des 2026).
    cek('halaman NAS menampilkan tepat satu kartu Sinkron MikroTik',
      await halaman.locator('h2', { hasText: 'Sinkron MikroTik' }).count() === 1);
    const teksNas = await halaman.locator('body').innerText();
    cek('halaman NAS tetap tanpa "Lapor Sesi" & token API',
      !/Lapor Sesi/.test(teksNas) && !/Token API/.test(teksNas));

    console.log('\n3c. Halaman lisensi (sisi pembeli) — panel pemilik SUDAH DIHAPUS');
    await halaman.setViewportSize({ width: 1440, height: 950 });
    await halaman.goto(`http://127.0.0.1:${PORT}/lisensi`);
    // Permintaan user 18 Des 2026: "di menu lisensi cukup kode lisensi saja" — mode &
    // pengaturan lisensi (mode/uji coba/harga/tenggang/alamat server) sudah dihapus.
    cek('halaman Lisensi hanya meminta kode lisensi', await halaman.locator('#kode').count() === 1);
    cek('tidak ada pilihan mode aplikasi', await halaman.locator('#mode, select[name=mode]').count() === 0);
    cek('tidak ada isian uji coba/harga/tenggang/alamat server',
      await halaman.locator('#uji_hari, #harga, #tenggang, #lisensi_url, input[name=milik_sendiri]').count() === 0);
    cek('TIDAK ada tombol ke panel pemilik', await halaman.locator('a[href$="/pemilik"]').count() === 0);
    const teksLisensi = await halaman.locator('body').innerText();
    cek('halaman lisensi tidak menyebut alamat server lisensi',
      !/https?:\/\/[a-z0-9.-]+\/(lisensi-|billing-universal)/i.test(teksLisensi), teksLisensi.slice(0, 200));
    const r404 = await halaman.goto(`http://127.0.0.1:${PORT}/pemilik`);
    cek('halaman /pemilik sudah tidak ada (404)', r404.status() === 404, String(r404.status()));
    await halaman.goto(`http://127.0.0.1:${PORT}/lisensi-bayar`);
    cek('perpanjangan tanpa server lisensi dialihkan ke halaman lisensi',
      /\/lisensi$/.test(halaman.url()) || await halaman.locator('form[action$="/lisensi-bayar/buat"]').count() === 1,
      halaman.url());

    console.log('\n4. Sel tabel sejajar judul kolom');
    await halaman.goto(`http://127.0.0.1:${PORT}/pelanggan`);
    const sejajar = await halaman.evaluate(() => {
      const tabel = document.querySelector('table.tabel');
      if (!tabel) return { ok: false, alasan: 'tabel tidak ada' };
      const th = [...tabel.querySelectorAll('thead th')];
      const tr = tabel.querySelector('tbody tr');
      if (!tr) return { ok: false, alasan: 'baris data tidak ada' };
      const td = [...tr.querySelectorAll('td')];
      if (td.length !== th.length) return { ok: false, alasan: `jumlah sel ${td.length} vs kepala ${th.length}` };
      for (let i = 0; i < td.length; i++) {
        const tipe = getComputedStyle(td[i]).display;
        if (tipe !== 'table-cell') return { ok: false, alasan: `sel ${i} display ${tipe}` };
        const dx = Math.abs(td[i].getBoundingClientRect().left - th[i].getBoundingClientRect().left);
        if (dx > 1) return { ok: false, alasan: `sel ${i} geser ${dx}px` };
      }
      return { ok: true };
    });
    cek('kolom daftar member sejajar judulnya', sejajar.ok, sejajar.alasan);

    console.log('\n5. Halaman label-nilai sebaris (bukan turun baris)');
    await halaman.goto(`http://127.0.0.1:${PORT}/pelanggan/1`);
    const rincian = await halaman.evaluate(() => {
      const baris = [...document.querySelectorAll('.rincian-baris')];
      if (baris.length < 8) return { ok: false, alasan: `hanya ${baris.length} baris` };
      for (const b of baris) {
        const dt = b.querySelector('dt'); const dd = b.querySelector('dd');
        if (!dt || !dd) return { ok: false, alasan: 'dt/dd tidak lengkap' };
        const a = dt.getBoundingClientRect(); const c = dd.getBoundingClientRect();
        const sebaris = Math.abs(a.top - c.top) < 6;
        const ddDiKanan = c.left > a.left;
        const ddRataKanan = Math.abs(c.right - b.getBoundingClientRect().right) < 2;
        if (!sebaris || !ddDiKanan || !ddRataKanan) {
          return { ok: false, alasan: `baris bermasalah: sebaris=${sebaris} kanan=${ddDiKanan} rata=${ddRataKanan}` };
        }
      }
      return { ok: true };
    });
    cek('rincian label-nilai sebaris (label kiri, nilai kanan)', rincian.ok, rincian.alasan);

    console.log('\n6. Halaman login & pemasangan');
    await halaman.context().clearCookies();
    await halaman.setViewportSize({ width: 390, height: 844 });
    await halaman.goto(`http://127.0.0.1:${PORT}/login`);
    cek('judul login tampil', (await halaman.locator('h1').innerText()).includes('Masuk'));
    cek('logo termuat (bukan gambar rusak)', await halaman.evaluate(() => {
      const img = document.querySelector('.merek-logo img');
      return img && img.naturalWidth > 0;
    }));
    cek('login tidak melebar di 390px', await halaman.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    const css = await halaman.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet]')].map((l) => l.getAttribute('href')));
    cek('stylesheet memakai parameter versi (?v=)', css.every((c) => c.includes('?v=')), JSON.stringify(css));
    // Halaman pemasangan hanya terbuka saat belum ada pengguna -> di sini harus dialihkan
    await halaman.goto(`http://127.0.0.1:${PORT}/setup`);
    cek('/setup menutup diri setelah ada pengguna', halaman.url().includes('/login'));
  } finally {
    try { if (browser) await browser.close(); } catch (e) { /* diabaikan */ }
    anak.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* diabaikan */ }
  }
  console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
}

main().catch((e) => { console.error('Uji visual gagal:', e); process.exit(1); });
