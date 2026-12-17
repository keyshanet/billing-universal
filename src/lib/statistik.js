'use strict';
// Satu sumber angka untuk dashboard & laporan. View TIDAK menghitung sendiri.
const db = require('../db');
const h = require('./helpers');
const set = require('./settings');
const T = require('./tagihan');

// ---- Uang ---------------------------------------------------------------------------
function kasHariIni(sumber = null, resellerSaja = false) {
  const where = ["k.jenis = 'masuk'", 'k.tanggal = date(\'now\',\'localtime\')'];
  const param = [];
  if (sumber) { where.push('k.sumber = ?'); param.push(sumber); }
  if (resellerSaja) where.push('k.reseller_id IS NOT NULL');
  const r = db.prepare(`SELECT COALESCE(SUM(k.nominal),0) AS total, COUNT(*) AS jumlah
      FROM kas k WHERE ${where.join(' AND ')}`).get(...param);
  return { total: Number(r.total || 0), jumlah: Number(r.jumlah || 0) };
}

function pendapatanHariIni() { return kasHariIni(); }
function voucherHariIni() { return kasHariIni('voucher'); }
function resellerHariIni() { return kasHariIni(null, true); }

function billingHariIni() {
  const r = db.prepare(`SELECT COALESCE(SUM(nominal),0) AS total, COUNT(*) AS jumlah
      FROM pembayaran WHERE tanggal = date('now','localtime')`).get();
  return { total: Number(r.total || 0), jumlah: Number(r.jumlah || 0) };
}

// Rentang tanggal untuk laporan (bawaan: bulan berjalan)
function rentang(periode = 'bulan', tanggal = null) {
  if (periode === 'hari') {
    const t = tanggal || h.tanggalHariIni();
    return { dari: t, sampai: t };
  }
  const bulan = tanggal || h.bulanIni();
  const [y, m] = bulan.split('-').map(Number);
  const akhir = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { dari: `${bulan}-01`, sampai: `${bulan}-${String(akhir).padStart(2, '0')}` };
}

function laporanKas(dari, sampai) {
  const masuk = db.prepare(`SELECT COALESCE(SUM(nominal),0) AS total FROM kas
      WHERE jenis = 'masuk' AND tanggal BETWEEN ? AND ?`).get(dari, sampai).total;
  const keluar = db.prepare(`SELECT COALESCE(SUM(nominal),0) AS total FROM kas
      WHERE jenis = 'keluar' AND tanggal BETWEEN ? AND ?`).get(dari, sampai).total;
  const perKategori = db.prepare(`SELECT sumber, kategori, jenis, COALESCE(SUM(nominal),0) AS total, COUNT(*) AS jumlah
      FROM kas WHERE tanggal BETWEEN ? AND ? GROUP BY sumber, jenis ORDER BY total DESC`).all(dari, sampai);
  const harian = db.prepare(`SELECT tanggal, jenis, COALESCE(SUM(nominal),0) AS total, COUNT(*) AS jumlah
      FROM kas WHERE tanggal BETWEEN ? AND ? GROUP BY tanggal, jenis ORDER BY tanggal DESC`).all(dari, sampai);
  return {
    masuk: Number(masuk || 0), keluar: Number(keluar || 0),
    saldo: Number(masuk || 0) - Number(keluar || 0), perKategori, harian,
  };
}

