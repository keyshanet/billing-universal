-- Skema Billing Universal (SQLite)
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  email TEXT,
  no_wa TEXT,
  password TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator',      -- admin | operator | reseller | pelanggan
  status TEXT NOT NULL DEFAULT 'aktif',       -- aktif | nonaktif
  foto_url TEXT,
  saldo INTEGER NOT NULL DEFAULT 0,
  jabatan TEXT,
  catatan TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(lower(email));

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  ip TEXT,
  agent TEXT,
  dibuat TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  kedaluwarsa TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pengaturan (
  kunci TEXT PRIMARY KEY,
  nilai TEXT
);

CREATE TABLE IF NOT EXISTS log_aktivitas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  nama TEXT,
  aksi TEXT,
  keterangan TEXT,
  ip TEXT,
  dibuat TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_log_dibuat ON log_aktivitas(dibuat);

-- ==================== PAKET & PELANGGAN ====================
CREATE TABLE IF NOT EXISTS paket (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  kode TEXT,
  harga INTEGER NOT NULL DEFAULT 0,
  kecepatan TEXT,
  masa_aktif_hari INTEGER NOT NULL DEFAULT 30,
  keterangan TEXT,
  aktif INTEGER NOT NULL DEFAULT 1,
  router_id TEXT,                                -- .id profil PPP di router (hasil sinkron)
  sinkron_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS pelanggan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT,
  nama TEXT NOT NULL,
  email TEXT,
  no_wa TEXT,
  alamat TEXT,
  area TEXT,
  paket_id INTEGER,
  reseller_id INTEGER,
  tipe TEXT NOT NULL DEFAULT 'pppoe',          -- pppoe | hotspot
  status TEXT NOT NULL DEFAULT 'aktif',        -- aktif | isolir | nonaktif
  jatuh_tempo INTEGER NOT NULL DEFAULT 10,     -- tanggal jatuh tempo tiap bulan
  tgl_daftar TEXT NOT NULL DEFAULT (date('now','localtime')),
  saldo INTEGER NOT NULL DEFAULT 0,
  keterangan TEXT,
  lat REAL,                                     -- titik peta (menu Peta Pelanggan)
  lng REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pelanggan_status ON pelanggan(status);
CREATE INDEX IF NOT EXISTS idx_pelanggan_reseller ON pelanggan(reseller_id);
CREATE INDEX IF NOT EXISTS idx_pelanggan_paket ON pelanggan(paket_id);

-- ==================== JARINGAN ====================
CREATE TABLE IF NOT EXISTS nas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  host TEXT,
  port INTEGER NOT NULL DEFAULT 8728,           -- port API RouterOS
  username TEXT,
  password TEXT,
  tipe TEXT NOT NULL DEFAULT 'mikrotik',       -- mikrotik | olt | lain
  keterangan TEXT,
  aktif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS pppoe_akun (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  password TEXT,
  pelanggan_id INTEGER,
  paket_id INTEGER,
  nas_id INTEGER,
  ip_static TEXT,
  kecepatan TEXT,
  status TEXT NOT NULL DEFAULT 'aktif',        -- aktif | isolir | nonaktif
  expired_at TEXT,
  keterangan TEXT,
  router_id TEXT,                                -- .id PPP secret di router (hasil sinkron)
  sinkron_at TEXT,
  sinkron_pesan TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pppoe_username ON pppoe_akun(lower(username));
CREATE INDEX IF NOT EXISTS idx_pppoe_pelanggan ON pppoe_akun(pelanggan_id);

-- Cermin PPP secret yang ADA DI ROUTER (hasil penarikan /ppp/secret saat tarik sesi).
-- Dipakai untuk angka & daftar OFFLINE yang jujur: router biasanya sudah punya banyak
-- secret yang belum pernah dibuat sebagai akun di aplikasi (permintaan user 20 Des 2026:
-- "untuk bagian offline pppoe ambil dari data secret mikrotik yang tidak ada di online").
-- Isinya CERMIN — sumber kebenaran tetap router; baris di sini ditimpa setiap penarikan.
CREATE TABLE IF NOT EXISTS router_secret (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  password TEXT,
  profile TEXT,
  disabled INTEGER NOT NULL DEFAULT 0,
  komentar TEXT,
  router_id TEXT,
  nas_id INTEGER,
  terakhir_lihat TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_router_secret_username ON router_secret(lower(username));

CREATE TABLE IF NOT EXISTS sesi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  nas_id INTEGER,
  nas_ip TEXT,
  framed_ip TEXT,
  rx INTEGER NOT NULL DEFAULT 0,               -- bytes unduh
  tx INTEGER NOT NULL DEFAULT 0,               -- bytes unggah
  uptime_detik INTEGER NOT NULL DEFAULT 0,
  kecepatan TEXT,
  mulai TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  terakhir_lihat TEXT,
  selesai TEXT,
  status TEXT NOT NULL DEFAULT 'aktif',        -- aktif | selesai
  sumber TEXT NOT NULL DEFAULT 'manual',       -- router | lapor | manual (pemilik data sesi)
  sebab TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_sesi_status ON sesi(status);
CREATE INDEX IF NOT EXISTS idx_sesi_username_status ON sesi(username, status);
-- PENTING: index yang memakai kolom BARU (mis. sesi.sumber) TIDAK boleh ditulis di sini.
-- Database lama sudah punya tabel `sesi` tanpa kolom itu, sehingga CREATE INDEX gagal
-- ("no such column: sumber") sebelum migrasi kolom dijalankan — aplikasi jadi tidak bisa menyala.
-- Index seperti itu dibuat di migrasi() (src/db.js) SETELAH addTambahKolom.
CREATE INDEX IF NOT EXISTS idx_sesi_selesai ON sesi(selesai);

CREATE TABLE IF NOT EXISTS trafik (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  waktu TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  rx INTEGER NOT NULL DEFAULT 0,
  tx INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_trafik_waktu ON trafik(waktu);

-- ==================== HOTSPOT / VOUCHER ====================
CREATE TABLE IF NOT EXISTS hotspot_profil (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  harga INTEGER NOT NULL DEFAULT 0,
  kecepatan TEXT,
  masa_aktif_jam INTEGER NOT NULL DEFAULT 24,  -- 0 = tanpa batas
  shared_users INTEGER NOT NULL DEFAULT 1,     -- 0 = tanpa batas
  keterangan TEXT,
  aktif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS voucher (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL,
  profil_id INTEGER,
  paket_id INTEGER,
  harga INTEGER NOT NULL DEFAULT 0,
  masa_aktif_jam INTEGER NOT NULL DEFAULT 24,
  status TEXT NOT NULL DEFAULT 'tersedia',     -- tersedia | terpakai | kadaluarsa | nonaktif
  batch TEXT,
  dipakai_at TEXT,
  berlaku_sampai TEXT,
  terjual_at TEXT,
  jual_ref TEXT,
  reseller_id INTEGER,
  created_by INTEGER,
  keterangan TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_voucher_kode ON voucher(upper(kode));
CREATE INDEX IF NOT EXISTS idx_voucher_status ON voucher(status);
CREATE INDEX IF NOT EXISTS idx_voucher_batch ON voucher(batch);

-- ==================== TAGIHAN & KEUANGAN ====================
CREATE TABLE IF NOT EXISTS tagihan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nomor TEXT,
  pelanggan_id INTEGER NOT NULL,
  paket_id INTEGER,
  bulan TEXT NOT NULL,                          -- YYYY-MM
  periode_mulai TEXT,
  periode_selesai TEXT,
  nominal INTEGER NOT NULL DEFAULT 0,
  potongan INTEGER NOT NULL DEFAULT 0,
  dibayar INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'belum',         -- belum | sebagian | lunas | batal
  jatuh_tempo TEXT,
  keterangan TEXT,
  dibuat TEXT NOT NULL DEFAULT (date('now','localtime')),
  dibayar_at TEXT,
  metode TEXT,
  petugas TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_tagihan_bulan ON tagihan(bulan);
CREATE INDEX IF NOT EXISTS idx_tagihan_pelanggan ON tagihan(pelanggan_id, bulan);
CREATE INDEX IF NOT EXISTS idx_tagihan_status ON tagihan(status);

CREATE TABLE IF NOT EXISTS pembayaran (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT,
  pelanggan_id INTEGER,
  tagihan_id INTEGER,
  nominal INTEGER NOT NULL DEFAULT 0,
  metode TEXT,
  keterangan TEXT,
  petugas_id INTEGER,
  petugas TEXT,
  tanggal TEXT NOT NULL DEFAULT (date('now','localtime')),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pembayaran_ref ON pembayaran(ref);
CREATE INDEX IF NOT EXISTS idx_pembayaran_tanggal ON pembayaran(tanggal);

-- Rincian alokasi satu pembayaran ke tagihan (dipakai agar pembatalan tepat)
CREATE TABLE IF NOT EXISTS pembayaran_alokasi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pembayaran_id INTEGER NOT NULL,
  tagihan_id INTEGER NOT NULL,
  nominal INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_alokasi_pembayaran ON pembayaran_alokasi(pembayaran_id);
CREATE INDEX IF NOT EXISTS idx_alokasi_tagihan ON pembayaran_alokasi(tagihan_id);

CREATE TABLE IF NOT EXISTS kas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tanggal TEXT NOT NULL DEFAULT (date('now','localtime')),
  jenis TEXT NOT NULL,                          -- masuk | keluar
  kategori TEXT,
  nominal INTEGER NOT NULL DEFAULT 0,
  keterangan TEXT,
  sumber TEXT,                                  -- tagihan | voucher | reseller | manual | topup
  ref TEXT,
  reseller_id INTEGER,
  created_by INTEGER,
  dibuat TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_kas_tanggal ON kas(tanggal);
CREATE INDEX IF NOT EXISTS idx_kas_sumber ON kas(sumber);

CREATE TABLE IF NOT EXISTS topup (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT,
  reseller_id INTEGER NOT NULL,
  nominal INTEGER NOT NULL DEFAULT 0,
  metode TEXT,
  keterangan TEXT,
  dicatat_oleh INTEGER,
  tanggal TEXT NOT NULL DEFAULT (date('now','localtime')),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- ==================== MASTER PEMBELI (model terpusat) ====================
-- Satu baris = satu pembeli yang memakai aplikasi ini secara terpusat.
-- Datanya TIDAK disimpan di tabel ini, melainkan di database terpisah
-- `data/pembeli/<kode>.db` (lihat src/db.js) sehingga tidak pernah tercampur.
CREATE TABLE IF NOT EXISTS pembeli (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL,                            -- kode penyewa (dipakai untuk sidik lisensi)
  nama TEXT NOT NULL,
  kontak TEXT,
  email TEXT,
  paket TEXT NOT NULL DEFAULT 'Standar',
  harga INTEGER NOT NULL DEFAULT 200000,         -- harga per tahun
  masa_bulan INTEGER NOT NULL DEFAULT 12,
  mulai TEXT,
  sampai TEXT,                                   -- masa berlaku (sumber penguncian)
  status TEXT NOT NULL DEFAULT 'aktif',          -- aktif | nonaktif
  db_file TEXT,                                  -- lokasi berkas database penyewa
  catatan TEXT,
  -- Lisensi PENYEWA (diterbitkan di server lisensi terpisah `lisensi-7x4q`).
  -- Dicek berkala oleh aplikasi ini (server-ke-server), bukan oleh penyewa.
  lisensi_kode TEXT,
  lisensi_sampai TEXT,                           -- tanggal berlaku hasil cek terakhir
  lisensi_dicek_pada TEXT,                       -- waktu (ISO) upaya cek terakhir
  lisensi_jaringan TEXT NOT NULL DEFAULT '0',    -- '1' = upaya terakhir gagal menghubungi server
  lisensi_pesan TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pembeli_kode ON pembeli(kode);

-- ==================== LISENSI APLIKASI (jual beli tahunan) ====================
-- Catatan lisensi bebas (halaman /lisensi) — tetap ada, bukan penjaga apa pun.
CREATE TABLE IF NOT EXISTS lisensi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pemilik TEXT,
  kode TEXT,
  paket TEXT,
  berlaku_sampai TEXT,
  catatan TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Lisensi yang DITERBITKAN pemilik aplikasi untuk tiap pembeli (1 pembeli = 1 baris).
-- `sidik` = sidik instalasi pembeli: diisi saat pembeli mengaktifkan, supaya satu kode
-- hanya terpasang di satu instalasi (kode tidak bisa dibagi-bagikan).
CREATE TABLE IF NOT EXISTS lisensi_terbit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL,
  pemilik TEXT NOT NULL,                         -- nama pembeli / usahanya
  kontak TEXT,                                   -- WhatsApp pembeli
  email TEXT,
  paket TEXT NOT NULL DEFAULT 'Standar',
  harga INTEGER NOT NULL DEFAULT 200000,         -- harga per tahun
  masa_bulan INTEGER NOT NULL DEFAULT 12,
  mulai TEXT,                                    -- YYYY-MM-DD
  sampai TEXT,                                   -- YYYY-MM-DD (masa berlaku)
  status TEXT NOT NULL DEFAULT 'aktif',           -- aktif | nonaktif
  sidik TEXT,                                    -- sidik instalasi pembeli (kosong = belum diaktifkan)
  terakhir_cek TEXT,
  versi_terpasang TEXT,
  catatan TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lisensi_terbit_kode ON lisensi_terbit(upper(kode));
CREATE INDEX IF NOT EXISTS idx_lisensi_terbit_sampai ON lisensi_terbit(sampai);

-- Pembayaran perpanjangan lisensi (satu baris per transaksi gateway / catatan manual).
CREATE TABLE IF NOT EXISTS lisensi_bayar (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lisensi_id INTEGER,
  kode TEXT,
  ref TEXT,
  nominal INTEGER NOT NULL DEFAULT 0,
  masa_bulan INTEGER NOT NULL DEFAULT 12,
  metode TEXT,
  status TEXT NOT NULL DEFAULT 'menunggu',        -- menunggu | berhasil | gagal | batal
  tautan_bayar TEXT,                              -- URL halaman pembayaran gateway
  keterangan TEXT,
  tanggal TEXT NOT NULL DEFAULT (date('now','localtime')),
  dibayar_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lisensi_bayar_ref ON lisensi_bayar(ref);
CREATE INDEX IF NOT EXISTS idx_lisensi_bayar_kode ON lisensi_bayar(kode);

-- ==================== WHATSAPP OTOMATIS + NOTIFIKASI ====================
-- Antrean & riwayat pesan WhatsApp (wa.me manual tidak masuk sini; ini untuk pengiriman otomatis).
CREATE TABLE IF NOT EXISTS wa_pesan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tujuan TEXT NOT NULL,
  jenis TEXT,                                   -- tagihan | pembayaran | pendaftaran | pengingat | uji
  isi TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'antri',         -- antri | terkirim | gagal
  penyedia TEXT,
  ref TEXT,
  galat TEXT,
  dibuat TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  dikirim_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_wa_pesan_status ON wa_pesan(status);

-- Notifikasi dalam aplikasi (lonceng di bilah atas).
CREATE TABLE IF NOT EXISTS notifikasi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,                              -- NULL = untuk semua admin
  jenis TEXT,
  judul TEXT NOT NULL,
  isi TEXT,
  tautan TEXT,
  dibaca INTEGER NOT NULL DEFAULT 0,
  dibuat TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_notifikasi_dibaca ON notifikasi(dibaca);

-- ==================== BAYAR ONLINE (tagihan pelanggan) ====================
-- Satu baris per percobaan pembayaran online. `kode` = token publik halaman bayar.
CREATE TABLE IF NOT EXISTS bayar_online (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tagihan_id INTEGER NOT NULL,
  pelanggan_id INTEGER,
  kode TEXT NOT NULL,
  penyedia TEXT,                                -- manual | tripay | midtrans
  ref TEXT,                                     -- referensi gateway
  nominal INTEGER NOT NULL DEFAULT 0,
  metode TEXT,
  status TEXT NOT NULL DEFAULT 'menunggu',      -- menunggu | lunas | batal | kedaluwarsa
  tautan_bayar TEXT,
  bukti_url TEXT,
  keterangan TEXT,
  dibuat TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  dibayar_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bayar_online_kode ON bayar_online(kode);
CREATE INDEX IF NOT EXISTS idx_bayar_online_status ON bayar_online(status);

-- ==================== ACS / GENIEACS (perangkat pelanggan) ====================
CREATE TABLE IF NOT EXISTS ont (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pelanggan_id INTEGER,
  serial TEXT NOT NULL,                         -- _id perangkat di GenieACS
  model TEXT,
  vendor TEXT,
  ssid TEXT,
  last_inform TEXT,
  status TEXT,                                  -- online | offline
  ip TEXT,
  keterangan TEXT,
  sinkron_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ont_serial ON ont(serial);
CREATE INDEX IF NOT EXISTS idx_ont_pelanggan ON ont(pelanggan_id);
