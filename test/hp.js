'use strict';
/**
 * Uji TAMPILAN HP (gaya aplikasi) — dipisah dari tampilan web.
 *
 * Yang dijaga (permintaan user 14 Des 2026 — contoh foto aplikasi "ASA IT"):
 *  - hp.css HANYA dimuat di perangkat HP (User-Agent), bukan di komputer.
 *  - Beranda HP = DASHBOARD PENUH gaya aplikasi: pita merek + pemilih bulan, kartu
 *    PENDAPATAN (Transfer/Cash, Pemasukan/Pengeluaran, Potensi/Lunas/Belum lunas),
 *    STATUS PELANGGAN 6 kartu, PPPoE 3 kartu, lalu kotak menu sisanya.
 *  - BILAH TAB BAWAH 5 tombol ada lagi (Beranda/Member/Tagihan/Kas/Pengaturan) dan
 *    menandai tab yang sedang aktif.
 *  - Palet NAVY (sesuai contoh), bukan abu/ungu; halaman login di HP ikut navy.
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
// DB_PATH untuk PROSES UJI ini juga: sebagian pemeriksaan me-require modul aplikasi langsung
// (mis. src/lib/tampilan). Tanpa ini modul membuka data/billing.db yang sebenarnya.
process.env.DB_PATH = path.join(DIR, 'b.db');
const { beriLisensi } = require('./bantu');
beriLisensi(path.join(DIR, 'b.db'));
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

    console.log('\n1. Beranda HP = dashboard penuh gaya aplikasi (navy)');
    cek('hp.css dimuat', await hp.locator('link[data-hp]').count() === 1);
    cek('hp.css menunjuk berkas yang benar', /\/css\/hp\.css\?v=/.test(await hp.locator('link[data-hp]').getAttribute('href')));
    cek('body memakai kelas hp-app', await hp.locator('body.hp-app').count() === 1);
    cek('bilah atas (nama app + ikon) DIHAPUS di HP',
      await hp.evaluate(() => getComputedStyle(document.querySelector('.topbar')).display === 'none'));
    cek('pita merek + pemilih bulan tampil', await hp.locator('.hp-pita').count() === 1
      && await hp.locator('.hp-bulan select').count() === 1);
    cek('kartu PENDAPATAN besar tampil (hero)', await hp.locator('.hp-hero').count() === 1);
    cek('hero memuat Transfer/Cash/Pemasukan/Pengeluaran', await hp.evaluate(() => {
      const t = document.querySelector('.hp-hero').innerText;
      return ['Transfer', 'Cash', 'Pemasukan', 'Pengeluaran'].every((k) => new RegExp(k, 'i').test(t));
    }));
    cek('hero memuat Potensi/Lunas/Belum lunas', await hp.evaluate(() => {
      const t = document.querySelector('.hp-hero').innerText;
      return ['Potensi', 'Lunas', 'Belum lunas'].every((k) => new RegExp(k, 'i').test(t));
    }));
    cek('bilah tab bawah ada (5 tab)', await hp.locator('.nav-hp-item').count() === 5,
      String(await hp.locator('.nav-hp-item').count()));
    cek('label tab = Beranda/Member/Tagihan/Kas/Pengaturan', await hp.evaluate(() => {
      const t = [...document.querySelectorAll('.nav-hp-teks')].map((e) => e.textContent.trim());
      return JSON.stringify(t) === JSON.stringify(['Beranda', 'Member', 'Tagihan', 'Kas', 'Pengaturan']);
    }), JSON.stringify(await hp.evaluate(() => [...document.querySelectorAll('.nav-hp-teks')].map((e) => e.textContent.trim()))));
    cek('tab Beranda ditandai aktif', await hp.evaluate(() => {
      const a = document.querySelector('.nav-hp-item.aktif');
      return Boolean(a) && /Beranda/.test(a.textContent);
    }));
    cek('bilah tab tidak menutupi isi (ada ruang bawah)', await hp.evaluate(() =>
      parseFloat(getComputedStyle(document.body).paddingBottom) >= 80));
    cek('panel web (Billing Bulanan/Hotspot/Integrasi) tidak dirender di HP',
      await hp.evaluate(() => !document.querySelector('.stat')
        && !document.body.innerText.includes('Billing Bulanan')));
    cek('3 kartu status pelanggan (Baru/Aktif/Nonaktif)', await hp.evaluate(() =>
      [...document.querySelectorAll('.hp-status-kepala span')].map((e) => e.textContent.trim())
        .filter((t) => ['Baru', 'Aktif', 'Nonaktif'].includes(t)).length === 3));
    // Permintaan user 15 Des 2026: kartu Lunas / Belum lunas / Jatuh tempo DIHAPUS dari
    // Status Pelanggan — angkanya sudah ada di kartu Pendapatan.
    cek('kartu Lunas/Belum lunas/Jatuh tempo tidak diulang', await hp.evaluate(() =>
      ![...document.querySelectorAll('.hp-status-kepala span')]
        .some((e) => ['Lunas', 'Belum lunas', 'Jatuh tempo'].includes(e.textContent.trim()))));
    cek('kartu status lebih kecil (tinggi <= 104px)', await hp.evaluate(() =>
      document.querySelector('.hp-status').getBoundingClientRect().height <= 104));
    cek('3 kartu PPPoE (Online/Offline/Suspend)', await hp.evaluate(() =>
      ['Online', 'Offline', 'Suspend'].every((k) =>
        [...document.querySelectorAll('.hp-status-kepala span')].some((e) => e.textContent.trim() === k))));
    cek('kartu status membuka daftar tersaring', await hp.evaluate(() =>
      [...document.querySelectorAll('.hp-status')].every((a) => {
        const h = a.getAttribute('href') || '';
        return /\/(pelanggan|tagihan|pppoe|sesi)\?/.test(h) || /\/(pelanggan|sesi)$/.test(h);
      })));
    cek('kartu "Baru" → /pelanggan?baru=1', await hp.evaluate(() =>
      Boolean(document.querySelector('.hp-status.baru[href*="baru=1"]'))));
    cek('kartu Pendapatan memuat Lunas & Belum lunas (pengganti kartu status)', await hp.evaluate(() => {
      const t = document.querySelector('.hp-hero').innerText;
      return /lunas/i.test(t);
    }));
    cek('kotak menu banyak (>=10)', await hp.locator('.hp-menu').count() >= 10, String(await hp.locator('.hp-menu').count()));
    cek('menu dikelompokkan dengan judul grup', await hp.locator('.hp-menu-judul').count() >= 2);
    cek('menu yang sudah ada di bilah tab TIDAK diulang',
      await hp.evaluate(() => ![...document.querySelectorAll('a.hp-menu')]
        .some((a) => /\/(dashboard|pelanggan|tagihan|kas|pengaturan)$/.test(a.getAttribute('href') || ''))));
    cek('setiap kotak menu bergaya lembar (data-lembar)',
      await hp.locator('a.hp-menu[data-lembar]').count()
        === await hp.locator('a.hp-menu').count());
    cek('menu 3 kolom', await hp.evaluate(() =>
      getComputedStyle(document.querySelector('.hp-menu-grid')).gridTemplateColumns.split(' ').length === 3));
    cek('jarak antar kotak menu >=9px', await hp.evaluate(() =>
      parseFloat(getComputedStyle(document.querySelector('.hp-menu-grid')).gap) >= 9));
    cek('jarak antar kartu status >=8px', await hp.evaluate(() =>
      parseFloat(getComputedStyle(document.querySelector('.hp-status-grid')).gap) >= 8));
    // Permintaan user 15 Des 2026: blok menu "Profil Saya" & tombol Keluar BESAR dihapus
    // dari beranda — keduanya pindah ke tombol avatar di pita atas.
    cek('tombol Keluar besar di beranda sudah dihapus', await hp.locator('.hp-keluar').count() === 0);
    cek('menu Profil Saya tidak diulang di beranda', await hp.evaluate(() =>
      ![...document.querySelectorAll('a.hp-menu')].some((a) => /\/akun$/.test(a.getAttribute('href') || ''))));
    // Permintaan user 18 Des 2026: "beranda jual vocer hapus karna sudah ada vocer hotspot".
    cek('beranda HP tanpa kotak menu "Jual Voucher"', await hp.evaluate(() =>
      ![...document.querySelectorAll('a.hp-menu')].some((a) =>
        /\/penjualan$/.test(a.getAttribute('href') || '') || /Jual Voucher/.test(a.textContent))));
    cek('kotak menu "Voucher Hotspot" tetap ada', await hp.evaluate(() =>
      [...document.querySelectorAll('a.hp-menu')].some((a) => /\/voucher$/.test(a.getAttribute('href') || ''))));
    // Permintaan user 18 Des 2026: "di beranda pembayaran ganti namanya dengan riwayat pembayaran".
    cek('kotak menu memakai nama "Riwayat Pembayaran"', await hp.evaluate(() =>
      [...document.querySelectorAll('a.hp-menu')].some((a) =>
        /\/pembayaran$/.test(a.getAttribute('href') || '') && /Riwayat Pembayaran/i.test(a.textContent))));
    cek('tidak ada kotak menu berlabel "Pembayaran" saja', await hp.evaluate(() =>
      ![...document.querySelectorAll('a.hp-menu')].some((a) =>
        /\/pembayaran$/.test(a.getAttribute('href') || '') && a.textContent.trim() === 'Pembayaran')));
    cek('tombol avatar akun ada di pita', await hp.locator('.hp-akun summary').count() === 1);
    await hp.locator('.hp-akun summary').click();
    cek('menu akun memuat Profil Saya & Keluar', await hp.evaluate(() => {
      const t = [...document.querySelectorAll('.hp-akun-menu a, .hp-akun-menu button')].map((e) => e.textContent.trim());
      return t.some((x) => /Profil Saya/.test(x)) && t.some((x) => /Keluar/.test(x));
    }), JSON.stringify(await hp.evaluate(() => [...document.querySelectorAll('.hp-akun-menu a, .hp-akun-menu button')].map((e) => e.textContent.trim()))));
    await hp.locator('.hp-akun summary').click();
    // Permintaan user 16 Des 2026: tombol "Instal HP" DIHAPUS dari beranda (pindah ke
    // Profil Saya, dan hanya untuk alamat domain/HTTPS).
    cek('beranda tidak lagi punya tombol Instal HP', await hp.locator('[data-pasang-app]').count() === 0);
    cek('Laporan digabung ke kelompok Administrasi', await hp.evaluate(() => {
      const a = [...document.querySelectorAll('a.hp-menu')]
        .find((x) => /\/laporan$/.test(x.getAttribute('href') || ''));
      if (!a) return false;
      const grup = a.closest('.hp-menu-grup');
      return Boolean(grup) && /administrasi/i.test(grup.querySelector('.hp-menu-judul').textContent);
    }));
    cek('kelompok Keuangan tidak lagi berisi Laporan', await hp.evaluate(() => {
      const g = [...document.querySelectorAll('.hp-menu-grup')]
        .find((x) => /keuangan/i.test(x.querySelector('.hp-menu-judul').textContent));
      return !g || ![...g.querySelectorAll('a.hp-menu')].some((a) => /\/laporan$/.test(a.getAttribute('href') || ''));
    }));
    cek('palet HP navy (bukan ungu/abu)', await hp.evaluate(() => {
      const akar = getComputedStyle(document.body);
      const aksen = akar.getPropertyValue('--warna').trim().toLowerCase();
      const pita = getComputedStyle(document.querySelector('.hp-pita')).backgroundImage;
      const kartu = getComputedStyle(document.querySelector('.hp-status')).backgroundColor;
      // latar terang, aksen navy, pita navy, kartu status putih
      return aksen === '#22354c' && /rgb\(34, 53, 76\)/.test(pita) && kartu === 'rgb(255, 255, 255)';
    }), await hp.evaluate(() => {
      const a = getComputedStyle(document.body);
      return `${a.getPropertyValue('--warna')} | ${getComputedStyle(document.querySelector('.hp-pita')).backgroundImage.slice(0, 40)}`;
    }));
    cek('bilah bawah HP berwarna navy', await hp.evaluate(() =>
      /rgb\(34, 53, 76\)/.test(getComputedStyle(document.querySelector('.nav-hp')).backgroundImage)));

    console.log('\n2. Kotak menu membuka LEMBAR di atas beranda');
    // /tagihan & /kas sekarang ada di BILAH TAB (bukan kotak menu), jadi lembar diuji
    // lewat menu yang memang masih berupa kotak: Voucher Hotspot.
    await hp.locator('a[data-lembar][href$="/voucher"]').first().click();
    await hp.waitForTimeout(1200);
    cek('lembar terbuka', await hp.locator('#hp-sheet.terbuka').count() === 1);
    cek('alamat halaman TIDAK berpindah', hp.url().endsWith('/dashboard'), hp.url());
    cek('judul lembar terisi', /Voucher/.test(await hp.locator('.hp-sheet-judul').innerText()),
      await hp.locator('.hp-sheet-judul').innerText());
    cek('isi lembar = iframe satu layar', await hp.evaluate(() => {
      const i = document.querySelector('.hp-sheet-isi');
      const r = i.getBoundingClientRect();
      return r.height > window.innerHeight * 0.7 && r.width === window.innerWidth;
    }));
    const bingkai = hp.frames()[1];
    cek('halaman di dalam lembar ditandai (judul tidak dobel)',
      await bingkai.evaluate(() => document.documentElement.classList.contains('hp-lembar-anak')));
    cek('bilah atas & tab bawah tidak TAMPIL juga di dalam lembar', await bingkai.evaluate(() =>
      getComputedStyle(document.querySelector('.topbar')).display === 'none'
        && (!document.querySelector('.nav-hp')
          || getComputedStyle(document.querySelector('.nav-hp')).display === 'none')));
    await hp.locator('[data-sheet-tutup]').click();
    await hp.waitForTimeout(400);
    cek('tombol ✕ menutup lembar', await hp.locator('#hp-sheet.terbuka').count() === 0);
    cek('kembali ke beranda', hp.url().endsWith('/dashboard'), hp.url());

    // KELUHAN NYATA user 18 Des 2026: "saat buka menu kadang-kadang reclose".
    // Dua penjaga: (a) halaman di dalam lembar yang memuat kotak `.pesan-sukses` STATIS
    // (bukan pesan flash) tidak boleh menutup lembar; (b) back() dari penutupan sebelumnya
    // tidak boleh menutup lembar yang baru dibuka.
    {
      await hp.locator('a[data-lembar][href$="/voucher"]').first().click();
      await hp.waitForTimeout(700);
      // Halaman Lisensi punya kotak sukses statis → dulu lembar menutup sendiri.
      await hp.evaluate((u) => { document.querySelector('.hp-sheet-isi').src = u; }, '/lisensi');
      await hp.waitForTimeout(2200);
      cek('lembar TIDAK menutup sendiri walau halaman di dalamnya punya kotak sukses statis',
        await hp.locator('#hp-sheet.terbuka').count() === 1);
      await hp.locator('[data-sheet-tutup]').click();
      await hp.waitForTimeout(300);
      // Tutup lalu langsung buka menu lain dalam satu tarikan (balapan history.back).
      await hp.evaluate(() => {
        document.querySelector('a[data-lembar][href$="/sesi"]').click();
        document.querySelector('[data-sheet-tutup]').click();
        document.querySelector('a[data-lembar][href$="/nas"]').click();
      });
      await hp.waitForTimeout(1800);
      cek('lembar baru tidak tertutup oleh back() penutupan sebelumnya',
        await hp.locator('#hp-sheet.terbuka').count() === 1);
      await hp.locator('[data-sheet-tutup]').click();
      await hp.waitForTimeout(400);
    }

    console.log('\n2a. Tombol Tambah TETAP ADA di halaman yang dibuka sebagai lembar (17 Des 2026)');
    // Permintaan user 17 Des 2026: "di tampilan hp menu paket internet, voucher hotspot,
    // tidak ada untuk menambahkan". Dulu hp.css menyembunyikan seluruh `.hp-fab` di dalam
    // lembar (html.hp-lembar-anak .hp-fab{display:none}), padahal menu-menu itu SELALU
    // dibuka sebagai lembar dari beranda — jadi tombol Tambah hilang sama sekali di HP.
    for (const [href, nama] of [['/paket', 'Paket Internet'], ['/voucher', 'Voucher Hotspot']]) {
      await hp.goto(`http://127.0.0.1:${PORT}/dashboard`);
      await hp.locator(`a[data-lembar][href$="${href}"]`).first().click();
      await hp.waitForTimeout(1400);
      const isiLembar = hp.frameLocator('.hp-sheet-isi');
      const fab = isiLembar.locator('.hp-fab');
      cek(`${nama}: dibuka sebagai lembar`, await hp.locator('#hp-sheet.terbuka').count() === 1);
      cek(`${nama}: tombol Tambah ada di dalam lembar`, await fab.count() === 1);
      cek(`${nama}: tombol Tambah benar-benar terlihat`, await fab.isVisible().catch(() => false));
      if (await fab.count()) {
        await fab.first().click();
        await hp.waitForTimeout(350);
        cek(`${nama}: Tambah membuka modal form`, await isiLembar.locator('#hp-modal.terbuka').count() === 1);
        cek(`${nama}: form tampil di modal`, await isiLembar.locator('.hp-modal-isi form').count() >= 1);
        await isiLembar.locator('[data-modal-tutup]').click();
        await hp.waitForTimeout(250);
      }
      await hp.locator('[data-sheet-tutup]').click();
      await hp.waitForTimeout(350);
    }

    console.log('\n2b. Tombol TAMBAH gaya modal + pengaturan rapi (15 Des 2026)');
    // Paket contoh supaya form tambah member punya pilihan paket.
    await kirim(hp, `http://127.0.0.1:${PORT}/paket/simpan`,
      { nama: 'Paket Modal', harga: '120000', kecepatan: '10Mbps', masa_aktif_hari: '30', aktif: '1' });
    // Member: dulu TIDAK ada tombol tambah di tampilan HP.
    await hp.goto(`http://127.0.0.1:${PORT}/pelanggan`);
    cek('Member di HP punya tombol Tambah Member', await hp.locator('.hp-fab').count() === 1);
    cek('tombol tambah membuka form sebagai MODAL (lembar)',
      /Tambah Member/.test(await hp.locator('.hp-fab').innerText()));
    await hp.locator('.hp-fab').click();
    await hp.waitForTimeout(1200);
    cek('lembar form tambah member terbuka', await hp.locator('#hp-sheet.terbuka').count() === 1);
    cek('judul lembar = Tambah Member', /Tambah Member/.test(await hp.locator('.hp-sheet-judul').innerText()));
    cek('form member ada di dalam lembar',
      await hp.frameLocator('.hp-sheet-isi').locator('input[name=nama]').count() === 1);
    // Simpan lewat modal: lembar harus menutup sendiri & daftar di belakangnya diperbarui.
    const bingkaiTambah = hp.frameLocator('.hp-sheet-isi');
    await bingkaiTambah.locator('input[name=nama]').fill('Member Lewat Modal');
    await bingkaiTambah.locator('input[name=no_wa]').fill('081200000009');
    const pilihPaket = bingkaiTambah.locator('select[name=paket_id]');
    if (await pilihPaket.count()) await pilihPaket.selectOption({ index: 0 });
    await bingkaiTambah.locator('form[action$="/pelanggan/baru"] button[type=submit]').first().click();
    await hp.waitForTimeout(2600);
    cek('lembar tertutup sendiri setelah simpan', await hp.locator('#hp-sheet.terbuka').count() === 0);
    cek('member baru langsung tampil di daftar',
      await hp.evaluate(() => document.body.innerText.includes('Member Lewat Modal')));

    // Semua menu "tambah" memakai modal (kartu form di halaman itu dipindah ke modal).
    const modalUji = [['/reseller', 'reseller'], ['/pengguna', 'pengguna'], ['/paket', 'paket'],
      ['/pppoe', 'akun'], ['/nas', 'nas'], ['/profil-hotspot', 'profil'], ['/voucher', 'voucher'],
      ['/kas', 'kas']];
    for (const [j, id] of modalUji) {
      await hp.goto(`http://127.0.0.1:${PORT}${j}`);
      const ada = await hp.locator('.hp-fab').count();
      cek(`${j} punya tombol tambah`, ada === 1, String(ada));
      if (!ada) continue;
      await hp.locator('.hp-fab').first().click();
      await hp.waitForTimeout(250);
      cek(`${j} form terbuka sebagai modal`, await hp.locator('#hp-modal.terbuka').count() === 1);
      cek(`${j} form terlihat di modal`, await hp.locator('.hp-modal-isi form').count() >= 1);
      await hp.locator('[data-modal-tutup]').click();
      await hp.waitForTimeout(200);
      cek(`${j} form kembali ke halaman setelah modal ditutup`,
        await hp.locator(`#form-${id}`).count() === 1);
    }

    // Modal form halaman-sendiri benar-benar menyimpan (bukan hanya tampilan).
    await hp.goto(`http://127.0.0.1:${PORT}/reseller`);
    await hp.locator('.hp-fab').click();
    await hp.waitForTimeout(250);
    await hp.locator('.hp-modal-isi input[name=nama]').fill('Reseller Lewat Modal');
    await hp.locator('.hp-modal-isi input[name=email]').fill('reseller.modal@uji.test');
    await hp.locator('.hp-modal-isi input[name=sandi]').fill('rahasia123');
    await hp.locator('.hp-modal-isi button[type=submit]').first()
      .scrollIntoViewIfNeeded().catch(() => {});
    await hp.locator('.hp-modal-isi button[type=submit]').first().click({ force: true });
    await hp.waitForTimeout(2500);
    cek('reseller baru tersimpan lewat modal',
      await hp.evaluate(() => document.body.innerText.includes('Reseller Lewat Modal')));
    cek('modal tidak tertinggal terbuka setelah simpan',
      await hp.locator('#hp-modal.terbuka').count() === 0);

    // Pengaturan: pilihan bagian harus rapi (grid seragam), bukan baris acak.
    await hp.goto(`http://127.0.0.1:${PORT}/pengaturan`);
    cek('pilihan bagian pengaturan = grid 2 kolom', await hp.evaluate(() =>
      getComputedStyle(document.querySelector('.tab-baris')).gridTemplateColumns.split(' ').length === 2));
    cek('semua tombol bagian pengaturan tingginya sama', await hp.evaluate(() => {
      const t = [...document.querySelectorAll('.tab-baris a')].map((a) => Math.round(a.getBoundingClientRect().height));
      return t.length >= 8 && new Set(t).size === 1 && t[0] >= 44;
    }));
    cek('pengaturan tidak melebar di HP',
      await hp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1));

    console.log('\n2c. Form "Tambah" tidak dobel + Pembaruan ringkas (16 Des 2026)');
    // Permintaan user: "tambah akun yang saya tandai dobel dihilangkan saja karena sudah ada
    // tombol tambah akun di atas, sama di menu yang dobel dihilangkan saja".
    const formModal = [['/pppoe', 'form-akun'], ['/paket', 'form-paket'], ['/reseller', 'form-reseller'],
      ['/pengguna', 'form-pengguna'], ['/nas', 'form-nas'], ['/profil-hotspot', 'form-profil'],
      ['/voucher', 'form-voucher'], ['/kas', 'form-kas']];
    for (const [j, fid] of formModal) {
      await hp.goto(`http://127.0.0.1:${PORT}${j}`);
      cek(`${j}: kartu form tidak tampil dobel di HP`, await hp.evaluate((id) => {
        const el = document.getElementById(id);
        return Boolean(el) && getComputedStyle(el).display === 'none';
      }, fid));
      const tombol = hp.locator('.aksi-kepala a', { hasText: /^\+ Tambah/ }).first();
      if (await tombol.count()) {
        await tombol.click();
        await hp.waitForTimeout(250);
        cek(`${j}: tombol "+ Tambah" di kepala halaman membuka modal`,
          await hp.locator('#hp-modal.terbuka').count() === 1);
        cek(`${j}: form terlihat di dalam modal`, await hp.locator('.hp-modal-isi form').count() >= 1);
        await hp.locator('[data-modal-tutup]').click();
        await hp.waitForTimeout(150);
      }
    }
    // Saat MENGUBAH data (ada ?edit=), form harus tetap tampil di HP.
    await hp.goto(`http://127.0.0.1:${PORT}/paket?edit=1`);
    cek('form tetap tampil saat mengubah data (?edit=)', await hp.evaluate(() =>
      getComputedStyle(document.getElementById('form-paket')).display !== 'none'));

    // NAS: bagian "Lapor Sesi dari Router (API)" dihapus (permintaan user).
    await hp.goto(`http://127.0.0.1:${PORT}/nas`);
    cek('NAS tanpa bagian "Lapor Sesi"', await hp.evaluate(() => !/Lapor Sesi/.test(document.body.innerText)));
    cek('NAS tanpa token API', await hp.evaluate(() => !/Token API/.test(document.body.innerText)));
    // Permintaan user 18 Des 2026: kartu "Sinkron MikroTik" + tombol Uji koneksi / Sinkronkan
    // Semua / Tarik sesi / Bandingkan PINDAH ke menu NAS (dihapus dari Pengaturan → Sistem).
    cek('NAS memuat kartu Sinkron MikroTik', await hp.evaluate(() =>
      [...document.querySelectorAll('.kepala-kartu h2')].some((e) => /Sinkron MikroTik/.test(e.textContent))));
    cek('NAS memuat tombol Tarik sesi & Bandingkan', await hp.evaluate(() =>
      Boolean(document.querySelector('form[action$="/pengaturan/router-tarik-sesi"]'))
      && Boolean(document.querySelector('a[href$="/pppoe/bandingkan"]'))));
    // Kartu PPPoE "Online" di beranda membuka daftar sesi aktif (angka = sesi router).
    await hp.goto(`http://127.0.0.1:${PORT}/dashboard`);
    cek('kartu PPPoE Online membuka daftar sesi aktif', await hp.evaluate(() => {
      const a = document.querySelector('.hp-status.online');
      return Boolean(a) && /\/sesi$/.test(a.getAttribute('href') || '');
    }));

    // Pembaruan Sistem: ringkas seperti contoh, tanpa detail teknis.
    await hp.goto(`http://127.0.0.1:${PORT}/pengaturan?bagian=sistem`);
    cek('kartu "Pembaruan Sistem" ada', await hp.evaluate(() =>
      [...document.querySelectorAll('.kepala-kartu h2')].some((e) => /Pembaruan Sistem/.test(e.textContent))));
    cek('kartu pembaruan memuat Versi Saat Ini & Versi Terbaru', await hp.evaluate(() => {
      const h = [...document.querySelectorAll('.kepala-kartu h2')].find((e) => /Pembaruan Sistem/.test(e.textContent));
      const t = h.closest('.kartu').innerText;
      return /Versi Saat Ini/.test(t) && /Versi Terbaru/.test(t);
    }));
    cek('kartu pembaruan punya tombol Periksa Update & Update Sekarang', await hp.evaluate(() => {
      const h = [...document.querySelectorAll('.kepala-kartu h2')].find((e) => /Pembaruan Sistem/.test(e.textContent));
      const t = h.closest('.kartu').innerText;
      return /Periksa Update/.test(t) && /Update Sekarang/.test(t);
    }));
    // Permintaan user 19 Des 2026: tombol "Mulai ulang aplikasi" DIHAPUS (pembaruan kini
    // memulai ulang aplikasi sendiri). Jangan dihidupkan lagi di halaman ini.
    cek('tombol "Mulai ulang aplikasi" sudah dihapus', await hp.evaluate(() => {
      const h = [...document.querySelectorAll('.kepala-kartu h2')].find((e) => /Pembaruan Sistem/.test(e.textContent));
      const t = h.closest('.kartu').innerText;
      return !/Mulai ulang aplikasi/i.test(t)
        && !document.querySelector('form[action$="/pengaturan/pembaruan/mulai-ulang"]');
    }));
    cek('detail teknis pembaruan sudah dihapus', await hp.evaluate(() => {
      const h = [...document.querySelectorAll('.kepala-kartu h2')].find((e) => /Pembaruan Sistem/.test(e.textContent));
      const t = h.closest('.kartu').innerText;
      return !/Folder aplikasi|Repositori|Cabang|Komit terakhir|git pull/.test(t);
    }));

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
    cek('tanpa tombol beranda mengambang (bilah tab sudah ada)', await hp.locator('.hp-rumah').count() === 0);
    cek('tab Member aktif di /pelanggan', await hp.evaluate(() => {
      const a = document.querySelector('.nav-hp-item.aktif');
      return Boolean(a) && /Member/.test(a.textContent);
    }));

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
    // Halaman publik (login/setup) memuat app.js TANPA partial kaki yang mengisi
    // window.BASE_APP. Dulu akibatnya BASE kosong → service worker didaftarkan ke '/sw.js';
    // di subpath platform hasilnya 404/redirect dan aplikasi TIDAK BISA dipasang di HP.
    // Sekarang app.js menurunkan sendiri awalan aplikasi dari lokasi skripnya.
    await hp.goto(`http://127.0.0.1:${PORT}/login`);
    cek('halaman publik punya BASE_APP terisi (bukan undefined)',
      await hp.evaluate(() => typeof window.BASE_APP === 'string'),
      String(await hp.evaluate(() => String(window.BASE_APP))));
    cek('service worker didaftarkan dari halaman publik', await hp.evaluate(async () => {
      if (!navigator.serviceWorker) return false;
      const r = await navigator.serviceWorker.getRegistration();
      return Boolean(r);
    }));
    await hp.goto(`http://127.0.0.1:${PORT}/bayar`);
    cek('tanpa bilah tab bawah di halaman publik', await hp.locator('.nav-hp').count() === 0);
    cek('halaman publik di HP memakai latar navy', await hp.evaluate(() =>
      /rgb\(34, 53, 76\)|rgb\(22, 40, 60\)|rgb\(16, 31, 46\)/.test(getComputedStyle(document.body).backgroundImage)));
    cek('halaman bayar tidak melebar', await hp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1));

    console.log('\n5b. Aplikasi bisa dipasang di HP (PWA)');
    await hp.goto(`http://127.0.0.1:${PORT}/dashboard`);
    const man = await hp.evaluate(async () => (await fetch('manifest.webmanifest')).json());
    cek('manifest: display standalone', man.display === 'standalone');
    cek('manifest: start_url menuju dashboard', /\/dashboard/.test(String(man.start_url)));
    cek('manifest: ikon 192 & 512 (syarat pemasangan)', await hp.evaluate(async () => {
      const m = await (await fetch('manifest.webmanifest')).json();
      const ukuran = m.icons.map((i) => i.sizes);
      return ukuran.includes('192x192') && ukuran.includes('512x512');
    }));
    cek('manifest: ikon memakai berkas aplikasi sendiri (bukan logo sembarang)', await hp.evaluate(async () => {
      const m = await (await fetch('manifest.webmanifest')).json();
      return m.icons.every((i) => /\/ikon\/ikon-(192|512|maskable-512)\.png$/.test(i.src));
    }));
    cek('service worker terdaftar (syarat pemasangan)', await hp.evaluate(async () => {
      if (!navigator.serviceWorker) return false;
      const r = await navigator.serviceWorker.getRegistration();
      return Boolean(r);
    }));
    cek('beranda tidak menawarkan Instal lagi', (await hp.locator('[data-pasang-app]').count()) === 0);
    await hp.goto(`http://127.0.0.1:${PORT}/akun`);
    cek('tombol Instal ada di halaman Profil Saya', await hp.locator('[data-pasang-app]').count() >= 1);
    await hp.locator('[data-pasang-app]').first().click();
    await hp.waitForTimeout(250);
    cek('tombol Instal menampilkan panduan (bukan diam)', await hp.locator('#hp-modal.terbuka').count() === 1);
    cek('panduan menyebut Chrome / Layar Utama', await hp.evaluate(() =>
      /Chrome|Layar Utama/i.test(document.querySelector('.hp-modal-isi').innerText)));
    await hp.locator('[data-modal-tutup]').click();
    await hp.waitForTimeout(200);

    await hp.close();
    console.log('\n5c. Pemasangan aplikasi hanya ditawarkan lewat alamat aman (16 Des 2026)');
    // Permintaan user: "saat diinstal pakai IP lokal tidak bisa diinstal di HP" → tombol
    // Instal hanya untuk HTTPS/domain (atau localhost saat menguji).
    const Tampilan = require('../src/lib/tampilan');
    const pasang = (headers) => Tampilan.bisaPasang({ headers, protocol: 'http' });
    cek('domain HTTPS → boleh dipasang',
      pasang({ host: 'billing.contoh.com', 'x-forwarded-proto': 'https' }) === true);
    cek('IP lokal http → TIDAK ditawarkan',
      pasang({ host: '192.168.10.10:3005' }) === false);
    cek('localhost → boleh (untuk uji coba)',
      pasang({ host: 'localhost:3005' }) === true);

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
      await web.locator('.hp-menu, .hp-kotak, .hp-sheet, .hp-kartu, .hp-rumah, .nav-hp, .hp-pita, .hp-hero, .hp-status, .hp-fab, .hp-modal, .hp-akun').count() === 0);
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