function saldoKas() {
  const r = db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN jenis='masuk' THEN nominal ELSE 0 END),0) AS masuk,
      COALESCE(SUM(CASE WHEN jenis='keluar' THEN nominal ELSE 0 END),0) AS keluar FROM kas`).get();
  return Number(r.masuk || 0) - Number(r.keluar || 0);
}

// Tagihan belum dibayar (semua bulan)
function tunggakanTotal(resellerId = null) {
  const param = [];
  let where = T.BELUM_SQL;
  if (resellerId) { where += ' AND p.reseller_id = ?'; param.push(resellerId); }
  const r = db.prepare(`SELECT COALESCE(SUM(${T.SISA_SQL}),0) AS total, COUNT(*) AS jumlah,
      COUNT(DISTINCT t.pelanggan_id) AS pelanggan
    FROM tagihan t LEFT JOIN pelanggan p ON p.id = t.pelanggan_id WHERE ${where}`).get(...param);
  return { total: Number(r.total || 0), jumlah: Number(r.jumlah || 0), pelanggan: Number(r.pelanggan || 0) };
}

// ---- Status jaringan ------------------------------------------------------------------

/**
 * Sesi yang dihitung sebagai "PPPoE online".
 *
 * Sesi voucher hotspot memakai tabel `sesi` yang sama, jadi WAJIB dikecualikan — kalau tidak,
 * voucher yang sedang dipakai pelanggan ikut terhitung sebagai akun PPPoE online.
 * Nama dibandingkan tanpa membedakan besar/kecil huruf & spasi pinggir, karena RouterOS bisa
 * melaporkan nama sesi dengan kapitalisasi berbeda dari yang diketik di aplikasi.
 */
const SESI_PPP_AKTIF_SQL = `s.status = 'aktif' AND NOT EXISTS (
    SELECT 1 FROM voucher v WHERE upper(trim(v.kode)) = upper(trim(s.username)))`;

/**
 * Angka PPPoE untuk beranda & halaman Sesi.
 *
 * PENTING (keluhan user 18 Des 2026: "pppoe online dan offline masih 0 padahal di sesi sudah
 * ada"): `online` DULU hanya dihitung dari tabel `pppoe_akun`. Banyak instalasi menarik sesi
 * dari router untuk akun yang belum dibuat/dipetakan di aplikasi (router sudah punya PPP
 * secret sendiri), sehingga beranda selalu 0 walau halaman Sesi berisi ratusan baris.
 * Sekarang:
 *  - `online`  = jumlah sesi PPP aktif yang benar-benar dilaporkan router (kenyataan),
 *                dicocokkan ke akun; untuk peran reseller dibatasi ke akun miliknya.
 *  - `offline` = username yang TIDAK sedang online, diambil dari GABUNGAN akun PPPoE
 *                aplikasi (status aktif) DAN daftar PPP secret yang ada di router
 *                (`router_secret`, cermin hasil tarik sesi). Permintaan user 20 Des 2026:
 *                "untuk bagian offline pppoe ambil dari data secret mikrotik yang tidak ada
 *                di online" — router biasanya sudah punya secret yang belum jadi akun aplikasi,
 *                jadi offline tidak boleh hanya dihitung dari tabel akun.
 *  - `suspend`/`nonaktif` = dari akun (tidak berubah).
 *  - `sesiTanpaAkun` = sesi aktif di router yang namanya belum ada di tabel akun.
 *  - `routerSecret` / `offlineRouterSaja` = jumlah PPP secret di router, dan berapa di
 *                antaranya sedang offline & belum punya akun di aplikasi.
 *
 * Daftar tersaring yang dibuka kartu beranda memakai definisi yang SAMA:
 *  - Online  → `/sesi` (baris = sesi aktif, sumber data yang sama)
 *  - Offline → `/pppoe?status=offline` · Suspend → `/pppoe?status=isolir`
 */
function ringkasPppoe(resellerId = null) {
  // Online untuk admin = semua sesi PPP aktif (unik per nama).
  // Untuk reseller = hanya akun miliknya yang sedang online.
  const online = resellerId
    ? Number(db.prepare(`SELECT COUNT(DISTINCT lower(trim(s.username))) AS n FROM sesi s
        WHERE ${SESI_PPP_AKTIF_SQL} AND EXISTS (
          SELECT 1 FROM pppoe_akun a LEFT JOIN pelanggan p ON p.id = a.pelanggan_id
          WHERE lower(trim(a.username)) = lower(trim(s.username)) AND p.reseller_id = ?)`)
      .get(resellerId).n || 0)
    : Number(db.prepare(`SELECT COUNT(DISTINCT lower(trim(s.username))) AS n FROM sesi s
        WHERE ${SESI_PPP_AKTIF_SQL}`).get().n || 0);

  const param = []; const where = ['1=1'];
  if (resellerId) { where.push('p.reseller_id = ?'); param.push(resellerId); }
  const r = db.prepare(`SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN lower(trim(COALESCE(a.status,''))) = 'aktif' THEN 1 ELSE 0 END) AS aktif,
      SUM(CASE WHEN EXISTS (SELECT 1 FROM sesi s
            WHERE lower(trim(s.username)) = lower(trim(a.username)) AND s.status = 'aktif') THEN 1 ELSE 0 END) AS akun_online,
      SUM(CASE WHEN lower(trim(COALESCE(a.status,''))) = 'isolir' OR COALESCE(p.status,'') = 'isolir' THEN 1 ELSE 0 END) AS suspend,
      SUM(CASE WHEN lower(trim(COALESCE(a.status,''))) = 'nonaktif' THEN 1 ELSE 0 END) AS nonaktif
    FROM pppoe_akun a LEFT JOIN pelanggan p ON p.id = a.pelanggan_id WHERE ${where.join(' AND ')}`).get(...param);

  const akunAktif = Number(r.aktif || 0);
  const akunOnline = Number(r.akun_online || 0);

  // Sesi aktif di router yang namanya belum ada di tabel akun aplikasi.
  const sesiTanpaAkun = resellerId ? 0 : Number(db.prepare(`SELECT COUNT(DISTINCT lower(trim(s.username))) AS n
      FROM sesi s WHERE ${SESI_PPP_AKTIF_SQL} AND NOT EXISTS (
        SELECT 1 FROM pppoe_akun a WHERE lower(trim(a.username)) = lower(trim(s.username)))`).get().n || 0);

  /* OFFLINE (20 Des 2026): gabungan akun aktif aplikasi + PPP secret router yang aktif
     (disabled = 0) yang TIDAK punya sesi aktif. Definisi ini dipakai juga oleh daftar
     tersaring `/pppoe?status=offline` (route jaringan.js) — jangan disalin beda bentuk. */
  let offline;
  let routerSecret = 0;
  let offlineRouterSaja = 0;
  if (resellerId) {
    offline = Math.max(akunAktif - akunOnline, 0);
  } else {
    const adaTabel = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='router_secret'").get().n > 0;
    if (adaTabel) {
      routerSecret = Number(db.prepare('SELECT COUNT(*) AS n FROM router_secret').get().n || 0);
      offline = Number(db.prepare(`SELECT COUNT(DISTINCT lower(trim(x.username))) AS n FROM (
            SELECT a.username FROM pppoe_akun a WHERE lower(trim(COALESCE(a.status,''))) = 'aktif'
            UNION
            SELECT r.username FROM router_secret r WHERE r.disabled = 0
          ) x WHERE NOT EXISTS (SELECT 1 FROM sesi s
            WHERE lower(trim(s.username)) = lower(trim(x.username)) AND s.status = 'aktif')`).get().n || 0);
      offlineRouterSaja = Number(db.prepare(`SELECT COUNT(DISTINCT lower(trim(r.username))) AS n
          FROM router_secret r WHERE r.disabled = 0
            AND NOT EXISTS (SELECT 1 FROM pppoe_akun a WHERE lower(trim(a.username)) = lower(trim(r.username)))
            AND NOT EXISTS (SELECT 1 FROM sesi s
              WHERE lower(trim(s.username)) = lower(trim(r.username)) AND s.status = 'aktif')`).get().n || 0);
    } else {
      offline = Math.max(akunAktif - akunOnline, 0);
    }
  }

  return {
    total: Number(r.total || 0),
    online,
    offline,
    suspend: Number(r.suspend || 0),
    nonaktif: Number(r.nonaktif || 0),
    akunOnline,
    akunAktif,
    sesiTanpaAkun,
    routerSecret,
    offlineRouterSaja,
  };
}

function ringkasHotspot(resellerId = null) {
  const param = []; let where = '1=1';
  if (resellerId) { where += ' AND v.reseller_id = ?'; param.push(resellerId); }
  const r = db.prepare(`SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN EXISTS (SELECT 1 FROM sesi s WHERE s.username = v.kode AND s.status = 'aktif') THEN 1 ELSE 0 END) AS online,
      SUM(CASE WHEN v.status = 'kadaluarsa' THEN 1 ELSE 0 END) AS kadaluarsa,
      SUM(CASE WHEN v.status = 'nonaktif' THEN 1 ELSE 0 END) AS nonaktif,
      SUM(CASE WHEN v.status = 'tersedia' THEN 1 ELSE 0 END) AS tersedia,
      SUM(CASE WHEN v.status = 'terpakai' THEN 1 ELSE 0 END) AS terpakai
    FROM voucher v WHERE ${where}`).get(...param);
  return {
    total: Number(r.total || 0), online: Number(r.online || 0), kadaluarsa: Number(r.kadaluarsa || 0),
    nonaktif: Number(r.nonaktif || 0), tersedia: Number(r.tersedia || 0), terpakai: Number(r.terpakai || 0),
  };
}

function ringkasPelanggan(resellerId = null) {
  const param = []; const where = ['1=1'];
  if (resellerId) { where.push('reseller_id = ?'); param.push(resellerId); }
  const r = db.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'aktif' THEN 1 ELSE 0 END) AS aktif,
      SUM(CASE WHEN status = 'isolir' THEN 1 ELSE 0 END) AS isolir,
      SUM(CASE WHEN status = 'nonaktif' THEN 1 ELSE 0 END) AS nonaktif,
      SUM(CASE WHEN strftime('%Y-%m', tgl_daftar) = strftime('%Y-%m','now','localtime') THEN 1 ELSE 0 END) AS baru
    FROM pelanggan WHERE ${where.join(' AND ')}`).get(...param);
  return {
    total: Number(r.total || 0), aktif: Number(r.aktif || 0), isolir: Number(r.isolir || 0),
    nonaktif: Number(r.nonaktif || 0), baru: Number(r.baru || 0),
  };
}

