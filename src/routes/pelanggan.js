'use strict';
// Data pelanggan: daftar, tambah/ubah, isolir, import & export CSV.
const express = require('express');
const multer = require('multer');
const db = require('../db');
const h = require('../lib/helpers');
const set = require('../lib/settings');
const audit = require('../lib/audit');
const T = require('../lib/tagihan');
const S = require('../lib/statistik');
const RouterSync = require('../lib/router-sync');
const { requireLogin, requireRole } = require('../middleware/auth');

const router = express.Router();
const unggah = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });

const KOLOM_IMPORT = ['nama', 'kode', 'email', 'no_wa', 'alamat', 'area', 'paket', 'reseller', 'tipe',
  'status', 'jatuh_tempo', 'keterangan', 'pppoe_username', 'pppoe_password', 'ip_static', 'nas'];

function scope(req) {
  if (req.user.role === 'reseller') return { where: 'p.reseller_id = ?', param: [req.user.id] };
  if (req.user.role === 'operator') return { where: '1=1', param: [] };
  return { where: '1=1', param: [] };
}

function bolehLihat(req, pel) {
  if (!pel) return false;
  if (req.user.role === 'admin' || req.user.role === 'operator') return true;
  if (req.user.role === 'reseller') return Number(pel.reseller_id) === Number(req.user.id);
  return false;
}

function kodeBaru() {
  const prefix = set.ambil('prefix_pelanggan', 'PLG');
  const n = Number(db.prepare('SELECT COUNT(*) AS n FROM pelanggan').get().n || 0) + 1;
  let kode = `${prefix}-${String(n).padStart(4, '0')}`;
  let i = n;
  while (db.prepare('SELECT 1 FROM pelanggan WHERE kode = ?').get(kode)) {
    i++;
    kode = `${prefix}-${String(i).padStart(4, '0')}`;
  }
  return kode;
}

function daftarPaket() {
  return db.prepare('SELECT * FROM paket WHERE aktif = 1 ORDER BY harga').all();
}

function daftarNas() {
  return db.prepare('SELECT * FROM nas ORDER BY nama').all();
}

function daftarReseller() {
  return db.prepare("SELECT id, nama FROM users WHERE role = 'reseller' ORDER BY nama").all();
}

function bacaForm(req) {
  const b = req.body || {};
  const paketId = Number(b.paket_id) || null;
  const fields = {
    nama: String(b.nama || '').trim(),
    email: String(b.email || '').trim() || null,
    no_wa: String(b.no_wa || '').trim() || null,
    alamat: String(b.alamat || '').trim() || null,
    area: String(b.area || '').trim() || null,
    paket_id: paketId,
    tipe: ['pppoe', 'hotspot'].includes(b.tipe) ? b.tipe : 'pppoe',
    status: ['aktif', 'isolir', 'nonaktif'].includes(b.status) ? b.status : 'aktif',
    jatuh_tempo: Math.min(28, Math.max(1, Number(b.jatuh_tempo) || set.angka('jatuh_tempo_default', 10))),
    keterangan: String(b.keterangan || '').trim() || null,
    lat: b.lat === '' || b.lat === undefined ? null : (Number(b.lat) || null),
    lng: b.lng === '' || b.lng === undefined ? null : (Number(b.lng) || null),
    acs_serial: String(b.acs_serial || '').trim() || null,
    reseller_id: null,
  };
  // Koordinat di luar rentang dibuang (jangan menyimpan titik yang tidak mungkin).
  if (fields.lat !== null && (fields.lat < -90 || fields.lat > 90)) fields.lat = null;
  if (fields.lng !== null && (fields.lng < -180 || fields.lng > 180)) fields.lng = null;
  if (req.user.role === 'reseller') fields.reseller_id = req.user.id;
  else if (b.reseller_id) fields.reseller_id = Number(b.reseller_id) || null;
  else if (b.reseller_id_lama) fields.reseller_id = Number(b.reseller_id_lama) || null;
  return fields;
}

