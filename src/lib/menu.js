'use strict';
// Menu samping. Satu tempat supaya sidebar & hak akses tidak pernah beda.
const base = (req) => (req && req.BASE) || '';

function menuUntuk(req, badge = {}) {
  const user = req.user || {};
  const b = base(req);
  const role = user.role || 'pelanggan';
  const admin = role === 'admin';
  const operator = role === 'operator';
  const reseller = role === 'reseller';

  const daftar = [];
  daftar.push({
    grup: 'Utama',
    item: [{ label: 'Dashboard', ikon: '🏠', url: `${b}/dashboard` }],
  });

  // Pelanggan hanya memakai portal (beranda + profil), tidak ada menu internal.
  if (role === 'pelanggan') {
    daftar.push({
      grup: 'Akun',
      item: [
        { label: 'Beranda Saya', ikon: '🏠', url: `${b}/dashboard` },
        { label: 'Profil & Password', ikon: '👤', url: `${b}/akun` },
      ],
    });
    return daftar;
  }

  // OPERATOR = setara peran "TEKNISI" di wifi-billing. Permintaan user 18 Des 2026:
  // "untuk akun operator menunya sama kan kaya di akun teknisi wifi billing".
  // Susunan mengikuti grup menu teknisi wifi-billing (Utama → Data & Peta → Perangkat →
  // Layanan → Lainnya), dengan halaman yang ADA di aplikasi ini:
  //   Data Pelanggan → Member · Pembayaran Pelanggan → Pembayaran · MAP → Peta Pelanggan
  //   Online/Offline + Sesi PPPoE → Sesi / Online · Akun PPPoE
  //   Tiket/Absensi (tidak ada di aplikasi ini) → Voucher Hotspot · Profil Hotspot ·
  //   Kas & Buku Besar (setara "Rekap Setoran" di wifi-billing)
  // Jangan menambah menu admin (NAS, ACS, Paket, Pengguna, Pengaturan) di sini — route-nya
  // tetap 403 untuk operator.
  if (operator) {
    return [
      { grup: 'Utama', item: [{ label: 'Dashboard', ikon: '🏠', url: `${b}/dashboard` }] },
      {
        grup: 'Data & Peta',
        item: [
          { label: 'Member', ikon: '👥', url: `${b}/pelanggan` },
          { label: 'Riwayat Pembayaran', ikon: '💵', url: `${b}/pembayaran`, badge: badge.pembayaran_tagihan },
          { label: 'Peta Pelanggan', ikon: '🗺️', url: `${b}/peta` },
        ],
      },
      {
        grup: 'Perangkat',
        item: [
          { label: 'Sesi / Online', ikon: '📶', url: `${b}/sesi`, badge: badge.sesi },
          { label: 'Akun PPPoE', ikon: '🌐', url: `${b}/pppoe`, badge: badge.pppoe },
        ],
      },
      {
        grup: 'Layanan',
        item: [
          { label: 'Voucher Hotspot', ikon: '🎟️', url: `${b}/voucher`, badge: badge.voucher },
          { label: 'Profil Hotspot', ikon: '⚙️', url: `${b}/profil-hotspot` },
          { label: 'Kas & Buku Besar', ikon: '📒', url: `${b}/kas` },
        ],
      },
      { grup: 'Lainnya', item: [{ label: 'Profil Saya', ikon: '👤', url: `${b}/akun` }] },
    ];
  }

  const billing = [];
  if (!reseller) billing.push({ label: 'Member', ikon: '👥', url: `${b}/pelanggan` });
  else billing.push({ label: 'Member Saya', ikon: '👥', url: `${b}/pelanggan` });
  billing.push({ label: 'Tagihan', ikon: '🧾', url: `${b}/tagihan`, badge: badge.tagihan });
  billing.push({ label: 'Paket Internet', ikon: '📦', url: `${b}/paket` });
  if (!reseller) billing.push({ label: 'Riwayat Pembayaran', ikon: '💵', url: `${b}/pembayaran`, badge: badge.pembayaran_tagihan });
  if (admin || operator) billing.push({ label: 'Pembayaran Online', ikon: '💳', url: `${b}/pembayaran-online`, badge: badge.bayarOnline });
  daftar.push({ grup: 'Billing', item: billing });

  const jar = [];
  if (operator || admin) jar.push({ label: 'Akun PPPoE', ikon: '🌐', url: `${b}/pppoe`, badge: badge.pppoe });
  jar.push({ label: 'Sesi / Online', ikon: '📶', url: `${b}/sesi`, badge: badge.sesi });
  jar.push({ label: 'Voucher Hotspot', ikon: '🎟️', url: `${b}/voucher`, badge: badge.voucher });
  if (operator || admin) jar.push({ label: 'Profil Hotspot', ikon: '⚙️', url: `${b}/profil-hotspot` });
  if (admin) jar.push({ label: 'NAS / Router', ikon: '🛰️', url: `${b}/nas` });
  if (admin || operator) jar.push({ label: 'Peta Pelanggan', ikon: '🗺️', url: `${b}/peta` });
  if (admin) jar.push({ label: 'Perangkat ACS', ikon: '📶', url: `${b}/acs` });
  daftar.push({ grup: 'Jaringan', item: jar });

  if (!reseller) {
    daftar.push({
      grup: 'Keuangan',
      item: [
        { label: 'Kas & Buku Besar', ikon: '📒', url: `${b}/kas` },
        { label: 'Laporan', ikon: '📈', url: `${b}/laporan` },
      ],
    });
  }

  const adminGrup = [];
  if (admin) adminGrup.push({ label: 'Reseller', ikon: '🤝', url: `${b}/reseller` });
  if (reseller) adminGrup.push({ label: 'Saldo Saya', ikon: '💰', url: `${b}/saldo` });
  if (admin || reseller) adminGrup.push({ label: 'Jual Voucher', ikon: '🛒', url: `${b}/penjualan` });
  // Panel penyewa (model terpusat) HANYA untuk pemilik aplikasi: akun penyewa dibuat di sini.
  // Penyewa sendiri tidak pernah melihat menu ini (req.tenant terisi untuk mereka).
  if (admin && !req.tenant) adminGrup.push({ label: 'Pembeli / Penyewa', ikon: '🏢', url: `${b}/pembeli` });
  if (admin) adminGrup.push({ label: 'Pengguna', ikon: '🧑‍💼', url: `${b}/pengguna` });
  if (admin) adminGrup.push({ label: 'Log Aktivitas', ikon: '📋', url: `${b}/log` });
  if (admin) adminGrup.push({ label: 'Pengaturan', ikon: '🛠️', url: `${b}/pengaturan` });
  if (admin) adminGrup.push({ label: 'Lisensi', ikon: '📄', url: `${b}/lisensi` });
  if (adminGrup.length) daftar.push({ grup: 'Administrasi', item: adminGrup });

  daftar.push({
    grup: 'Akun',
    item: [{ label: 'Profil Saya', ikon: '👤', url: `${b}/akun` }],
  });

  return daftar.filter((g) => g.item.length);
}

