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

module.exports = { menuUntuk };
