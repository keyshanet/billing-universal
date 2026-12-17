'use strict';
/**
 * Sinkronisasi dengan router MikroTik (Service API RouterOS).
 *
 * Tiga tugas, dan INILAH satu-satunya tempat yang boleh menulis ke router:
 *  1. `tulisProfil(paket)`   — Paket Internet -> profil PPP di router (`/ppp/profile`),
 *                              nama profil = nama paket, rate limit dari kolom kecepatan.
 *  2. `tulisSecret(akun)`    — akun PPPoE aplikasi -> PPP secret di router (`/ppp/secret`),
 *                              SATU ARAH: aplikasi -> router (username, password, profil, komentar).
 *  3. `tarikSesi()`          — sensi PPP aktif di router -> tabel `sesi` (status online/offline),
 *                              pengganti skrip lapor manual.
 *
 * Aturan penting yang sudah diputuskan bersama user:
 *  - Arah secret SATU ARAH (aplikasi -> router). Router adalah tempat CPE pelanggan mengambil
 *    kredensial, jadi kalau password di router diubah diam-diam, pelanggan bisa terputus.
 *    Karena itu tidak ada penarikan password router ke aplikasi di modul ini.
 *  - Sesi hanya boleh ditutup oleh penarikan yang BERHASIL. Kegagalan sesaat (router timeout)
 *    tidak boleh membuat semua pelanggan tampak offline (lihat `tutupSesiRouterBasi` sebagai
 *    jaring pengaman bila penarikan berhenti sama sekali).
 *  - Penarikan sesi hanya menyentuh baris `sesi` ber-`sumber = 'router'`, supaya tidak
 *    menutup sesi yang dicatat dari jalur lain (API lapor / input manual).
 */
const db = require('../db');
const set = require('./settings');
const audit = require('./audit');
const mk = require('./mikrotik');

const SUMBER_ROUTER = 'router';

// Kolom akun PPPoE + hasil join yang dipakai sinkron (satu tempat, jangan disalin).
const KOLOM_AKUN = `a.*, p.nama AS nama_pelanggan, p.kode AS kode_pelanggan, pk.nama AS nama_paket`;

/** Ambil akun PPPoE (dengan join pelanggan/paket) milik satu pelanggan. */
function akunPelanggan(pelangganId) {
  return db.prepare(`SELECT ${KOLOM_AKUN} FROM pppoe_akun a
      LEFT JOIN pelanggan p ON p.id = a.pelanggan_id
      LEFT JOIN paket pk ON pk.id = a.paket_id
      WHERE a.pelanggan_id = ? ORDER BY a.id`).all(pelangganId);
}

/** Ambil satu akun PPPoE (dengan join) berdasarkan username. */
function akunUsername(username) {
  return db.prepare(`SELECT ${KOLOM_AKUN} FROM pppoe_akun a
      LEFT JOIN pelanggan p ON p.id = a.pelanggan_id
      LEFT JOIN paket pk ON pk.id = a.paket_id
      WHERE lower(a.username) = lower(?)`).get(String(username || ''));
}

