'use strict';
// Pengaturan aplikasi: identitas/branding, billing, pembayaran, WhatsApp, bayar online, ACS,
// template pesan, sistem. Bagian "integrasi" sudah DIHAPUS (18 Des 2026) — pindah ke /nas.
// Semua isian di sini BISA diubah pemilik aplikasi (pembeli) tanpa menyentuh kode.
const express = require('express');
const multer = require('multer');
const db = require('../db');
const h = require('../lib/helpers');
const set = require('../lib/settings');
const audit = require('../lib/audit');
const media = require('../lib/media');
const RouterSync = require('../lib/router-sync');
const RouterJadwal = require('../lib/router-jadwal');
const mk = require('../lib/mikrotik');
const tampilan = require('../lib/tampilan');
const Pembaruan = require('../lib/pembaruan');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();
const unggah = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

const BAGIAN = {
  identitas: ['nama_app', 'slogan_app', 'footer_app', 'warna_utama', 'nama_perusahaan', 'alamat_perusahaan',
    'no_whatsapp_admin', 'email_admin', 'website'],
  billing: ['mata_uang', 'prefix_invoice', 'prefix_pelanggan', 'jatuh_tempo_default', 'denda_persen',
    'ppn_persen', 'tagihan_otomatis_hari'],
  pembayaran: ['info_pembayaran', 'rekening'],
  // Bagian `integrasi` TIDAK ADA lagi (18 Des 2026): kredensial perangkat ada di kartu NAS,
  // setelan sinkron di bagian `router` (form-nya di /nas), dan `gateway_*` (lisensi) sudah
  // dihapus. Kunci `mikrotik_host/port/user/password` hanya dibaca sebagai cadangan lama —
  // jangan dihidupkan kembali sebagai isian di Pengaturan.
  router: ['router_sinkron_aktif', 'router_sesi_otomatis', 'router_sesi_interval', 'router_sesi_basi_menit',
    'mikrotik_nas_id'],
  template: ['pesan_tagihan', 'pesan_pembayaran', 'pesan_voucher', 'login_catatan', 'payung_hukum'],
  wa: ['wa_otomatis_aktif', 'wa_penyedia', 'wa_api_url', 'wa_token', 'wa_pengirim',
    'wa_otomatis_tagihan', 'wa_otomatis_bayar', 'wa_otomatis_pengingat', 'wa_pengingat_hari', 'wa_jam_kirim'],
  bayar: ['bayar_aktif', 'bayar_penyedia', 'bayar_mode', 'bayar_merchant', 'bayar_api_key',
    'bayar_private_key', 'bayar_metode', 'bayar_instruksi'],
  acs: ['acs_aktif', 'acs_url', 'acs_user', 'acs_password', 'acs_timeout'],
};

// Kotak centang: bila TIDAK dicentang, tidak ada di body — jadi harus ditulis '0'
// supaya bisa dimatikan (kalau hanya "ambil yang ada", saklar tidak pernah bisa dimatikan).
const CENTANG = {
  wa: ['wa_otomatis_aktif', 'wa_otomatis_tagihan', 'wa_otomatis_bayar', 'wa_otomatis_pengingat'],
  bayar: ['bayar_aktif'],
  acs: ['acs_aktif'],
  router: ['router_sinkron_aktif', 'router_sesi_otomatis'],
};

// Nilai rahasia yang tersamar: jangan menimpa nilai asli dengan bentuk tersamar.
function tersamar(nilai) {
  const s = String(nilai || '');
  if (s.length <= 4) return '••••';
  return s.slice(0, 3) + '••••' + s.slice(-3);
}

function ambilBagian(bagian, body) {
  const kunci = BAGIAN[bagian];
  if (!kunci) return {};
  const hasil = {};
  const rahasia = ['mikrotik_password', 'wa_token', 'bayar_api_key', 'bayar_private_key', 'acs_password'];
  for (const k of kunci) {
    if (!Object.prototype.hasOwnProperty.call(body, k)) continue;
    const nilai = String(body[k] ?? '').trim();
    if (rahasia.includes(k)) {
      const lama = String(set.ambil(k, ''));
      if (lama && nilai && nilai === tersamar(lama)) continue; // isian tidak diubah
    }
    hasil[k] = nilai;
  }
  return hasil;
}

