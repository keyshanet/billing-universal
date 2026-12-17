'use strict';
/**
 * WhatsApp OTOMATIS: template pesan, antrean, pengiriman, dan pengingat tunggakan.
 *
 * Alur: peristiwa (tagihan dibuat / pembayaran diterima / pengingat jatuh tempo) →
 * `antri()` menulis satu baris `wa_pesan` berstatus `antri` → `kirimAntrian()` mengirim
 * lewat `src/lib/wa.js` lalu memperbarui status (`terkirim`/`gagal`). Penjadwal berjalan
 * tiap menit (timer `unref`, tidak menahan proses) dan hanya bekerja bila saklar
 * `wa_otomatis_aktif` menyala.
 *
 * ATURAN:
 *  - Tidak ada pesan ganda: setiap pesan punya `ref` unik (mis. `tgh:<id>:<bulan>`).
 *    `antri()` menolak ref yang sudah ada.
 *  - Penyedia `log` (bawaan) TIDAK mengirim apa pun — pesan tetap tercatat beserta
 *    tautan wa.me di halaman WhatsApp agar bisa dikirim manual. Jangan pernah bilang
 *    "terkirim" untuk penyedia ini.
 *  - Isi pesan boleh memakai placeholder `%nama%`, `%bulan%`, `%nominal%`,
 *    `%jatuh_tempo%`, `%nama_app%`, `%kode%`, `%paket%` (lihat `isiPesan`).
 */
const db = require('../db');
const set = require('./settings');
const h = require('./helpers');
const audit = require('./audit');
const wa = require('./wa');

let timer = null;
let sedangJalan = false;

/* -------------------------------------------------------------- template */

function isiPesan(template, data = {}) {
  const s = set.semua();
  const nilai = {
    nama: data.nama || '',
    bulan: data.bulanLabel || (data.bulan ? h.bulanLabel(data.bulan) : ''),
    nominal: data.nominal !== undefined && data.nominal !== null ? h.rupiah(data.nominal) : '',
    jatuh_tempo: data.jatuh_tempo ? h.tanggalLabel(data.jatuh_tempo) : '',
    nama_app: s.nama_app || 'Billing',
    kode: data.kode || '',
    paket: data.paket || '',
    total: data.total !== undefined && data.total !== null ? h.rupiah(data.total) : '',
    saldo: data.saldo !== undefined && data.saldo !== null ? h.rupiah(data.saldo) : '',
    // `%sisa%` = sisa tagihan setelah pembayaran ini (dipakai pada pembayaran sebagian/cicilan).
    sisa: data.sisa !== undefined && data.sisa !== null ? h.rupiah(data.sisa) : '',
    status: data.status || '',
  };
  return String(template || '').replace(/%([a-z_]+)%/gi, (m, k) => (nilai[k.toLowerCase()] !== undefined ? nilai[k.toLowerCase()] : m));
}

/* ----------------------------------------------------------------- antrean */

/**
 * Masukkan satu pesan ke antrean.
 * @returns {{ok:boolean, id?:number, alasan?:string}}
 */
function antri({ tujuan, jenis = 'umum', isi, ref = null }) {
  const nomor = h.normalWa(tujuan);
  if (!nomor) return { ok: false, alasan: 'Nomor WhatsApp kosong/tidak sah.' };
  if (!String(isi || '').trim()) return { ok: false, alasan: 'Isi pesan kosong.' };
  if (ref) {
    const ada = db.prepare('SELECT id FROM wa_pesan WHERE ref = ?').get(String(ref));
    if (ada) return { ok: false, id: ada.id, alasan: 'Pesan untuk referensi ini sudah pernah diantrekan.' };
  }
  const info = db.prepare(`INSERT INTO wa_pesan (tujuan, jenis, isi, status, penyedia, ref)
      VALUES (?, ?, ?, 'antri', ?, ?)`)
    .run(nomor, jenis, String(isi).trim(), wa.penyedia(), ref ? String(ref) : null);
  return { ok: true, id: info.lastInsertRowid };
}

/** Kirim satu baris antrean (dipakai juga tombol "Kirim sekarang"). */
async function kirimSatu(id) {
  const baris = db.prepare('SELECT * FROM wa_pesan WHERE id = ?').get(Number(id));
  if (!baris) return { ok: false, info: 'Pesan tidak ditemukan.' };
  const hasil = await wa.kirimApi(baris.tujuan, baris.isi);
  db.prepare(`UPDATE wa_pesan SET status = ?, galat = ?, penyedia = ?, dikirim_at = ? WHERE id = ?`)
    .run(hasil.ok ? 'terkirim' : (wa.penyedia() === 'log' ? 'antri' : 'gagal'),
      hasil.ok ? null : hasil.info.slice(0, 300), hasil.penyedia, new Date().toISOString(), baris.id);
  return hasil;
}