// Daftar baris untuk tabel
function daftarPelanggan(req, filter = {}) {
  const sc = scope(req);
  const where = [sc.where]; const param = [...sc.param];
  if (filter.q) {
    where.push('(p.nama LIKE ? OR p.kode LIKE ? OR p.email LIKE ? OR p.no_wa LIKE ?)');
    const l = `%${filter.q}%`; param.push(l, l, l, l);
  }
  if (filter.status && filter.status !== 'semua') { where.push('p.status = ?'); param.push(filter.status); }
  // `baru=1` — pelanggan yang mendaftar BULAN INI. Dipakai kartu "Baru" di beranda HP
  // supaya kartunya membuka daftar yang memang sudah tersaring (bukan daftar penuh).
  if (filter.baru) where.push("strftime('%Y-%m', p.tgl_daftar) = strftime('%Y-%m','now','localtime')");
  if (filter.paket) { where.push('p.paket_id = ?'); param.push(Number(filter.paket)); }
  if (filter.reseller && req.user.role === 'admin') { where.push('p.reseller_id = ?'); param.push(Number(filter.reseller)); }
  if (filter.tipe) { where.push('p.tipe = ?'); param.push(filter.tipe); }

  const batas = filter.semua ? 5000 : 300;
  const rows = db.prepare(`SELECT p.*, pk.nama AS nama_paket, pk.harga, pk.kecepatan,
      u.nama AS nama_reseller,
      (SELECT a.username FROM pppoe_akun a WHERE a.pelanggan_id = p.id ORDER BY a.id LIMIT 1) AS pppoe_username,
      (SELECT COALESCE(SUM(${T.SISA_SQL}),0) FROM tagihan t WHERE t.pelanggan_id = p.id AND ${T.BELUM_SQL}) AS tunggakan,
      (SELECT COUNT(*) FROM tagihan t WHERE t.pelanggan_id = p.id AND ${T.BELUM_SQL}) AS tagihan_belum,
      (SELECT CASE WHEN COUNT(*) > 0 THEN 1 ELSE 0 END FROM sesi s
         WHERE s.status = 'aktif' AND s.username IN
           (SELECT a.username FROM pppoe_akun a WHERE a.pelanggan_id = p.id)) AS online
    FROM pelanggan p
    LEFT JOIN paket pk ON pk.id = p.paket_id
    LEFT JOIN users u ON u.id = p.reseller_id
    WHERE ${where.join(' AND ')}
    ORDER BY p.id DESC LIMIT ${batas}`).all(...param);

  const ringkas = db.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN p.status = 'aktif' THEN 1 ELSE 0 END) AS aktif,
      SUM(CASE WHEN p.status = 'isolir' THEN 1 ELSE 0 END) AS isolir,
      SUM(CASE WHEN p.status = 'nonaktif' THEN 1 ELSE 0 END) AS nonaktif,
      SUM(CASE WHEN strftime('%Y-%m', p.tgl_daftar) = strftime('%Y-%m','now','localtime') THEN 1 ELSE 0 END) AS baru
    FROM pelanggan p WHERE ${where.join(' AND ')}`).get(...param);

  return { rows, ringkas, batas };
}

router.get('/pelanggan', requireLogin, requireRole('admin', 'operator', 'reseller'), (req, res) => {
  const filter = {
    q: String(req.query.q || '').trim(),
    status: req.query.status || 'semua',
    paket: req.query.paket || '',
    reseller: req.query.reseller || '',
    tipe: req.query.tipe || '',
    baru: req.query.baru === '1',
    semua: req.query.semua === '1',
  };
  const { rows, ringkas, batas } = daftarPelanggan(req, filter);
  // Tampilan HP memakai daftar KARTU (gaya wifi-billing) supaya tidak perlu digeser
  // ke samping; datanya sama persis (`rows`, `ringkas`, filter) — tidak ada query baru.
  // Dipilih dari perangkat (User-Agent), jadi tampilan WEB tetap memakai tabel.
  res.render(res.locals.perangkatHp ? 'pelanggan/index-hp' : 'pelanggan/index', {
    judul: 'Member',
    rows, ringkas, filter, batas,
    paketList: daftarPaket(), resellerList: daftarReseller(),
    bolehTambah: ['admin', 'operator', 'reseller'].includes(req.user.role),
    bolehHapus: req.user.role === 'admin',
    totalTunggakan: S.tunggakanTotal(req.user.role === 'reseller' ? req.user.id : null),
  });
});

// ---- Export CSV (didahulukan sebelum /:id) ----
router.get('/pelanggan/export', requireLogin, requireRole('admin', 'operator', 'reseller'), (req, res) => {
  const { rows } = daftarPelanggan(req, {
    q: String(req.query.q || '').trim(),
    status: req.query.status || 'semua',
    paket: req.query.paket || '',
    semua: true,
  });
  const pemisah = h.pemisahDari(req.query.pemisah);
  const kolom = ['kode', 'nama', 'email', 'no_wa', 'alamat', 'area', 'nama_paket', 'nama_reseller', 'tipe',
    'status', 'jatuh_tempo', 'tgl_daftar', 'pppoe_username', 'tunggakan', 'keterangan'];
  const csv = h.tulisCsv(rows, kolom, pemisah);
  audit.catat(req, 'EXPORT_PELANGGAN', `${rows.length} baris diunduh`);
  res.type('text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="pelanggan-${h.tanggalHariIni()}.csv"`);
  res.send('\uFEFF' + csv);
});