router.get('/pengaturan', requireLogin, requireRole('admin'), (req, res) => {
  // CATATAN (18 Des 2026): bagian "integrasi" DIHAPUS dari daftar tab (permintaan user:
  // "menu integrasi hapus saja karna sudah ada nas"). Setelan sinkron router + token laporan
  // sesi sekarang ada di halaman NAS (`/nas`). Tautan lama `?bagian=integrasi` diarahkan ke sana.
  if (String(req.query.bagian || '') === 'integrasi') {
    return res.redirect(`${req.BASE}/nas`);
  }
  const bagian = ['identitas', 'billing', 'pembayaran', 'wa', 'bayar', 'acs', 'template', 'sistem']
    .includes(req.query.bagian) ? req.query.bagian : 'identitas';
  const salinan = { ...set.semua() };
  for (const k of ['mikrotik_password', 'wa_token', 'bayar_api_key', 'bayar_private_key', 'acs_password']) {
    if (salinan[k]) salinan[k] = tersamar(salinan[k]);
  }
  res.render('pengaturan/index', {
    judul: 'Pengaturan',
    bagian,
    s: salinan,
    ukuranDb: (() => {
      try { return require('fs').statSync(require('../config').DB_PATH).size; } catch (e) { return 0; }
    })(),
    jumlah: {
      pengguna: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
      pelanggan: db.prepare('SELECT COUNT(*) AS n FROM pelanggan').get().n,
      tagihan: db.prepare('SELECT COUNT(*) AS n FROM tagihan').get().n,
      voucher: db.prepare('SELECT COUNT(*) AS n FROM voucher').get().n,
      log: db.prepare('SELECT COUNT(*) AS n FROM log_aktivitas').get().n,
    },
    proxyMedia: media.pakaiProxy(),
    pembaruan: bagian === 'sistem' ? Pembaruan.info() : null,
    waRingkas: bagian === 'wa' ? require('../lib/wa-otomatis').ringkas() : null,
    waAntrean: bagian === 'wa'
      ? db.prepare('SELECT * FROM wa_pesan ORDER BY id DESC LIMIT 30').all() : [],
    bayarSiap: (() => { try { return require('../lib/gateway-bayar').siap(); } catch (e) { return false; } })(),
    acsSiap: (() => { try { return require('../lib/acs').siap(); } catch (e) { return false; } })(),
    acsAlasan: (() => { try { return require('../lib/acs').alasanBelumSiap(); } catch (e) { return ''; } })(),
  });
});

// Kirim antrean WhatsApp sekarang (tombol di Pengaturan → WhatsApp).
router.post('/pengaturan/wa-kirim', requireLogin, requireRole('admin'), async (req, res) => {
  const hasil = await require('../lib/wa-otomatis').kirimAntrian(30);
  audit.catat(req, 'WA_KIRIM_ANTRIAN', JSON.stringify(hasil));
  req.flashSimpan(hasil.gagal ? 'galat' : 'sukses',
    hasil.pesan || `Antrean diproses: ${hasil.dikirim} terkirim, ${hasil.gagal} gagal.`);
  res.redirect(`${req.BASE}/pengaturan?bagian=wa`);
});

/* ------------------------------------------------- pembaruan dari Git (GitHub) */
// Hanya admin. Perintah yang dijalankan tetap (lihat src/lib/pembaruan.js) — tidak ada
// masukan pengguna yang masuk ke baris perintah.

router.post('/pengaturan/pembaruan/cek', requireLogin, requireRole('admin'), (req, res) => {
  const hasil = Pembaruan.cek();
  set.simpan({
    pembaruan_cek: hasil.pesan,
    pembaruan_cek_kapan: new Date().toISOString(),
    // Komit terbaru di server (dipakai kolom "Versi Terbaru" pada kartu Pembaruan Sistem).
    pembaruan_komit_terbaru: (hasil.ok && hasil.komitTerbaru) || '',
    pembaruan_ketinggalan: String(hasil.ok ? hasil.ketinggalan : ''),
  });
  audit.catat(req, 'PEMBARUAN_CEK', hasil.pesan);
  req.flashSimpan(hasil.ok ? 'sukses' : 'galat', hasil.pesan);
  res.redirect(`${req.BASE}/pengaturan?bagian=sistem`);
});

/**
 * Halaman "sedang dimulai ulang". Dipakai setelah pembaruan selesai: aplikasi menutup dirinya
 * sendiri lalu systemd (Restart=always) menyalakannya lagi dengan kode baru.
 */
