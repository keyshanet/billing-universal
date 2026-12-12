'use strict';
// Penyimpanan pengaturan (kunci/nilai) di tabel `pengaturan`, dengan nilai bawaan di kode.
const db = require('../db');

const DEFAULT = {
  // Identitas & tampilan (BISA DIUBAH PEMBELI)
  nama_app: 'Billing Universal',
  slogan_app: 'Internet Service Provider',
  footer_app: '',
  // Warna merek bawaan: navy gelap (sesuai contoh tampilan aplikasi 14 Des 2026).
  // Pembeli tetap bisa menggantinya di Pengaturan → Identitas & Tampilan.
  warna_utama: '#22354c',
  logo_url: '',
  nama_perusahaan: 'PT Contoh Jaringan Nusantara',
  alamat_perusahaan: '',
  no_whatsapp_admin: '',
  email_admin: '',
  website: '',
  // Billing
  mata_uang: 'Rp',
  prefix_invoice: 'INV',
  prefix_pelanggan: 'PLG',
  jatuh_tempo_default: '10',
  denda_persen: '0',
  ppn_persen: '0',
  tagihan_otomatis_hari: '1',
  pesan_tagihan: 'Yth. %nama%,\nTagihan internet %bulan% sebesar %nominal% belum kami terima.\nMohon lakukan pembayaran sebelum %jatuh_tempo%.\nTerima kasih.\n%nama_app%',
  pesan_pembayaran: 'Terima kasih %nama%, pembayaran %nominal% untuk tagihan %bulan% sudah kami terima.\n%nama_app%',
  pesan_voucher: 'Kode voucher %kode% (%profil%) seharga %harga%.\nMasa aktif %masa_aktif%.',
  // Pembayaran
  info_pembayaran: 'Transfer ke rekening berikut, lalu kirim bukti ke WhatsApp admin.',
  rekening: '',
  // Integrasi MikroTik API (opsional — diisi pembeli)
  mikrotik_host: '',
  mikrotik_port: '8728',
  mikrotik_user: '',
  mikrotik_password: '',
  mikrotik_nas_id: '',                 // NAS/Router sumber kredensial API ('' = cocokkan otomatis)
  router_sinkron_aktif: '0',           // tulis akun PPPoE & paket ke router (satu arah)
  router_sesi_otomatis: '0',           // tarik sesi online dari router berkala
  router_sesi_interval: '2',           // jeda penarikan (menit)
  router_sesi_basi_menit: '15',        // tenggang sebelum sesi router dianggap beku
  router_hasil: '',
  router_gagal: '',
  router_gagal_beruntun: '0',
  router_terakhir_sukses: '',
  router_terakhir_coba: '',
  api_token: '',                        // token untuk lapor sesi dari router (POST /api/sesi/lapor)
  // ---- WhatsApp otomatis ----
  wa_otomatis_aktif: '0',
  wa_penyedia: 'log',                   // log (catat saja) | fonnte | wablas | custom
  wa_api_url: '',
  wa_token: '',
  wa_pengirim: '',
  wa_otomatis_tagihan: '1',             // kirim saat tagihan dibuat
  wa_otomatis_bayar: '1',               // kirim saat pembayaran diterima
  wa_otomatis_pengingat: '0',           // pengingat tunggakan otomatis
  wa_pengingat_hari: '3',               // H-berapa sebelum jatuh tempo
  wa_jam_kirim: '09:00',
  wa_terakhir: '',
  wa_terakhir_pengingat: '',
  // ---- Bayar online pelanggan (tagihan) ----
  bayar_aktif: '0',
  bayar_penyedia: 'manual',             // manual | tripay | midtrans
  bayar_mode: 'sandbox',
  bayar_merchant: '',
  bayar_api_key: '',
  bayar_private_key: '',
  bayar_instruksi: 'Transfer sesuai nominal tagihan ke rekening yang tertera, lalu unggah bukti pembayaran di halaman ini.',
  // ---- ACS (GenieACS) ----
  acs_aktif: '0',
  acs_url: '',                          // contoh http://127.0.0.1:7557
  acs_user: '',
  acs_password: '',
  acs_timeout: '8000',
  acs_terakhir: '',
  gateway_aktif: '0',
  gateway_jenis: 'tripay',              // tripay | duitku | manual
  gateway_mode: 'sandbox',
  gateway_merchant: '',
  gateway_api_key: '',
  gateway_private_key: '',
  gateway_url: '',
  // Lisensi aplikasi (jual tahunan ke pembeli)
  // BAWAAN `uji`: instalasi baru (mis. hasil `git clone` dari GitHub) langsung berjalan dalam
  // masa uji coba, lalu terkunci sendiri dan menuntut kode lisensi. Instalasi lama/instalasi
  // penjual sudah menyimpan nilainya sendiri di database (`mati`/`pemilik`) sehingga TIDAK
  // terpengaruh perubahan bawaan ini.
  lisensi_mode: 'uji',                  // uji | mati | pemilik (server lisensi) | pembeli (berlisensi)
  lisensi_kode: '',                     // kode aktivasi instalasi ini
  lisensi_url: 'https://amir88.vibecoder.co.id/lisensi-7x4q',
                                        // alamat SERVER LISENSI TERPISAH milik penjual (aplikasi
                                        // `lisensi-7x4q`). Alamat ini SENGAJA tidak ditampilkan di
                                        // antarmuka pembeli (permintaan user 17 Des 2026: "hanya
                                        // pemilik yang tahu alamat webnya"); perpanjangan dilakukan
                                        // lewat API server-ke-server (`Lisensi.perpanjangLewatServer`).
                                        // Pembeli cukup memasukkan KODE lisensi.
  lisensi_uji_hari: '14',               // lama masa uji coba (hari) sebelum instalasi terkunci
  lisensi_uji_mulai: '',                // tanggal mulai uji coba (diisi otomatis saat pertama dijalankan)
  // '1' = instalasi MILIK PENJUAL SENDIRI: uji coba & kunci lisensi tidak berlaku di sini
  // (lihat `Lisensi.milikSendiri()`). Diisi lewat centang di halaman Lisensi; juga otomatis
  // dianggap '1' bila ada akun ber-peran `pemilik` atau sudah ada lisensi yang diterbitkan.
  lisensi_milik_sendiri: '0',
  lisensi_berlaku_sampai: '',           // hasil cek terakhir dari server lisensi
  lisensi_cek_terakhir: '',
  lisensi_nama_pembeli: '',
  lisensi_pesan: '',
  lisensi_secret: '',                   // dibuat otomatis (tanda tangan balasan / verifikasi)
  sidik_instalasi: '',                  // dibuat otomatis, mengunci lisensi ke instalasi ini
  // Kartu "Pembaruan Sistem" (Pengaturan → Sistem): hasil cek/pembaruan terakhir.
  pembaruan_komit_terbaru: '',          // komit terbaru di server (hasil "Periksa Update")
  pembaruan_ketinggalan: '',            // jumlah komit yang belum terpasang
  pembaruan_perlu_mulai_ulang: '0',     // '1' = kode sudah diperbarui, aplikasi perlu dijalankan ulang
  lisensi_harga: '200000',
  lisensi_masa_bulan: '12',
  lisensi_tenggang_hari: '7',           // masa tenggang bila server lisensi tidak terjangkau
  // Lain-lain
  login_catatan: 'Akun pelanggan dibuat oleh admin melalui menu Pelanggan.',
  payung_hukum: '',
  tampilkan_demo: '0',
};

