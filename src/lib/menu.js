'use strict';
// Menu samping. Satu tempat supaya sidebar & hak akses tidak pernah beda.
const base = (req) => (req && req.BASE) || '';

function menuUntuk(req, badge = {}) {
  const user = req.user || {};
  const b = base(req);
  const role = user.role || 'pelanggan';
  // Di jalur pembeli (/t/<kode>) menu penyedia TIDAK boleh muncul (permintaan pemilik aplikasi):
  // pemilik aplikasi mengelola pembeli dari aplikasinya sendiri, bukan dari akun pembeli.
  const diPembeli = Boolean(req && req.tenant);
  const admin = role === 'admin';
  const operator = role === 'operator';
  const reseller = role === 'reseller';

  // Peran "pemilik" (penjual aplikasi) hanya memakai panel pemilik, bukan data ISP.
  // (Di jalur pembeli, peran ini sudah diturunkan menjadi `admin` oleh middleware tenant.)
  if (role === 'pemilik' && !diPembeli) {
    return [
      { grup: 'Jual Aplikasi', item: [
        { label: 'Panel Pemilik', ikon: '👑', url: `${b}/pemilik` },
        { label: 'Lisensi Aplikasi Ini', ikon: '📄', url: `${b}/lisensi` },
        { label: 'Profil Saya', ikon: '👤', url: `${b}/akun` },
      ] },
    ];
  }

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

  const billing = [];
  if (!reseller) billing.push({ label: 'Member', ikon: '👥', url: `${b}/pelanggan` });
  else billing.push({ label: 'Member Saya', ikon: '👥', url: `${b}/pelanggan` });
  billing.push({ label: 'Tagihan', ikon: '🧾', url: `${b}/tagihan`, badge: badge.tagihan });
  billing.push({ label: 'Paket Internet', ikon: '📦', url: `${b}/paket` });
  if (!reseller) billing.push({ label: 'Pembayaran', ikon: '💵', url: `${b}/pembayaran`, badge: badge.pembayaran_tagihan });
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
  if (admin) adminGrup.push({ label: 'Pengguna', ikon: '🧑‍💼', url: `${b}/pengguna` });
  if (admin) adminGrup.push({ label: 'Log Aktivitas', ikon: '📋', url: `${b}/log` });
  if (admin) adminGrup.push({ label: 'Pengaturan', ikon: '🛠️', url: `${b}/pengaturan` });
  if (admin) adminGrup.push({ label: 'Lisensi', ikon: '📄', url: `${b}/lisensi` });
  if (admin && !diPembeli) {
    adminGrup.push({ label: 'Panel Pemilik', ikon: '👑', url: `${b}/pemilik`, badge: badge.lisensiHampirHabis });
  }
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
  '/voucher': { label: 'Voucher', ikon: 'voucher' },
  '/saldo': { label: 'Saldo', ikon: 'saldo' },
  '/akun': { label: 'Akun', ikon: 'akun' },
  '/pemilik': { label: 'Pemilik', ikon: 'mahkota' },
};

/** Urutan tab per peran (maksimal 5, seperti contoh). */
const URUTAN_TAB_HP = {
  admin: ['/dashboard', '/pelanggan', '/tagihan', '/kas', '/pengaturan'],
  operator: ['/dashboard', '/pelanggan', '/tagihan', '/sesi', '/akun'],
  reseller: ['/dashboard', '/pelanggan', '/tagihan', '/saldo', '/akun'],
  pemilik: ['/dashboard', '/pemilik', '/akun'],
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
 * @param {string} role  'admin' | 'operator' | 'reseller' | 'pemilik' | ...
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