function halamanMulaiUlang(tujuan) {
  return `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="8;url=${tujuan}">
<title>Memulai ulang</title></head>
<body style="font-family:system-ui;display:grid;place-items:center;min-height:100vh;margin:0;background:#f6f7fc">
<div style="text-align:center;padding:20px"><div style="font-size:2.4rem">🔄</div>
<h1 style="font-size:1.1rem">Pembaruan terpasang — aplikasi sedang dimulai ulang…</h1>
<p style="color:#555;font-size:.9rem">Halaman ini terbuka sendiri lagi dalam beberapa detik.
Data pelanggan dan tagihan tidak berubah.</p>
<a href="${tujuan}">Buka Pengaturan</a></div></body></html>`;
}

// PEMBARUAN + MULAI ULANG OTOMATIS (permintaan user 19 Des 2026: "tombol mulai ulang dihapus,
// nanti saat proses update aplikasi langsung otomatis mulai ulang supaya tidak banyak tombol").
// Jadi TIDAK ada lagi tombol "Mulai ulang aplikasi": begitu `git pull` berhasil, aplikasi
// menutup dirinya sendiri dan systemd menyalakannya lagi (kode baru + migrasi skema saat boot).
// Bila aplikasi TIDAK dijalankan systemd (mis. `npm start` di terminal), mematikan diri sendiri
// berarti mati permanen — dalam hal itu aplikasi hanya memberi tahu perintah mulai ulang manual.
router.post('/pengaturan/pembaruan/tarik', requireLogin, requireRole('admin'), (req, res) => {
  const tujuan = `${req.BASE}/pengaturan?bagian=sistem`;
  const hasil = Pembaruan.tarik();
  const berkas = (hasil.berubah || []).slice(0, 25).join(', ');
  const perluUlang = Boolean(hasil.ok && hasil.perluMulaiUlang);
  const bisaUlang = perluUlang && Pembaruan.bisaMulaiUlang();
  set.simpan({
    pembaruan_hasil: hasil.pesan,
    pembaruan_berkas: berkas,
    pembaruan_kapan: new Date().toISOString(),
    // '1' = kode sudah diperbarui & aplikasi belum dijalankan ulang. Nilainya dikembalikan ke
    // '0' saat boot berikutnya (lihat server.js), jadi setelah mulai ulang otomatis penanda ini
    // tidak tersisa. Untuk instalasi TANPA systemd penanda ini tetap '1' sampai admin
    // menjalankan ulang aplikasi sendiri — di halaman Pengaturan hanya ditampilkan sebagai
    // keterangan, tanpa tombol.
    pembaruan_perlu_mulai_ulang: perluUlang ? '1' : '0',
  });
  audit.catat(req, 'PEMBARUAN_TARIK', hasil.pesan);
  // Flash tetap disimpan: halaman tujuan menampilkannya setelah aplikasi hidup lagi.
  req.flashSimpan(hasil.ok ? 'sukses' : 'galat', hasil.pesan
    + (bisaUlang ? ' Aplikasi dimulai ulang otomatis.' : ''));
  if (bisaUlang) {
    audit.catat(req, 'APLIKASI_MULAI_ULANG', 'Mulai ulang otomatis setelah pembaruan terpasang.');
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(halamanMulaiUlang(tujuan));
    // Beri waktu balasan terkirim ke browser sebelum proses berhenti.
    setTimeout(() => process.exit(0), 800);
    return;
  }
  res.redirect(tujuan);
});

// Mulai ulang manual (juga dipakai bila admin memanggilnya langsung). Tombolnya TIDAK lagi
// ditampilkan di halaman Pengaturan — lihat permintaan user di atas.
// Hanya bila dijalankan systemd dengan Restart=always (INVOCATION_ID ada); tanpa itu aplikasi
// akan mati dan tidak hidup lagi.
router.post('/pengaturan/pembaruan/mulai-ulang', requireLogin, requireRole('admin'), (req, res) => {
  const tujuan = `${req.BASE}/pengaturan?bagian=sistem`;
  if (!Pembaruan.bisaMulaiUlang()) {
    req.flashSimpan('galat', 'Aplikasi ini tidak berjalan sebagai layanan systemd, jadi tidak bisa '
      + 'mulai ulang sendiri. Jalankan di server: sudo systemctl restart billing (atau hentikan lalu "npm start").');
    return res.redirect(tujuan);
  }
  audit.catat(req, 'APLIKASI_MULAI_ULANG', 'Dimulai ulang dari halaman Pengaturan setelah pembaruan.');
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(halamanMulaiUlang(tujuan));
  setTimeout(() => process.exit(0), 800);
});

