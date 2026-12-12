'use strict';
// Membuat ikon aplikasi (PNG) dari gambar vektor SVG memakai Playwright.
// Jalankan: npm run ikon
const fs = require('fs');
const path = require('path');

const AKAR = path.join(__dirname, '..');
const KELUAR = path.join(AKAR, 'public', 'ikon');

function svg(ukuran, maskable = false) {
  const s = ukuran;
  // Zona aman untuk maskable: konten diperkecil ke 60% di tengah.
  const skala = maskable ? 0.6 : 0.78;
  const p = s * (1 - skala) / 2;
  const dalam = s * skala;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#4f46e5"/>
      <stop offset="1" stop-color="#8b5cf6"/>
    </linearGradient>
  </defs>
  ${maskable ? `<rect width="${s}" height="${s}" fill="url(#g)"/>`
    : `<rect width="${s}" height="${s}" rx="${s * 0.22}" fill="url(#g)"/>`}
  <g transform="translate(${p},${p})">
    <g fill="#ffffff">
      <rect x="${dalam * 0.30}" y="${dalam * 0.72}" width="${dalam * 0.10}" height="${dalam * 0.16}" rx="${dalam * 0.05}"/>
      <rect x="${dalam * 0.45}" y="${dalam * 0.58}" width="${dalam * 0.10}" height="${dalam * 0.30}" rx="${dalam * 0.05}"/>
      <rect x="${dalam * 0.60}" y="${dalam * 0.40}" width="${dalam * 0.10}" height="${dalam * 0.48}" rx="${dalam * 0.05}"/>
      <path d="M ${dalam * 0.16} ${dalam * 0.44}
               A ${dalam * 0.34} ${dalam * 0.34} 0 0 1 ${dalam * 0.84} ${dalam * 0.44}"
            fill="none" stroke="#ffffff" stroke-width="${dalam * 0.075}" stroke-linecap="round"/>
      <path d="M ${dalam * 0.29} ${dalam * 0.63}
               A ${dalam * 0.21} ${dalam * 0.21} 0 0 1 ${dalam * 0.71} ${dalam * 0.63}"
            fill="none" stroke="#ffffff" stroke-opacity="0.85" stroke-width="${dalam * 0.07}" stroke-linecap="round"/>
      <circle cx="${dalam * 0.50}" cy="${dalam * 0.80}" r="${dalam * 0.055}"/>
    </g>
  </g>
</svg>`;
}

async function main() {
  // Playwright sudah tersedia di lingkungan ini (jangan install).
  const { chromium } = require('playwright');
  if (!fs.existsSync(KELUAR)) fs.mkdirSync(KELUAR, { recursive: true });

  const berkas = [
    { nama: 'ikon-192.png', ukuran: 192, maskable: false },
    { nama: 'ikon-512.png', ukuran: 512, maskable: false },
    { nama: 'ikon-maskable-512.png', ukuran: 512, maskable: true },
    { nama: 'apple-touch-icon.png', ukuran: 180, maskable: false },
  ];

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 600, height: 600 } });
  for (const b of berkas) {
    const html = `<!DOCTYPE html><html><body style="margin:0;background:transparent">${svg(b.ukuran, b.maskable)}</body></html>`;
    await page.setContent(html, { waitUntil: 'load' });
    const el = await page.$('svg');
    await el.screenshot({
      path: path.join(KELUAR, b.nama),
      omitBackground: !b.maskable,
    });
    console.log('dibuat:', b.nama);
  }
  await browser.close();

  // Verifikasi sederhana: berkas ada & ukurannya wajar.
  for (const b of berkas) {
    const p = path.join(KELUAR, b.nama);
    const st = fs.statSync(p);
    if (st.size < 500) throw new Error(`Ikon ${b.nama} mencurigakan (${st.size} byte)`);
    console.log(`${b.nama}: ${st.size} byte`);
  }
  console.log('Selesai. Ikon tersimpan di public/ikon/.');
}

main().catch((e) => {
  console.error('Gagal membuat ikon:', e.message);
  process.exit(1);
});