/* ======================================================================
   BILAH TAB BAWAH (tampilan HP gaya aplikasi)

   Permintaan user 13 Des 2026 (contoh foto aplikasi ASA IT): beranda HP = dashboard
   penuh seperti contoh, dengan bilah tab bawah 5 tombol. Tab diambil dari menu yang
   MEMANG boleh dibuka peran itu (`menuUntuk`), jadi tidak ada tab yang menuntun ke
   halaman 403.
   ====================================================================== */

/** Keterangan tiap tab: label + jenis ikon SVG (digambar di views/partials/nav-bawah-hp.ejs). */
const INFO_TAB_HP = {
  '/dashboard': { label: 'Beranda', ikon: 'home' },
  '/pelanggan': { label: 'Member', ikon: 'users' },
  '/tagihan': { label: 'Tagihan', ikon: 'tagihan' },
  '/kas': { label: 'Kas', ikon: 'kas' },
  '/laporan': { label: 'Laporan', ikon: 'laporan' },
  '/pengaturan': { label: 'Pengaturan', ikon: 'gear' },
  '/sesi': { label: 'Sesi', ikon: 'globe' },
  // Tab "Pembayaran" untuk OPERATOR — meniru tab "Pembayaran Pelanggan" milik teknisi
  // wifi-billing (permintaan user 18 Des 2026).
  '/pembayaran': { label: 'Riwayat', ikon: 'kas' },
  '/voucher': { label: 'Voucher', ikon: 'voucher' },
  '/saldo': { label: 'Saldo', ikon: 'saldo' },
  '/akun': { label: 'Akun', ikon: 'akun' },
};

/** Urutan tab per peran (maksimal 5, seperti contoh). */
const URUTAN_TAB_HP = {
  admin: ['/dashboard', '/pelanggan', '/tagihan', '/kas', '/pengaturan'],
  // Operator = teknisi (wifi-billing): Beranda · Pelanggan · Pembayaran · Sesi · Akun.
  operator: ['/dashboard', '/pelanggan', '/pembayaran', '/sesi', '/akun'],
  reseller: ['/dashboard', '/pelanggan', '/tagihan', '/saldo', '/akun'],
};
/** Cadangan bila peran tidak dikenal (mis. peran baru kelak). */
const URUTAN_CADANGAN = ['/dashboard', '/pelanggan', '/tagihan', '/kas', '/laporan',
  '/pengaturan', '/sesi', '/voucher', '/saldo', '/akun'];

/**
 * Tab bilah bawah HP untuk sebuah peran (maks 5).
 * Dipakai DUA tempat supaya keduanya selalu sama:
 *   1. `views/partials/nav-bawah-hp.ejs` — bilah bawahnya sendiri;
 *   2. `views/dashboard/index-hp.ejs` — untuk menyembunyikan menu yang sudah ada di bilah
 *      bawah (supaya tidak dobel).
 * @param {Array} grup   `menuUntuk()` — menu yang boleh dibuka peran tersebut
 * @param {string} role  'admin' | 'operator' | 'reseller' | 'pelanggan'
 */
function tabHp(grup, role) {
  // Peta jalur menu → URL lengkapnya (URL menu sudah berawalan base/platform + /t/<kode>).
  const urlMenu = new Map();
  (grup || []).forEach((g) => (g.item || []).forEach((m) => {
    const url = String(m.url || '').replace(/\/+$/, '');
    if (!url) return;
    const potong = url.lastIndexOf('/');
    if (potong >= 0) urlMenu.set(url.slice(potong), url);
  }));
  const urutan = URUTAN_TAB_HP[role] || URUTAN_CADANGAN;
  const hasil = [];
  urutan.forEach((jalur) => {
    if (hasil.length >= 5 || !INFO_TAB_HP[jalur]) return;
    const url = urlMenu.get(jalur);
    if (!url) return;                     // peran ini tidak boleh membuka halaman itu
    hasil.push(Object.assign({ url }, INFO_TAB_HP[jalur]));
  });
  return hasil;
}

module.exports = { menuUntuk, tabHp, INFO_TAB_HP, URUTAN_TAB_HP };