function waktuLokal(detik = 0) {
  const d = new Date(Date.now() - detik * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const kunci = (u) => String(u || '').trim().toLowerCase();

/* ------------------------------------------------------------- pengaturan */

/**
 * Sinkron tulis (PPP secret & profil) ke router aktif bila saklarnya dinyalakan.
 * Satu-satunya cara menghubungkan pelanggan adalah MikroTik API (port 8728) — jangan
 * menambahkan jalur lain tanpa membicarakannya dulu: aplikasi ini TIDAK menjadi RADIUS server.
 */
function sinkronTulisAktif(cfg = set.semua()) {
  return String(cfg.router_sinkron_aktif) === '1';
}

function tarikSesiAktif(cfg = set.semua()) {
  return String(cfg.router_sesi_otomatis) === '1';
}

function jedaMenit(cfg = set.semua()) {
  const n = Number(cfg.router_sesi_interval);
  return Number.isFinite(n) && n >= 1 ? Math.min(60, n) : 2;
}

function catatGagal(pesan) {
  const beruntun = (Number(set.ambil('router_gagal_beruntun', '0')) || 0) + 1;
  set.simpan({
    router_hasil: `Gagal: ${pesan}`,
    router_gagal: `${waktuLokal()} — ${pesan}`,
    router_gagal_beruntun: String(beruntun),
    router_terakhir_coba: waktuLokal(),
  });
  return beruntun;
}

function catatSukses(pesan) {
  set.simpan({
    router_hasil: pesan,
    router_gagal: '',
    router_gagal_beruntun: '0',
    router_terakhir_sukses: waktuLokal(),
    router_terakhir_coba: waktuLokal(),
  });
}

/** Ringkasan untuk tampilan (dipakai kartu status di Pengaturan & NAS). */
function status(cfg = set.semua()) {
  const kred = mk.kredensial(cfg);
  const sesiRouter = db.prepare("SELECT COUNT(*) AS n FROM sesi WHERE status = 'aktif' AND sumber = ?").get(SUMBER_ROUTER).n;
  const gagalBeruntun = Number(cfg.router_gagal_beruntun || 0) || 0;
  let keadaan = 'mati';
  if (tarikSesiAktif(cfg) || sinkronTulisAktif(cfg)) {
    keadaan = cfg.router_gagal ? (gagalBeruntun >= 3 ? 'bermasalah' : 'peringatan') : 'aktif';
    if (!String(cfg.router_terakhir_sukses || '').trim()) keadaan = 'belum_pernah';
  }
  return {
    mode: 'mikrotik',
    aktif: sinkronTulisAktif(cfg),
    tarikSesi: tarikSesiAktif(cfg),
    jeda: jedaMenit(cfg),
    host: kred.host,
    port: kred.port,
    sumber: kred.sumber,
    adaKredensial: Boolean(kred.host && kred.username),
    terakhirSukses: cfg.router_terakhir_sukses || '',
    terakhirCoba: cfg.router_terakhir_coba || '',
    gagal: cfg.router_gagal || '',
    gagalBeruntun,
    hasil: cfg.router_hasil || '',
    sesiRouter,
    keadaan,
  };
}

/* ---------------------------------------------- 1. profil PPP dari Paket */

/**
 * Buat/samakan profil PPP di router dari satu baris `paket`.
 * Nama profil = nama paket (dipakai juga saat menulis secret).
 * @returns {{aksi:'dibuat'|'diubah'|'tetap'|'dilewati', pesan:string, rate:string|null}}
 */
async function tulisProfil(paket, klien, { paksa = false, daftar = null } = {}) {
  const nama = String(paket.nama || '').trim();
  if (!nama) return { aksi: 'dilewati', pesan: 'Nama paket kosong', rate: null };
  const rate = mk.rateLimit(paket.kecepatan);
  const properti = { name: nama, comment: `Paket ${nama} — ${set.ambil('nama_app', 'Billing')}` };
  if (rate) properti['rate-limit'] = rate;

  // `daftar` boleh dikirim pemanggil (sinkron massal) supaya daftar profil hanya dibaca SEKALI.
  const isi = daftar || await klien.print('/ppp/profile', mk.PROP_PROFIL);
  const ada = isi.find((p) => kunci(p.name) === kunci(nama)) || null;

  if (ada) {
    const beda = (ada['rate-limit'] || '') !== (rate || '') || (ada.comment || '') !== properti.comment;
    if (!beda && !paksa) {
      db.prepare("UPDATE paket SET router_id = ?, sinkron_at = datetime('now','localtime') WHERE id = ?")
        .run(ada['.id'] || null, paket.id);
      return { aksi: 'tetap', pesan: `Profil "${nama}" sudah sesuai di router`, rate };
    }
    await klien.set('/ppp/profile', ada['.id'], properti);
    Object.assign(ada, properti);
    db.prepare("UPDATE paket SET router_id = ?, sinkron_at = datetime('now','localtime') WHERE id = ?")
      .run(ada['.id'] || null, paket.id);
    return { aksi: 'diubah', pesan: `Profil "${nama}" diperbarui${rate ? ` (rate ${rate})` : ''}`, rate };
  }

  const hasil = await klien.add('/ppp/profile', properti);
  if (daftar) daftar.push({ '.id': hasil.id || null, ...properti });
  db.prepare("UPDATE paket SET router_id = ?, sinkron_at = datetime('now','localtime') WHERE id = ?")
    .run(hasil.id || null, paket.id);
  return { aksi: 'dibuat', pesan: `Profil "${nama}" dibuat${rate ? ` (rate ${rate})` : ''}`, rate };
}

/* -------------------------------------------- 2. secret dari akun PPPoE */

/**
 * Buat/samakan PPP secret di router dari satu akun PPPoE aplikasi.
 * SATU ARAH: nilai di aplikasi yang menang atas router (kecuali tidak diminta).
 * @param {object} akun baris tabel pppoe_akun (plus nama_pelanggan bila ada)
 * @returns {{aksi:'dibuat'|'diubah'|'tetap'|'dilewati', pesan:string}}
 */
async function tulisSecret(akun, klien, { paksa = false, daftar = null } = {}) {
  const username = String(akun.username || '').trim();
  if (!username) return { aksi: 'dilewati', pesan: 'Username kosong' };

  // Komentar memuat identitas pelanggan supaya di router langsung kelihatan milik siapa.
  // Baris yang dikirim dari route biasanya sudah di-join; kalau belum, ambil dari database.
  let kodePel = akun.kode_pelanggan;
  let namaPel = akun.nama_pelanggan;
  if ((!kodePel || !namaPel) && akun.pelanggan_id) {
    const pel = db.prepare('SELECT kode, nama FROM pelanggan WHERE id = ?').get(akun.pelanggan_id);
    if (pel) { kodePel = kodePel || pel.kode; namaPel = namaPel || pel.nama; }
  }
  const komentar = [kodePel, namaPel].filter(Boolean).join(' ').trim();
  const profilPaket = akun.nama_paket || (akun.paket_id
    ? (db.prepare('SELECT nama FROM paket WHERE id = ?').get(akun.paket_id) || {}).nama
    : null);
  const properti = {
    name: username,
    service: 'pppoe',
    disabled: akun.status === 'nonaktif' ? 'yes' : 'no',
    comment: komentar || `Akun ${username}`,
  };
  if (akun.password) properti.password = String(akun.password);
  if (profilPaket) properti.profile = String(profilPaket);

  // `daftar` boleh dikirim pemanggil (sinkron massal) supaya daftar secret hanya dibaca SEKALI.
  const isi = daftar || await klien.print('/ppp/secret', mk.PROP_SECRET);
  const perId = akun.router_id ? isi.find((s) => s['.id'] === akun.router_id) : null;
  const perNama = isi.find((s) => kunci(s.name) === kunci(username)) || null;
  const ada = perNama || perId;

  if (ada) {
    const beda = paksa
      || (ada.name || '') !== username
      || (ada.profile || '') !== (properti.profile || '')
      || (ada.comment || '') !== properti.comment
      || String(ada.disabled || 'no') !== properti.disabled
      || (properti.password !== undefined && String(ada.password ?? '') !== String(properti.password));
    if (!beda) {
      db.prepare("UPDATE pppoe_akun SET router_id = ?, sinkron_at = datetime('now','localtime'), sinkron_pesan = ? WHERE id = ?")
        .run(ada['.id'] || null, 'Sudah sesuai di router', akun.id);
      return { aksi: 'tetap', pesan: `Secret ${username} sudah sesuai di router` };
    }
    // Nama secret di router ikut properti `name`; kalau username berubah, entri lama tetap dikenali
    // lewat .id sehingga tidak menghasilkan entri ganda.
    await klien.set('/ppp/secret', ada['.id'], properti);
    Object.assign(ada, properti);
    db.prepare("UPDATE pppoe_akun SET router_id = ?, sinkron_at = datetime('now','localtime'), sinkron_pesan = ? WHERE id = ?")
      .run(ada['.id'] || null, `Diperbarui ${waktuLokal()}`, akun.id);
    return { aksi: 'diubah', pesan: `Secret ${username} diperbarui di router` };
  }

  const hasil = await klien.add('/ppp/secret', properti);
  if (daftar) daftar.push({ '.id': hasil.id || null, ...properti });
  db.prepare("UPDATE pppoe_akun SET router_id = ?, sinkron_at = datetime('now','localtime'), sinkron_pesan = ? WHERE id = ?")
    .run(hasil.id || null, `Dibuat ${waktuLokal()}`, akun.id);
  return { aksi: 'dibuat', pesan: `Secret ${username} dibuat di router` };
}

/** Hapus PPP secret milik satu akun dari router (dipanggil saat akun dihapus). */
async function hapusSecret(akun, klien) {
  const username = String(akun.username || '').trim();
  const daftar = await klien.print('/ppp/secret', mk.PROP_SECRET);
  const ada = (akun.router_id ? daftar.find((s) => s['.id'] === akun.router_id) : null)
    || daftar.find((s) => kunci(s.name) === kunci(username));
  if (!ada) return { aksi: 'tetap', pesan: `Secret ${username} tidak ada di router` };
  await klien.hapus('/ppp/secret', ada['.id']);
  return { aksi: 'dihapus', pesan: `Secret ${username} dihapus dari router` };
}

/* ------------------------------------------------ 3. tarik sesi PPP aktif */

/** Satu baris /ppp/active -> data siap simpan. */
function petakanSesi(row, { nasId, nasIp }) {
  const uptime = mk.uptimeKeDetik(row.uptime);
  const angka = (v) => (v === undefined || v === null || v === '' ? 0 : Number(v) || 0);
  const akun = db.prepare('SELECT kecepatan, nas_id FROM pppoe_akun WHERE lower(username) = ?').get(kunci(row.name));
  return {
    username: String(row.name || '').trim(),
    nas_id: nasId || (akun ? akun.nas_id : null),
    nas_ip: nasIp || null,
    framed_ip: String(row.address || '').trim() || null,
    rx: angka(row['bytes-in']),
    tx: angka(row['bytes-out']),
    uptime_detik: uptime,
    kecepatan: akun ? akun.kecepatan : null,
    mulai: waktuLokal(uptime),
    terakhir_lihat: waktuLokal(),
  };
}

/**
 * Cermin PPP secret router -> tabel `router_secret`.
 *
 * Dipakai untuk angka & daftar OFFLINE yang jujur (permintaan user 20 Des 2026: "untuk
 * bagian offline pppoe ambil dari data secret mikrotik yang tidak ada di online"):
 * router umumnya sudah punya banyak secret yang belum pernah dibuat jadi akun di aplikasi.
 * Isi tabel ini SELALU ditimpa hasil pembacaan terakhir — sumber kebenaran tetap router.
 * @returns {{jumlah:number}} ringkasan singkat
 */
function simpanSecretRouter(daftar, nasId = null) {
  const baris = (Array.isArray(daftar) ? daftar : [])
    .filter((s) => String(s.name || '').trim())
    .map((s) => ({
      username: String(s.name || '').trim(),
      password: s.password === undefined || s.password === null ? null : String(s.password),
      profile: String(s.profile || '').trim() || null,
      disabled: String(s.disabled || 'no').toLowerCase() === 'yes' ? 1 : 0,
      komentar: String(s.comment || '').trim() || null,
      router_id: s['.id'] || null,
    }));
  const tulis = db.transaction(() => {
    db.prepare('DELETE FROM router_secret').run();
    const ins = db.prepare(`INSERT OR REPLACE INTO router_secret
        (username, password, profile, disabled, komentar, router_id, nas_id, terakhir_lihat)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const waktu = waktuLokal();
    for (const b of baris) {
      ins.run(b.username, b.password, b.profile, b.disabled, b.komentar, b.router_id, nasId, waktu);
    }
  });
  tulis();
  return { jumlah: baris.length };
}

/**
 * Tarik sesi PPP aktif dari router ke tabel `sesi` — SEKALIGUS mencerminkan daftar
 * PPP secret router (lihat `simpanSecretRouter`) dalam satu koneksi yang sama.
 * @returns {Promise<{ok:boolean, pesan:string, ringkas?:object}>}
 */
async function tarikSesi({ user = null, catatLog = false, timeout = null } = {}) {
  const cfg = set.semua();
  const kred = mk.kredensial(cfg);
  let baris;
  let daftarSecret = null;
  try {
    const { klien } = await mk.bukaKlien(cfg, timeout ? { timeout } : {});
    try {
      baris = await klien.print('/ppp/active', mk.PROP_AKTIF);
      // Daftar secret dibaca di koneksi yang sama; kalau gagal, penarikan sesi tetap jalan.
      try { daftarSecret = await klien.print('/ppp/secret', mk.PROP_SECRET); } catch (e2) { daftarSecret = null; }
    } finally {
      klien.tutup();
    }
  } catch (e) {
    const beruntun = catatGagal(e.message);
    if (catatLog && user) audit.catat({ user }, 'SINKRON_ROUTER_GAGAL', e.message);
    // Penarikan gagal ≠ pelanggan putus: sesi lama sengaja TIDAK ditutup di sini.
    return { ok: false, pesan: e.message, gagalBeruntun: beruntun };
  }

  const daftar = baris.filter((r) => String(r.name || '').trim());
  const dipakai = new Set(daftar.map((r) => kunci(r.name)));
  const ringkas = { dibuka: 0, diperbarui: 0, ditutup: 0, rx: 0, tx: 0 };

  const tulis = db.transaction(() => {
    const aktifRouter = db.prepare(`SELECT * FROM sesi WHERE status = 'aktif' AND sumber = ?`).all(SUMBER_ROUTER);
    const sudahAda = new Map(aktifRouter.map((s) => [kunci(s.username), s]));
    for (const row of daftar) {
      const d = petakanSesi(row, { nasId: kred.nas ? kred.nas.id : null, nasIp: kred.host });
      ringkas.rx += d.rx; ringkas.tx += d.tx;
      const lama = sudahAda.get(kunci(d.username));
      if (lama) {
        db.prepare(`UPDATE sesi SET rx = ?, tx = ?, uptime_detik = ?, framed_ip = ?,
            nas_id = COALESCE(?, nas_id), nas_ip = COALESCE(?, nas_ip), kecepatan = COALESCE(?, kecepatan),
            terakhir_lihat = ? WHERE id = ?`)
          .run(d.rx, d.tx, d.uptime_detik, d.framed_ip, d.nas_id, d.nas_ip, d.kecepatan, d.terakhir_lihat, lama.id);
        ringkas.diperbarui++;
        sudahAda.delete(kunci(d.username));
        continue;
      }
      db.prepare(`INSERT INTO sesi (username, nas_id, nas_ip, framed_ip, rx, tx, uptime_detik, kecepatan,
          mulai, terakhir_lihat, status, sumber)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'aktif', ?)`)
        .run(d.username, d.nas_id, d.nas_ip, d.framed_ip, d.rx, d.tx, d.uptime_detik, d.kecepatan,
          d.mulai, d.terakhir_lihat, SUMBER_ROUTER);
      ringkas.dibuka++;
    }
    // Sisa = sesi router yang sudah tidak ada di /ppp/active → benar-benar putus.
    sudahAda.forEach((s) => {
      db.prepare(`UPDATE sesi SET status = 'selesai', selesai = ?, sebab = ?
          WHERE id = ?`).run(waktuLokal(), 'Sinkron router: tidak lagi aktif di router', s.id);
      ringkas.ditutup++;
    });
  });
  tulis();

  let jumlahSecret = null;
  if (Array.isArray(daftarSecret)) {
    try { jumlahSecret = simpanSecretRouter(daftarSecret, kred.nas ? kred.nas.id : null).jumlah; } catch (e) { jumlahSecret = null; }
  }
  if (jumlahSecret !== null) ringkas.secretRouter = jumlahSecret;

  const pesan = `${daftar.length} sesi aktif di router — ${ringkas.dibuka} dibuka, `
    + `${ringkas.diperbarui} diperbarui, ${ringkas.ditutup} ditutup.`
    + (jumlahSecret !== null ? ` ${jumlahSecret} PPP secret di router.` : '');
  catatSukses(pesan);
  if (catatLog && user) audit.catat({ user }, 'SINKRON_ROUTER', `${kred.host}:${kred.port} — ${pesan}`);
  return { ok: true, pesan, ringkas, jumlahRouter: daftar.length };
}

/**
 * Jaring pengaman: tutup sesi `sumber = 'router'` yang datanya sudah beku.
 * Dipakai bila penarikan berhenti/gagal berulang (router mati, kredensial dihapus) —
 * tanpa ini, baris `aktif` terakhir membeku dan pelanggan dihitung online selamanya.
 * Hanya menutup bila kegagalan sudah beruntun ≥ 3 ATAU penarikan memang tidak dinyalakan.
 */
function tutupSesiRouterBasi({ menit = null } = {}) {
  const cfg = set.semua();
  const batas = menit === null
    ? Math.max(5, Number(cfg.router_sesi_basi_menit) || 15)
    : Math.max(1, Number(menit) || 0);
  if (!batas) return { ok: false, ditutup: 0, pesan: 'Tenggang 0 menit = penjaga dimatikan.' };
  const beruntun = Number(cfg.router_gagal_beruntun || 0) || 0;
  if (beruntun < 3 && tarikSesiAktif(cfg)) {
    return { ok: false, ditutup: 0, pesan: `Menunggu ${3 - beruntun} percobaan gagal lagi sebelum menutup sesi.` };
  }
  const cutOff = waktuLokal(batas * 60);
  const basi = db.prepare(`SELECT COUNT(*) AS n FROM sesi
      WHERE status = 'aktif' AND sumber = ? AND COALESCE(terakhir_lihat, mulai) < ?`).get(SUMBER_ROUTER, cutOff).n;
  if (!basi) return { ok: true, ditutup: 0, pesan: 'Tidak ada sesi router yang basi.' };
  db.prepare(`UPDATE sesi SET status = 'selesai', selesai = COALESCE(terakhir_lihat, mulai),
      sebab = ? WHERE status = 'aktif' AND sumber = ? AND COALESCE(terakhir_lihat, mulai) < ?`)
    .run(`Sesi basi: tidak ada data baru dari router (>${batas} menit)`, SUMBER_ROUTER, cutOff);
  audit.sistem('SESI_ROUTER_BASI', `${basi} sesi ditutup karena data beku > ${batas} menit`);
  return { ok: true, ditutup: basi, pesan: `${basi} sesi basi ditutup (tidak ada data baru dari router).` };
}

/* --------------------------------------------------------- sinkron penuh */

/**
 * Sinkronkan SEMUA paket -> profil PPP dan SEMUA akun PPPoE -> PPP secret.
 * Dipakai tombol "Sinkronkan Semua ke Router" (penting saat instalasi baru
 * sudah punya ratusan pelanggan dan ingin langsung dibuatkan secret-nya).
 * @param {{user?:object|null, paksa?:boolean, paket?:boolean, secret?:boolean}} opsi
 */
async function sinkronSemua({ user = null, paksa = false, paket = true, secret = true } = {}) {
  const cfg = set.semua();
  const ringkas = { profilDibuat: 0, profilDiubah: 0, secretDibuat: 0, secretDiubah: 0, gagal: [], dilewati: 0 };
  let klien;
  try {
    const hasil = await mk.bukaKlien(cfg, { timeout: 20000 });
    klien = hasil.klien;
    if (paket) {
      const daftarPaket = db.prepare('SELECT * FROM paket WHERE aktif = 1 ORDER BY id').all();
      const daftarProfil = await klien.print('/ppp/profile', mk.PROP_PROFIL);
      for (const p of daftarPaket) {
        try {
          const r = await tulisProfil(p, klien, { paksa, daftar: daftarProfil });
          if (r.aksi === 'dibuat') ringkas.profilDibuat++;
          else if (r.aksi === 'diubah') ringkas.profilDiubah++;
        } catch (e) {
          ringkas.gagal.push(`Paket "${p.nama}": ${e.message}`);
        }
      }
    }
    if (secret) {
      const daftarAkun = db.prepare(`SELECT ${KOLOM_AKUN} FROM pppoe_akun a
          LEFT JOIN pelanggan p ON p.id = a.pelanggan_id
          LEFT JOIN paket pk ON pk.id = a.paket_id
          ORDER BY a.id`).all();
      const daftarSecret = await klien.print('/ppp/secret', mk.PROP_SECRET);
      for (const a of daftarAkun) {
        try {
          const r = await tulisSecret(a, klien, { paksa, daftar: daftarSecret });
          if (r.aksi === 'dibuat') ringkas.secretDibuat++;
          else if (r.aksi === 'diubah') ringkas.secretDiubah++;
          else if (r.aksi === 'dilewati') ringkas.dilewati++;
        } catch (e) {
          ringkas.gagal.push(`Akun "${a.username}": ${e.message}`);
        }
      }
    }
  } catch (e) {
    catatGagal(e.message);
    if (user) audit.catat({ user }, 'SINKRON_ROUTER_GAGAL', e.message);
    return { ok: false, pesan: e.message, ringkas };
  } finally {
    if (klien) klien.tutup();
  }

  const pesan = `Profil: ${ringkas.profilDibuat} dibuat, ${ringkas.profilDiubah} diperbarui · `
    + `Secret: ${ringkas.secretDibuat} dibuat, ${ringkas.secretDiubah} diperbarui`
    + (ringkas.gagal.length ? ` · ${ringkas.gagal.length} gagal` : '');
  catatSukses(pesan);
  if (user) audit.catat({ user }, 'SINKRON_ROUTER', pesan);
  return { ok: true, pesan, ringkas };
}

/**
 * Sinkron ringan setelah satu akun/paket disimpan (dipanggil dari route).
 * Tidak pernah melempar galat ke pemanggil: kegagalan cukup dicatat supaya
 * penyimpanan data pelanggan tidak ikut gagal hanya karena router mati.
 * @returns {Promise<{ok:boolean, pesan:string}>}
 */
async function setelahSimpan(jenis, data) {
  const cfg = set.semua();
  if (!sinkronTulisAktif(cfg)) {
    return { ok: false, pesan: 'Sinkron tulis ke router sedang dimatikan (menu NAS / Router → Sinkron MikroTik).' };
  }
  try {
    const { klien } = await mk.bukaKlien(cfg, { timeout: 12000 });
    try {
      const r = jenis === 'paket' ? await tulisProfil(data, klien) : await tulisSecret(data, klien);
      catatSukses(`${jenis}: ${r.pesan}`);
      return { ok: true, pesan: r.pesan, aksi: r.aksi };
    } finally {
      klien.tutup();
    }
  } catch (e) {
    const beruntun = catatGagal(e.message);
    return { ok: false, pesan: e.message, gagalBeruntun: beruntun };
  }
}

/**
 * Samakan SEMUA akun PPPoE milik satu pelanggan (dipakai form Tambah/Ubah Member,
 * tombol Isolir, dan import CSV — jalur-jalur yang membuat/mengubah akun TANPA lewat
 * halaman Akun PPPoE, sehingga hook `setelahSimpan` tidak terpanggil).
 * Tidak pernah melempar galat ke pemanggil.
 * @returns {Promise<{ok:boolean, pesan:string, jumlah:number}>}
 */
async function sinkronAkunPelanggan(pelangganId, { user = null } = {}) {
  const cfg = set.semua();
  const daftar = akunPelanggan(pelangganId);
  if (!daftar.length) return { ok: true, pesan: 'Tidak ada akun PPPoE untuk pelanggan ini.', jumlah: 0 };
  if (!sinkronTulisAktif(cfg)) {
    return { ok: false, pesan: 'Sinkron tulis ke router sedang dimatikan (menu NAS / Router → Sinkron MikroTik).', jumlah: daftar.length };
  }
  try {
    const { klien } = await mk.bukaKlien(cfg, { timeout: 15000 });
    try {
      const isi = await klien.print('/ppp/secret', mk.PROP_SECRET);
      const pesan = [];
      for (const a of daftar) {
        const r = await tulisSecret(a, klien, { daftar: isi });
        pesan.push(r.pesan);
      }
      const teks = pesan.join(' · ');
      catatSukses(teks);
      if (user) audit.catat({ user }, 'ROUTER_SECRET', teks);
      return { ok: true, pesan: teks, jumlah: daftar.length };
    } finally {
      klien.tutup();
    }
  } catch (e) {
    catatGagal(e.message);
    if (user) audit.catat({ user }, 'ROUTER_SECRET_GAGAL', e.message);
    return { ok: false, pesan: e.message, jumlah: daftar.length };
  }
}

/** Hapus secret di router setelah akun PPPoE dihapus (tanpa melempar galat). */
async function setelahHapus(akun) {
  const cfg = set.semua();
  if (!sinkronTulisAktif(cfg)) return { ok: false, pesan: 'Sinkron tulis ke router dimatikan.' };
  try {
    const { klien } = await mk.bukaKlien(cfg, { timeout: 12000 });
    try {
      const r = await hapusSecret(akun, klien);
      catatSukses(r.pesan);
      return { ok: true, pesan: r.pesan };
    } finally {
      klien.tutup();
    }
  } catch (e) {
    catatGagal(e.message);
    return { ok: false, pesan: e.message };
  }
}

/** Bandingkan akun aplikasi dengan secret router (untuk halaman "Cocokkan"). */
async function bandingkan({ user = null } = {}) {
  const cfg = set.semua();
  let daftar;
  try {
    daftar = await mk.daftarSecret(cfg);
  } catch (e) {
    catatGagal(e.message);
    return { ok: false, pesan: e.message };
  }
  const akunApp = db.prepare(`SELECT a.id, a.username, a.password, a.status, a.router_id, a.sinkron_at,
      pk.nama AS nama_paket
    FROM pppoe_akun a LEFT JOIN paket pk ON pk.id = a.paket_id ORDER BY a.username`).all();
  const petaRouter = new Map(daftar.map((s) => [kunci(s.name), s]));
  const cocok = []; const beda = []; const hanyaRouter = []; const hanyaApp = [];
  for (const a of akunApp) {
    const s = petaRouter.get(kunci(a.username));
    if (!s) { hanyaApp.push(a); continue; }
    petaRouter.delete(kunci(a.username));
    const samaSandi = String(s.password ?? '') === String(a.password ?? '');
    const samaProfil = String(s.profile || '') === String(a.nama_paket || '');
    if (samaSandi && samaProfil) cocok.push(a);
    else beda.push({ ...a, profil_router: s.profile || '', sandi_router: s.password || '' });
  }
  const sisaRouter = [...petaRouter.values()];
  catatSukses(`Bandingkan: ${cocok.length} cocok, ${beda.length} beda, ${sisaRouter.length} hanya di router, ${hanyaApp.length} hanya di aplikasi`);
  if (user) audit.catat({ user }, 'ROUTER_BANDINGKAN', `${cocok.length} cocok / ${beda.length} beda`);
  return { ok: true, cocok, beda, hanyaRouter: sisaRouter, hanyaApp, totalRouter: daftar.length, totalApp: akunApp.length };
}

module.exports = {
  SUMBER_ROUTER, status, sinkronTulisAktif, tarikSesiAktif, jedaMenit,
  tulisProfil, tulisSecret, hapusSecret, tarikSesi, tutupSesiRouterBasi, simpanSecretRouter,
  sinkronSemua, setelahSimpan, setelahHapus, bandingkan,
  akunPelanggan, akunUsername, sinkronAkunPelanggan, KOLOM_AKUN,
  petakanSesi, waktuLokal,
};
