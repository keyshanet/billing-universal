'use strict';
// Mesin tagihan & pembayaran. SEMUA route wajib lewat modul ini, jangan mengubah
// `dibayar`/`status` tagihan langsung dari route.
const db = require('../db');
const h = require('./helpers');
const set = require('./settings');
const audit = require('./audit');

// ---- Fragmen SQL (alias tabel tagihan = t) -------------------------------------------
// Tagihan yang belum lunas
const BELUM_SQL = "(t.status NOT IN ('lunas','batal'))";
// Total wajib bayar satu tagihan
const TOTAL_SQL = '(t.nominal - COALESCE(t.potongan, 0))';
// Sisa satu tagihan
const SISA_SQL = `MAX(${TOTAL_SQL} - COALESCE(t.dibayar, 0), 0)`;

function statusDari(nominal, potongan, dibayar) {
  const total = Number(nominal || 0) - Number(potongan || 0);
  const bayar = Number(dibayar || 0);
  if (bayar <= 0) return 'belum';
  if (total > 0 && bayar >= total) return 'lunas';
  if (total <= 0) return 'lunas';
  return 'sebagian';
}

function hitung(t) {
  const total = Number(t.nominal || 0) - Number(t.potongan || 0);
  const sisa = Math.max(total - Number(t.dibayar || 0), 0);
  return { total, sisa, lebih: Math.max(Number(t.dibayar || 0) - total, 0) };
}

function buatNomor(id, bulan) {
  const prefix = set.ambil('prefix_invoice', 'INV') || 'INV';
  return `${prefix}-${String(bulan).replace('-', '')}-${String(id).padStart(5, '0')}`;
}

// ---- Membuat tagihan ----------------------------------------------------------------
// Selalu idempotent: kalau tagihan bulan itu sudah ada, baris lama dikembalikan.
function pastikanTagihan(pelangganId, bulan, opsi = {}) {
  const pel = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelangganId);
  if (!pel) return null;
  const ada = db.prepare('SELECT * FROM tagihan WHERE pelanggan_id = ? AND bulan = ? AND status <> ?')
    .get(pelangganId, bulan, 'batal');
  if (ada) {
    // Nominal bisa berubah bila harga paket disesuaikan (hanya bila belum ada pembayaran).
    if (opsi.sinkronHarga && Number(ada.dibayar || 0) === 0) {
      const nominal = nominalPaket(pel, opsi);
      if (nominal !== Number(ada.nominal || 0)) {
        db.prepare('UPDATE tagihan SET nominal = ?, paket_id = ? WHERE id = ?')
          .run(nominal, pel.paket_id, ada.id);
        return db.prepare('SELECT * FROM tagihan WHERE id = ?').get(ada.id);
      }
    }
    return ada;
  }
  const nominal = nominalPaket(pel, opsi);
  const jatuh = `${bulan}-${String(pel.jatuh_tempo || 10).padStart(2, '0')}`;
  const info = db.prepare(`INSERT INTO tagihan
      (pelanggan_id, paket_id, bulan, nominal, potongan, dibayar, status, jatuh_tempo, keterangan)
      VALUES (?, ?, ?, ?, 0, 0, 'belum', ?, ?)`)
    .run(pel.id, pel.paket_id, bulan, nominal, jatuh, opsi.keterangan || null);
  const id = info.lastInsertRowid;
  db.prepare('UPDATE tagihan SET nomor = ? WHERE id = ?').run(buatNomor(id, bulan), id);
  return db.prepare('SELECT * FROM tagihan WHERE id = ?').get(id);
}

function nominalPaket(pel, opsi = {}) {
  if (opsi.nominal !== undefined && opsi.nominal !== null && opsi.nominal !== '') return h.angka(opsi.nominal);
  const paket = pel.paket_id ? db.prepare('SELECT * FROM paket WHERE id = ?').get(pel.paket_id) : null;
  return paket ? Number(paket.harga || 0) : 0;
}

// Buat tagihan untuk semua pelanggan aktif (atau satu reseller saja).
function generateMassal(bulan, opsi = {}) {
  const daftar = db.prepare(`SELECT * FROM pelanggan
      WHERE status IN ('aktif','isolir') ${opsi.resellerId ? 'AND reseller_id = ' + Number(opsi.resellerId) : ''}
      ${opsi.hanya ? 'AND id = ' + Number(opsi.hanya) : ''}`).all();
  let dibuat = 0; let dilewati = 0;
  const jalan = db.transaction(() => {
    for (const p of daftar) {
      const ada = db.prepare('SELECT id FROM tagihan WHERE pelanggan_id = ? AND bulan = ? AND status <> ?')
        .get(p.id, bulan, 'batal');
      if (ada) { dilewati++; continue; }
      pastikanTagihan(p.id, bulan, { sinkronHarga: true });
      dibuat++;
    }
  });
  jalan();
  return { dibuat, dilewati, total: daftar.length };
}