router.post('/pengaturan/simpan', requireLogin, requireRole('admin'), (req, res) => {
  const bagian = String(req.body.bagian || '');
  const data = ambilBagian(bagian, req.body || {});
  for (const k of (CENTANG[bagian] || [])) data[k] = req.body[k] ? '1' : '0';
  // Rahasia yang dikosongkan tidak menimpa nilai lama, kecuali diminta menghapus.
  if (bagian === 'wa' && String(req.body.wa_token_kosong || '') === '1') data.wa_token = '';
  if (bagian === 'bayar' && String(req.body.bayar_kunci_kosong || '') === '1') {
    data.bayar_api_key = ''; data.bayar_private_key = '';
  }
  if (bagian === 'acs' && String(req.body.acs_sandi_kosong || '') === '1') data.acs_password = '';
  // Validasi ringan
  if (bagian === 'billing') {
    if (data.jatuh_tempo_default && (Number(data.jatuh_tempo_default) < 1 || Number(data.jatuh_tempo_default) > 28)) {
      req.flashSimpan('galat', 'Tanggal jatuh tempo harus antara 1 dan 28.');
      return res.redirect(`${req.BASE}/pengaturan?bagian=${bagian}`);
    }
  }
  if (bagian === 'router') {
    const jeda = Number(data.router_sesi_interval);
    if (!Number.isFinite(jeda) || jeda < 1 || jeda > 60) {
      req.flashSimpan('galat', 'Jeda penarikan sesi harus antara 1 dan 60 menit.');
      return res.redirect(`${req.BASE}/nas`);
    }
    const basi = Number(data.router_sesi_basi_menit);
    if (!Number.isFinite(basi) || basi < 0 || basi > 1440) {
      req.flashSimpan('galat', 'Tenggang sesi basi harus 0–1440 menit (0 = penjaga dimatikan).');
      return res.redirect(`${req.BASE}/nas`);
    }
    // Checkbox tidak terkirim saat tidak dicentang → set eksplisit 0/1.
    data.router_sinkron_aktif = req.body.router_sinkron_aktif ? '1' : '0';
    data.router_sesi_otomatis = req.body.router_sesi_otomatis ? '1' : '0';
  }
  if (!Object.keys(data).length) {
    req.flashSimpan('galat', 'Tidak ada isian yang dikirim.');
    return res.redirect(`${req.BASE}/pengaturan?bagian=${bagian}`);
  }
  set.simpan(data);
  tampilan.versiAsetCacheReset();
  // Perubahan bagian "router" (saklar & jeda) langsung berlaku tanpa restart.
  if (bagian === 'router') {
    const jadwal = RouterJadwal.aturUlang();
    audit.catat(req, 'ROUTER_JADWAL', jadwal.aktif ? `Penarikan sesi tiap ${jadwal.jeda} menit` : 'Penarikan sesi otomatis dimatikan');
  }
  audit.catat(req, 'PENGATURAN_SIMPAN', `bagian ${bagian}: ${Object.keys(data).join(', ')}`);
  req.flashSimpan('sukses', 'Pengaturan disimpan.');
  // Setelan `router_*` diisi dari kartu "Sinkron MikroTik" di halaman NAS (bukan Pengaturan).
  res.redirect(bagian === 'router' ? `${req.BASE}/nas#sinkron` : `${req.BASE}/pengaturan?bagian=${bagian}`);
});

// ---- Logo aplikasi (dipakai di sidebar, login, favicon, manifest) ----
router.post('/pengaturan/logo', requireLogin, requireRole('admin'),
  unggah.single('logo'), async (req, res) => {
    if (!req.file) {
      req.flashSimpan('galat', 'Berkas logo belum dipilih.');
      return res.redirect(`${req.BASE}/pengaturan?bagian=identitas`);
    }
    const ext = require('path').extname(req.file.originalname).toLowerCase();
    if (!media.EKSTENSI_GAMBAR.includes(ext)) {
      req.flashSimpan('galat', `Format ${ext || 'berkas'} tidak didukung. Gunakan PNG, JPG, WEBP, atau SVG.`);
      return res.redirect(`${req.BASE}/pengaturan?bagian=identitas`);
    }
    try {
      const hasil = await media.simpanBerkas(req.file, { base: req.BASE });
      set.simpan({ logo_url: hasil.url });
      tampilan.versiAsetCacheReset();
      const ukuran = media.ukuranGambar(req.file.buffer, req.file.originalname);
      let catatan = '';
      if (ukuran) {
        if (ukuran.lebar !== ukuran.tinggi) catatan = ` Catatan: gambar ${ukuran.lebar}×${ukuran.tinggi} (tidak persegi) — sebaiknya persegi.`;
        else if (ukuran.lebar < 192) catatan = ` Catatan: gambar hanya ${ukuran.lebar}px — sebaiknya minimal 192px.`;
      }
      audit.catat(req, 'LOGO_UBAH', hasil.url);
      req.flashSimpan('sukses', `Logo diperbarui.${catatan}`);
    } catch (e) {
      req.flashSimpan('galat', `Gagal menyimpan logo: ${e.message}`);
    }
    res.redirect(`${req.BASE}/pengaturan?bagian=identitas`);
  });

