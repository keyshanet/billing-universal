'use strict';
/**
 * Uji TAMPILAN HP (gaya aplikasi) — dipisah dari tampilan web.
 *
 * Yang dijaga (permintaan user 13 Des 2026):
 *  - hp.css HANYA dimuat di perangkat HP (User-Agent), bukan di komputer.
 *  - Di HP: bilah atas (nama aplikasi + ikon) DIHAPUS, bilah tab bawah & lembar menu
 *    lama TIDAK ADA, beranda = 3 kotak angka PPPoE + kotak-kotak menu.
 *  - Palet HP abu gelap + abu terang (bukan ungu bawaan).
 *  - Setiap kotak menu membuka halamannya sebagai LEMBAR (iframe, data-lembar) di atas
 *    beranda — tidak pindah halaman; tombol ✕ menutup lembar dan kembali ke beranda.
 *  - Daftar Member & Tagihan di HP memakai KARTU (bukan tabel), seperti wifi-billing.
 *  - Di WEB (desktop): TIDAK ADA markup HP sama sekali (tampilan web wajib sama seperti
 *    sebelumnya) dan hp.css tidak dimuat.
 *  - Tidak ada geser samping di 320/390px (semua halaman utama).
 *
 * Memakai Playwright (sudah tersedia di sandbox; jangan install).
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bu-hp-'));
const PORT = Number(process.env.PORT_HP || 3984);

const UA_HP = 'Mozilla/5.0 (Linux; Android 13; SM-A125F) AppleWebKit/537.36 (KHTML, like Gecko) '
  + 'Chrome/120.0.0.0 Mobile Safari/537.36';
const UA_WEB = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
  + 'Chrome/120.0.0.0 Safari/537.36';

let lulus = 0; let gagal = 0;
function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

let app = null;
async function mulai() {
  app = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DB_PATH: path.join(DIR, 'b.db'), MEDIA_LOKAL: '1', NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  app.stderr.on('data', (d) => process.stderr.write(`[app err] ${d}`));
  for (let i = 0; i < 100; i++) {
    try { await fetch(`http://127.0.0.1:${PORT}/login`); return true; } catch (e) { await new Promise((r) => setTimeout(r, 250)); }
  }
  return false;
}

/** Kirim form dari dalam halaman (memakai sesi login yang sama). */
async function kirim(page, alamat, isi) {
  return page.evaluate(async ({ alamat, isi }) => {
    const r = await fetch(alamat, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(isi).toString(),
      redirect: 'follow',
    });
    return r.status;
  }, { alamat, isi });
}