// ---- Pembayaran ---------------------------------------------------------------------
// nominal -> dialokasikan ke tagihan terlama lebih dulu. Kelebihan disimpan sebagai saldo pelanggan.
function bayar(opsi) {
  const {
    pelangganId, nominal, metode = 'tunai', keterangan = '', user = null,
    tagihanId = null, bulan = null,
  } = opsi;
  const pel = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelangganId);
  if (!pel) throw new Error('Pelanggan tidak ditemukan');
  const jumlah = h.angka(nominal);
  if (jumlah <= 0) throw new Error('Nominal pembayaran harus lebih dari 0');

  let daftar;
  if (tagihanId) {
    const t = db.prepare('SELECT * FROM tagihan WHERE id = ? AND pelanggan_id = ?').get(tagihanId, pelangganId);
    if (!t) throw new Error('Tagihan tidak ditemukan');
    daftar = [t];
  } else if (bulan) {
    const t = pastikanTagihan(pelangganId, bulan);
    daftar = [t];
  } else {
    daftar = db.prepare(`SELECT * FROM tagihan t WHERE t.pelanggan_id = ? AND ${BELUM_SQL}
        ORDER BY t.bulan ASC, t.id ASC`).all(pelangganId);
    if (!daftar.length) {
      // Belum ada tagihan sama sekali -> buat untuk bulan berjalan supaya uang tidak menggantung.
      const bulanBaru = h.bulanIni();
      daftar = [pastikanTagihan(pelangganId, bulanBaru)];
    }
  }

  const ref = `BYR-${h.kodeAcak(8)}`;
  let sisaUang = jumlah;
  const catat = [];

  const jalan = db.transaction(() => {
    const insBayar = db.prepare(`INSERT INTO pembayaran
        (ref, pelanggan_id, tagihan_id, nominal, metode, keterangan, petugas_id, petugas)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const infoBayar = insBayar.run(ref, pel.id, daftar[0] ? daftar[0].id : null, jumlah, metode,
      keterangan || null, user ? user.id : null, user ? user.nama : 'Sistem');
    const pembayaranId = infoBayar.lastInsertRowid;

    const insAlokasi = db.prepare('INSERT INTO pembayaran_alokasi (pembayaran_id, tagihan_id, nominal) VALUES (?, ?, ?)');
    const upTagihan = db.prepare('UPDATE tagihan SET dibayar = dibayar + ?, status = ?, dibayar_at = ?, metode = ?, petugas = ? WHERE id = ?');

    for (const t of daftar) {
      if (sisaUang <= 0) break;
      const { sisa } = hitung(t);
      if (sisa <= 0) continue;
      const pakai = Math.min(sisa, sisaUang);
      const dibayarBaru = Number(t.dibayar || 0) + pakai;
      const statusBaru = statusDari(t.nominal, t.potongan, dibayarBaru);
      upTagihan.run(pakai, statusBaru, h.tanggalHariIni(), metode, user ? user.nama : 'Sistem', t.id);
      insAlokasi.run(pembayaranId, t.id, pakai);
      catat.push({ tagihan_id: t.id, bulan: t.bulan, nominal: pakai, status: statusBaru });
      sisaUang -= pakai;
    }

    // Kelebihan bayar -> saldo pelanggan
    if (sisaUang > 0) {
      db.prepare('UPDATE pelanggan SET saldo = saldo + ? WHERE id = ?').run(sisaUang, pel.id);
    }

    // Satu transaksi = satu baris kas
    db.prepare(`INSERT INTO kas (jenis, kategori, nominal, keterangan, sumber, ref, reseller_id, created_by)
        VALUES ('masuk', 'Tagihan', ?, ?, 'tagihan', ?, ?, ?)`)
      .run(jumlah, keterangan || `Pembayaran ${pel.nama} (${ref})`, ref, pel.reseller_id || null,
        user ? user.id : null);

    // Bila pelanggan sebelumnya terisolir karena menunggak, dan tunggakan kini lunas -> aktif kembali
    const sisaTunggakan = db.prepare(`SELECT COALESCE(SUM(${SISA_SQL}),0) AS s FROM tagihan t
        WHERE t.pelanggan_id = ? AND ${BELUM_SQL}`).get(pel.id).s;
    if (Number(sisaTunggakan) === 0 && pel.status === 'isolir') {
      db.prepare("UPDATE pelanggan SET status = 'aktif', updated_at = datetime('now','localtime') WHERE id = ?").run(pel.id);
      db.prepare("UPDATE pppoe_akun SET status = 'aktif' WHERE pelanggan_id = ? AND status = 'isolir'").run(pel.id);
    }
  });
  jalan();

  return { ref, nominal: jumlah, alokasi: catat, saldo: sisaUang };
}

// Batalkan pembayaran: tarik alokasinya, hitung ulang tagihan, hapus baris kas, kurangi saldo.
function batal(pembayaranId, user = null) {
  const bayarRow = db.prepare('SELECT * FROM pembayaran WHERE id = ?').get(pembayaranId);
  if (!bayarRow) throw new Error('Pembayaran tidak ditemukan');
  const alokasi = db.prepare('SELECT * FROM pembayaran_alokasi WHERE pembayaran_id = ?').all(pembayaranId);
  const jalan = db.transaction(() => {
    const up = db.prepare('UPDATE tagihan SET dibayar = MAX(dibayar - ?, 0) WHERE id = ?');
    for (const a of alokasi) up.run(a.nominal, a.tagihan_id);
    const idsTagihan = [...new Set(alokasi.map((a) => a.tagihan_id))];
    const upStatus = db.prepare('UPDATE tagihan SET status = ? WHERE id = ?');
    for (const id of idsTagihan) {
      const t = db.prepare('SELECT * FROM tagihan WHERE id = ?').get(id);
      if (t) upStatus.run(statusDari(t.nominal, t.potongan, t.dibayar), id);
    }
    // Kelebihan yang tersimpan sebagai saldo ikut ditarik
    const totalAlokasi = alokasi.reduce((s, a) => s + Number(a.nominal || 0), 0);
    const lebih = Number(bayarRow.nominal || 0) - totalAlokasi;
    if (lebih > 0) {
      db.prepare('UPDATE pelanggan SET saldo = MAX(saldo - ?, 0) WHERE id = ?').run(lebih, bayarRow.pelanggan_id);
    }
    db.prepare('DELETE FROM pembayaran_alokasi WHERE pembayaran_id = ?').run(pembayaranId);
    db.prepare('DELETE FROM pembayaran WHERE id = ?').run(pembayaranId);
    db.prepare("DELETE FROM kas WHERE ref = ? AND sumber = 'tagihan'").run(bayarRow.ref);
    audit.sistem('PEMBAYARAN_DIBATAL', `Pembayaran ${bayarRow.ref} dibatalkan oleh ${user ? user.nama : 'Sistem'}`);
  });
  jalan();
  return bayarRow;
}

// Pakai saldo lebih bayar pelanggan untuk melunasi tagihan terlama.
// Uangnya SUDAH tercatat di kas saat pembayaran pertama, jadi di sini tidak ada baris kas/pembayaran baru.
function pakaiSaldo(pelangganId, user = null) {
  const pel = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(pelangganId);
  if (!pel) throw new Error('Pelanggan tidak ditemukan');
  if (Number(pel.saldo || 0) <= 0) return { dipakai: 0, sisaSaldo: 0, tagihan: [] };
  const daftar = db.prepare(`SELECT * FROM tagihan t WHERE t.pelanggan_id = ? AND ${BELUM_SQL}
      ORDER BY t.bulan ASC, t.id ASC`).all(pelangganId);
  let sisaSaldo = Number(pel.saldo || 0);
  let dipakai = 0;
  const disentuh = [];
  const jalan = db.transaction(() => {
    for (const t of daftar) {
      if (sisaSaldo <= 0) break;
      const { sisa } = hitung(t);
      if (sisa <= 0) continue;
      const pakai = Math.min(sisa, sisaSaldo);
      const dibayarBaru = Number(t.dibayar || 0) + pakai;
      db.prepare(`UPDATE tagihan SET dibayar = ?, status = ?, dibayar_at = ?, metode = ? WHERE id = ?`)
        .run(dibayarBaru, statusDari(t.nominal, t.potongan, dibayarBaru), h.tanggalHariIni(), 'saldo', t.id);
      sisaSaldo -= pakai;
      dipakai += pakai;
      disentuh.push({ tagihan_id: t.id, bulan: t.bulan, nominal: pakai });
    }
    db.prepare('UPDATE pelanggan SET saldo = ? WHERE id = ?').run(sisaSaldo, pelangganId);
  });
  jalan();
  if (dipakai > 0) {
    audit.sistem('SALDO_DIPAKAI', `Saldo ${pel.nama} dipakai ${h.rupiah(dipakai)} untuk ${disentuh.length} tagihan oleh ${user ? user.nama : 'Sistem'}`);
  }
  return { dipakai, sisaSaldo, tagihan: disentuh };
}

// ---- Ringkasan ----------------------------------------------------------------------
function tunggakanPelanggan(pelangganId) {
  return db.prepare(`SELECT COALESCE(SUM(${SISA_SQL}),0) AS nominal, COUNT(*) AS jumlah
      FROM tagihan t WHERE t.pelanggan_id = ? AND ${BELUM_SQL}`).get(pelangganId);
}

function ringkasBulan(bulan, resellerId = null) {
  const param = [bulan];
  let sambung = '';
  if (resellerId) { sambung = ' AND p.reseller_id = ?'; param.push(resellerId); }
  const r = db.prepare(`SELECT
      SUM(CASE WHEN ${BELUM_SQL} THEN ${TOTAL_SQL} ELSE 0 END) AS belum_total,
      SUM(CASE WHEN ${BELUM_SQL} THEN 1 ELSE 0 END) AS belum_jumlah,
      SUM(CASE WHEN t.status = 'lunas' THEN 1 ELSE 0 END) AS lunas_jumlah,
      SUM(CASE WHEN t.status = 'lunas' THEN COALESCE(t.dibayar,0) ELSE 0 END) AS lunas_nominal,
      SUM(CASE WHEN ${BELUM_SQL} AND t.jatuh_tempo < date('now','localtime') THEN 1 ELSE 0 END) AS terlambat,
      SUM(CASE WHEN ${BELUM_SQL} AND t.jatuh_tempo >= date('now','localtime') THEN 1 ELSE 0 END) AS belum_belum_tempo,
      SUM(${TOTAL_SQL}) AS potensi,
      COUNT(*) AS total
    FROM tagihan t LEFT JOIN pelanggan p ON p.id = t.pelanggan_id
    WHERE t.bulan = ? AND t.status <> 'batal'${sambung}`).get(...param) || {};
  return {
    total: Number(r.total || 0),
    // `potensi` = nilai seluruh tagihan periode ini (dipakai kartu beranda HP).
    potensi: Number(r.potensi || 0),
    belumJumlah: Number(r.belum_jumlah || 0),
    belumTotal: Number(r.belum_total || 0),
    lunasJumlah: Number(r.lunas_jumlah || 0),
    lunasNominal: Number(r.lunas_nominal || 0),
    terlambat: Number(r.terlambat || 0),
    belumTempo: Number(r.belum_belum_tempo || 0),
  };
}

function daftar(opsi = {}) {
  const where = ['1=1']; const param = [];
  if (opsi.bulan && opsi.bulan !== 'semua') { where.push('t.bulan = ?'); param.push(opsi.bulan); }
  if (opsi.status === 'belum') where.push(BELUM_SQL);
  // `tempo` / `terlambat` — dipakai kartu beranda HP ("Jatuh Tempo"): belum lunas dan
  // jatuh temponya belum / sudah lewat hari ini. Definisi sama dengan `ringkasBulan`.
  else if (opsi.status === 'tempo') where.push(`${BELUM_SQL} AND t.jatuh_tempo >= date('now','localtime')`);
  else if (opsi.status === 'terlambat') where.push(`${BELUM_SQL} AND t.jatuh_tempo < date('now','localtime')`);
  else if (opsi.status && opsi.status !== 'semua') { where.push('t.status = ?'); param.push(opsi.status); }
  if (opsi.pelangganId) { where.push('t.pelanggan_id = ?'); param.push(opsi.pelangganId); }
  if (opsi.resellerId) { where.push('p.reseller_id = ?'); param.push(opsi.resellerId); }
  if (opsi.q) {
    where.push('(p.nama LIKE ? OR p.kode LIKE ? OR t.nomor LIKE ?)');
    const l = `%${opsi.q}%`; param.push(l, l, l);
  }
  const batas = Number(opsi.batas || 100);
  return db.prepare(`SELECT t.*, p.nama AS nama_pelanggan, p.kode AS kode_pelanggan, p.no_wa, p.status AS status_pelanggan,
      pk.nama AS nama_paket, ${TOTAL_SQL} AS total, ${SISA_SQL} AS sisa
    FROM tagihan t
    LEFT JOIN pelanggan p ON p.id = t.pelanggan_id
    LEFT JOIN paket pk ON pk.id = t.paket_id
    WHERE ${where.join(' AND ')}
    ORDER BY t.bulan DESC, t.id DESC LIMIT ${batas}`).all(...param);
}

module.exports = {
  BELUM_SQL, TOTAL_SQL, SISA_SQL,
  statusDari, hitung, pastikanTagihan, generateMassal, nominalPaket,
  bayar, batal, pakaiSaldo, tunggakanPelanggan, ringkasBulan, daftar, buatNomor,
};