// ---- Import CSV ----
router.get('/pelanggan/import', requireLogin, requireRole('admin'), (req, res) => {
  res.render('pelanggan/import', { judul: 'Import Pelanggan', hasil: null, kolom: KOLOM_IMPORT });
});

router.post('/pelanggan/import', requireLogin, requireRole('admin'),
  unggah.single('berkas'), async (req, res) => {
    const hasil = { baris: [], sukses: 0, gagal: 0, dilewati: 0 };
    if (!req.file) {
      return res.status(400).render('pelanggan/import', {
        judul: 'Import Pelanggan', kolom: KOLOM_IMPORT, hasil: null,
        galat: 'Berkas CSV belum dipilih.',
      });
    }
    const { baris } = h.bacaCsv(req.file.buffer.toString('utf8'));
    const paketList = db.prepare('SELECT * FROM paket').all();
    const nasList = db.prepare('SELECT * FROM nas').all();
    const resellerList = db.prepare("SELECT * FROM users WHERE role = 'reseller'").all();
    const petaKode = (kode) => db.prepare("SELECT * FROM pelanggan WHERE kode = ?").get(kode);

    const jalan = db.transaction((daftar) => {
      daftar.forEach((b, i) => {
        const nama = String(h.pilih(b, 'nama', 'nama_lengkap', 'name') || '').trim();
        const pesan = [];
        const catat = (teks) => pesan.push(teks);
        if (!nama) { hasil.gagal++; hasil.baris.push({ no: i + 1, nama: '-', pesan: 'Nama kosong — baris dilewati', status: 'gagal' }); return; }
        const email = String(h.pilih(b, 'email')).trim() || null;
        if (email && db.prepare('SELECT 1 FROM pelanggan WHERE lower(email) = lower(?)').get(email)) {
          hasil.dilewati++;
          hasil.baris.push({ no: i + 1, nama, pesan: 'Email sudah terdaftar — dilewati (data lama tidak ditimpa)', status: 'dilewati' });
          return;
        }
        const namaPaket = String(h.pilih(b, 'paket', 'nama_paket', 'paket_wifi')).trim();
        const paket = paketList.find((p) => p.nama.toLowerCase() === namaPaket.toLowerCase());
        const namaReseller = String(h.pilih(b, 'reseller')).trim();
        const reseller = resellerList.find((r) => r.nama.toLowerCase() === namaReseller.toLowerCase());
        const fields = {
          nama,
          kode: String(h.pilih(b, 'kode', 'kode_pelanggan')).trim() || kodeBaru(),
          email,
          no_wa: String(h.pilih(b, 'no_wa', 'whatsapp', 'hp')).trim() || null,
          alamat: String(h.pilih(b, 'alamat', 'address')).trim() || null,
          area: String(h.pilih(b, 'area', 'wilayah')).trim() || null,
          paket_id: paket ? paket.id : null,
          reseller_id: reseller ? reseller.id : null,
          tipe: ['pppoe', 'hotspot'].includes(String(h.pilih(b, 'tipe')).toLowerCase())
            ? String(h.pilih(b, 'tipe')).toLowerCase() : 'pppoe',
          status: ['aktif', 'isolir', 'nonaktif'].includes(String(h.pilih(b, 'status')).toLowerCase())
            ? String(h.pilih(b, 'status')).toLowerCase() : 'aktif',
          jatuh_tempo: Number(h.pilih(b, 'jatuh_tempo')) || set.angka('jatuh_tempo_default', 10),
          keterangan: String(h.pilih(b, 'keterangan')).trim() || null,
        };
        const info = db.prepare(`INSERT INTO pelanggan
            (kode, nama, email, no_wa, alamat, area, paket_id, reseller_id, tipe, status, jatuh_tempo, keterangan)
            VALUES (@kode, @nama, @email, @no_wa, @alamat, @area, @paket_id, @reseller_id, @tipe, @status, @jatuh_tempo, @keterangan)`)
          .run(fields);
        const idPel = info.lastInsertRowid;

        // Akun PPPoE (opsional, kalau kolomnya ada isinya)
        const userPppoe = String(h.pilih(b, 'pppoe_username', 'username')).trim();
        if (userPppoe) {
          const sudahAda = db.prepare('SELECT 1 FROM pppoe_akun WHERE lower(username) = lower(?)').get(userPppoe);
          if (sudahAda) {
            catat(`Pelanggan dibuat. Username PPPoE "${userPppoe}" sudah dipakai — akun tidak dibuat`);
          } else {
            const namaNas = String(h.pilih(b, 'nas')).trim();
            const nas = nasList.find((n) => n.nama.toLowerCase() === namaNas.toLowerCase() || n.host === namaNas);
            const sandi = String(h.pilih(b, 'pppoe_password', 'password')).trim();
            db.prepare(`INSERT INTO pppoe_akun (username, password, pelanggan_id, paket_id, nas_id, ip_static, kecepatan, status)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
              .run(userPppoe, sandi, idPel, fields.paket_id, nas ? nas.id : null,
                String(h.pilih(b, 'ip_static')).trim() || null,
                paket ? paket.kecepatan : null, fields.status === 'isolir' ? 'isolir' : 'aktif');
            if (!sandi) catat('Pelanggan & akun PPPoE dibuat, tetapi password PPPoE KOSONG — isi lewat menu Akun PPPoE');
          }
        }
        hasil.sukses++;
        if (!pesan.length) catat('Berhasil diimpor');
        hasil.baris.push({
          no: i + 1, nama, pesan: pesan.join(' · '),
          status: pesan.some((p) => /KOSONG|sudah dipakai/.test(p)) ? 'peringatan' : 'sukses',
        });
      });
    });
    try {
      jalan(baris);
    } catch (e) {
      return res.status(400).render('pelanggan/import', {
        judul: 'Import Pelanggan', kolom: KOLOM_IMPORT, hasil: null, galat: `Gagal memproses berkas: ${e.message}`,
      });
    }
    audit.catat(req, 'IMPORT_PELANGGAN', `${hasil.sukses} baris ditambahkan, ${hasil.gagal} gagal`);

    // Akun PPPoE hasil import ikut ditulis ke router — sekali jalan (satu koneksi,
    // daftar secret dibaca sekali) supaya import ratusan baris tidak lambat.
    if (hasil.sukses) {
      const sinkron = await RouterSync.sinkronSemua({ user: req.user, paket: false, secret: true });
      hasil.router = sinkron.ok
        ? `Router: ${sinkron.pesan}`
        : `Akun tersimpan, tetapi sinkron ke router gagal: ${sinkron.pesan}`;
      req.flashSimpan(sinkron.ok ? 'sukses' : 'galat', hasil.router);
    }
    res.render('pelanggan/import', { judul: 'Import Pelanggan', hasil, kolom: KOLOM_IMPORT, galat: null });
  });

// ---- Tambah / ubah ----
router.get('/pelanggan/baru', requireLogin, requireRole('admin', 'operator', 'reseller'), (req, res) => {
  res.render('pelanggan/form', {
    judul: 'Tambah Member', data: null, paketList: daftarPaket(), nasList: daftarNas(),
    resellerList: daftarReseller(), galat: null, kodeSaran: kodeBaru(), bolehReseller: req.user.role === 'admin',
  });
});

router.post('/pelanggan/baru', requireLogin, requireRole('admin', 'operator', 'reseller'), async (req, res) => {
  const f = bacaForm(req);
  if (!f.nama) {
    return res.status(400).render('pelanggan/form', {
      judul: 'Tambah Member', data: { ...f, kode_saran: req.body.kode }, paketList: daftarPaket(),
      nasList: daftarNas(), resellerList: daftarReseller(), galat: 'Nama pelanggan wajib diisi.',
      kodeSaran: req.body.kode || kodeBaru(), bolehReseller: req.user.role === 'admin',
    });
  }
  const kode = String(req.body.kode || '').trim() || kodeBaru();
  const info = db.prepare(`INSERT INTO pelanggan
      (kode, nama, email, no_wa, alamat, area, paket_id, reseller_id, tipe, status, jatuh_tempo, keterangan,
       lat, lng, acs_serial)
      VALUES (@kode, @nama, @email, @no_wa, @alamat, @area, @paket_id, @reseller_id, @tipe, @status, @jatuh_tempo, @keterangan,
       @lat, @lng, @acs_serial)`)
    .run({ ...f, kode });
  const id = info.lastInsertRowid;

  // Akun PPPoE sekaligus
  let pesanPppoe = '';
  const userPppoe = String(req.body.pppoe_username || '').trim();
  if (req.body.pppoe_buat && userPppoe) {
    const bentrok = db.prepare('SELECT 1 FROM pppoe_akun WHERE lower(username) = lower(?)').get(userPppoe);
    if (bentrok) {
      pesanPppoe = ` Member tetap tersimpan, tetapi username PPPoE "${userPppoe}" sudah dipakai.`;
    } else {
      db.prepare(`INSERT INTO pppoe_akun (username, password, pelanggan_id, paket_id, nas_id, ip_static, kecepatan, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(userPppoe, String(req.body.pppoe_password || '').trim() || null, id, f.paket_id,
          Number(req.body.nas_id) || null, String(req.body.ip_static || '').trim() || null,
          String(req.body.kecepatan || '').trim() || null, f.status === 'isolir' ? 'isolir' : 'aktif');
      pesanPppoe = ` Akun PPPoE ${userPppoe} dibuat.`;
    }
  }
  audit.catat(req, 'PELANGGAN_BARU', `${kode} ${f.nama}`);
  req.flashSimpan('sukses', `Pelanggan ${f.nama} tersimpan.${pesanPppoe}`);

  // Akun PPPoE yang dibuat lewat form ini juga ditulis ke router (satu arah: aplikasi → router).
  // Kegagalan router TIDAK menggagalkan penyimpanan pelanggan.
  if (req.body.pppoe_buat && userPppoe && !pesanPppoe.includes('sudah dipakai')) {
    const hasil = await RouterSync.sinkronAkunPelanggan(id, { user: req.user });
    if (hasil.ok && hasil.jumlah) req.flashSimpan('sukses', `Router: ${hasil.pesan}`);
    else if (!hasil.ok && !/dimatikan/.test(hasil.pesan)) {
      req.flashSimpan('galat', `Member tersimpan, tetapi akun PPPoE belum tersinkron ke router: ${hasil.pesan}`);
    }
  }
  res.redirect(`${req.BASE}/pelanggan/${id}`);
});

router.get('/pelanggan/:id', requireLogin, requireRole('admin', 'operator', 'reseller'), (req, res) => {
  const pel = db.prepare(`SELECT p.*, pk.nama AS nama_paket, pk.harga, pk.kecepatan, u.nama AS nama_reseller
      FROM pelanggan p LEFT JOIN paket pk ON pk.id = p.paket_id LEFT JOIN users u ON u.id = p.reseller_id
      WHERE p.id = ?`).get(Number(req.params.id));
  if (!bolehLihat(req, pel)) return res.status(404).render('404', { judul: 'Pelanggan tidak ditemukan' });
  const akun = db.prepare('SELECT a.*, n.nama AS nama_nas FROM pppoe_akun a LEFT JOIN nas n ON n.id = a.nas_id WHERE a.pelanggan_id = ?').all(pel.id);
  const tagihan = db.prepare(`SELECT t.*, ${T.TOTAL_SQL} AS total, ${T.SISA_SQL} AS sisa FROM tagihan t
      WHERE t.pelanggan_id = ? ORDER BY t.bulan DESC LIMIT 24`).all(pel.id);
  const pembayaran = db.prepare('SELECT * FROM pembayaran WHERE pelanggan_id = ? ORDER BY id DESC LIMIT 20').all(pel.id);
  const { nominal: tunggakan } = T.tunggakanPelanggan(pel.id);
  res.render('pelanggan/detail', {
    judul: pel.nama, pel, akun, tagihan, pembayaran, tunggakan,
    bolehHapus: req.user.role === 'admin',
    bulanIni: h.bulanIni(),
  });
});

router.get('/pelanggan/:id/edit', requireLogin, requireRole('admin', 'operator', 'reseller'), (req, res) => {
  const pel = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(Number(req.params.id));
  if (!bolehLihat(req, pel)) return res.status(404).render('404', { judul: 'Pelanggan tidak ditemukan' });
  const akun = db.prepare('SELECT * FROM pppoe_akun WHERE pelanggan_id = ? ORDER BY id LIMIT 1').get(pel.id) || null;
  res.render('pelanggan/form', {
    judul: `Ubah ${pel.nama}`, data: pel, akun, paketList: daftarPaket(), nasList: daftarNas(),
    resellerList: daftarReseller(), galat: null, kodeSaran: pel.kode, bolehReseller: req.user.role === 'admin',
  });
});

router.post('/pelanggan/:id/edit', requireLogin, requireRole('admin', 'operator', 'reseller'), async (req, res) => {
  const id = Number(req.params.id);
  const pel = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(id);
  if (!bolehLihat(req, pel)) return res.status(404).render('404', { judul: 'Pelanggan tidak ditemukan' });
  const f = bacaForm(req);
  if (!f.nama) {
    return res.status(400).render('pelanggan/form', {
      judul: `Ubah ${pel.nama}`, data: { ...pel, ...f }, paketList: daftarPaket(), nasList: daftarNas(),
      resellerList: daftarReseller(), galat: 'Nama pelanggan wajib diisi.', kodeSaran: pel.kode,
      bolehReseller: req.user.role === 'admin',
    });
  }
  db.prepare(`UPDATE pelanggan SET nama=@nama, email=@email, no_wa=@no_wa, alamat=@alamat, area=@area,
      paket_id=@paket_id, reseller_id=@reseller_id, tipe=@tipe, status=@status, jatuh_tempo=@jatuh_tempo,
      keterangan=@keterangan, lat=@lat, lng=@lng, acs_serial=@acs_serial,
      updated_at=datetime('now','localtime') WHERE id=@id`)
    .run({ ...f, id });
  // Status akun PPPoE mengikuti status pelanggan (tiga nilai, jangan hanya isolir/aktif):
  //  - nonaktif -> akun dinonaktifkan (di router menjadi secret `disabled=yes`)
  //  - isolir   -> akun diisolir (di router TETAP enabled; isolir di aplikasi ini bukan memutus koneksi)
  //  - aktif    -> akun dikembalikan aktif (dari isolir maupun nonaktif)
  if (f.status === 'nonaktif') db.prepare("UPDATE pppoe_akun SET status = 'nonaktif' WHERE pelanggan_id = ?").run(id);
  else if (f.status === 'isolir') db.prepare("UPDATE pppoe_akun SET status = 'isolir' WHERE pelanggan_id = ?").run(id);
  else db.prepare("UPDATE pppoe_akun SET status = 'aktif' WHERE pelanggan_id = ? AND status IN ('isolir','nonaktif')").run(id);
  audit.catat(req, 'PELANGGAN_UBAH', `${pel.kode} ${f.nama}`);
  req.flashSimpan('sukses', 'Perubahan pelanggan tersimpan.');
  // Status akun PPPoE bisa ikut berubah (aktif/isolir/nonaktif) → samakan di router.
  const hasilRouter = await RouterSync.sinkronAkunPelanggan(id, { user: req.user });
  if (hasilRouter.ok && hasilRouter.jumlah) req.flashSimpan('sukses', `Router: ${hasilRouter.pesan}`);
  else if (!hasilRouter.ok && hasilRouter.jumlah && !/dimatikan/.test(hasilRouter.pesan)) {
    req.flashSimpan('galat', `Perubahan tersimpan, tetapi router belum tersinkron: ${hasilRouter.pesan}`);
  }
  res.redirect(`${req.BASE}/pelanggan/${id}`);
});

router.post('/pelanggan/:id/isolir', requireLogin, requireRole('admin', 'operator'), async (req, res) => {
  const pel = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(Number(req.params.id));
  if (!pel) return res.status(404).render('404', { judul: 'Pelanggan tidak ditemukan' });
  // Tombol ini adalah saklar: pelanggan AKTIF -> isolir; selain itu (isolir ATAU nonaktif)
  // -> aktifkan kembali. Label di view harus mengikuti aturan yang sama.
  const jadi = pel.status === 'aktif' ? 'isolir' : 'aktif';
  db.prepare("UPDATE pelanggan SET status = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(jadi, pel.id);
  db.prepare('UPDATE pppoe_akun SET status = ? WHERE pelanggan_id = ?').run(jadi, pel.id);
  audit.catat(req, jadi === 'isolir' ? 'PELANGGAN_ISOLIR' : 'PELANGGAN_AKTIF', `${pel.kode} ${pel.nama}`);
  req.flashSimpan('sukses', jadi === 'isolir'
    ? `${pel.nama} diisolir. Akun PPPoE-nya ikut diisolir.`
    : `${pel.nama} diaktifkan kembali.`);
  // Status di router disamakan (akun isolir tetap boleh konek, jadi TIDAK dinonaktifkan
  // — lihat catatan di bawah; hanya status nonaktif yang menjadi disabled di router).
  const hasilRouter = await RouterSync.sinkronAkunPelanggan(pel.id, { user: req.user });
  if (hasilRouter.ok && hasilRouter.jumlah) req.flashSimpan('sukses', `Router: ${hasilRouter.pesan}`);
  else if (!hasilRouter.ok && hasilRouter.jumlah && !/dimatikan/.test(hasilRouter.pesan)) {
    req.flashSimpan('galat', `Status tersimpan, tetapi router belum tersinkron: ${hasilRouter.pesan}`);
  }
  res.redirect(req.get('referer') || `${req.BASE}/pelanggan/${pel.id}`);
});

router.post('/pelanggan/:id/hapus', requireLogin, requireRole('admin'), (req, res) => {
  const pel = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(Number(req.params.id));
  if (!pel) return res.status(404).render('404', { judul: 'Pelanggan tidak ditemukan' });
  const jalan = db.transaction(() => {
    db.prepare('DELETE FROM pppoe_akun WHERE pelanggan_id = ?').run(pel.id);
    db.prepare('DELETE FROM tagihan WHERE pelanggan_id = ?').run(pel.id);
    db.prepare('DELETE FROM pembayaran WHERE pelanggan_id = ?').run(pel.id);
    db.prepare('DELETE FROM pelanggan WHERE id = ?').run(pel.id);
  });
  jalan();
  audit.catat(req, 'PELANGGAN_HAPUS', `${pel.kode} ${pel.nama}`);
  req.flashSimpan('sukses', `Pelanggan ${pel.nama} dihapus (beserta tagihan & riwayat pembayarannya).`);
  res.redirect(`${req.BASE}/pelanggan`);
});

module.exports = router;
module.exports.daftarPelanggan = daftarPelanggan;
module.exports.bolehLihat = bolehLihat;