// Cache PER database (multi-pembeli): kunci = kode pembeli ('utama' untuk instalasi penyedia).
// Kalau cache ini global, nama aplikasi/logo/warna pembeli A akan tampil di halaman pembeli B.
const cache = new Map();

function muatUlang() {
  const kode = db.kodeAktif();
  const baris = db.prepare('SELECT kunci, nilai FROM pengaturan').all();
  const hasil = { ...DEFAULT };
  for (const b of baris) {
    if (b.nilai !== null && b.nilai !== undefined) hasil[b.kunci] = b.nilai;
  }
  // WARNA MEREK: '#4f46e5' adalah warna BAWAAN LAMA (ungu). `seed()` menuliskannya ke
  // database instalasi lama, jadi tanpa normalisasi ini perubahan warna bawaan (navy, sesuai
  // contoh tampilan 14 Des 2026) tidak akan pernah sampai ke instalasi yang sudah ada —
  // termasuk instalasi hasil `git clone` di server pembeli. Nilai lama itu dianggap
  // "belum diatur" → pakai warna bawaan sekarang. Pembeli tetap bisa memilih warna lain di
  // Pengaturan → Identitas & Tampilan (dan pilihannya disimpan seperti biasa).
  const WARNA_BAWAAN_LAMA = '#4f46e5';
  if (!String(hasil.warna_utama || '').trim()
      || String(hasil.warna_utama).trim().toLowerCase() === WARNA_BAWAAN_LAMA) {
    hasil.warna_utama = DEFAULT.warna_utama;
  }
  cache.set(kode, hasil);
  return hasil;
}

function semua() {
  const kode = db.kodeAktif();
  if (!cache.has(kode)) muatUlang();
  return cache.get(kode);
}

/** Buang cache satu database (dipakai saat mengganti/menghapus database pembeli). */
function lupakanCache(kode = null) {
  if (kode === null) cache.clear();
  else cache.delete(String(kode).toLowerCase());
  return true;
}

function ambil(kunci, bawaan = '') {
  const s = semua();
  const v = s[kunci];
  return v === undefined || v === null ? (DEFAULT[kunci] ?? bawaan) : v;
}

function angka(kunci, bawaan = 0) {
  const n = Number(String(ambil(kunci, '')).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : bawaan;
}

function simpan(obj) {
  const up = db.prepare('INSERT INTO pengaturan (kunci, nilai) VALUES (?, ?) ' +
    'ON CONFLICT(kunci) DO UPDATE SET nilai = excluded.nilai');
  const jalan = db.transaction((data) => {
    for (const [k, v] of Object.entries(data)) up.run(k, v === null || v === undefined ? '' : String(v));
  });
  jalan(obj);
  muatUlang();
}

function seed() {
  // Hanya kunci yang belum ada yang diisi; nilai yang sudah diisi user tidak pernah ditimpa.
  const ada = new Set(db.prepare('SELECT kunci FROM pengaturan').all().map((r) => r.kunci));
  const ins = db.prepare('INSERT OR IGNORE INTO pengaturan (kunci, nilai) VALUES (?, ?)');
  const jalan = db.transaction(() => {
    for (const [k, v] of Object.entries(DEFAULT)) {
      if (!ada.has(k)) ins.run(k, v);
    }
  });
  jalan();
  muatUlang();
}

module.exports = { DEFAULT, muatUlang, semua, ambil, angka, simpan, seed, lupakanCache };
