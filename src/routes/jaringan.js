'use strict';
// Jaringan: akun PPPoE, sesi online, NAS/router, dan API pelaporan sesi dari router.
const express = require('express');
const net = require('net');
const db = require('../db');
const h = require('../lib/helpers');
const audit = require('../lib/audit');
const S = require('../lib/statistik');
const RouterSync = require('../lib/router-sync');
const mk = require('../lib/mikrotik');
const { requireLogin, requireRole, cekTokenApi } = require('../middleware/auth');
const set = require('../lib/settings');

const router = express.Router();

function daftarNas() {
  return db.prepare(`SELECT n.*, (SELECT COUNT(*) FROM pppoe_akun a WHERE a.nas_id = n.id) AS jumlah_akun
      FROM nas n ORDER BY n.nama`).all();
}

function daftarPaket() {
  return db.prepare('SELECT * FROM paket ORDER BY harga').all();
}

// =========================== AKUN PPPoE ===========================
router.get('/pppoe', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = req.query.status || 'semua';
  const nasId = req.query.nas || '';
  const where = ['1=1']; const param = [];
  if (q) { where.push('(a.username LIKE ? OR p.nama LIKE ? OR a.ip_static LIKE ?)'); param.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (status !== 'semua') {
    // Pencocokan username akun ↔ sesi router TANPA membedakan besar/kecil huruf & spasi
    // pinggir (RouterOS bisa melaporkan nama sesi dengan kapitalisasi berbeda). Definisi ini
    // SAMA dengan `S.ringkasPppoe()` — jangan disalin dengan bentuk yang berbeda.
    if (status === 'online') where.push("EXISTS (SELECT 1 FROM sesi s WHERE lower(trim(s.username)) = lower(trim(a.username)) AND s.status = 'aktif')");
    else if (status === 'offline') where.push("lower(trim(COALESCE(a.status,''))) = 'aktif' AND NOT EXISTS (SELECT 1 FROM sesi s WHERE lower(trim(s.username)) = lower(trim(a.username)) AND s.status = 'aktif')");
    else { where.push('a.status = ?'); param.push(status); }
  }
  if (nasId) { where.push('a.nas_id = ?'); param.push(Number(nasId)); }
  const rows = db.prepare(`SELECT a.*, p.nama AS nama_pelanggan, p.kode AS kode_pelanggan, n.nama AS nama_nas,
      pk.nama AS nama_paket,
      (SELECT CASE WHEN COUNT(*) > 0 THEN 1 ELSE 0 END FROM sesi s WHERE lower(trim(s.username)) = lower(trim(a.username)) AND s.status = 'aktif') AS online,
      (SELECT s.framed_ip FROM sesi s WHERE lower(trim(s.username)) = lower(trim(a.username)) AND s.status = 'aktif' ORDER BY s.id DESC LIMIT 1) AS framed_ip,
      (SELECT s.mulai FROM sesi s WHERE lower(trim(s.username)) = lower(trim(a.username)) AND s.status = 'aktif' ORDER BY s.id DESC LIMIT 1) AS mulai
    FROM pppoe_akun a LEFT JOIN pelanggan p ON p.id = a.pelanggan_id LEFT JOIN nas n ON n.id = a.nas_id
    LEFT JOIN paket pk ON pk.id = a.paket_id
    WHERE ${where.join(' AND ')} ORDER BY a.username LIMIT 300`).all(...param);

  /* SEKRET DI ROUTER YANG BELUM ADA DI APLIKASI (permintaan user 20 Des 2026: "untuk bagian
     offline pppoe ambil dari data secret mikrotik yang tidak ada di online").
     Barisnya diambil dari cermin `router_secret` (hasil tarik sesi) dan ditampilkan di daftar
     yang SAMA, sehingga angka offline di atas = jumlah baris offline yang tampil. */
  let rowsRouter = [];
  try {
    const w = ["NOT EXISTS (SELECT 1 FROM pppoe_akun a WHERE lower(trim(a.username)) = lower(trim(r.username)))"];
    const p2 = [];
    if (q) { w.push('(r.username LIKE ? OR r.profile LIKE ? OR r.komentar LIKE ?)'); p2.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    if (status === 'offline') {
      w.push('r.disabled = 0');
      w.push("NOT EXISTS (SELECT 1 FROM sesi s WHERE lower(trim(s.username)) = lower(trim(r.username)) AND s.status = 'aktif')");
    } else if (status === 'online') {
      w.push("EXISTS (SELECT 1 FROM sesi s WHERE lower(trim(s.username)) = lower(trim(r.username)) AND s.status = 'aktif')");
    } else if (status === 'isolir' || status === 'nonaktif') {
      w.push('1 = 0');
    } else if (status === 'semua') {
      w.push('r.disabled = 0');
    }
    rowsRouter = db.prepare(`SELECT r.*, pk.nama AS nama_paket,
        (SELECT CASE WHEN COUNT(*) > 0 THEN 1 ELSE 0 END FROM sesi s
          WHERE lower(trim(s.username)) = lower(trim(r.username)) AND s.status = 'aktif') AS online,
        (SELECT s.framed_ip FROM sesi s WHERE lower(trim(s.username)) = lower(trim(r.username)) AND s.status = 'aktif' ORDER BY s.id DESC LIMIT 1) AS framed_ip,
        (SELECT s.mulai FROM sesi s WHERE lower(trim(s.username)) = lower(trim(r.username)) AND s.status = 'aktif' ORDER BY s.id DESC LIMIT 1) AS mulai
      FROM router_secret r LEFT JOIN paket pk ON lower(trim(pk.nama)) = lower(trim(COALESCE(r.profile,'')))
      WHERE ${w.join(' AND ')} ORDER BY r.username LIMIT 300`).all(...p2);
  } catch (e) { rowsRouter = []; }

  res.render('jaringan/pppoe', {
    judul: 'Akun PPPoE', rows, rowsRouter, q, status, nasId, nasList: daftarNas(), paketList: daftarPaket(),
    ringkas: S.ringkasPppoe(),
    router: RouterSync.status(),
    bolehUbah: ['admin', 'operator'].includes(req.user.role),
    edit: req.query.edit ? db.prepare('SELECT * FROM pppoe_akun WHERE id = ?').get(Number(req.query.edit)) : null,
    pelangganList: db.prepare('SELECT id, kode, nama FROM pelanggan ORDER BY nama').all(),
  });
});

// Impor satu PPP secret router (yang belum ada di aplikasi) menjadi akun PPPoE aplikasi.
// Dipakai tombol "Impor" pada baris "di router" di daftar akun PPPoE.
router.post('/pppoe/impor-router', requireLogin, requireRole('admin', 'operator'), async (req, res) => {
  const username = String(req.body.username || '').trim();
  const s = username
    ? db.prepare('SELECT * FROM router_secret WHERE lower(trim(username)) = lower(trim(?))').get(username)
    : null;
  if (!s) {
    req.flashSimpan('galat', 'Secret router tidak ditemukan (tarik sesi ulang dari router lebih dulu).');
    return res.redirect(`${req.BASE}/pppoe`);
  }
  if (db.prepare('SELECT id FROM pppoe_akun WHERE lower(username) = lower(?)').get(s.username)) {
    req.flashSimpan('galat', `Akun ${s.username} sudah ada di aplikasi.`);
    return res.redirect(`${req.BASE}/pppoe`);
  }
  const paket = s.profile
    ? db.prepare('SELECT * FROM paket WHERE lower(trim(nama)) = lower(trim(?))').get(s.profile)
    : null;
  const nas = mk.kredensial() ? db.prepare('SELECT id FROM nas WHERE aktif = 1 ORDER BY id LIMIT 1').get() : null;
  db.prepare(`INSERT INTO pppoe_akun (username, password, paket_id, nas_id, kecepatan, status, router_id,
      keterangan)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    s.username, s.password || null, paket ? paket.id : null, nas ? nas.id : null,
    paket ? (paket.kecepatan || null) : null, s.disabled ? 'nonaktif' : 'aktif', s.router_id || null,
    'Diimpor dari secret router',
  );
  audit.catat(req, 'PPPOE_IMPOR_ROUTER', s.username);
  req.flashSimpan('sukses', `Akun PPPoE ${s.username} dibuat dari secret router`
    + (paket ? ` (paket ${paket.nama})` : ' (paket belum cocok — silakan pilih manual)') + '.');
  res.redirect(`${req.BASE}/pppoe`);
});

router.post('/pppoe/simpan', requireLogin, requireRole('admin', 'operator'), async (req, res) => {
  const id = Number(req.body.id) || 0;
  const username = String(req.body.username || '').trim();
  if (!username) {
    req.flashSimpan('galat', 'Username PPPoE wajib diisi.');
    return res.redirect(`${req.BASE}/pppoe`);
  }
  const bentrok = db.prepare('SELECT id FROM pppoe_akun WHERE lower(username) = lower(?) AND id <> ?').get(username, id);
  if (bentrok) {
    req.flashSimpan('galat', `Username "${username}" sudah dipakai akun lain.`);
    return res.redirect(`${req.BASE}/pppoe`);
  }
  const data = {
    username,
    password: String(req.body.password || '').trim() || null,
    pelanggan_id: Number(req.body.pelanggan_id) || null,
    paket_id: Number(req.body.paket_id) || null,
    nas_id: Number(req.body.nas_id) || null,
    ip_static: String(req.body.ip_static || '').trim() || null,
    kecepatan: String(req.body.kecepatan || '').trim() || null,
    status: ['aktif', 'isolir', 'nonaktif'].includes(req.body.status) ? req.body.status : 'aktif',
    expired_at: String(req.body.expired_at || '').trim() || null,
    keterangan: String(req.body.keterangan || '').trim() || null,
  };
  if (id) {
    db.prepare(`UPDATE pppoe_akun SET username=@username, password=@password, pelanggan_id=@pelanggan_id,
        paket_id=@paket_id, nas_id=@nas_id, ip_static=@ip_static, kecepatan=@kecepatan, status=@status,
        expired_at=@expired_at, keterangan=@keterangan WHERE id=@id`).run({ ...data, id });
    audit.catat(req, 'PPPOE_UBAH', username);
    req.flashSimpan('sukses', `Akun PPPoE ${username} diperbarui.`);
  } else {
    db.prepare(`INSERT INTO pppoe_akun (username, password, pelanggan_id, paket_id, nas_id, ip_static,
        kecepatan, status, expired_at, keterangan)
        VALUES (@username, @password, @pelanggan_id, @paket_id, @nas_id, @ip_static, @kecepatan, @status, @expired_at, @keterangan)`)
      .run(data);
    audit.catat(req, 'PPPOE_BARU', username);
    req.flashSimpan('sukses', `Akun PPPoE ${username} ditambahkan.`);
  }

  // Tulis/samakan PPP secret di router (satu arah: aplikasi -> router).
  const tersimpan = db.prepare('SELECT a.*, p.nama AS nama_pelanggan, p.kode AS kode_pelanggan, pk.nama AS nama_paket FROM pppoe_akun a LEFT JOIN pelanggan p ON p.id = a.pelanggan_id LEFT JOIN paket pk ON pk.id = a.paket_id WHERE lower(a.username) = lower(?)').get(username);
  if (tersimpan) {
    const hasil = await RouterSync.setelahSimpan('secret', tersimpan);
    audit.catat(req, hasil.ok ? 'ROUTER_SECRET' : 'ROUTER_SECRET_GAGAL', hasil.pesan);
    if (hasil.ok) req.flashSimpan('sukses', `Router: ${hasil.pesan}`);
    else if (hasil.pesan && !/dimatikan/.test(hasil.pesan)) {
      req.flashSimpan('galat', `Akun tersimpan, tetapi secret di router belum dibuat: ${hasil.pesan}`);
    }
  }
  res.redirect(`${req.BASE}/pppoe`);
});

router.post('/pppoe/:id/hapus', requireLogin, requireRole('admin'), async (req, res) => {
  const a = db.prepare('SELECT * FROM pppoe_akun WHERE id = ?').get(Number(req.params.id));
  if (!a) {
    req.flashSimpan('galat', 'Akun tidak ditemukan.');
    return res.redirect(`${req.BASE}/pppoe`);
  }
  const hasilRouter = req.body.hapus_di_router
    ? await RouterSync.setelahHapus(a)
    : { ok: false, pesan: 'Secret di router dibiarkan (tidak diminta dihapus).' };
  const jalan = db.transaction(() => {
    db.prepare("UPDATE sesi SET status='selesai', selesai=datetime('now','localtime'), sebab='Akun dihapus' WHERE username = ? AND status='aktif'").run(a.username);
    db.prepare('DELETE FROM pppoe_akun WHERE id = ?').run(a.id);
  });
  jalan();
  audit.catat(req, 'PPPOE_HAPUS', `${a.username}${hasilRouter.ok ? ' + secret router dihapus' : ''}`);
  req.flashSimpan('sukses', `Akun PPPoE ${a.username} dihapus.${hasilRouter.ok ? ` Router: ${hasilRouter.pesan}` : ''}`);
  res.redirect(`${req.BASE}/pppoe`);
});

// ---- Sinkron manual ke router (semua akun & paket) ----
router.post('/pppoe/sinkron-router', requireLogin, requireRole('admin'), async (req, res) => {
  const hasil = await RouterSync.sinkronSemua({ user: req.user, paksa: req.body.paksa === '1' });
  if (!hasil.ok) {
    req.flashSimpan('galat', `Sinkron ke router gagal: ${hasil.pesan}`);
  } else {
    let pesan = `Sinkron ke router selesai. ${hasil.pesan}`;
    if (hasil.ringkas.gagal.length) pesan += ` Contoh gagal: ${hasil.ringkas.gagal.slice(0, 2).join('; ')}`;
    req.flashSimpan(hasil.ringkas.gagal.length ? 'galat' : 'sukses', pesan);
  }
  res.redirect(`${req.BASE}/pppoe`);
});

// ---- Bandingkan akun aplikasi dengan PPP secret di router ----
router.get('/pppoe/bandingkan', requireLogin, requireRole('admin'), async (req, res) => {
  const hasil = await RouterSync.bandingkan({ user: req.user });
  res.render('jaringan/pppoe-bandingkan', {
    judul: 'Bandingkan dengan Router',
    hasil,
    router: RouterSync.status(),
  });
});

// ---- Uji koneksi API router (login sungguhan + baca identitas) ----
router.post('/pppoe/uji-router', requireLogin, requireRole('admin'), async (req, res) => {
  try {
    const info = await mk.kesehatan(set.semua(), { timeout: 8000 });
    audit.catat(req, 'ROUTER_UJI', `${info.host}:${info.port} — ${info.identitas.name || '-'} ${info.resource.version || ''}`);
    req.flashSimpan('sukses', `Terhubung ke ${info.host}:${info.port} (${info.sumber}) — `
      + `router "${info.identitas.name || '-'}", RouterOS ${info.resource.version || '?'}, `
      + `CPU ${info.resource['cpu-load'] ?? '?'}%, uptime ${info.resource.uptime || '?'}.`);
  } catch (e) {
    audit.catat(req, 'ROUTER_UJI_GAGAL', e.message);
    req.flashSimpan('galat', `Uji koneksi gagal: ${e.message}`);
  }
  res.redirect(req.get('referer') || `${req.BASE}/pppoe`);
});

// ---- Tutup sesi router yang basi (manual, dari halaman Sesi) ----
router.post('/sesi/tutup-basi', requireLogin, requireRole('admin'), (req, res) => {
  const hasil = RouterSync.tutupSesiRouterBasi();
  req.flashSimpan(hasil.ditutup ? 'sukses' : 'galat', hasil.pesan);
  res.redirect(`${req.BASE}/sesi`);
});

router.get('/pppoe/export', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const rows = db.prepare(`SELECT a.username, a.password, a.kecepatan, n.nama AS nas, a.ip_static, a.status,
      a.expired_at, p.kode AS kode_pelanggan, p.nama AS nama_pelanggan, p.no_wa, p.email, p.alamat, pk.nama AS paket
    FROM pppoe_akun a LEFT JOIN pelanggan p ON p.id = a.pelanggan_id LEFT JOIN nas n ON n.id = a.nas_id
    LEFT JOIN paket pk ON pk.id = a.paket_id ORDER BY a.username`).all();
  const csv = h.tulisCsv(rows, ['username', 'password', 'kecepatan', 'nas', 'ip_static', 'status', 'expired_at',
    'kode_pelanggan', 'nama_pelanggan', 'no_wa', 'email', 'alamat', 'paket'], h.pemisahDari(req.query.pemisah));
  audit.catat(req, 'EXPORT_PPPOE', `${rows.length} baris`);
  res.type('text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="akun-pppoe-${h.tanggalHariIni()}.csv"`);
  res.send('\uFEFF' + csv);
});

// =========================== SESI ===========================
router.get('/sesi', requireLogin, requireRole('admin', 'operator', 'reseller'), (req, res) => {
  const tampil = req.query.tampil || 'aktif';
  const q = String(req.query.q || '').trim();
  const where = []; const param = [];
  if (tampil === 'aktif') where.push("s.status = 'aktif'");
  if (q) { where.push('(s.username LIKE ? OR s.framed_ip LIKE ?)'); param.push(`%${q}%`, `%${q}%`); }
  const rows = db.prepare(`SELECT s.*, n.nama AS nama_nas, a.pelanggan_id, p.nama AS nama_pelanggan
      FROM sesi s LEFT JOIN nas n ON n.id = s.nas_id
      LEFT JOIN pppoe_akun a ON lower(trim(a.username)) = lower(trim(s.username))
      LEFT JOIN pelanggan p ON p.id = a.pelanggan_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY s.status = 'aktif' DESC, s.id DESC LIMIT 300`).all(...param);
  const totalRx = rows.filter((r) => r.status === 'aktif').reduce((s, r) => s + Number(r.rx || 0), 0);
  const totalTx = rows.filter((r) => r.status === 'aktif').reduce((s, r) => s + Number(r.tx || 0), 0);
  res.render('jaringan/sesi', {
    judul: 'Sesi / Online', rows, tampil, q, totalRx, totalTx,
    ringkas: S.ringkasPppoe(),
    router: RouterSync.status(),
    sesiRouter: db.prepare("SELECT COUNT(*) AS n FROM sesi WHERE status = 'aktif' AND sumber = 'router'").get().n,
    voucherOnline: req.user.role === 'admin'
      ? db.prepare("SELECT s.username, s.framed_ip, s.mulai, v.harga FROM sesi s JOIN voucher v ON upper(v.kode) = upper(s.username) WHERE s.status = 'aktif' LIMIT 50").all()
      : [],
    bolehTutup: ['admin', 'operator'].includes(req.user.role),
  });
});

function tutupSesi(id, sebab) {
  const s = db.prepare('SELECT * FROM sesi WHERE id = ?').get(id);
  if (!s || s.status !== 'aktif') return null;
  db.prepare("UPDATE sesi SET status = 'selesai', selesai = datetime('now','localtime'), sebab = ? WHERE id = ?")
    .run(sebab, id);
  return s;
}

router.post('/sesi/:id/tutup', requireLogin, requireRole('admin', 'operator'), (req, res) => {
  const s = tutupSesi(Number(req.params.id), `Ditutup manual oleh ${req.user.nama}`);
  audit.catat(req, 'SESI_TUTUP', s ? s.username : `id ${req.params.id}`);
  req.flashSimpan('sukses', s ? `Sesi ${s.username} ditutup. Catatan: ini hanya menghapus data sesi di aplikasi, koneksi di router tidak terputus.` : 'Sesi sudah tidak aktif.');
  res.redirect(`${req.BASE}/sesi`);
});

router.post('/sesi/tarik-router', requireLogin, requireRole('admin', 'operator'), async (req, res) => {
  const hasil = await RouterSync.tarikSesi({ user: req.user, catatLog: true });
  req.flashSimpan(hasil.ok ? 'sukses' : 'galat',
    hasil.ok ? hasil.pesan : `Gagal menarik sesi dari router: ${hasil.pesan}`);
  res.redirect(`${req.BASE}/sesi`);
});

router.post('/sesi/tutup-semua', requireLogin, requireRole('admin'), (req, res) => {
  const n = db.prepare("SELECT COUNT(*) AS n FROM sesi WHERE status = 'aktif'").get().n;
  db.prepare("UPDATE sesi SET status='selesai', selesai=datetime('now','localtime'), sebab=? WHERE status='aktif'")
    .run(`Ditutup manual oleh ${req.user.nama}`);
  audit.catat(req, 'SESI_TUTUP_SEMUA', `${n} sesi`);
  req.flashSimpan('sukses', `${n} sesi ditutup di aplikasi (koneksi pelanggan di router tidak terputus).`);
  res.redirect(`${req.BASE}/sesi`);
});

// =========================== NAS / ROUTER ===========================
router.get('/nas', requireLogin, requireRole('admin'), (req, res) => {
  const daftar = daftarNas();
  res.render('jaringan/nas', {
    judul: 'NAS / Router',
    // `jenis` = lokal | vpn | publik | domain (label di tabel). Hanya keterangan tampilan.
    rows: daftar.map((n) => ({ ...n, jenis: mk.jenisAlamat(n.host) })),
    // Pilihan "NAS / Router untuk sinkron" (kartu Sinkron MikroTik — pindah dari Pengaturan 18 Des 2026).
    nasList: daftar,
    router: RouterSync.status(),
    edit: req.query.edit ? db.prepare('SELECT * FROM nas WHERE id = ?').get(Number(req.query.edit)) : null,
  });
});

router.post('/nas/simpan', requireLogin, requireRole('admin'), async (req, res) => {
  const id = Number(req.body.id) || 0;
  // ALAMAT ROUTER — IP publik, IP VPN (WireGuard/Tailscale/CGNAT), IP LAN, atau domain/DDNS
  // semuanya sah (permintaan user 18 Des 2026). Isian yang ditempel dari browser
  // (`http://ip:port/`) dirapikan otomatis supaya tidak gagal konek tanpa penjelasan.
  const alamat = mk.normalisasiHost(req.body.host, req.body.port || 8728);
  if (alamat.host && !mk.alamatSah(alamat.host)) {
    req.flashSimpan('galat', `Alamat router "${req.body.host}" tidak sah. Gunakan IP (publik/VPN/lokal) atau nama host, tanpa spasi atau tanda garis miring.`);
    return res.redirect(`${req.BASE}/nas`);
  }
  const data = {
    nama: String(req.body.nama || '').trim(),
    host: alamat.host || null,
    port: alamat.port,
    username: String(req.body.username || '').trim() || null,
    password: String(req.body.password || '').trim() || null,
    tipe: String(req.body.tipe || 'mikrotik'),
    keterangan: String(req.body.keterangan || '').trim() || null,
    aktif: req.body.aktif ? 1 : 0,
  };
  if (!data.nama) {
    req.flashSimpan('galat', 'Nama NAS wajib diisi.');
    return res.redirect(`${req.BASE}/nas`);
  }
  if (id) {
    db.prepare(`UPDATE nas SET nama=@nama, host=@host, port=@port, username=@username, password=@password, tipe=@tipe,
        keterangan=@keterangan, aktif=@aktif WHERE id=@id`).run({ ...data, id });
    audit.catat(req, 'NAS_UBAH', data.nama);
    req.flashSimpan('sukses', `NAS ${data.nama} diperbarui.`);
  } else {
    db.prepare(`INSERT INTO nas (nama, host, port, username, password, tipe, keterangan, aktif)
        VALUES (@nama, @host, @port, @username, @password, @tipe, @keterangan, @aktif)`).run(data);
    audit.catat(req, 'NAS_BARU', `${data.nama} (${data.host})`);
    req.flashSimpan('sukses', `NAS ${data.nama} ditambahkan.`);
  }

  /* OTOMATIS TARIK SESI (permintaan user 18 Des 2026: "saat simpan ip di nas otomatis tarik
     sesi supaya tidak manual lagi"). Begitu alamat/kredensial router disimpan, status
     online/offline langsung diambil — tidak perlu menekan "Tarik sesi".
     Gagal menarik TIDAK menggagalkan penyimpanan (router bisa sedang mati); pesannya jelas. */
  const kred = mk.kredensial();
  if (kred.host && kred.username) {
    const tarik = await RouterSync.tarikSesi({ user: req.user, catatLog: true, timeout: 8000 });
    req.flashSimpan(tarik.ok ? 'sukses' : 'galat',
      tarik.ok ? `Sesi ditarik otomatis: ${tarik.pesan}`
        : `NAS tersimpan, tetapi sesi belum bisa ditarik: ${tarik.pesan}`);
  } else {
    req.flashSimpan('galat', 'NAS tersimpan. Sesi belum ditarik karena Host/User API router belum lengkap.');
  }
  res.redirect(`${req.BASE}/nas`);
});

router.post('/nas/:id/hapus', requireLogin, requireRole('admin'), (req, res) => {
  const n = db.prepare('SELECT * FROM nas WHERE id = ?').get(Number(req.params.id));
  if (!n) {
    req.flashSimpan('galat', 'NAS tidak ditemukan.');
    return res.redirect(`${req.BASE}/nas`);
  }
  const jalan = db.transaction(() => {
    db.prepare('UPDATE pppoe_akun SET nas_id = NULL WHERE nas_id = ?').run(n.id);
    db.prepare("UPDATE sesi SET status='selesai', selesai=datetime('now','localtime'), sebab=? WHERE nas_id = ? AND status='aktif'")
      .run(`NAS ${n.nama} dihapus`, n.id);
    db.prepare('DELETE FROM nas WHERE id = ?').run(n.id);
  });
  jalan();
  audit.catat(req, 'NAS_HAPUS', n.nama);
  req.flashSimpan('sukses', `NAS ${n.nama} dihapus. Akun PPPoE-nya tidak terhapus, hanya kehilangan tautan perangkat.`);
  res.redirect(`${req.BASE}/nas`);
});

// Uji jangkauan port (TCP) — jujur: ini hanya menguji port terbuka, bukan login router.
router.post('/nas/:id/uji', requireLogin, requireRole('admin'), (req, res) => {
  const n = db.prepare('SELECT * FROM nas WHERE id = ?').get(Number(req.params.id));
  if (!n || !n.host) {
    req.flashSimpan('galat', 'NAS atau host belum diisi.');
    return res.redirect(`${req.BASE}/nas`);
  }
  /* PENTING (kejadian nyata 18 Des 2026): NAS disimpan di `103.175.238.186:8120`, tetapi tombol
     "Uji port" dulu mengirim port dari Pengaturan (8728) sehingga hasilnya
     "ECONNREFUSED ...:8728" — padahal port NAS benar. Sekarang port yang dipakai SELALU port
     milik NAS baris itu (kecuali alamatnya sendiri membawa `:port`). */
  const alamat = mk.normalisasiHost(n.host, n.port || 8728);
  const port = alamat.port;
  const host = alamat.host;
  db.prepare('UPDATE nas SET port = ? WHERE id = ?').run(port, n.id);
  const soket = net.connect({ host, port, timeout: 3000 });
  soket.on('connect', () => {
    soket.destroy();
    req.flashSimpan('sukses', `Port ${port} di ${host} TERBUKA. (Uji ini hanya memeriksa port, bukan login router.)`);
    audit.catat(req, 'NAS_UJI', `${n.nama} ${host}:${port} terbuka`);
    res.redirect(`${req.BASE}/nas`);
  });
  soket.on('timeout', () => {
    soket.destroy();
    req.flashSimpan('galat', `Port ${port} di ${host} tidak menjawab (timeout 3 detik). `
      + 'Kemungkinan diblokir firewall atau alamat tidak sampai — coba VPN/DDNS bila router di belakang NAT.');
    res.redirect(`${req.BASE}/nas`);
  });
  soket.on('error', (e) => {
    // Pesan harus memberi TINDAKAN, bukan hanya kode galat.
    const kode = e.code || e.message;
    let saran;
    if (kode === 'ECONNREFUSED') {
      saran = `Port ${port} menolak koneksi. Pastikan di router: /ip service → "api" aktif dan `
        + `port-nya ${port} (atau ubah Port API di sini sesuai port api router), lalu cek firewall.`;
    } else if (kode === 'ETIMEDOUT' || kode === 'EHOSTUNREACH' || kode === 'ENETUNREACH') {
      saran = `Alamat ${host} tidak terjangkau dari server ini. Bila router di belakang NAT/IP dinamis, `
        + 'pakai VPN atau DDNS + port forward, dan pastikan firewall mengizinkan alamat server ini.';
    } else if (kode === 'ENOTFOUND' || kode === 'EAI_AGAIN') {
      saran = `Nama host ${host} tidak bisa diterjemahkan (DNS). Pakai IP atau periksa DDNS-nya.`;
    } else {
      saran = `Periksa alamat/port router dan jaringan antara server ini dan ${host}:${port}.`;
    }
    req.flashSimpan('galat', `Gagal menghubungi ${host}:${port} (${kode}). ${saran}`);
    audit.catat(req, 'NAS_UJI_GAGAL', `${n.nama} ${host}:${port} ${kode}`);
    res.redirect(`${req.BASE}/nas`);
  });
});

// =========================== API: pelaporan sesi dari router ===========================
// POST /api/sesi/lapor  header X-Api-Token, body JSON:
// { "nas": "nama-nama-nas", "sesi": [ { "username": "budi", "ip": "10.10.0.2", "rx": 1234, "tx": 5678, "uptime": 3600 } ] }
// Sesi aktif yang TIDAK ada di daftar akan ditutup (dianggap sudah putus).
router.post('/api/sesi/lapor', cekTokenApi, (req, res) => {
  const daftar = Array.isArray(req.body && req.body.sesi) ? req.body.sesi : [];
  const namaNas = String((req.body && req.body.nas) || '').trim();
  const nas = namaNas
    ? db.prepare('SELECT * FROM nas WHERE nama = ? OR host = ?').get(namaNas, namaNas)
    : null;
  let baru = 0; let diperbarui = 0; let ditutup = 0;
  const usernames = [];

  const jalan = db.transaction(() => {
    for (const s of daftar) {
      const username = String(s.username || '').trim();
      if (!username) continue;
      usernames.push(username);
      const akun = db.prepare('SELECT * FROM pppoe_akun WHERE lower(username) = lower(?)').get(username);
      const aktif = db.prepare("SELECT * FROM sesi WHERE lower(username) = lower(?) AND status = 'aktif' ORDER BY id DESC LIMIT 1").get(username);
      const rx = Number(s.rx || 0); const tx = Number(s.tx || 0); const uptime = Number(s.uptime || 0);
      if (aktif) {
        db.prepare(`UPDATE sesi SET rx=?, tx=?, uptime_detik=?, framed_ip=COALESCE(?, framed_ip),
            nas_id=COALESCE(?, nas_id), sumber='lapor', terakhir_lihat=datetime('now','localtime') WHERE id=?`)
          .run(rx, tx, uptime, s.ip || null, nas ? nas.id : null, aktif.id);
        diperbarui++;
      } else {
        db.prepare(`INSERT INTO sesi (username, nas_id, nas_ip, framed_ip, rx, tx, uptime_detik, kecepatan, terakhir_lihat, sumber)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'), 'lapor')`)
          .run(username, nas ? nas.id : (akun ? akun.nas_id : null), nas ? nas.host : null, s.ip || null,
            rx, tx, uptime, akun ? akun.kecepatan : null);
        baru++;
      }
    }
    // Sesi aktif yang TIDAK ada di laporan dianggap sudah putus.
    // Cakupan: seluruh sesi aktif, atau dibatasi ke NAS yang dilaporkan.
    const laporanPenuh = Array.isArray(req.body && req.body.sesi);
    if (laporanPenuh) {
      const where = ["status = 'aktif'"]; const param = [];
      if (nas) { where.push('(nas_id = ? OR nas_id IS NULL)'); param.push(nas.id); }
      if (usernames.length) {
        where.push(`lower(username) NOT IN (${usernames.map(() => '?').join(',')})`);
        param.push(...usernames.map((u) => u.toLowerCase()));
      }
      where.push("sumber = 'lapor'");   // jangan menutup sesi yang dipelihara penarikan router
      const sisa = db.prepare(`SELECT id, username FROM sesi WHERE ${where.join(' AND ')}`).all(...param);
      for (const s of sisa) {
        db.prepare(`UPDATE sesi SET status='selesai', selesai=datetime('now','localtime'),
            sebab='Tidak ada di laporan router' WHERE id = ?`).run(s.id);
        ditutup++;
      }
    }
  });
  jalan();
  res.json({ ok: true, baru, diperbarui, ditutup, total_lapor: daftar.length });
});

module.exports = router;