function jumlahSesiAktif() {
  return Number(db.prepare("SELECT COUNT(*) AS n FROM sesi WHERE status = 'aktif'").get().n || 0);
}

/**
 * Angka BERANDA HP (gaya aplikasi) — SATU tempat, view tidak menghitung sendiri.
 * Dipakai `views/dashboard/index-hp.ejs` (perangkat HP saja; tampilan web memakai angka
 * yang sudah ada di route dashboard).
 *
 * Isi & asal angka (jangan dikarang):
 *  - pemasukan/pengeluaran = kas bulan terpilih (sumber yang sama dengan halaman Laporan).
 *  - transfer = pembayaran tagihan dengan metode mengandung "transfer" bulan itu;
 *    cash = pemasukan − transfer (tunai, voucher, top-up, kas manual).
 *  - potensi/lunas/belumLunas = `T.ringkasBulan(bulan, resellerId)`.
 *  - tunggakan = tunggakan SEMUA bulan (`tunggakanTotal`) — sama dengan kartu web.
 *  - status pelanggan = `ringkasPelanggan` (baru bulan ini, aktif, nonaktif).
 * @param {string} bulan contoh '2026-12'
 * @param {number|null} resellerId diisi untuk peran reseller (angka dibatasi membernya)
 */
function ringkasHp(bulan, resellerId = null) {
  const { dari, sampai } = rentang('bulan', bulan);
  const paramR = resellerId ? [resellerId] : [];
  const saringKas = resellerId ? ' AND k.reseller_id = ?' : '';
  const masuk = Number(db.prepare(`SELECT COALESCE(SUM(k.nominal),0) AS t FROM kas k
      WHERE k.jenis = 'masuk' AND k.tanggal BETWEEN ? AND ?${saringKas}`)
    .get(dari, sampai, ...paramR).t || 0);
  const keluar = Number(db.prepare(`SELECT COALESCE(SUM(k.nominal),0) AS t FROM kas k
      WHERE k.jenis = 'keluar' AND k.tanggal BETWEEN ? AND ?${saringKas}`)
    .get(dari, sampai, ...paramR).t || 0);
  const saringPel = resellerId ? ' AND p.reseller_id = ?' : '';
  const pb = db.prepare(`SELECT COALESCE(SUM(CASE WHEN lower(COALESCE(pb.metode,'')) LIKE '%transfer%'
        THEN pb.nominal ELSE 0 END),0) AS transfer
    FROM pembayaran pb LEFT JOIN pelanggan p ON p.id = pb.pelanggan_id
    WHERE pb.tanggal BETWEEN ? AND ?${saringPel}`).get(dari, sampai, ...paramR);
  const transfer = Number(pb.transfer || 0);
  return {
    bulan, dari, sampai,
    pemasukan: masuk,
    pengeluaran: keluar,
    transfer,
    // Sisa pemasukan yang bukan transfer: tunai, penjualan voucher, topup saldo, kas manual.
    cash: Math.max(masuk - transfer, 0),
    tagihan: T.ringkasBulan(bulan, resellerId),
    tunggakan: tunggakanTotal(resellerId),
    pelanggan: ringkasPelanggan(resellerId),
  };
}