/** Proses antrean (default 20 pesan per putaran). */
async function kirimAntrian(batas = 20) {
  if (sedangJalan) return { dikirim: 0, gagal: 0, dilewati: 0, pesan: 'Pengiriman sebelumnya masih berjalan.' };
  sedangJalan = true;
  try {
    if (!wa.siapKirim()) {
      return {
        dikirim: 0, gagal: 0, dilewati: 0,
        pesan: 'WhatsApp otomatis belum siap (pilih penyedia & isi token di Pengaturan → WhatsApp). '
          + 'Pesan tetap tersimpan di antrean dan bisa dikirim manual lewat tautan wa.me.',
      };
    }
    const daftar = db.prepare("SELECT * FROM wa_pesan WHERE status = 'antri' ORDER BY id LIMIT ?").all(Math.max(1, Number(batas) || 20));
    let dikirim = 0; let gagal = 0;
    for (const baris of daftar) {
      const hasil = await wa.kirimApi(baris.tujuan, baris.isi);
      if (hasil.ok) dikirim++; else gagal++;
      db.prepare(`UPDATE wa_pesan SET status = ?, galat = ?, penyedia = ?, dikirim_at = ? WHERE id = ?`)
        .run(hasil.ok ? 'terkirim' : 'gagal', hasil.ok ? null : hasil.info.slice(0, 300),
          hasil.penyedia, new Date().toISOString(), baris.id);
      // Jeda kecil supaya gateway tidak menolak karena terlalu cepat.
      await new Promise((r) => setTimeout(r, 120));
    }
    if (dikirim || gagal) {
      set.simpan({ wa_terakhir: `${kirimWaktu()} — ${dikirim} terkirim, ${gagal} gagal` });
      try { audit.sistem('WA_OTOMATIS', `${dikirim} terkirim, ${gagal} gagal`); } catch (e) { /* diabaikan */ }
    }
    return { dikirim, gagal, dilewati: 0 };
  } finally {
    sedangJalan = false;
  }
}

function kirimWaktu() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* --------------------------------------------------------------- peristiwa */

/** Antrekan pesan tagihan baru untuk satu tagihan (dipakai generate massal). */
function tagihanBaru(t, pel) {
  if (String(set.ambil('wa_otomatis_tagihan', '1')) !== '1') return { ok: false, alasan: 'WA tagihan dimatikan' };
  if (!pel || !pel.no_wa) return { ok: false, alasan: 'Nomor WhatsApp pelanggan kosong' };
  const isi = isiPesan(set.ambil('pesan_tagihan', ''), {
    nama: pel.nama, bulan: t.bulan, nominal: t.total !== undefined ? t.total : t.nominal,
    jatuh_tempo: t.jatuh_tempo,
  });
  return antri({ tujuan: pel.no_wa, jenis: 'tagihan', isi, ref: `tgh:${t.id}` });
}

/**
 * Antrekan pesan tagihan untuk SEMUA tagihan belum lunas pada satu bulan (dipakai setelah
 * generate massal). Pesan ganda dicegah oleh `ref = tgh:<id>`.
 * @returns {{dibuat:number, dilewati:number}}
 */
function antreTagihanBulan(bulan) {
  if (String(set.ambil('wa_otomatis_tagihan', '1')) !== '1') return { dibuat: 0, dilewati: 0 };
  const daftar = db.prepare(`SELECT t.id, t.bulan, t.nominal, t.potongan, t.dibayar, t.jatuh_tempo,
        p.id AS pelanggan_id, p.nama, p.no_wa,
        (t.nominal - t.potongan - t.dibayar) AS total
      FROM tagihan t JOIN pelanggan p ON p.id = t.pelanggan_id
      WHERE t.bulan = ? AND t.status IN ('belum','sebagian')
        AND COALESCE(TRIM(p.no_wa),'') <> '' AND p.status <> 'nonaktif'
      ORDER BY t.id LIMIT 1000`).all(String(bulan));
  let dibuat = 0; let dilewati = 0;
  for (const t of daftar) {
    const r = tagihanBaru(t, { nama: t.nama, no_wa: t.no_wa });
    if (r.ok) dibuat++; else dilewati++;
  }
  return { dibuat, dilewati };
}

/** Antrekan pesan "terima kasih" setelah pembayaran diterima. */
function pembayaranDiterima({ pelangganId, nominal, bulan = '', ref = '', keterangan = '', sisa = null, status = '' }) {
  if (String(set.ambil('wa_otomatis_bayar', '1')) !== '1') return { ok: false, alasan: 'WA pembayaran dimatikan' };
  const pel = db.prepare('SELECT * FROM pelanggan WHERE id = ?').get(Number(pelangganId));
  if (!pel || !pel.no_wa) return { ok: false, alasan: 'Nomor WhatsApp pelanggan kosong' };
  const isi = isiPesan(set.ambil('pesan_pembayaran', ''), { nama: pel.nama, nominal, bulan, sisa, status });
  return antri({
    tujuan: pel.no_wa, jenis: 'pembayaran', isi,
    ref: ref ? `byr:${ref}` : `byr:${pelangganId}:${Date.now()}`,
  });
}