router.post('/pengaturan/logo/hapus', requireLogin, requireRole('admin'), (req, res) => {
  const lama = set.ambil('logo_url', '');
  if (lama) media.hapusBerkasLokal(lama);
  set.simpan({ logo_url: '' });
  tampilan.versiAsetCacheReset();
  audit.catat(req, 'LOGO_HAPUS', lama || '-');
  req.flashSimpan('sukses', 'Logo dikembalikan ke bawaan.');
  res.redirect(`${req.BASE}/pengaturan?bagian=identitas`);
});

// ---- Uji koneksi API router (login sungguhan, bukan sekadar cek port) ----
router.post('/pengaturan/router-uji', requireLogin, requireRole('admin'), async (req, res) => {
  try {
    const info = await mk.kesehatan(set.semua(), { timeout: 8000 });
    const pesan = `Terhubung ke ${info.host}:${info.port} (${info.sumber}) — router `
      + `"${info.identitas.name || '-'}", RouterOS ${info.resource.version || '?'}, `
      + `CPU ${info.resource['cpu-load'] ?? '?'}%, uptime ${info.resource.uptime || '?'}.`;
    set.simpan({ router_hasil: pesan, router_gagal: '', router_gagal_beruntun: '0', router_terakhir_sukses: require('../lib/router-sync').waktuLokal() });
    audit.catat(req, 'ROUTER_UJI', pesan);
    req.flashSimpan('sukses', pesan);
  } catch (e) {
    set.simpan({ router_hasil: `Gagal: ${e.message}`, router_gagal: e.message });
    audit.catat(req, 'ROUTER_UJI_GAGAL', e.message);
    req.flashSimpan('galat', `Uji koneksi gagal: ${e.message}`);
  }
  res.redirect(`${req.BASE}/nas#sinkron`);
});

// ---- Tarik sesi sekarang (tanpa menunggu penjadwal) ----
router.post('/pengaturan/router-tarik-sesi', requireLogin, requireRole('admin'), async (req, res) => {
  const hasil = await RouterSync.tarikSesi({ user: req.user, catatLog: true });
  req.flashSimpan(hasil.ok ? 'sukses' : 'galat',
    hasil.ok ? hasil.pesan : `Penarikan sesi gagal: ${hasil.pesan}`);
  // Tombolnya ada di kartu "Sinkron MikroTik" halaman NAS (pindah dari Pengaturan 18 Des 2026).
  res.redirect(`${req.BASE}/nas#sinkron`);
});

// ---- Sinkronkan semua paket & akun ke router ----
router.post('/pengaturan/router-sinkron', requireLogin, requireRole('admin'), async (req, res) => {
  const hasil = await RouterSync.sinkronSemua({ user: req.user, paksa: req.body.paksa === '1' });
  if (!hasil.ok) {
    req.flashSimpan('galat', `Sinkron ke router gagal: ${hasil.pesan}`);
  } else {
    let pesan = `Sinkron selesai — ${hasil.pesan}`;
    if (hasil.ringkas.gagal.length) pesan += ` Gagal: ${hasil.ringkas.gagal.slice(0, 2).join('; ')}`;
    req.flashSimpan(hasil.ringkas.gagal.length ? 'galat' : 'sukses', pesan);
  }
  res.redirect(`${req.BASE}/nas#sinkron`);
});

router.post('/pengaturan/token-baru', requireLogin, requireRole('admin'), (req, res) => {
  const token = h.tokenAcak(16);
  set.simpan({ api_token: token });
  audit.catat(req, 'TOKEN_API_BARU', 'Token API diganti');
  req.flashSimpan('sukses', `Token API baru dibuat: ${token} (salin sekarang, tidak akan ditampilkan lagi di halaman ini).`);
  res.redirect(`${req.BASE}/pengaturan?bagian=sistem`);
});

module.exports = router;