// ---- Daftar untuk kartu dashboard ----------------------------------------------------
function transaksiTerbaru(batas = 7) {
  return db.prepare(`SELECT k.id, k.jenis, k.sumber, k.nominal, k.keterangan, k.ref, k.dibuat,
      p.nama AS nama_pelanggan, p.kode AS kode_pelanggan, t.nomor AS nomor_tagihan, pb.metode
    FROM kas k
    LEFT JOIN pembayaran pb ON pb.ref = k.ref
    LEFT JOIN pelanggan p ON p.id = pb.pelanggan_id
    LEFT JOIN tagihan t ON t.id = pb.tagihan_id
    ORDER BY k.id DESC LIMIT ?`).all(batas);
}

function catatTrafik() {
  const r = db.prepare("SELECT COALESCE(SUM(rx),0) AS rx, COALESCE(SUM(tx),0) AS tx, COUNT(*) AS n FROM sesi WHERE status = 'aktif'").get();
  db.prepare('INSERT INTO trafik (rx, tx) VALUES (?, ?)').run(Number(r.rx || 0), Number(r.tx || 0));
  db.prepare('DELETE FROM trafik WHERE id NOT IN (SELECT id FROM trafik ORDER BY id DESC LIMIT 120)').run();
  return { rx: Number(r.rx || 0), tx: Number(r.tx || 0), sesi: Number(r.n || 0) };
}