/** Antrekan pesan untuk pembelian voucher (kode + masa aktif). */
function voucherTerjual({ noWa, kode, profil, harga, masaAktif, ref }) {
  const isi = isiPesan(set.ambil('pesan_voucher', ''), { kode, paket: profil, nominal: harga, total: harga, bulan: masaAktif });
  return antri({ tujuan: noWa, jenis: 'voucher', isi, ref: ref ? `vch:${ref}` : `vch:${kode}` });
}

/**
 * Pengingat tunggakan: tagihan belum lunas yang jatuh tempo ≤ `wa_pengingat_hari` hari lagi
 * ATAU sudah lewat. Dijalankan sekali sehari pada jam `wa_jam_kirim`.
 * @returns {{dibuat:number}}
 */
function pengingatTunggakan() {
  if (String(set.ambil('wa_otomatis_pengingat', '0')) !== '1') return { dibuat: 0, alasan: 'Pengingat dimatikan' };
  const hari = Math.max(0, Number(set.ambil('wa_pengingat_hari', '3')) || 0);
  const batas = h.tanggalHariIni(new Date(Date.now() + hari * 86400000));
  const daftar = db.prepare(`SELECT t.id, t.bulan, t.nominal, t.potongan, t.dibayar, t.jatuh_tempo,
        p.id AS pelanggan_id, p.nama, p.no_wa, ${require('./tagihan').SISA_SQL} AS sisa
      FROM tagihan t JOIN pelanggan p ON p.id = t.pelanggan_id
      WHERE t.status IN ('belum','sebagian') AND COALESCE(t.jatuh_tempo, t.bulan || '-28') <= ?
        AND COALESCE(TRIM(p.no_wa),'') <> '' AND p.status <> 'nonaktif'
      ORDER BY t.jatuh_tempo ASC LIMIT 300`).all(batas);
  let dibuat = 0;
  for (const t of daftar) {
    const isi = `Yth. ${t.nama},\nTagihan internet ${h.bulanLabel(t.bulan)} sebesar ${h.rupiah(t.sisa)} `
      + `belum kami terima${t.jatuh_tempo ? ` (jatuh tempo ${h.tanggalLabel(t.jatuh_tempo)})` : ''}.\n`
      + `Mohon lakukan pembayaran. Terima kasih.\n${set.ambil('nama_app', 'Billing')}`;
    const r = antri({ tujuan: t.no_wa, jenis: 'pengingat', isi, ref: `ing:${t.id}:${h.tanggalHariIni()}` });
    if (r.ok) dibuat++;
  }
  return { dibuat };
}

/* --------------------------------------------------------------- penjadwal */

function jamSekarang() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function putaran() {
  if (String(set.ambil('wa_otomatis_aktif', '0')) !== '1') return { dilewati: true };
  const hasil = { antrian: await kirimAntrian() };
  // Pengingat: hanya sekali sehari, setelah jam kirim.
  const jadwal = String(set.ambil('wa_jam_kirim', '09:00') || '09:00');
  const terakhir = String(set.ambil('wa_terakhir_pengingat', '') || '');
  if (jamSekarang() >= jadwal && terakhir !== h.tanggalHariIni()) {
    const r = pengingatTunggakan();
    set.simpan({ wa_terakhir_pengingat: h.tanggalHariIni() });
    hasil.pengingat = r;
    if (r.dibuat) await kirimAntrian(50);
  }
  return hasil;
}

function mulaiJadwal() {
  if (timer) return timer;
  timer = setInterval(() => {
    putaran().catch((e) => console.warn('WA otomatis gagal:', e.message));
  }, 60 * 1000);
  if (timer.unref) timer.unref();
  // Putaran pertama 20 detik setelah boot (jangan menahan start aplikasi).
  const awal = setTimeout(() => putaran().catch(() => {}), 20000);
  if (awal.unref) awal.unref();
  return timer;
}

function ringkas() {
  const sejak = h.tanggalHariIni(new Date(Date.now() - 7 * 86400000));
  const r = db.prepare(`SELECT
      SUM(CASE WHEN status = 'antri' THEN 1 ELSE 0 END) AS antri,
      SUM(CASE WHEN status = 'terkirim' THEN 1 ELSE 0 END) AS terkirim,
      SUM(CASE WHEN status = 'gagal' THEN 1 ELSE 0 END) AS gagal
    FROM wa_pesan WHERE dibuat >= ?`).get(sejak);
  return {
    antri: Number(r.antri || 0), terkirim: Number(r.terkirim || 0), gagal: Number(r.gagal || 0),
    siap: wa.siapKirim(), penyedia: wa.penyedia(), terakhir: set.ambil('wa_terakhir', ''),
    otomatis: String(set.ambil('wa_otomatis_aktif', '0')) === '1',
  };
}

module.exports = {
  isiPesan, antri, kirimSatu, kirimAntrian, tagihanBaru, antreTagihanBulan, pembayaranDiterima, voucherTerjual,
  pengingatTunggakan, putaran, mulaiJadwal, ringkas,
};
