-- SKEMA VERSI 1 (BEKU) — dipakai HANYA oleh test/migrasi.js.
-- Jangan diubah dan jangan dipakai aplikasi: berkas ini menggambarkan database instalasi
-- yang sudah berjalan SEBELUM kolom/index baru ditambahkan (mis. sesi.sumber, nas.port,
-- pppoe_akun.router_id, paket.router_id). Uji migrasi memastikan aplikasi versi baru tetap
-- bisa menyala di atas database seperti itu (kejadian nyata: "no such column: sumber").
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
  username TEXT,
  password TEXT,
  tipe TEXT NOT NULL DEFAULT 'mikrotik',       -- mikrotik | olt | lain
  radius_secret TEXT,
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
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pppoe_username ON pppoe_akun(lower(username));
CREATE INDEX IF NOT EXISTS idx_pppoe_pelanggan ON pppoe_akun(pelanggan_id);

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
  sebab TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_sesi_status ON sesi(status);
CREATE INDEX IF NOT EXISTS idx_sesi_username_status ON sesi(username, status);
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

-- ==================== LISENSI & UPDATE (info pembeli) ====================
CREATE TABLE IF NOT EXISTS lisensi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pemilik TEXT,
  kode TEXT,
  paket TEXT,
  berlaku_sampai TEXT,
  catatan TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