// Sampel trafik -> Mbps (dihitung dari selisih antar sampel)
function trafikTerbaru(batas = 60) {
  const baris = db.prepare('SELECT * FROM trafik ORDER BY id DESC LIMIT ?').all(batas).reverse();
  const hasil = [];
  for (let i = 1; i < baris.length; i++) {
    const a = baris[i - 1]; const b = baris[i];
    const dt = Math.max((new Date(String(b.waktu).replace(' ', 'T')) - new Date(String(a.waktu).replace(' ', 'T'))) / 1000, 1);
    const drx = Number(b.rx) - Number(a.rx);
    const dtx = Number(b.tx) - Number(a.tx);
    if (drx < 0 || dtx < 0) continue; // sesi baru / hitungan ulang
    hasil.push({
      waktu: b.waktu,
      unduh: (drx * 8) / dt / 1e6,
      unggah: (dtx * 8) / dt / 1e6,
    });
  }
  return hasil;
}

function statusIntegrasi() {
  const s = set.semua();
  const waAktif = Boolean(String(s.no_whatsapp_admin || '').trim());
  // Panel "Payment Gateway" di beranda = PEMBAYARAN PELANGGAN (`bayar_*`). Gateway untuk
  // perpanjangan LISENSI (`gateway_*`) sudah dihapus 18 Des 2026 — jangan dibaca lagi.
  let gateway = { aktif: false, jenis: s.bayar_penyedia || '-', mode: s.bayar_mode || '-', keterangan: 'Belum diaktifkan' };
  try {
    const GB = require('./gateway-bayar');
    const k = GB.konfig();
    const aktif = GB.siap();
    gateway = {
      aktif,
      jenis: k.penyedia,
      mode: k.mode,
      keterangan: aktif ? (k.penyedia === 'manual' ? 'Transfer manual + verifikasi bukti' : 'Gateway terhubung')
        : (String(s.bayar_aktif) === '1' ? 'Diaktifkan, kunci belum lengkap' : 'Belum diaktifkan'),
    };
  } catch (e) { /* modul gateway tidak boleh menggagalkan beranda */ }
  return {
    wa: { aktif: waAktif, nomor: s.no_whatsapp_admin || '', keterangan: waAktif ? 'Nomor admin terpasang' : 'Nomor WhatsApp admin belum diisi' },
    gateway,
  };
}

function statusNas() {
  const daftar = db.prepare(`SELECT n.*,
      (SELECT COUNT(*) FROM pppoe_akun a WHERE a.nas_id = n.id) AS jumlah_akun,
      (SELECT COUNT(*) FROM sesi s WHERE s.nas_id = n.id AND s.status = 'aktif') AS jumlah_sesi
    FROM nas n ORDER BY n.nama`).all();
  return daftar;
}

module.exports = {
  kasHariIni, pendapatanHariIni, voucherHariIni, resellerHariIni, billingHariIni,
  rentang, laporanKas, saldoKas, tunggakanTotal,
  ringkasPppoe, ringkasHotspot, ringkasPelanggan, jumlahSesiAktif,
  ringkasHp,
  transaksiTerbaru, catatTrafik, trafikTerbaru, statusIntegrasi, statusNas,
};
