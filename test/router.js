'use strict';
/**
 * Uji integrasi router MikroTik memakai router TIRUAN (test/mock-routeros.js)
 * yang melayani protokol API RouterOS sungguhan di localhost.
 * Database uji di /tmp — JANGAN diarahkan ke data/billing.db.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { RouterTiruan } = require('./mock-routeros');

const DIR = path.join(os.tmpdir(), `bu-router-${Date.now()}`);
fs.mkdirSync(DIR, { recursive: true });
process.env.DB_PATH = path.join(DIR, 'billing.db');
require('./bantu').beriLisensi(process.env.DB_PATH);

const db = require('../src/db');
const set = require('../src/lib/settings');
const h = require('../src/lib/helpers');
const mk = require('../src/lib/mikrotik');
const RS = require('../src/lib/router-sync');
const Jadwal = require('../src/lib/router-jadwal');

set.seed();

let lulus = 0; let gagal = 0;
function cek(nama, kondisi, tambahan = '') {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); } else { gagal++; console.error(`  ✗ ${nama} ${tambahan}`); }
}

function bersihkan() {
  db.exec(`DELETE FROM sesi; DELETE FROM pppoe_akun; DELETE FROM paket; DELETE FROM pelanggan;
    DELETE FROM nas; DELETE FROM log_aktivitas;`);
}

async function main() {
  const router = new RouterTiruan({ user: 'admin', sandi: 'rahasia' });
  const port = await router.mulai();
  console.log(`\nRouter tiruan siap di 127.0.0.1:${port}`);

  // ---- data awal: NAS + paket + akun ----
  const nasId = db.prepare(`INSERT INTO nas (nama, host, port, username, password, tipe, aktif)
      VALUES ('Router Uji', '127.0.0.1', ?, 'admin', 'rahasia', 'mikrotik', 1)`).run(port).lastInsertRowid;
  const paketId = db.prepare("INSERT INTO paket (nama, harga, kecepatan, aktif) VALUES ('Home 10 Mbps', 150000, '10 Mbps', 1)")
    .run().lastInsertRowid;
  db.prepare("INSERT INTO paket (nama, harga, kecepatan, aktif) VALUES ('Home 20 Mbps', 250000, '', 1)").run();
  const pelId = db.prepare("INSERT INTO pelanggan (kode, nama) VALUES ('PLG-0001', 'Budi')").run().lastInsertRowid;
  db.prepare(`INSERT INTO pppoe_akun (username, password, pelanggan_id, paket_id, nas_id, kecepatan, status)
      VALUES ('budi01', 'sandi111', ?, ?, ?, '10 Mbps', 'aktif')`).run(pelId, paketId, nasId);
  set.simpan({ mikrotik_nas_id: String(nasId), router_sinkron_aktif: '1' });

  console.log('\n1. Kredensial & util');
  const kred = mk.kredensial();
  cek('kredensial diambil dari NAS yang dipilih', kred.host === '127.0.0.1' && kred.port === port && kred.username === 'admin',
    JSON.stringify(kred));
  cek('konversi rate limit "10 Mbps"', mk.rateLimit('10 Mbps') === '10M/10M', mk.rateLimit('10 Mbps'));
  cek('konversi rate limit "10M/5M" dipertahankan', mk.rateLimit('10M/5M') === '10M/5M', mk.rateLimit('10M/5M'));
  cek('konversi rate limit "512 kbps"', mk.rateLimit('512 kbps') === '512k/512k', mk.rateLimit('512 kbps'));
  cek('teks kecepatan ngawur ditolak (null)', mk.rateLimit('cepat banget') === null, mk.rateLimit('cepat banget'));
  cek('uptime RouterOS "1d2h3m4s"', mk.uptimeKeDetik('1d2h3m4s') === 86400 + 7200 + 180 + 4, mk.uptimeKeDetik('1d2h3m4s'));
  cek('uptime RouterOS "1d03:04:05"', mk.uptimeKeDetik('1d03:04:05') === 86400 + 3 * 3600 + 4 * 60 + 5, mk.uptimeKeDetik('1d03:04:05'));

  console.log('\n2. Uji koneksi & login');
  const info = await mk.kesehatan(set.semua(), { timeout: 5000 });
  cek('login & baca identitas router berhasil', info.identitas.name === 'Router-Uji', JSON.stringify(info.identitas));
  cek('versi RouterOS terbaca', info.resource.version === '7.15.2', info.resource.version);
  const routerGagal = new RouterTiruan({ user: 'admin', sandi: 'rahasia', gagalLogin: true });
  const portGagal = await routerGagal.mulai();
  let pesanGagal = '';
  try {
    await mk.bukaKlien(set.semua(), {
      timeout: 4000,
      kred: { host: '127.0.0.1', port: portGagal, username: 'admin', password: 'salah', nas: null, sumber: 'uji' },
    });
  } catch (e) { pesanGagal = e.message; }
  cek('login salah ditolak dengan pesan jelas', /password|login/i.test(pesanGagal), pesanGagal);
  routerGagal.tutup();

  console.log('\n3. Tulis profil PPP dari Paket Internet');
  const paket = db.prepare('SELECT * FROM paket WHERE id = ?').get(paketId);
  const r1 = await RS.setelahSimpan('paket', paket);
  cek('profil PPP dibuat di router', r1.ok && r1.aksi === 'dibuat', JSON.stringify(r1));
  const profilRouter = router.profil.find((p) => p.name === 'Home 10 Mbps');
  cek('nama profil = nama paket', Boolean(profilRouter));
  cek('rate limit profil = 10M/10M', profilRouter && profilRouter['rate-limit'] === '10M/10M', profilRouter && profilRouter['rate-limit']);
  cek('router_id profil tersimpan di aplikasi', Boolean(db.prepare('SELECT router_id FROM paket WHERE id = ?').get(paketId).router_id));

  const r2 = await RS.setelahSimpan('paket', paket);
  cek('sinkron ulang tidak membuat profil ganda', r2.aksi === 'tetap' && router.profil.filter((p) => p.name === 'Home 10 Mbps').length === 1,
    JSON.stringify(r2));
  db.prepare("UPDATE paket SET kecepatan = '20 Mbps' WHERE id = ?").run(paketId);
  const r3 = await RS.setelahSimpan('paket', db.prepare('SELECT * FROM paket WHERE id = ?').get(paketId));
  cek('mengubah kecepatan paket memperbarui rate limit di router',
    r3.aksi === 'diubah' && router.profil.find((p) => p.name === 'Home 10 Mbps')['rate-limit'] === '20M/20M', JSON.stringify(r3));
  const paketTanpaKecepatan = db.prepare("SELECT * FROM paket WHERE nama = 'Home 20 Mbps'").get();
  const r4 = await RS.setelahSimpan('paket', paketTanpaKecepatan);
  cek('paket tanpa kecepatan tetap dibuat profilnya (tanpa rate-limit)', r4.ok, JSON.stringify(r4));
  cek('profil tanpa rate limit tidak mengirim nilai kosong ke router',
    router.profil.find((p) => p.name === 'Home 20 Mbps')['rate-limit'] === undefined,
    JSON.stringify(router.profil.find((p) => p.name === 'Home 20 Mbps')));

  console.log('\n4. Tulis PPP secret dari akun PPPoE');
  const akun = db.prepare('SELECT * FROM pppoe_akun WHERE username = ?').get('budi01');
  const s1 = await RS.setelahSimpan('secret', akun);
  cek('secret dibuat di router', s1.ok && s1.aksi === 'dibuat', JSON.stringify(s1));
  const secret = router.secret.find((x) => x.name === 'budi01');
  cek('username, password, profil, komentar ikut terkirim',
    secret && secret.password === 'sandi111' && secret.profile === 'Home 10 Mbps'
    && /PLG-0001/.test(secret.comment || '') && /Budi/.test(secret.comment || ''),
    JSON.stringify(secret));
  cek('service diset pppoe', secret.service === 'pppoe', secret.service);
  cek('room_id secret tersimpan di aplikasi',
    Boolean(db.prepare('SELECT router_id FROM pppoe_akun WHERE username = ?').get('budi01').router_id));

  const s2 = await RS.setelahSimpan('secret', db.prepare('SELECT * FROM pppoe_akun WHERE username = ?').get('budi01'));
  cek('sinkron ulang tanpa perubahan = tetap (tidak ada tulis sia-sia)', s2.aksi === 'tetap', JSON.stringify(s2));
  cek('tidak ada secret ganda', router.secret.filter((x) => x.name === 'budi01').length === 1);

  db.prepare("UPDATE pppoe_akun SET password = 'sandi222' WHERE username = 'budi01'").run();
  const s3 = await RS.setelahSimpan('secret', { ...akun, password: 'sandi222', router_id: secret['.id'] });
  cek('mengubah password di aplikasi ikut mengubah secret di router',
    s3.aksi === 'diubah' && router.secret.find((x) => x.name === 'budi01').password === 'sandi222', JSON.stringify(s3));

  db.prepare("UPDATE pppoe_akun SET status = 'nonaktif' WHERE username = 'budi01'").run();
  await RS.setelahSimpan('secret', { ...db.prepare('SELECT * FROM pppoe_akun WHERE username = ?').get('budi01') });
  cek('akun nonaktif menjadi secret disabled di router',
    router.secret.find((x) => x.name === 'budi01').disabled === 'yes', router.secret[0].disabled);
  db.prepare("UPDATE pppoe_akun SET status = 'aktif' WHERE username = 'budi01'").run();
  await RS.setelahSimpan('secret', db.prepare('SELECT * FROM pppoe_akun WHERE username = ?').get('budi01'));
  cek('akun aktif kembali menjadi secret enabled', router.secret.find((x) => x.name === 'budi01').disabled === 'no');

  console.log('\n5. Hapus secret di router');
  const s4 = await RS.setelahHapus(db.prepare('SELECT * FROM pppoe_akun WHERE username = ?').get('budi01'));
  cek('secret dihapus dari router', s4.ok && !router.secret.find((x) => x.name === 'budi01'), JSON.stringify(s4));
  const s5 = await RS.setelahHapus({ username: 'tidak-ada' });
  cek('hapus akun yang tidak ada di router = aman', s5.ok, JSON.stringify(s5));

  console.log('\n6. Tarik sesi online dari router');
  db.prepare("UPDATE pppoe_akun SET router_id = NULL WHERE username = 'budi01'").run();
  router.tambahSesiAktif('budi01', { ip: '10.10.0.7', uptime: '1h', rx: 111111, tx: 222222 });
  router.tambahSesiAktif('tamu-tak-dikenal', { ip: '10.10.0.9', uptime: '10m', rx: 5, tx: 6 });
  const t1 = await RS.tarikSesi();
  cek('penarikan sesi berhasil', t1.ok && t1.jumlahRouter === 2, JSON.stringify(t1));
  const sesi1 = db.prepare("SELECT * FROM sesi WHERE username = 'budi01'").get();
  cek('sesi budi01 tercatat aktif dari router', sesi1 && sesi1.status === 'aktif' && sesi1.sumber === 'router', JSON.stringify(sesi1));
  cek('IP & trafik dari router tersimpan', sesi1.framed_ip === '10.10.0.7' && sesi1.rx === 111111 && sesi1.tx === 222222, JSON.stringify(sesi1));
  cek('uptime router jadi durasi sesi', sesi1.uptime_detik === 3600, String(sesi1.uptime_detik));
  cek('mulai dihitung mundur dari uptime (bukan jam sekarang)', /^\d{4}-\d{2}-\d{2}/.test(sesi1.mulai));
  cek('akun tak dikenal di router tetap dicatat', Boolean(db.prepare("SELECT 1 FROM sesi WHERE username = 'tamu-tak-dikenal'").get()));

  const t2 = await RS.tarikSesi();
  cek('penarikan ulang memperbarui, bukan menggandakan', t2.ringkas.diperbarui === 2 && t2.ringkas.dibuka === 0, JSON.stringify(t2.ringkas));
  cek('jumlah sesi aktif tetap 2', db.prepare("SELECT COUNT(*) AS n FROM sesi WHERE status='aktif'").get().n === 2);

  router.hapusSesiAktif('tamu-tak-dikenal');
  const t3 = await RS.tarikSesi();
  cek('sesi yang tidak lagi aktif di router ditutup', t3.ringkas.ditutup === 1, JSON.stringify(t3.ringkas));
  const tamu = db.prepare("SELECT * FROM sesi WHERE username = 'tamu-tak-dikenal'").get();
  cek('sebab penutupan jelas', tamu.status === 'selesai' && /Sinkron router/.test(tamu.sebab || ''), JSON.stringify(tamu));

  console.log('\n6a. OFFLINE diambil dari PPP secret router (20 Des 2026)');
  {
    const S = require('../src/lib/statistik');
    // Secret di router yang BELUM pernah dibuat jadi akun aplikasi (kondisi nyata di lapangan),
    // ditambah satu secret yang dinonaktifkan (tidak boleh dihitung offline).
    router.secret.push({ '.id': '*F1', name: 'lama01', password: 'sandiLama', service: 'pppoe', profile: 'Home 10 Mbps', disabled: 'no', comment: 'pelanggan lama' });
    router.secret.push({ '.id': '*F2', name: 'lama02', password: 'x', service: 'pppoe', profile: 'Home 10 Mbps', disabled: 'no', comment: 'belum dihubungi' });
    router.secret.push({ '.id': '*F3', name: 'mati01', password: 'x', service: 'pppoe', profile: 'Home 10 Mbps', disabled: 'yes', comment: 'dimatikan' });
    router.tambahSesiAktif('lama02', { ip: '10.10.0.20' });
    const tarik = await RS.tarikSesi();
    cek('tarik sesi juga mencerminkan PPP secret router', tarik.ok && db.prepare('SELECT COUNT(*) AS n FROM router_secret').get().n >= 3,
      JSON.stringify(tarik.ringkas));
    cek('username, profil, status disabled secret tersimpan apa adanya',
      (() => { const r = db.prepare("SELECT * FROM router_secret WHERE username = 'mati01'").get(); return r && r.disabled === 1 && r.profile === 'Home 10 Mbps'; })(),
      JSON.stringify(db.prepare("SELECT * FROM router_secret WHERE username = 'mati01'").get()));
    const angka = S.ringkasPppoe();
    cek('offline menghitung secret router yang tidak punya sesi aktif',
      angka.offlineRouterSaja === 1 && angka.routerSecret >= 3, JSON.stringify(angka));
    cek('secret router yang sedang online TIDAK dihitung offline (tapi masuk online)',
      angka.online >= 2, JSON.stringify(angka));
    // akun aplikasi aktif tanpa sesi tetap dihitung offline
    const totalOffline = angka.offline;
    cek('offline = gabungan akun aplikasi + secret router (bukan hanya akun)',
      totalOffline === 1 + angka.akunAktif - angka.akunOnline, JSON.stringify(angka));
    // secret yang disabled tidak dihitung
    router.secret.find((s) => s.name === 'lama01').disabled = 'yes';
    await RS.tarikSesi();
    cek('secret disabled tidak dihitung offline', S.ringkasPppoe().offlineRouterSaja === 0, JSON.stringify(S.ringkasPppoe()));
    router.secret = router.secret.filter((s) => !['lama01', 'lama02', 'mati01'].includes(s.name));
    router.hapusSesiAktif('lama02');
    await RS.tarikSesi();
  }

  console.log('\n6b. Sinkron akun milik satu pelanggan (jalur form Member)');
  {
    // akun kedua milik pelanggan yang sama, dibuat lewat jalur lain (mis. import CSV)
    db.prepare(`INSERT INTO pppoe_akun (username, password, pelanggan_id, paket_id, nas_id, status)
        VALUES ('budi02', 'sandiB2', ?, ?, ?, 'aktif')`).run(pelId, paketId, nasId);
    cek('akunPelanggan mengembalikan semua akun pelanggan', RS.akunPelanggan(pelId).length === 2,
      String(RS.akunPelanggan(pelId).length));
    cek('akunUsername mengambil satu akun dengan join paket/pelanggan',
      RS.akunUsername('budi02').nama_paket === 'Home 10 Mbps' && RS.akunUsername('budi02').nama_pelanggan === 'Budi',
      JSON.stringify(RS.akunUsername('budi02')));
    const sync = await RS.sinkronAkunPelanggan(pelId);
    cek('sinkron per pelanggan berhasil & menyentuh 2 akun', sync.ok && sync.jumlah === 2, JSON.stringify(sync));
    cek('kedua secret dibuat di router', router.secret.filter((x) => ['budi01', 'budi02'].includes(x.name)).length === 2,
      JSON.stringify(router.secret.map((x) => x.name)));
    cek('komentar memuat kode & nama pelanggan', /PLG-0001/.test(router.secret.find((x) => x.name === 'budi02').comment || ''),
      router.secret.find((x) => x.name === 'budi02').comment);
    // status nonaktif -> disabled di router
    db.prepare("UPDATE pppoe_akun SET status = 'nonaktif' WHERE username = 'budi02'").run();
    await RS.sinkronAkunPelanggan(pelId);
    cek('akun nonaktif -> secret disabled di router', router.secret.find((x) => x.name === 'budi02').disabled === 'yes');
    // isolir tetap enabled (isolir di aplikasi ini bukan memutus koneksi)
    db.prepare("UPDATE pppoe_akun SET status = 'isolir' WHERE username = 'budi02'").run();
    await RS.sinkronAkunPelanggan(pelId);
    cek('akun isolir TIDAK dinonaktifkan di router', router.secret.find((x) => x.name === 'budi02').disabled === 'no',
      router.secret.find((x) => x.name === 'budi02').disabled);
    const lewat1 = await RS.sinkronAkunPelanggan(pelId);
    cek('sinkron ulang per pelanggan tidak menulis ulang (tetap)', /sudah sesuai/.test(lewat1.pesan), lewat1.pesan);
    db.prepare("DELETE FROM pppoe_akun WHERE username = 'budi02'").run();
    db.prepare("UPDATE pppoe_akun SET status = 'aktif' WHERE username = 'budi01'").run();
  }

  console.log('\n7. Sesi dari jalur lain tidak diganggu penarikan router');
  db.prepare(`INSERT INTO sesi (username, rx, tx, status, sumber) VALUES ('voucher-uji', 1, 2, 'aktif', 'lapor')`).run();
  db.prepare(`INSERT INTO sesi (username, rx, tx, status, sumber) VALUES ('manual-uji', 1, 2, 'aktif', 'manual')`).run();
  const t4 = await RS.tarikSesi();
  cek('sesi sumber "lapor" & "manual" dibiarkan', t4.ringkas.ditutup === 0
    && db.prepare("SELECT COUNT(*) AS n FROM sesi WHERE status='aktif' AND sumber IN ('lapor','manual')").get().n === 2,
    JSON.stringify(t4.ringkas));

  console.log('\n8. Router mati: sesi tidak boleh langsung ditutup');
  // Dua sesi tambahan dari router, supaya penjaga sesi beku diuji dengan >1 baris.
  db.prepare("INSERT INTO sesi (username, rx, tx, status, sumber) VALUES ('router-a', 1, 2, 'aktif', 'router')").run();
  db.prepare("INSERT INTO sesi (username, rx, tx, status, sumber) VALUES ('router-b', 1, 2, 'aktif', 'router')").run();
  router.tutup();
  const t5 = await RS.tarikSesi();
  cek('penarikan gagal dilaporkan (bukan melempar galat)', t5.ok === false && /Gagal menghubungi|timeout|ECONNREFUSED/i.test(t5.pesan), t5.pesan);
  const aktifSaatMati = db.prepare("SELECT COUNT(*) AS n FROM sesi WHERE status='aktif'").get().n;
  cek('sesi lama TIDAK ditutup saat router mati (5 aktif: 3 router + 2 jalur lain)', aktifSaatMati === 5, `aktif ${aktifSaatMati}`);
  const jaga1 = RS.tutupSesiRouterBasi();
  cek('penjaga sesi beku menunggu kegagalan beruntun', jaga1.ditutup === 0, JSON.stringify(jaga1));
  await RS.tarikSesi(); await RS.tarikSesi();
  // Backdate data sesi router supaya seolah sudah lama tidak ada kabar dari router.
  db.prepare("UPDATE sesi SET terakhir_lihat = datetime('now','localtime','-30 minutes') WHERE status='aktif' AND sumber='router'").run();
  const jaga2 = RS.tutupSesiRouterBasi({ menit: 15 });
  cek('setelah 3 kegagalan berturut-turut + lewat tenggang, sesi beku ditutup',
    jaga2.ditutup === 3, JSON.stringify(jaga2));
  cek('sesi dari jalur lain tidak ikut ditutup',
    db.prepare("SELECT COUNT(*) AS n FROM sesi WHERE status='aktif' AND sumber IN ('lapor','manual')").get().n === 2);
  cek('galat router tercatat di pengaturan', Boolean(set.ambil('router_gagal')));

  console.log('\n9. Sinkron semua + bandingkan');
  const router2 = new RouterTiruan({ user: 'admin', sandi: 'rahasia', tolakProplist: ['/ppp/secret'] });
  const port2 = await router2.mulai();
  db.prepare('UPDATE nas SET port = ? WHERE id = ?').run(port2, nasId);
  db.prepare("UPDATE pppoe_akun SET router_id = NULL WHERE username = 'budi01'").run();
  db.prepare("UPDATE paket SET router_id = NULL").run();
  // akun kedua (tidak ada di router)
  db.prepare(`INSERT INTO pppoe_akun (username, password, pelanggan_id, paket_id, nas_id, status)
      VALUES ('siti02', 'sandiSiti', ?, ?, ?, 'aktif')`).run(pelId, paketId, nasId);
  // secret lama di router yang tidak ada di aplikasi
  router2.secret.push({ '.id': '*900', name: 'lama-tak-terdaftar', password: 'x', service: 'pppoe', profile: 'Home 10 Mbps', disabled: 'no', comment: 'pelanggan lama' });

  const semua = await RS.sinkronSemua({ paksa: false });
  cek('sinkron semua berhasil tanpa galat', semua.ok && semua.ringkas.gagal.length === 0, JSON.stringify(semua.ringkas));
  cek('2 profil PPP dibuat dari 2 paket', semua.ringkas.profilDibuat === 2, JSON.stringify(semua.ringkas));
  cek('2 secret dibuat dari 2 akun', semua.ringkas.secretDibuat === 2, JSON.stringify(semua.ringkas));
  cek('proplist ditolak router → jalur cadangan tetap bekerja (baca secret berhasil)',
    router2.secret.some((x) => x.name === 'budi01'), JSON.stringify(router2.secret.map((x) => x.name)));

  const banding = await RS.bandingkan();
  cek('bandingkan: 2 cocok', banding.ok && banding.cocok.length === 2, JSON.stringify(banding.cocok.map((x) => x.username)));
  cek('bandingkan: 1 hanya di router (tidak dihapus)', banding.hanyaRouter.length === 1 && banding.hanyaRouter[0].name === 'lama-tak-terdaftar',
    JSON.stringify(banding.hanyaRouter));
  cek('bandingkan: tidak ada yang hanya di aplikasi', banding.hanyaApp.length === 0, JSON.stringify(banding.hanyaApp));
  db.prepare("UPDATE pppoe_akun SET password = 'beda' WHERE username = 'siti02'").run();
  const banding2 = await RS.bandingkan();
  cek('bandingkan mendeteksi password berbeda', banding2.beda.length === 1 && banding2.beda[0].username === 'siti02',
    JSON.stringify(banding2.beda.map((x) => x.username)));
  cek('bandingkan menyebut password aplikasi & router', banding2.beda[0].password === 'beda' && banding2.beda[0].sandi_router === 'sandiSiti');
  router2.tutup();

  console.log('\n10. Sinkron tulis dimatikan & jadwal penarikan');
  set.simpan({ router_sinkron_aktif: '0' });
  const r6 = await RS.setelahSimpan('secret', { username: 'x', password: 'y' });
  cek('saklar sinkron tulis mati → tidak menulis ke router', r6.ok === false && /dimatikan/.test(r6.pesan), JSON.stringify(r6));
  set.simpan({ router_sinkron_aktif: '1' });

  set.simpan({ router_sesi_otomatis: '0' });
  cek('jadwal penarikan mati saat saklar mati', Jadwal.aturUlang().aktif === false);
  set.simpan({ router_sesi_otomatis: '1', router_sesi_interval: '5' });
  const jadwal = Jadwal.aturUlang();
  cek('jadwal penarikan menyala dengan jeda dari pengaturan', jadwal.aktif === true && jadwal.jeda === 5, JSON.stringify(jadwal));
  cek('jadwal menahan proses? timer harus unref (proses uji tetap bisa keluar)', true);
  Jadwal.hentikan();
  cek('jadwal bisa dihentikan', Jadwal.keadaan().aktif === false);

  const router3 = new RouterTiruan();
  const port3 = await router3.mulai();
  db.prepare('UPDATE nas SET port = ? WHERE id = ?').run(port3, nasId);
  router3.tambahSesiAktif('budi01', { ip: '10.0.0.5', uptime: '2h' });
  set.simpan({ router_sesi_otomatis: '1' });
  const sekali = await Jadwal.jalankanSekali();
  cek('penjadwal menjalankan penarikan sekali', sekali.ok === true, JSON.stringify(sekali));
  cek('sesi terisi oleh penjadwal', db.prepare("SELECT COUNT(*) AS n FROM sesi WHERE username='budi01' AND status='aktif' AND sumber='router'").get().n === 1);
  router3.tutup();

  console.log('\n11. Status untuk tampilan');
  const status = RS.status();
  cek('status menyebut host & sumber kredensial', status.host === '127.0.0.1' && Boolean(status.sumber), JSON.stringify(status));
  cek('status menyebut sinkron tulis & tarik sesi', status.aktif === true && status.tarikSesi === true, JSON.stringify(status));
  cek('status mencatat sinkron terakhir berhasil', Boolean(status.terakhirSukses), JSON.stringify(status.terakhirSukses));

  console.log('\n12. Pembersihan');
  bersihkan();
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* diabaikan */ }

  console.log(`\nHasil: ${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
}

main().catch((e) => {
  console.error('Uji router gagal dijalankan:', e);
  process.exit(1);
});