async function main() {
  let browser = null;
  try {
    cek('aplikasi siap', await mulai());
    browser = await chromium.launch();

    // ---- 1. Pemasangan lewat HP (form tetap bisa dipakai) ----
    const hp = await browser.newPage({ userAgent: UA_HP, viewport: { width: 390, height: 844 } });
    await hp.goto(`http://127.0.0.1:${PORT}/setup`);
    cek('halaman setup di HP memuat style.css', await hp.locator('link[href*="style.css"]').count() >= 1);
    cek('halaman setup (belum login) TIDAK memakai gaya aplikasi',
      !(await hp.locator('body.hp-app').count()), 'hp-app muncul di halaman publik');
    await hp.fill('#nama_app', 'ISP HP');
    await hp.fill('#nama', 'Admin');
    await hp.fill('#email', 'hp@uji.test');
    await hp.fill('#no_wa', '081200000001');
    await hp.fill('#sandi', 'rahasia123');
    await hp.click('button[type=submit]');
    await hp.waitForLoadState('networkidle');

    console.log('\n1. Beranda HP (kotak menu + 3 kotak PPPoE)');
    cek('hp.css dimuat', await hp.locator('link[data-hp]').count() === 1);
    cek('hp.css menunjuk berkas yang benar', /\/css\/hp\.css\?v=/.test(await hp.locator('link[data-hp]').getAttribute('href')));
    cek('body memakai kelas hp-app', await hp.locator('body.hp-app').count() === 1);
    cek('bilah atas (nama app + ikon) DIHAPUS di HP',
      await hp.evaluate(() => getComputedStyle(document.querySelector('.topbar')).display === 'none'));
    cek('kartu pendapatan besar sudah tidak ada', await hp.locator('.hp-hero').count() === 0);
    cek('bilah tab bawah sudah dihapus', await hp.locator('.nav-hp').count() === 0);
    cek('lembar menu lama sudah dihapus', await hp.locator('#hp-lembar').count() === 0);
    cek('panel web (Billing Bulanan/Hotspot/Integrasi) tidak dirender di HP',
      await hp.evaluate(() => !document.querySelector('.stat')
        && !document.body.innerText.includes('Billing Bulanan')));
    cek('3 kotak angka PPPoE tampil', await hp.locator('.hp-kotak').count() === 3);
    cek('label kotak PPPoE = Online/Offline/Suspend', await hp.evaluate(() => {
      const t = [...document.querySelectorAll('.hp-kotak span')].map((e) => e.textContent.trim());
      return JSON.stringify(t) === JSON.stringify(['Online', 'Offline', 'Suspend']);
    }), JSON.stringify(await hp.evaluate(() => [...document.querySelectorAll('.hp-kotak span')].map((e) => e.textContent.trim()))));
    cek('kotak PPPoE membuka daftar akun tersaring', await hp.evaluate(() =>
      [...document.querySelectorAll('.hp-kotak')].every((a) => (a.getAttribute('href') || '').includes('/pppoe?status='))));
    cek('kotak menu banyak (>=15)', await hp.locator('.hp-menu').count() >= 15, String(await hp.locator('.hp-menu').count()));
    cek('menu dikelompokkan dengan judul grup', await hp.locator('.hp-menu-judul').count() >= 3);
    cek('setiap kotak menu bergaya lembar (data-lembar)',
      await hp.locator('a.hp-menu[data-lembar]').count() === await hp.locator('a.hp-menu').count());
    cek('menu 3 kolom', await hp.evaluate(() =>
      getComputedStyle(document.querySelector('.hp-menu-grid')).gridTemplateColumns.split(' ').length === 3));
    cek('jarak antar kotak menu >=9px', await hp.evaluate(() =>
      parseFloat(getComputedStyle(document.querySelector('.hp-menu-grid')).gap) >= 9));
    cek('tombol Keluar tetap tersedia (bilah atas hilang)', await hp.locator('.hp-keluar button').count() === 1);
    cek('palet HP abu gelap/abu terang (bukan ungu)', await hp.evaluate(() => {
      const akar = getComputedStyle(document.body);
      const latar = akar.backgroundColor;
      const aksen = akar.getPropertyValue('--warna').trim().toLowerCase();
      const kotak = getComputedStyle(document.querySelector('.hp-kotak')).backgroundColor;
      // latar abu terang, aksen abu gelap, kotak angka abu sangat terang — bukan ungu bawaan
      return latar === 'rgb(232, 234, 236)' && aksen === '#343a40'
        && /rgb\((2[2-9][0-9]), (2[3-9][0-9]), (2[4-9][0-9])\)/.test(kotak);
    }), await hp.evaluate(() => {
      const a = getComputedStyle(document.body);
      return `${a.backgroundColor} | ${a.getPropertyValue('--warna')} | ${getComputedStyle(document.querySelector('.hp-kotak')).backgroundColor}`;
    }));

    console.log('\n2. Kotak menu membuka LEMBAR di atas beranda');
    await hp.locator('a[data-lembar][href$="/tagihan"]').first().click();
    await hp.waitForTimeout(1200);
    cek('lembar terbuka', await hp.locator('#hp-sheet.terbuka').count() === 1);
    cek('alamat halaman TIDAK berpindah', hp.url().endsWith('/dashboard'), hp.url());
    cek('judul lembar terisi', /Tagihan/.test(await hp.locator('.hp-sheet-judul').innerText()));
    cek('isi lembar = iframe satu layar', await hp.evaluate(() => {
      const i = document.querySelector('.hp-sheet-isi');
      const r = i.getBoundingClientRect();
      return r.height > window.innerHeight * 0.7 && r.width === window.innerWidth;
    }));
    const bingkai = hp.frames()[1];
    cek('halaman di dalam lembar ditandai (judul tidak dobel)',
      await bingkai.evaluate(() => document.documentElement.classList.contains('hp-lembar-anak')));
    cek('bilah atas & tab bawah tidak ada juga di dalam lembar', await bingkai.evaluate(() =>
      getComputedStyle(document.querySelector('.topbar')).display === 'none'
        && !document.querySelector('.nav-hp')));
    await hp.locator('[data-sheet-tutup]').click();
    await hp.waitForTimeout(400);
    cek('tombol ✕ menutup lembar', await hp.locator('#hp-sheet.terbuka').count() === 0);
    cek('kembali ke beranda', hp.url().endsWith('/dashboard'), hp.url());

    console.log('\n3. Member & Tagihan di HP memakai kartu (seperti wifi-billing)');
    // Data contoh: 1 paket + 2 member + tagihan bulan ini (lewat route, bukan tulis DB).
    const bulan = await hp.evaluate(() => new Date().toISOString().slice(0, 7));
    await kirim(hp, `http://127.0.0.1:${PORT}/paket/simpan`,
      { nama: 'Home 10M', harga: '150000', kecepatan: '10Mbps', masa_aktif_hari: '30', aktif: '1' });
    await kirim(hp, `http://127.0.0.1:${PORT}/pelanggan/baru`,
      { nama: 'Budi Santoso', no_wa: '081200000002', area: 'RT 01', paket_id: '1', tipe: 'pppoe', status: 'aktif', jatuh_tempo: '10' });
    await kirim(hp, `http://127.0.0.1:${PORT}/pelanggan/baru`,
      { nama: 'Siti Aminah', no_wa: '081200000003', area: 'RT 02', paket_id: '1', tipe: 'pppoe', status: 'isolir', jatuh_tempo: '10' });
    await kirim(hp, `http://127.0.0.1:${PORT}/tagihan/generate`, { bulan });

    await hp.goto(`http://127.0.0.1:${PORT}/pelanggan`);
    cek('/pelanggan di HP memakai kartu', await hp.locator('.hp-kartu').count() >= 2, String(await hp.locator('.hp-kartu').count()));
    cek('/pelanggan di HP TIDAK memakai tabel', await hp.locator('table.tabel').count() === 0);
    cek('kartu member memuat nama & status', await hp.evaluate(() => {
      const k = document.querySelector('.hp-kartu');
      return Boolean(k.querySelector('.hp-kartu-nama')) && Boolean(k.querySelector('.hp-pil'));
    }));
    cek('kartu member memuat paket + harga', /Rp/.test(await hp.locator('.hp-kartu').first().innerText()));
    cek('kartu member bisa diketuk ke detail', await hp.evaluate(() =>
      [...document.querySelectorAll('.hp-kartu')].every((a) => a.tagName === 'A' && /\/pelanggan\/\d+/.test(a.getAttribute('href') || ''))));
    cek('warna garis kartu mengikuti status', await hp.locator('.hp-kartu.aktif, .hp-kartu.isolir').count() >= 1);
    cek('/pelanggan tidak melebar di HP',
      await hp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1));
    cek('tombol beranda mengambang ada di halaman selain beranda', await hp.locator('.hp-rumah').count() === 1);

    await hp.goto(`http://127.0.0.1:${PORT}/tagihan?bulan=${bulan}`);
    cek('/tagihan di HP memakai kartu', await hp.locator('.hp-kartu').count() >= 2, String(await hp.locator('.hp-kartu').count()));
    cek('/tagihan di HP TIDAK memakai tabel', await hp.locator('table.tabel').count() === 0);
    cek('kartu tagihan memuat Total/Dibayar/Sisa', await hp.evaluate(() => {
      const t = (document.querySelector('.hp-kartu-angka') || {}).innerText || '';
      return /Total/.test(t) && /Dibayar/.test(t) && /Sisa/.test(t);
    }));
    cek('kartu tagihan punya tombol Kasir & cetak', await hp.evaluate(() =>
      Boolean(document.querySelector('.hp-kartu a[href*="/tagihan/"]'))));
    cek('tombol Generate tetap ada (aksi di kepala halaman)', await hp.locator('form[action$="/tagihan/generate"]').count() === 1);
    cek('/tagihan tidak melebar di HP',
      await hp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1));

    console.log('\n4. Semua halaman utama di HP (tidak melebar)');
    const halaman = ['/dashboard', '/pelanggan', '/pelanggan/1', '/pelanggan/1/edit', '/tagihan',
      '/tagihan/1', '/pembayaran', '/paket', '/pppoe', '/sesi', '/voucher',
      '/kas', '/laporan', '/reseller', '/pengguna', '/pengaturan?bagian=identitas', '/peta',
      '/acs', '/pembayaran-online', '/notifikasi', '/lisensi', '/akun'];
    for (const j of halaman) {
      await hp.goto(`http://127.0.0.1:${PORT}${j}`);
      await hp.waitForTimeout(60);
      const overflow = await hp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      cek(`${j} tidak melebar (${overflow}px)`, overflow <= 1);
    }
    for (const lebar of [320, 390]) {
      await hp.setViewportSize({ width: lebar, height: 800 });
      await hp.goto(`http://127.0.0.1:${PORT}/dashboard`);
      const overflow = await hp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      cek(`beranda rapi di ${lebar}px`, overflow <= 1, `${overflow}px`);
      cek(`kotak menu tetap 3 kolom di ${lebar}px`,
        await hp.evaluate(() => getComputedStyle(document.querySelector('.hp-menu-grid')).gridTemplateColumns.split(' ').length === 3));
    }
    await hp.setViewportSize({ width: 390, height: 844 });

    console.log('\n5. Halaman publik bayar di HP');
    await hp.goto(`http://127.0.0.1:${PORT}/bayar`);
    cek('hp.css tetap dimuat di halaman publik', await hp.locator('link[data-hp]').count() === 1);
    cek('tanpa bilah tab bawah', await hp.locator('.nav-hp').count() === 0);
    cek('halaman bayar tidak melebar', await hp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1));
    await hp.close();

    console.log('\n6. Tampilan WEB tidak berubah');
    const web = await browser.newPage({ userAgent: UA_WEB, viewport: { width: 1440, height: 900 } });
    await web.goto(`http://127.0.0.1:${PORT}/login`);
    await web.fill('#identitas', 'hp@uji.test');
    await web.fill('#sandi', 'rahasia123');
    await web.click('button[type=submit]');
    await web.waitForURL(/dashboard/, { timeout: 15000 });
    cek('hp.css TIDAK dimuat di komputer', await web.locator('link[data-hp]').count() === 0);
    cek('body tanpa kelas hp-app', await web.locator('body.hp-app').count() === 0);
    cek('tidak ada markup HP di web',
      await web.locator('.hp-menu, .hp-kotak, .hp-sheet, .hp-kartu, .hp-rumah, .nav-hp').count() === 0);
    cek('bilah atas tetap tampil di web',
      await web.evaluate(() => getComputedStyle(document.querySelector('.topbar')).display !== 'none'));
    cek('beranda web tetap punya 4 kartu statistik', await web.locator('.stat-kartu').count() === 4);
    cek('panel Billing Bulanan tetap ada di web',
      await web.evaluate(() => document.body.innerText.includes('Billing Bulanan')));
    cek('sidebar tampil di web', await web.evaluate(() => {
      const s = document.querySelector('.sidebar');
      return s && s.getBoundingClientRect().left >= -1;
    }));
    cek('tombol ☰ ada di web', await web.locator('.tombol-menu').count() === 1);
    cek('jarak antar kartu web tetap >=16px', await web.evaluate(() => {
      const s = document.querySelector('.stat');
      return parseFloat(getComputedStyle(s).gap) >= 16;
    }));
    cek('web tidak melebar', await web.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await web.close();

    console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
  } finally {
    try { if (browser) await browser.close(); } catch (e) { /* diabaikan */ }
    if (app) { try { app.kill('SIGTERM'); } catch (e) { /* diabaikan */ } }
    await new Promise((r) => setTimeout(r, 400));
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* diabaikan */ }
  }
  process.exit(gagal ? 1 : 0);
}

main().catch((e) => { console.error('UJI GAGAL:', e && e.stack ? e.stack : e); if (app) app.kill('SIGTERM'); process.exit(1); });
