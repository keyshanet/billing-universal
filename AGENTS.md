# AGENTS.md — Billing Universal

## Ringkasan
Aplikasi billing ISP/internet **white-label** yang dibuat untuk DIJUAL ke pembeli (satu instalasi per
pembeli, data terpisah). Nama/logo/warna/harga/template pesan/kredensial integrasi diubah pemilik
lewat halaman **Pengaturan**.

- Folder: `billing-universal/`, entry `server.js`, port bawaan **3005** (`PORT`).
- Stack: Node 20/22 + Express 4 + EJS + SQLite (`better-sqlite3@12.9.0`) + multer. Tanpa build step.
- Publish platform: type **node**, `preserve_path_prefix: false` (hand-rolled). Semua link/aset di view
  memakai `<%= base %>` dari header `X-Public-Base-Path` (`req.BASE`, `res.locals.base`).
  `test/subpath.js` menjaga perilaku ini (14 cek).
- Pemasangan pertama lewat `/setup` (membuat admin pertama); halaman itu menutup sendiri bila sudah
  ada pengguna. Tidak ada akun bawaan.
- URL publik: https://amir88.vibecoder.co.id/billing-universal

## Aturan wajib
- Jangan menulis path absolut `/...` di view; selalu `<%= base %>/...`.
- **Setiap query yang memakai `BELUM_SQL`/`TOTAL_SQL`/`SISA_SQL` WAJIB memberi alias `t` pada tabel
  tagihan** (`FROM tagihan t`). Ever kejadian: `SELECT * FROM tagihan WHERE ... ${BELUM_SQL}` pernah
  gagal dengan `no such column: t.status` sehingga SEMUA pembayaran lewat /pembayaran/catat diam-diam
  gagal (uji lama lolos palsu karena hanya memeriksa status 302). `test/smoke.js` sekarang memeriksa
  langsung isi database (baris pembayaran, status tagihan, jumlah baris kas, alokasi).
- Uang & status tagihan HANYA diubah lewat `src/lib/tagihan.js` (jangan update `dibayar`/`status`
  langsung dari route). Fragmen SQL `BELUM_SQL`/`TOTAL_SQL`/`SISA_SQL` (alias tabel `t`) dipakai
  bersama supaya angka tunggakan konsisten.
- Angka dashboard/laporan HANYA dari `src/lib/statistik.js` (view tidak menghitung sendiri), kecuali
  chips halaman Tagihan yang dihitung dari SELURUH hasil filter (`ringkasTagihan` di route tagihan).
- Kelebihan bayar → `pelanggan.saldo`. `T.pakaiSaldo(pelangganId, user)` (tombol "Pakai Saldo
  Pelanggan" di halaman kasir) memakai saldo untuk tagihan terlama TANPA menambah baris kas/pembayaran
  baru (uangnya sudah tercatat saat pembayaran pertama) — ada uji khususnya di smoke bagian 3b.
- Satu transaksi uang = satu baris `kas` (sumber: `tagihan` | `voucher` | `topup` | `manual`).
  Baris kas non-manual tidak boleh dihapus dari halaman Kas — batalkan dari menu asalnya.
- Semua penulisan penting dicatat lewat `src/lib/audit.js` (`catat` / `sistem`).
- Bootstrap DB: schema.sql dijalankan `db.init()` saat modul `db` dimuat (penting: `audit.js`
  menyiapkan statement di tingkat atas, jadi skema harus sudah ada sebelum modul lain di-require).
  Tambah kolom baru → `db.tambahKolom(tabel, kolom, definisi)`.
- Password: scrypt (`src/lib/password.js`). Login boleh email ATAU nomor WhatsApp
  (`cariAkun()` di `src/routes/auth.js`, pencocokan nomor lewat `h.nomorSama`/`h.varianWa`).
  Pencarian nomor WA WAJIB `trim(no_wa) <> ''` (jangan pakai tanda kutip ganda di SQL — itu identifier).
- Unggahan berkas lewat `src/lib/media.js`: ada token platform → media proxy; tanpa token
  (atau `MEDIA_LOKAL=1`) → `public/unggahan/` lokal. Pemanggil mengirim `{ base: req.BASE }`.
- Portal pelanggan: `users` (role `pelanggan`) ditautkan ke `pelanggan` lewat email/nomor WA yang sama.

## MIGRASI DATABASE — aturan yang wajib dipatuhi (kejadian nyata 30 Sep 2026)
Aplikasi versi baru pernah **gagal menyala sama sekali (502) di server pengguna** dengan
`SqliteError: no such column: sumber` dari `db.exec(schema.sql)`. Sebabnya: `schema.sql` membuat
`CREATE INDEX idx_sesi_sumber_status ON sesi(sumber, status)`, sedangkan instalasi LAMA sudah punya
tabel `sesi` tanpa kolom `sumber` — `CREATE TABLE IF NOT EXISTS` tidak mengubah tabel lama, dan
definisi index dijalankan SEBELUM `migrasi()` menambahkan kolomnya.

Aturan (jangan dilanggar):
1. **Kolom baru**: tulis di `CREATE TABLE` (untuk instalasi baru) **DAN** tambahkan lewat
   `tambahKolom()` di `migrasi()` (untuk instalasi lama).
2. **Index/trigger/view yang memakai kolom baru WAJIB dibuat di `migrasi()` SETELAH `tambahKolom`**,
   tidak di `schema.sql`. Di `schema.sql` hanya index untuk kolom yang sudah ada sejak versi 1.
3. `migrasi()` harus idempoten (aman dijalankan tiap boot) dan **tidak boleh** menghapus/menimpa data.
4. Uji: **`npm run test:migrasi`** (`test/migrasi.js`) — membangun database dari
   `test/skema-v1.sql` (SKEMA VERSI 1 YANG DIBEKUKAN; jangan diubah, jangan dipakai aplikasi),
   mengisi data contoh, menjalankan `db.init()` seperti saat boot, lalu memeriksa kolom/index
   terbentuk, **data lama utuh**, modul (settings/router-sync/tagihan) tetap jalan, dan `init()`
   berulang tidak menduplikasi apa pun. Tambahkan kolom baru → uji ini otomatis ikut menguji
   jalur upgrade dari v1.
- Karena kegagalan seperti itu terjadi SEBELUM server mendengarkan port, tidak ada apa pun di console
  platform yang bisa dibaca: `server.js` menulis jejak boot + kesalahan ke **`data/aplikasi.log`**
  (`catatLog()`, dipanggil SEBELUM require modul aplikasi lain, plus `uncaughtException`/
  `unhandledRejection`). Kalau aplikasi published 502/404 tanpa penjelasan: periksa berkas itu
  lebih dulu. Jangan hapus mekanisme ini.
- Pelajaran proses: setelah mengubah skema, JANGAN hanya menguji dari database baru (/tmp kosong
  selalu lolos). Uji juga di atas SALINAN database lama/pengguna (`cp data/billing.db{,-wal,-shm}`)
  karena di platform folder aplikasi = folder produksi.

## Gotcha yang sudah kena (jangan diulang)
- **Bootstrap DB sebelum modul lain**: `audit.js` `db.prepare(...)` di tingkat atas pernah gagal
  (`no such table: log_aktivitas`) karena `db.init()` baru dipanggil di `server.js`. Sekarang
  `db.js` memanggil `init()` saat dimuat.
- **Overflow di HP**: `repeat(auto-fit, minmax(210px,1fr))` pada `.form-dua`/`.form-tiga` + lebar
  bawaan elemen `<input>` membuat kolom grid melebar (pernah 461px di layar 390px). Perbaikannya:
  `min-width: 0` untuk anak grid & elemen form (`input,select,textarea,button{min-width:0}`),
  plus `.grid-2/.grid-3/.grid-4/.stat { grid-template-columns: 1fr }` di `@media (max-width:640px)`.
- **Tabel lebar**: bungkus dengan `.bungkus-tabel` (`overflow-x:auto`); jangan biarkan tabel melebarkan
  halaman, dan jangan memberi `display:block/flex` pada `<td>` (kolom jadi tidak sejajar judulnya).
- **Rincian label-nilai** memakai `.rincian` + `.rincian-baris` dengan **flex** (BUKAN grid) —
  `display:grid` diabaikan browser/WebView lama sehingga label-nilai turun baris.
- **API laporan sesi**: urutan parameter SQL saat menutup sesi pernah tertukar (param dimasukkan
  sebelum klausa `nas_id`) — susun `where`/`param` berpasangan. Sesi ditutup bila username tidak ada
  di laporan (`req.body.sesi` array = laporan penuh; opsional dibatasi ke satu NAS).
- **Playwright**: dibatasi 1 tab per browser instance. Di `test/visual.js` jangan buka halaman baru —
  pakai `context().clearCookies()` + navigasi ulang ke `/login`. Menutup sidebar di HP: klik pada
  koordinat (mis. `mouse.click(360,500)`), bukan `click('.lapis-menu')` (tertutup sidebar).
- **Menutup sesi/NAS tidak memutus pelanggan** di router — pesan sukses harus menyebut hal ini.

## Tampilan (jangan diubah tanpa permintaan)
Dashboard dibuat menyerupai contoh layar yang dikirim user: sidebar terang, topbar (jam server +
pencarian invoice), 4 kartu tint (Pendapatan Hari Ini / Voucher / Billing / Reseller), panel
Billing Bulanan – PPPoE – Hotspot – Integrasi, lalu Kesehatan NAS – Log Audit – Transaksi Terbaru,
dan Monitor Trafik (canvas, digambar `public/js/app.js` dari `data-nilai`).
`test/visual.js` mengunci: 4 kartu dengan warna tint berbeda, urutan panel, jarak antar kartu ≥16px,
sidebar putih, tidak ada geser samping di 320/390/768px, sel tabel sejajar judul, rincian sebaris.

## Integrasi MikroTik API (permintaan user 30 Sep 2026)
Permintaan user: (1) akun PPPoE yang dibuat/diubah di aplikasi otomatis jadi PPP secret di router
(username, password, profil, komentar), (2) Paket Internet sekaligus jadi profil PPP + rate limit,
(3) status online/offline ditarik LANGSUNG dari router lewat API (tanpa skrip/token).

- `src/lib/mikrotik.js` = klien protokol API RouterOS (biner, 8728). Baca **dan tulis**:
  `print/add/set/remove` generic (`klien.add(jalur, properti)`, `klien.set(jalur, id, properti)`,
  `klien.hapus(jalur, id)`), plus `daftarSecret/daftarProfil/sesiPppAktif/kesehatan`,
  `kredensial()`, `bukaKlien()`, `denganKlien()`, `rateLimit()`, `uptimeKeDetik()`.
- `src/lib/router-sync.js` = SATU-SATUNYA tempat yang boleh menulis ke router:
  `tulisProfil(paket)` · `tulisSecret(akun)` · `hapusSecret(akun)` · `tarikSesi()` ·
  `tutupSesiRouterBasi()` · `sinkronSemua()` · `setelahSimpan(jenis, data)` · `setelahHapus(akun)` ·
  `bandingkan()` · `status()`. Jangan menulis SQL `sesi` dari route untuk data router.
- `src/lib/router-jadwal.js` = penjadwal penarikan sesi (`aturUlang()` dipanggil `server.js` saat start
  DAN `routes/pengaturan.js` setiap kali bagian `router` disimpan → jeda langsung berlaku tanpa restart).
  Timer `unref()`, dijaga `sedangJalan`.
- **Arah sinkron SATU ARAH (aplikasi → router)** — keputusan user. Router adalah tempat CPE mengambil
  kredensial; menarik password dari router bisa memutus pelanggan. Jangan menambahkan penarikan secret.
- Hook: `routes/jaringan.js` (simpan akun → `setelahSimpan('secret')`, hapus akun → `setelahHapus`
  hanya bila checkbox `hapus_di_router`) dan `routes/paket.js` (simpan paket → `setelahSimpan('paket')`).
  **Kegagalan router TIDAK boleh menggagalkan penyimpanan** — selalu flash pesan "tersimpan, tetapi
  router belum tersinkron: …" dan catat ke log.
- Kolom baru: `nas.port` (8728) · `pppoe_akun.router_id/sinkron_at/sinkron_pesan` · `paket.router_id/sinkron_at`
  · `sesi.sumber` (`router` | `lapor` | `manual`). Kunci pengaturan: `mikrotik_nas_id`,
  `router_sinkron_aktif`, `router_sesi_otomatis`, `router_sesi_interval`, `router_sesi_basi_menit`,
  `router_hasil`, `router_gagal`, `router_gagal_beruntun`, `router_terakhir_sukses`, `router_terakhir_coba`.
- **Kredensial diambil dari tabel `nas`** (NAS terpilih → host yang cocok → NAS mikrotik aktif pertama),
  baru jatuh ke isian Pengaturan `mikrotik_host/user/password`. Jangan menduplikasi sandi router.
- **`sesi.sumber` mencegah dua jalur saling menutup**: penarikan router hanya membuka/menutup baris
  ber-`sumber='router'`; API `/api/sesi/lapor` hanya menyentuh `sumber='lapor'`; input manual `manual`.
- **Pengaman anti "pelanggan mendadak offline"**: kegagalan penarikan TIDAK menutup sesi. Sesi hanya
  ditutup oleh penarikan yang BERHASIL, atau oleh `tutupSesiRouterBasi()` setelah ≥3 kegagalan
  beruntun DAN lewat tenggang (bawaan 15 menit). Penarikan gagal juga hanya menutup bila tenggang
  benar-benar terlampaui (dicek dengan SELECT dulu supaya tidak ada penulisan sia-sia).
- Rate limit: `mk.rateLimit()` menerima `10 Mbps`/`10M`/`10M/5M`/`512 kbps`; teks ngawur → `null`
  dan properti `rate-limit` TIDAK dikirim (jangan kirim nilai kosong — bisa mengunci pelanggan).
- Gotcha protokol yang sudah kena (jangan diulang): (1) handler socket `data` TIDAK boleh dijaga flag
  "koneksi settle"; (2) `keObjek()` harus mempertahankan titik (`.tag`); (3) `.proplist` yang ditolak
  router diulang tanpa proplist; (4) router tiruan WAJIB mengirim `!trap` **lalu** `!done` pada galat —
  tanpa `!done` klien menunggu sampai timeout (uji pernah macet 5 detik karena ini).
- `audit.catat()` harus tahan dipanggil dengan req palsu (`{ user }`) — pernah melempar
  `Cannot read properties of undefined (reading 'x-forwarded-for')` dari modul latar.
- Halaman baru: `views/jaringan/pppoe-bandingkan.ejs` (`GET /pppoe/bandingkan`), panel "Sinkron API
  MikroTik" di `/nas`, kolom **Router** di `/pppoe`, kolom **Profil Router** di `/paket`, kolom
  **Sumber** + tombol "Tarik dari Router" di `/sesi`, kartu "Sinkron ke Router MikroTik" di
  Pengaturan → Integrasi. Rute: `/pppoe/sinkron-router`, `/pppoe/uji-router`, `/sesi/tarik-router`,
  `/sesi/tutup-basi`, `/pengaturan/router-uji|router-sinkron|router-tarik-sesi`.
  `tulisProfil`/`tulisSecret` menerima `{ daftar }` (daftar profil/secret yang sudah dibaca) supaya
  sinkron massal tidak membaca seluruh daftar berulang kali (O(n²) → O(n)).
  **Judul kolom tabel dirender HURUF BESAR lewat CSS** → uji tampilan harus membandingkan
  tanpa membedakan besar/kecil (pernah gagal palsu karena `innerText` mengembalikan 'ROUTER').
- `mikrotik_nas_id` ikut di `BAGIAN.router` di `routes/pengaturan.js` (select NAS ada di form bagian
  router) — pernah tidak tersimpan karena hanya terdaftar di bagian `integrasi`.
- **Hook di jalur lain (jangan dilewatkan):** akun PPPoE juga dibuat/diubah dari
  `routes/pelanggan.js` — form Tambah Member (`pppoe_buat`), import CSV (`pppoe_username`),
  ubah member, dan tombol Isolir. Semua jalur itu memanggil
  `RouterSync.sinkronAkunPelanggan(pelangganId)` (atau `sinkronSemua({paket:false})` sekali untuk
  import). Tanpa hook ini, akun yang dibuat lewat form Member TIDAK pernah muncul di router —
  ini benar-benar terjadi saat pertama kali fitur dibuat (8 pelanggan dibuat, 0 secret).
- Status pelanggan → status akun PPPoE memakai TIGA nilai (aktif/isolir/nonaktif) di satu blok:
  `nonaktif` menonaktifkan akun (→ `disabled=yes` di router), `isolir` TIDAK menonaktifkan
  (isolir di aplikasi ini bukan memutus koneksi), `aktif` mengembalikan dari keduanya.
  Tombol saklar Isolir: `status === 'aktif' ? 'isolir' : 'aktif'` (label view harus sama aturannya).
- **BUG NYATA yang ditemukan uji router (sudah diperbaiki): `h.bacaCsv()` dulu mengembalikan baris
  sebagai ARRAY, padahal rute import membacanya sebagai objek (`h.pilih(b,'nama')`)** → seluruh
  import pelanggan CSV diam-diam menolak semua baris ("Nama kosong") sejak awal. Sekarang
  `bacaCsv()` mengembalikan `baris` = array OBJEK berjudul kolom (plus `barisArray` bila urutan
  kolom asli dibutuhkan). Jangan dikembalikan ke array.
- Uji: **`npm run test:router`** (`test/router.js`, 73 cek) memakai router TIRUAN
  `test/mock-routeros.js` yang melayani protokol API asli (termasuk menolak `.proplist` untuk
  menguji jalur cadangan). Ditambah `test/smoke.js` bagian **8b** (lewat HTTP: NAS, pengaturan,
  uji koneksi, akun→secret, paket→profil, tarik sesi, bandingkan, router mati) dan `test/visual.js`
  bagian 3b (kartu & tombol di 3 halaman). Panduan pembeli: `docs/INTEGRASI-MIKROTIK.md`.

## LISENSI APLIKASI (jual tahunan ke pembeli) — 30 Sep 2026
Permintaan user: pembeli membayar **Rp 200.000/tahun**, pemilik membuatkan akun untuk tiap pembeli
(datanya tidak boleh tercampur), bila masa berlaku habis pembeli bisa memperpanjang, **login
diblokir** saat habis (hanya halaman "akun berakhir"), perpanjangan lewat **payment gateway →
aktif otomatis**, dan model **dua-duanya** (terpusat + pasang-sendiri).

Yang sudah jadi (Tahap 1 — fondasi kedua model):
- `src/lib/lisensi.js` — dua sisi dalam satu modul:
  * **pemilik** (server lisensi): `terbitkan` (kode `LIS-XXXX-XXXX-XXXX`), `perpanjang`, `setStatus`,
    `lepasSidik`, `daftarTerbit`, `ringkasPemilik`, `periksaUntukAktivasi` (mengikat `sidik` instalasi),
    `balasanApi` (+ `tanda` HMAC-SHA256 sebagai nota).
  * **pembeli** (instalasi berlisensi): `status()` (dipakai penjaga), `aktifkan`, `hubungiServer`,
    `sidikApp()` (sha256 hostname+path DB+sidik_instalasi → satu kode satu instalasi), `simpanHasil`.
- `src/middleware/lisensi.js` → `penjagaLisensi` dipasang di `server.js` SETELAH static & SEBELUM rute.
  Saat `perluKunci`: semua permintaan dijawab **HTTP 402** + view `lisensi/berakhir` (mandiri).
  **`/login` SENGAJA tidak masuk daftar bebas** (permintaan user: "login diblokir") — yang bebas hanya
  yang perlu untuk memperpanjang (statis, `/lisensi`, `/lisensi-bayar`, `/api/lisensi`, `/api/sesi`,
  `/callback`, `/logout`, `/setup`).
- **Aturan masa tenggang (pernah salah, jangan diulang):** tenggang HANYA berlaku bila server lisensi
  BELUM berhasil dihubungi **hari ini** (`lisensi_cek_terakhir` ≠ hari ini). Kalau server menjawab
  "sudah habis", aplikasi harus **langsung terkunci** — sebelumnya tenggang menunda penguncian
  sehingga lisensi kedaluwarsa masih bisa dipakai (ketahuan oleh `test/lisensi.js` bagian 6).
- `src/lib/gateway.js` — transaksi + verifikasi callback Tripay/Duitku + mode `uji`
  (tanpa gateway sungguhan, ada tombol "Tandai lunas" untuk catatan manual). Rumus tanda tangan:
  Tripay buat transaksi `HMAC_SHA256(privateKey, merchantCode+merchantRef+amount)`, callback =
  HMAC badan **mentah** (header `X-Callback-Signature`); Duitku inquiry
  `HMAC_SHA256(merchantCode+merchantOrderId+paymentAmount)`, callback
  `MD5(merchantCode+amount+merchantOrderId+apiKey)`.
- **GOTCHA: badan mentah untuk callback WAJIB diambil lewat opsi `verify` parser**
  (`express.urlencoded/json({ verify: simpanMentah })`), bukan middleware `req.on('data')` terpisah —
  parser sudah menghabiskan stream sehingga middleware itu tidak pernah menerima data dan
  **permintaan callback menggantung selamanya** (test/lisensi.js sempat macet 5 menit karena ini).
- Rute (`src/routes/lisensi.js`): `/lisensi` (status+aktivasi+pengaturan mode), `/lisensi-berakhir`,
  `/lisensi-bayar` (+`/buat`, `/lunas`, `/selesai`), `/pemilik` (+`terbit`, `:id/perpanjang|status|lepas`),
  API `/api/lisensi/daftar|cek`, callback `/callback/tripay|duitku` (idempoten lewat `selesaikan()`).
  Rute `/lisensi` LAMA di `routes/pengguna.js` sudah DIHAPUS (digantikan) — jangan dihidupkan lagi.
- Peran baru **`pemilik`**: hanya melihat Panel Pemilik (menu khusus, `src/lib/menu.js` keluar lebih awal)
  dan tidak melihat data ISP. `requireRole` memperlakukan `admin` ↔ `pemilik` setara untuk halaman lisensi.
- Kunci pengaturan: `lisensi_mode` (**mati** bawaan → tidak mengunci apa pun), `lisensi_kode`,
  `lisensi_url`, `lisensi_berlaku_sampai`, `lisensi_cek_terakhir`, `lisensi_nama_pembeli`, `lisensi_pesan`,
  `lisensi_secret`, `sidik_instalasi`, `lisensi_harga`, `lisensi_masa_bulan`, `lisensi_tenggang_hari`.
- Tabel: `lisensi_terbit` (1 baris per pembeli, `sidik` mengikat instalasi) & `lisensi_bayar`
  (tagihan perpanjangan). Keduanya TABEL BARU → aman ditulis di `schema.sql` (tidak melanggar aturan
  migrasi: index-nya memakai kolom tabel yang baru dibuat, bukan kolom baru di tabel lama).
- Uji: **`npm run test:lisensi`** (`test/lisensi.js`, 45 cek) menjalankan **DUA aplikasi sekaligus**
  (server lisensi + instalasi pembeli, DB berbeda di /tmp) plus **gateway tiruan**:
  terbit → aktivasi API → terikat sidik → halaman terkunci saat habis (termasuk `/login`) → tagihan
  gateway (tanda tangan dihitung ulang di luar aplikasi) → callback (tanda tangan salah ditolak,
  callback berulang idempoten) → pembeli terbuka lagi → nonaktif/lepas sidik → masa tenggang saat
  server mati → mode `mati`/`pemilik` tidak terkunci.
- **GOTCHA yang ketahuan dari aplikasi LIVE (bukan dari uji):** `/lisensi` dan `/lisensi-bayar`
  dijawab 500 untuk pengunjung **tanpa login** karena `views/partials/kepala.ejs` (layout) memakai
  `user.nama`/`user.role` tanpa penjagaan. Padahal justru halaman itulah yang dibutuhkan saat login
  diblokir. Kepala layout sekarang tahan pengunjung anonim (menampilkan tombol "Masuk", menyembunyikan
  kolom cari) dan semua `user.*` di halaman lisensi dijaga `user &&`. **Aturan umum: halaman yang
  masuk daftar BEBAS penjaga lisensi WAJIB bisa dirender tanpa sesi login.** `test/lisensi.js`
  bagian 4b mengujinya dengan klien tanpa cookie (selalu tambahkan uji seperti ini bila menambah
  halaman publik baru).
- Panduan penjual: `docs/JUAL-LISENSI.md`. **Catatan jujur yang harus tetap disampaikan:** lisensi
  berjalan di server pembeli sehingga bisa dilewati pembeli teknis (keadilan pemakaian, bukan DRM);
  model terpusat lebih kuat karena pembeli tidak memegang salinan aplikasinya.

## MODE UJI COBA + PEMBARUAN DARI GIT (10 Des 2026)
Permintaan user: pembeli memasang lewat **`git clone` dari repo publik**, aplikasi harus
**meminta kode lisensi** yang diterbitkan di aplikasi ini, dan pembaruan cukup **satu tombol
di aplikasi** (tarik dari GitHub). Semua sudah jadi — rincian di bawah.

### Instalasi MILIK PENJUAL SENDIRI = otomatis dianggap berlisensi (14 Des 2026)
Keluhan pemilik aplikasi: *"kenapa pemilik masih ada tampilan uji coba?"* — server kantornya
juga hasil `git clone`, jadi berjalan mode `uji`, menampilkan bilah uji coba, dan akhirnya
terkunci. Sekarang `Lisensi.milikSendiri()` menentukan instalasi itu milik penjual sendiri dan
`status()` mengembalikan `mode:'pemilik', keadaan:'mati'` → **tanpa bilah uji coba, tanpa kunci**.

Tanda "milik sendiri" (otomatis): pengaturan `lisensi_milik_sendiri = '1'` (sakelar satu klik di
`/lisensi`), ATAU ada akun ber-peran `pemilik`, ATAU sudah ada lisensi yang diterbitkan
(`lisensi_terbit`). Tabel `pembeli` **sengaja TIDAK dipakai** sebagai tanda —
`test/uji-coba.js` (§6) memastikan instalasi yang punya pembeli terpusat tetap terkunci.

**Kenapa sakelar, bukan "semua akun admin bebas uji coba"**: di setiap clone pembeli akun
pertamanya juga admin. Kalau admin otomatis bebas, tidak ada pembeli yang pernah ditagih lisensi.
Jadi kebebasan di tingkat INSTALASI, bukan per akun. Instalasi pembeli: biarkan tidak dicentang.
Bilah lisensi di `views/partials/kepala.ejs` juga tidak tampil untuk peran `pemilik`.

### Mode uji coba (`lisensi_mode = 'uji'`, BAWAAN untuk instalasi baru)
- `DEFAULT.lisensi_mode` di `src/lib/settings.js` = **`uji`** (dulu `mati`). Ini **aman** untuk
  instalasi lama: nilai `pengaturan` tersimpan per database, jadi instalasi yang sudah ada
  (penjual/pembeli lama) tetap memakai nilaianya sendiri (`mati`/`pemilik`/`pembeli`).
  **Jangan** mengembalikan bawaan ke `mati` — dengan begitu clone baru bebas tanpa lisensi.
- `lisensi_uji_hari` (bawaan 14, bisa diubah di `/lisensi`) & `lisensi_uji_mulai`.
  Mulai dicatat **sekali** oleh `Lisensi.pastikanUjiCoba()` saat boot (`server.js`, setelah `set.seed()`).
- `status()`: mode `uji` tanpa kode → `uji_coba` (perluKunci **false**, sisa hari) lalu
  `uji_berakhir` (perluKunci **true**). Kunci = HTTP 402 halaman `lisensi/berakhir`,
  `/login` ikut terkunci, yang bebas hanya `/lisensi*`, `/lisensi-bayar`, statis, `/setup`, `/logout`.
- **Aktivasi TIDAK boleh memindahkan mode sebelum berhasil** (`aktifkan()`). Dulu mode diset
  `pembeli` lebih dulu; akibatnya salah ketik kode/alamat server langsung mengunci instalasi
  yang sedang uji coba. Sekarang `lisensi_mode` baru diubah setelah server lisensi menjawab OK.
- Alamat server lisensi bawaan = `https://amir88.vibecoder.co.id/billing-universal`
  (`lisensi_url`), bisa diubah pembeli di halaman lisensi (`POST /lisensi/aktifkan` menerima `server`).
- Database pembeli terpusat (`/t/<kode>`) **tidak** ikut aturan ini: `status()` mengembalikan
  `mati`/`terpusat` bila `db.kodeAktif() !== 'utama'` — masa berlakunya tetap dijaga `tenant.penjaga`.
- Halaman terkunci (`views/lisensi/berakhir.ejs`) punya **form aktivasi sendiri** (kode + alamat
  server) karena login ikut terkunci. Jangan hapus; `test/uji-coba.js` menjaganya.
- Bilah status lisensi ringkas ada di `views/partials/kepala.ejs` (`.bilah-lisensi`, satu baris,
  bukan kartu). Tampil saat `uji_coba`/`segera_berakhir`/`tenggang` saja.

### Pembaruan satu klik dari Git (`src/lib/pembaruan.js`)
- Tombol ada di **Pengaturan → bagian Sistem** (rute `POST /pengaturan/pembaruan/{cek,tarik,mulai-ulang}`,
  admin saja). Perintah **tetap**: `git -c safe.directory=<folder> fetch/pull --ff-only`,
  lalu `npm install --omit=dev` HANYA bila `package.json`/`package-lock.json` berubah.
  Tidak ada masukan pengguna yang masuk ke baris perintah — jangan pernah menambahkannya.
- Aturan yang dijaga: folder wajib punya `.git` **sendiri** (jangan menarik repo induk),
  `git status --porcelain --untracked-files=no` harus bersih (menolak menimpa berkas pembeli),
  `--ff-only` (riwayat bercabang = berhenti, bukan merge otomatis), `data/` diabaikan Git
  sehingga database/unggahan tidak tersentuh.
- **Mulai ulang sendiri hanya di bawah systemd** (`INVOCATION_ID` ada, `deploy/billing.service`
  memakai `Restart=always`). Tanpa itu rute menolak dan menyuruh `systemctl restart`.
- Folder publikasi di platform BUKAN repo Git → kartu menampilkan panduan `git clone`, tidak error.
- **GOTCHA NYATA (14 Des 2026, server kantor `/opt/billing`):** `git pull` TANPA mulai ulang proses
  = **view baru + `src/` lama di memori**. EJS membaca `views/*.ejs` dari disk tiap request
  (aplikasi tidak memakai view cache karena `NODE_ENV` tidak production), sedangkan modul `src/`
  sudah di-`require` saat boot. Akibatnya beranda HP error **`hp is not defined`** di
  `views/dashboard/index-hp.ejs:62` (rute lama merender view itu tanpa locals `hp`). Bukan bug kode —
  cukup **mulai ulang aplikasi** (`Pengaturan → Sistem → 🔄 Mulai ulang aplikasi`, atau
  `sudo systemctl restart billing`). Kalau setelah mulai ulang masih error, cek checkout server:
  `grep -c ringkasHp src/routes/dashboard.js` harus ≥ 1.

### Uji & catatan
- `npm run test:uji` (`test/uji-coba.js`, 33 cek): uji coba tampil → terkunci setelah habis →
  aktivasi gagal tidak memindahkan mode → aktif (mode pembeli) terbuka lagi → mode `mati`/`pemilik`
  tidak pernah terkunci → pembeli terpusat `/t/<kode>` tidak ikut terkunci.
- `npm run test:pembaruan` (`test/pembaruan.js`, 32 cek): memakai repo Git SUNGGUHAN
  (bare + kerja + clone) untuk cek, tarik, `npm install` saat manifest berubah, penolakan
  folder kotor, dan folder bukan repo.
- **GOTCHA uji `smoke.js`:** pemeriksaan tagihan memakai bulan tetap `2026-08/09/10`. Setelah
  kalender bergeser, tagihan bulan berjalan (dibuat otomatis saat member ditambahkan) menyerap
  pembayaran sehingga uji "kelebihan bayar jadi saldo" gagal padahal aplikasi benar. Sekarang
  memakai `BULAN_INI`/`BULAN_LALU`/`BULAN_DEPAN` (`bulanGeser()`). Jangan kembali ke bulan tetap.

## PAKET FITUR "SETARA WIFI-BILLING" (10 Des 2026)
Permintaan user (produk yang dijual): **WhatsApp otomatis + notifikasi**, **bayar online**, voucher,
**menu Peta** dan **menu ACS**, dan setiap menu harus berfungsi otomatis. Semua sudah jadi.

### KONEKSI PELANGGAN HANYA LEWAT API MIKROTIK (12 Des 2026 — RADIUS DIHAPUS)
Permintaan pemilik aplikasi: *"kayanya klo pake radius repot juga kita fokus ke api mikrotik saja
radius kita hapus semua ganti dengan api mikrotik saja"*. **Jangan menghidupkan RADIUS lagi** tanpa
bertanya lebih dulu.
- Dihapus seluruhnya: `src/lib/radius.js`, `mschap.js`, `radius-server.js`, `radius-tenant.js`,
  `src/routes/radius.js`, `views/jaringan/radius.ejs`, `test/radius.js`, `test/radius-tenant.js`;
  tabel `radius_log`, kolom `nas.radius_secret`/`nas.radius_aktif`, semua kunci pengaturan
  `radius_*`/`koneksi_mode`, menu RADIUS, kartu RADIUS di beranda & Pengaturan → Integrasi.
- **Database lama TIDAK diubah** (tabel `radius_log` + kolom lama dibiarkan): menghapus tabel/kolom
  di SQLite berisiko. Data itu tidak pernah dibaca lagi — jangan "membersihkannya" tanpa izin.
  Karena itu `schema.sql` (instalasi baru) tidak lagi punya `radius_log`/`radius_secret`: jangan
  menulis kode yang SELECT/INSERT ke kolom itu, akan gagal di instalasi baru.
- Yang tersisa & wajib dipakai: `src/lib/mikrotik.js` (klien protokol RouterOS biner 8728) +
  `src/lib/router-sync.js` (satu-satunya penulis ke router: `tulisProfil`, `tulisSecret`,
  `hapusSecret`, `tarikSesi`, `sinkronSemua`, `setelahSimpan`, `bandingkan`, `status`) +
  `src/lib/router-jadwal.js` (penjadwal tarik sesi). Arah secret tetap SATU ARAH (app → router).
- `router-sync.sinkronTulisAktif()` sekarang hanya melihat `router_sinkron_aktif` (tidak ada lagi
  `koneksi_mode`); `status().mode` selalu `'mikrotik'`.
- Uji yang menjaga: `npm run test:router` (73 cek, router tiruan protokol asli) + bagian 8b
  `test/smoke.js` + `test/visual.js` bagian 3b.

### WhatsApp otomatis + notifikasi
- `src/lib/wa.js` (pengiriman: log/fonnte/wablas/custom) + `src/lib/wa-otomatis.js`
  (template `%nama%`/`%bulan%`/`%nominal%`/…, antrean tabel `wa_pesan`, pengingat tunggakan harian).
- **Kejujuran wajib**: penyedia `log`/tanpa token TIDAK mengirim apa pun; status tetap `antri` dan
  UI menyediakan tautan wa.me. Jangan pernah menulis "terkirim" untuk kasus itu.
- Dedupe lewat `ref` unik (`tgh:<id>`, `byr:<ref>`, `ing:<id>:<tanggal>`), bukan cek teks.
- Hook: generate tagihan (`antreTagihanBulan`), pembayaran (`pembayaranDiterima`), bayar online.
- **JEBAKAN:** kolom tabel `wa_pesan` bernama `dikirim_at` (bukan `kirim_at`).
- `src/lib/notifikasi.js` + `/notifikasi` + lonceng di `views/partials/kepala.ejs`
  (`res.locals.notifJumlah` dipasang di `auth.globals`, bukan di setiap route).

### Bayar online pelanggan (terpisah dari gateway lisensi)
- `src/lib/gateway-bayar.js` (manual/tripay/midtrans) — **jangan dicampur** dengan `src/lib/gateway.js`
  yang khusus perpanjangan LISENSI. Kunci disimpan di `bayar_*`, bukan `gateway_*`.
- Halaman publik `/bayar` + `/bayar/t/:token`; **token = id + HMAC** (`sidik_instalasi`), bukan id
  berurutan — jangan diganti menjadi id polos.
- Callback `POST /callback/bayar/{tripay,midtrans}` di-mount **sebelum `auth.sesi` &
  penjaga lisensi** di `server.js`; `/bayar` juga masuk daftar BEBAS lisensi.
- Uang hanya masuk lewat `GB.selesaikan()` → `tagihan.bayar()` (idempoten, `status` dicek dulu).
  Jangan menambah jalur update `tagihan.dibayar` langsung.
- Verifikasi admin: `/pembayaran-online` (admin/operator; tombol lunas khusus admin).

### Peta & ACS
- `src/routes/peta.js` + `views/peta/index.ejs`: Leaflet/OSM, warna per status, klik peta untuk
  memindahkan titik. Kolom `pelanggan.lat/lng` juga bisa diisi dari form Member.
  **Layout wajib memakai `.grid-peta`** (bukan inline `grid-template-columns`) — inline style tidak
  ikut media query sehingga halaman melebar 16 px di 390 px (ketahuan `test/visual.js`).
- `src/lib/acs.js` + `src/routes/acs.js`: GenieACS NBI (`/devices`, `/devices/:id/tasks`).
  **Index SSID 1 = 2,4G, index 5 = 5G** (fakta dari user; nomor index selalu ditampilkan).
  Jangan memasang batas MINIMUM password WiFi (perangkat yang menentukan); hanya maks 64.
  "Perintah diterima" ≠ "nilai berubah" — UI meminta Refresh & memeriksa hasil.
  Tanpa `acs_url`, halaman tetap terbuka dan menjelaskan yang harus diisi (jangan 500).
- Tabel `ont` menyimpan cache perangkat + tautan pelanggan (`pelanggan.acs_serial`).

### Uji
- `npm run test:fitur` (49 cek): WA (server tiruan menerima pesan & token), peta (simpan/tolak
  koordinat), bayar online manual (token, verifikasi → tagihan lunas + kas + WA + notifikasi),
  callback Tripay (tanda tangan sah/palsu), ACS (setParameterValues index 1 & 5, reboot, sinkron, tautkan).
- `npm run test:tenant` (34 cek): multi-tenant + perpanjangan per tahun (lihat bagian di bawah).
- `npm run test:hp` (82 cek): tampilan HP gaya aplikasi (beranda kotak menu + lembar/modal);
  tampilan web dijaga tidak berubah.

### TAMPILAN HP GAYA APLIKASI (12 Des 2026 → **dirombak lagi 14 Des 2026**)
Riwayat permintaan (jangan diulang tanpa bertanya):
- 12 Des 2026: "buatkan juga tampilan HP kaya wifi billing".
- 13 Des 2026: beranda HP disederhanakan jadi **hanya kotak menu** (tab bawah & bilah atas
  dihapus, palet abu).
- **14 Des 2026 (BERLAKU SEKARANG, contoh foto aplikasi "ASA IT")**: user minta
  **"dashboard penuh saja; seperti contoh"** → keputusan 13 Des DIBATALKAN. Beranda HP kembali
  jadi dashboard penuh bergaya aplikasi + **bilah tab bawah 5 tombol dipakai lagi**, dan
  **warna diganti NAVY** ("warna ganti sesuai contoh termasuk login dan lainnya").

- **Warna merek bawaan = navy `#22354c`.** `seed()` DULU menuliskan warna bawaan lama
  (`#4f46e5`, ungu) ke database setiap instalasi, jadi mengganti `DEFAULT.warna_utama` saja
  tidak berpengaruh ke instalasi lama. Karena itu `settings.muatUlang()` memperlakukan
  `#4f46e5` sebagai "belum diatur" → memakai warna bawaan sekarang. Jangan menghapus
  normalisasi itu tanpa memikirkan instalasi lama/pembeli hasil clone.
- `public/css/hp.css` = tampilan HP; `public/css/style.css` = web. hp.css **hanya dimuat di HP**
  (`tampilan.perangkatHp(req)` dari User-Agent) + jaring pengaman untuk jendela web ≤1024px
  (`views/partials/kepala.ejs`, pola `data-hp` + `window.HP_CSS`).
- Kelas `hp-app` di `<body>` hanya dipasang bila HP **dan** sudah login
  (`res.locals.hpApp` di `middleware/auth.js`). Palet navy dipasang lewat variabel di
  `body.hp-app` (`--hp-gelap:#22354c`, `--hp-hero:#101f2e`, `--hp-terang:#eef1f6`,
  `--warna:#22354c`). Warna merek bawaan (`warna_utama` di `settings.js` + `:root` style.css)
  juga navy `#22354c` — pembeli tetap bisa menggantinya di Pengaturan.
- **Bilah atas (`.topbar`) DIHAPUS di HP** (`body.hp-app .topbar{display:none}`). Karena itu
  beranda HP punya tombol **Keluar** sendiri, dan portal pelanggan punya 3 kotak cepat.
- **Beranda HP = `views/dashboard/index-hp.ejs`** (dipilih di `routes/dashboard.js` bila
  `perangkatHp`). Susunan (mengikuti contoh):
  1. `.hp-pita` — pita navy: logo + nama aplikasi + nama pengguna/tanggal + **pemilih bulan**
     (`?bulan=YYYY-MM`, hanya berlaku di HP; web tetap bulan berjalan).
  2. `.hp-hero` — kartu PENDAPATAN navy: angka besar + Transfer/Cash + Pemasukan/Pengeluaran +
     Potensi/Lunas/Belum lunas.
  3. `.hp-judul-bagian` + `.hp-status-grid` — STATUS PELANGGAN 6 kartu (Baru, Aktif, Lunas,
     Belum lunas, Jatuh tempo, Nonaktif).
  4. `.hp-status-grid` kedua — PPPoE Online/Offline/Suspend.
  5. kotak menu SEMUA menu sidebar yang **belum** ada di bilah tab (`data-lembar`) + Keluar.
  **SEMUA angkanya dari `S.ringkasHp(bulan, resellerId)`** (`src/lib/statistik.js`) — view tidak
  menghitung sendiri. `T.ringkasBulan(bulan, resellerId)` kini menerima filter reseller dan
  mengembalikan `potensi` (nilai seluruh tagihan periode).
- **Bilah tab bawah** = `views/partials/nav-bawah-hp.ejs` (dirender di `views/partials/kaki.ejs`
  bila HP + login + bukan pelanggan). Daftar tab per peran ada di `tabHp(grup, role)`
  (`src/lib/menu.js`, maks 5) — SATU sumber, jadi tab tidak pernah menuntun ke halaman 403 dan
  beranda menyembunyikan menu yang sudah ada di tab (tidak dobel). Admin:
  Beranda/Member/Tagihan/Kas/Pengaturan. Tombol beranda mengambang `.hp-rumah` hanya untuk
  halaman yang TIDAK punya bilah tab (portal pelanggan).
- `body.hp-app` diberi `padding-bottom:88px` supaya isi tidak tertutup bilah tab.
- **Navigasi kotak menu = LEMBAR (modal), bukan pindah halaman.** Setiap kotak menu ber-atribut
  `data-lembar`; `public/js/app.js` membuat `.hp-sheet` (bilah navy + `<iframe>` penuh layar),
  `history.pushState` supaya back menutup lembar, dan `history.back()` saat ✕ ditekan. **Kenapa
  iframe**: tabel/form/peta/grafik tetap bekerja apa adanya. Halaman di dalam lembar menandai
  dirinya `html.hp-lembar-anak` lewat skrip di `<head>` (`views/partials/kepala.ejs`) — dipakai
  hp.css untuk menyembunyikan `h1/p` kepala halaman (judul sudah ada di bilah lembar) tetapi
  **tombol aksi tetap tampil**, dan menyembunyikan `.nav-hp` + `.hp-rumah` di dalam lembar.
  Jangan menambahkan parameter URL "lembar" di server: deteksi iframe di `<head> sudah cukup`.
- **Daftar kartu HP**: `views/pelanggan/index-hp.ejs` & `views/tagihan/index-hp.ejs` (data sama
  persis, tidak ada query baru). Garis kiri kartu mengikuti status. Tabel 9 kolom tetap di WEB.
- Saringan yang dipakai kartu beranda (definisi SQL sama dengan angkanya):
  `?baru=1` di `/pelanggan` (tgl_daftar bulan ini), `?status=tempo` / `?status=terlambat` di
  `/tagihan` (`T.daftar`), dan `?bulan=semua` untuk semua bulan.
- Halaman PUBLIK (login, setup, bayar, akun berakhir) memuat `views/partials/hp-css.ejs`.
  **JEBAKAN**: path include berbeda — `views/*.ejs` memakai `partials/hp-css`, sedangkan
  `views/bayar/*.ejs` & `views/lisensi/*.ejs` memakai `../partials/hp-css`. Salah satu → 500.
  Di HP halaman publik memakai latar **navy** + kartu putih (blok "Halaman publik" di hp.css).
- Uji: `npm run test:hp` (**94 cek**, 14 Des 2026) — hp.css hanya di HP, bilah atas hilang,
  5 tab bawah + tab aktif, pita/hero/6 kartu status/3 kartu PPPoE, kotak menu tanpa dobel,
  lembar terbuka & tertutup, palet navy, daftar Member/Tagihan kartu, tidak melebar di
  320/390px, dan tampilan web (sidebar, ☰, 4 kartu statistik, tanpa markup HP) tetap utuh.

### PENYEMPURNAAN TAMPILAN HP & PWA (15 Des 2026)
Permintaan user (6 poin, dari foto beranda + foto halaman Pengaturan):
1. Kartu **Lunas / Belum lunas / Jatuh tempo** di "Status pelanggan" DIHAPUS ("sudah ada") —
   angkanya memang sudah tampil di kartu PENDAPATAN (Potensi/Lunas/Belum lunas). Sisa kartu
   status: **Baru, Aktif, Nonaktif**.
2. Ukuran kartu Status pelanggan & PPPoE diperkecil (tinggi ±86px: ikon 23px, angka .92rem,
   label .48rem, padding 4/6px). Grid gap 8px.
3. **Tombol "Tambah" gaya MODAL di semua menu.** Dua mekanisme di `public/js/app.js`:
   - `a[data-lembar]` → halaman form dibuka sebagai LEMBAR iframe (dipakai Tambah Member:
     `/pelanggan/baru`). Setelah simpan (ada `.pesan-sukses` di dalam frame) lembar **menutup
     sendiri** + beranda/daftar di belakangnya dimuat ulang.
   - `a[data-modal="#form-x"]` → kartu form yang SUDAH ADA di halaman itu **dipindahkan** ke
     dalam modal `.hp-modal` (tanpa muat halaman baru), lalu dikembalikan saat modal ditutup.
     Form tetap mengirim biasa; setelah simpan halaman dimuat ulang & modal hilang.
   Tombolnya `.hp-fab` (bulat "+", kanan bawah di atas bilah tab; `body:not(.hp-app)` menyembunyikan
   sehingga markup web tidak berubah). Dipasang di: pelanggan(index-hp), paket (#form-paket),
   reseller (#form-reseller), pengguna (#form-pengguna), pppoe (#form-akun), nas (#form-nas),
   profil-hotspot (#form-profil), voucher (#form-voucher), kas (#form-kas). `body.ada-fab`
   menambah padding bawah `.konten` supaya kartu terakhir tidak tertutup tombol.
   **Halaman Member versi HP dulu memang tidak punya tombol tambah** (kepala halaman web tidak
   dipakai di HP) — sekarang ada.
4. Menu **"Profil Saya"** & tombol **Keluar** besar di beranda HP DIHAPUS (permintaan user).
   Penggantinya: tombol avatar kecil di pita (`.hp-akun`, `<details>`) berisi Profil Saya /
   Pengaturan / Keluar. Jangan hapus tombol avatar itu — tanpa itu tidak ada jalan keluar di HP.
5. **Bisa dipasang di HP (PWA)**: `manifest.webmanifest` (dihasilkan `manifestHandler` di
   `src/lib/tampilan.js`) memakai ikon berkas aplikasi sendiri 192 & 512 + maskable (DULU ikon
   512 memakai `logo_url` pembeli yang ukurannya sembarang → browser menolak memasang),
   `start_url` = `<base>/dashboard?dari=aplikasi` (di dalam `scope`), `display: standalone`.
   Service worker didaftarkan di `public/js/app.js` (HTTPS **atau** localhost). Tombol
   `[data-pasang-app]` → `window.pasangApp()`: memakai `beforeinstallprompt` bila ada, kalau
   tidak menampilkan panduan (Chrome/Safari + peringatan bila dibuka di browser dalam aplikasi
   lain). Tombolnya ada di beranda (menu "Instal HP") dan halaman Profil Saya.
   **JEBAKAN yang pernah kejadian:** halaman PUBLIK (login/setup) memuat `app.js` tanpa
   partial kaki yang mengisi `window.BASE_APP` → dulu `BASE` kosong sehingga service worker
   didaftarkan ke `/sw.js`; di subpath platform itu 404/redirect ("script resource is behind a
   redirect") dan aplikasi TIDAK BISA dipasang. Sekarang `app.js` menurunkan `BASE` dari lokasi
   skripnya sendiri (`…<base>/js/app.js`) lalu mengisi `window.BASE_APP`. Jangan menghapus
   fallback itu.
6. **Halaman Pengaturan dirapikan**: `.tab-baris` (9 pilihan bagian) jadi **grid 2 kolom**
   dengan kartu seragam tinggi 44px, aktif navy. Berlaku di ≤1024px (hp.css juga dimuat di
   jendela sempit) — layar web lebar tetap memakai tab lama.
- Uji: `npm run test:hp` (**153 cek**, 15 Des 2026) — termasuk Tambah Member lewat modal yang
  benar-benar menyimpan + lembar menutup sendiri, modal form reseller tersimpan, grid Pengaturan,
  serta manifest/ikon/service worker untuk pemasangan PWA.

### PENYEMPURNAAN HP LANJUTAN (16 Des 2026)
Permintaan user (6 poin, dari foto layar HP):
1. **Form "Tambah" tidak dobel lagi di HP.** Kartu form di bawah daftar (Akun PPPoE, Paket,
   Reseller, Pengguna, NAS, Profil Hotspot, Voucher, Kas) diberi atribut `data-form-modal`
   oleh view **hanya saat tidak `?edit=`**; `hp.css` menyembunyikannya lewat
   `body.hp-app .konten [data-form-modal]{display:none}`. Tombol "+ Tambah" di kepala halaman
   memakai `data-modal="#form-…"` (app.js memindahkan kartu ke modal). **Aturan CSS sengaja
   memakai `.konten`**: modal dipasang di `<body>`, jadi form yang dipindahkan tidak ikut
   tersembunyi. `a[data-modal]` HANYA diaktifkan saat `body.hp-app` → web tidak berubah.
   Ingat: halaman yang dirender tanpa variabel `edit` (dulu `keuangan/kas`) harus diberi
   `edit: null`, kalau tidak EJS error 500.
2. **Tombol "Instal HP" dihapus dari beranda.** Kartu pasang aplikasi tinggal di Profil Saya,
   dan **hanya muncul bila aplikasi dibuka lewat alamat aman** (`Tampilan.bisaPasang(req)`:
   HTTPS/domain atau localhost). Lewat `http://IP-lokal` browser memang tidak mengizinkan
   pemasangan, jadi ditampilkan satu baris keterangan (butuh domain/HTTPS, atau pakai
   "Tambahkan ke Layar Utama"). **Wujudnya seperti wifi-billing**: tidak menawarkan yang
   pasti gagal.
3. **Laporan digabung ke kelompok Administrasi** di beranda HP (dari Keuangan). Sidebar web
   TIDAK berubah.
4. **Kartu "Pembaruan Sistem" ditulis ulang ringkas** (Pengaturan → Sistem): judul, satu baris
   keterangan, kotak "Versi Saat Ini / Versi Terbaru", satu baris status, dua tombol
   (Periksa Update / Update Sekarang). Detail teknis (folder, remote, cabang, komit terakhir,
   waktu cek, penjelasan git pull) DIHAPUS. `pembaruan.info()` kini menyertakan `komitRemote`,
   `cek()` menyertakan `komitTerbaru`; route menyimpan `pembaruan_komit_terbaru` &
   `pembaruan_ketinggalan`, dan menandai `pembaruan_perlu_mulai_ulang` setelah tarik berhasil.
   Tombol "Update Sekarang" SELALU tampil (dinonaktifkan bila `bisaTarik` false).
5. **NAS: bagian "Lapor Sesi dari Router (API)" dihapus** dari halaman (endpoint
   `POST /api/sesi/lapor` tetap ada karena dipakai uji/skrip router, hanya UI-nya hilang).
- Uji: `npm run test:hp` (**185 cek**, 16 Des 2026) — termasuk form tidak dobel, `data-modal`,
  NAS tanpa Lapor Sesi, kartu pembaruan ringkas, dan `bisaPasang()` (HTTPS vs IP lokal).

### PERPANJANGAN AKUN TENANT (10 Des 2026)
Pertanyaan user: "satu server, multi tenant, akun tenant perpanjang per tahun — bisa?" Bisa, dan
INI yang semula rusak lalu diperbaiki (jangan diulang):
- `/lisensi-bayar` & `/lisensi-bayar/buat` dulu membaca kredensial payment gateway dari database
  PEMBELI (kosong) saat dibuka di `/t/<kode>/…`, sehingga tagihan tidak pernah dibuat. Sekarang
  rute `/lisensi-bayar*` dan `/callback*` dipaksa berjalan di konteks DATABASE UTAMA
  (`router.use(JALUR_UTAMA, konteksUtama)` di `routes/lisensi.js`). Jangan hapus middleware itu.
- Kode akun di halaman perpanjangan otomatis diambil dari `req.tenant.kode` (dulu kosong → form mati).
- Alamat callback gateway LISENSI di `server.js` membuang awalan pembeli (`req.baseTambahan`) supaya
  webhook masuk konteks utama dan tanda tangannya diverifikasi dengan kunci penyedia.
- Harga/masa perpanjangan memakai baris `pembeli` (bukan bawaan settings database tenant).
- Halaman terkunci akun terpusat menampilkan tombol **Perpanjang sekarang** (tanpa form aktivasi
  kode — akun terpusat tidak memakai kode lisensi); `/lisensi` akun tenant menampilkan sisa hari +
  tombol perpanjang.
- `test/visual.js` sekarang memuat semua halaman baru (390 px) + halaman publik `/bayar`.

## SERVER LISENSI TERPISAH + RAPIAN PENGATURAN (17 Des 2026)

Permintaan user (4 poin):
1. Kartu **Payment Gateway** di Pengaturan → Integrasi dipindah ke **Pembayaran Online** dengan judul
   **"Pembayaran Online – Perpanjangan Lisensi"**.
2. Kartu **Cadangan & Pemeliharaan** (Pengaturan → Sistem) **dihapus seluruhnya** (cadangan database,
   pemasangan ulang, catatan Node). Kartu "Informasi Sistem" kini memakai `.grid` selebar halaman.
3. Di HP, menu **Paket Internet** & **Voucher Hotspot** tidak punya tombol Tambah.
4. **Alamat server lisensi dipisah** ke aplikasi sendiri (`lisensi-7x4q/`, lihat AGENTS.md root
   workspace) dan **tidak boleh tampil** di aplikasi pembeli.

Yang dikerjakan & jangan diulang:

### 1. Payment Gateway lisensi pindah tab
- Form kartu itu TETAP mengirim `<input type="hidden" name="bagian" value="integrasi">` karena kunci
  `gateway_*` disimpan oleh handler bagian `integrasi` (`BAGIAN.integrasi` di `src/routes/pengaturan.js`).
  Memindahkan tampilannya tidak boleh mengubah `bagian` — kalau diubah ke `bayar`, semua isian gateway
  lisensi diam-diam tidak tersimpan.
- Blok **Token API laporan sesi** yang dulu menumpang di kartu gateway sekarang jadi kartu sendiri
  "Token API Laporan Sesi" di tab Integrasi (rute `POST /pengaturan/token-baru` tidak berubah).
- Jangan mencampur `gateway_*` (biaya LISENSI, milik penjual) dengan `bayar_*` (pembayaran pelanggan
  ISP di halaman `/bayar`). Dua-duanya ada di tab Pembayaran Online dan diberi keterangan tegas.

### 2. Cadangan & Pemeliharaan dihapus
- Yang tetap ada: kartu Informasi Sistem + kartu Pembaruan Sistem. Panduan `sqlite3 .backup` /
  `npm install --omit=dev` pindah ke `docs/PASANG-SERVER.md` (sudah ada) — jangan dihidupkan lagi
  di halaman Pengaturan tanpa diminta.

### 3. Tombol Tambah di HP untuk Paket & Voucher (bug nyata)
- Sebabnya: `hp.css` punya `html.hp-lembar-anak .hp-fab { display: none }`. Menu Paket Internet,
  Voucher Hotspot, Reseller, Pengguna, NAS, Profil Hotspot, dan Kas **selalu** dibuka sebagai LEMBAR
  (iframe) dari beranda HP, jadi seluruh tombol "+ Tambah" hilang di HP — padahal di web/`?edit=`
  semuanya normal.
- Perbaikannya: aturan itu diganti menjadi hanya **memindahkan posisi**
  (`bottom: calc(16px + env(safe-area-inset-bottom, 0px))`, karena di lembar tidak ada bilah tab).
  Jangan mengembalikannya ke `display:none`. Dijaga `test/hp.js` bagian **2a** (Paket & Voucher:
  tombol terlihat, ditekan membuka modal form).

### 4. Server lisensi terpisah (`lisensi-7x4q/`)
- Aplikasi sendiri (Node+Express+SQLite, publish slug `lisensi-7x4q`, alamat
  `https://amir88.vibecoder.co.id/lisensi-7x4q`). Panel pemilik: sandi sekali di `/awal`, terbitkan
  kode, perpanjang, aktif/nonaktif, lepas sidik, tandai lunas, pengaturan harga + gateway.
- Protokol pembeli TETAP sama: `POST /api/lisensi/daftar|cek` → `{ok,kode,pemilik,paket,aktif,
  sampai,sisa_hari,pesan,tanda}` (dibaca `balasanApi` di `src/lib/lisensi.js`).
- `DEFAULT.lisensi_url` sekarang `https://amir88.vibecoder.co.id/lisensi-7x4q`. Instalasi LAMA tidak
  terpengaruh (nilai tersimpan per database) — alamat lama masih jalan karena rute server-lisensi
  versi aplikasi ini belum dihapus.
- **Alamat tidak ditampilkan ke pembeli**: chip "Server lisensi" hanya dirender untuk peran `pemilik`;
  isian alamat di `/lisensi` dan halaman terkunci dikirim **kosong** (placeholder "biarkan kosong").
  `POST /lisensi/simpan` karena itu TIDAK menimpa `lisensi_url` dengan string kosong — hanya menulis
  bila ada isi, atau bila centang `lisensi_url_kosong=1` (khusus pemilik). Jangan mengubah ini menjadi
  `lisensi_url: req.body.lisensi_url` polos: mengosongkan kolom akan menghapus alamat yang benar.
- **Perpanjangan tanpa membocorkan alamat**: `pakaiServerLisensi(req)` = mode `pembeli` + bukan tenant
  + `lisensi_url` ada. Bila true:
  * `GET /lisensi-bayar` merender `views/lisensi/perpanjang.ejs` (halaman LOKAL),
  * `POST /lisensi-bayar/buat` memanggil `Lisensi.perpanjangLewatServer()` →
    `POST {lisensi_url}/api/bayar/buat` (server-ke-server), lalu mengalihkan browser ke tautan
    gateway (bukan ke server lisensi),
  * `GET /lisensi-bayar/selesai` mengambil status via `Lisensi.statusTagihanServer()` →
    `POST {lisensi_url}/api/bayar/status`.
  `urlPerpanjang()` selalu halaman lokal. Jangan mengembalikan tautan langsung ke `lisensi_url`.
- Uji gabungan dua aplikasi: **`npm run test:lisensi-server`** (`test/lisensi-server.js`, 23 cek) —
  aktivasi nyata ke server lisensi terpisah, memastikan alamat TIDAK muncul di `/lisensi` maupun
  `/lisensi-bayar`, tagihan dibuat lewat API, status "menunggu" → "berhasil" setelah penjual menandai
  lunas. Jalankan bersama uji lain (`test:semua` sudah memasukkannya).

## PANEL PEMILIK + MODEL TERPUSAT DIHAPUS (17 Des 2026) — BACA INI SEBELUM MENAMBAH FITUR LISENSI

Permintaan user: **"Hapus SEMUA (jual lisensi + pembeli terpusat)"** dan **"hapus akun `pemilik`
sama sekali supaya terpusat di aplikasi lisensi"**. Aplikasi ini sekarang **hanya sisi pembeli**:
setiap pembeli memasang sendiri lewat `git clone`, dan penerbitan/perpanjangan lisensi dikelola
aplikasi terpisah `lisensi-7x4q` (lihat bagian "SERVER LISENSI TERPISAH" di atas).

Yang DIHAPUS (jangan dihidupkan kembali tanpa bertanya):
- `views/lisensi/pemilik.ejs` + seluruh rute `/pemilik*` (terbit, perpanjang, status, lepas sidik,
  dan **pembeli terpusat** `/pemilik/pembeli*`). `GET /pemilik` sekarang 404.
- Menu **Panel Pemilik** (sidebar, beranda HP, tombol di halaman Lisensi) dan tab HP `pemilik`.
- Peran **`pemilik`**: dari `ROLE` di `src/routes/pengguna.js`, dari `requireRole` (`admin`↔`pemilik`
  tidak lagi setara), dari `menu.js`, dari view mana pun. Form pengguna menolak/menurunkan peran itu.
- Mode lisensi **`pemilik`** (aplikasi ini jadi server lisensi): `MODE` di `src/lib/lisensi.js`
  sekarang `['uji','mati','pembeli']`. Nilai lama `'pemilik'` diperlakukan `'mati'` (tanpa kunci).
- Sisi penjual di `src/lib/lisensi.js` (`terbitkan`, `perpanjang`, `setStatus`, `lepasSidik`,
  `daftarTerbit`, `ambilKode`, `ringkasPemilik`, `periksaUntukAktivasi`, `balasanApi`, `tanda`,
  `kodeLisensi`) **dan** seluruh berkas `src/lib/gateway.js` (gateway lisensi) — sudah tidak ada.
- Rute penjualan lokal: `/lisensi-bayar/buat` (cabang lokal), `/lisensi-bayar/lunas`,
  `/callback/tripay|duitku` (lisensi), fungsi `selesaikan()`, dan view `lisensi/bayar.ejs`.
  `/lisensi-bayar` kini **hanya** halaman pembeli (+ API server-ke-server); bila `lisensi_url`
  kosong atau mode bukan `pembeli` → dialihkan ke `/lisensi` dengan pesan "diatur penjual".
- **Model terpusat `/t/<kode>`**: `src/middleware/tenant.js` dihapus, mount di `server.js` hilang,
  `hitungBase()` tidak menambahkan awalan pembeli lagi. `/t/<kode>/...` sekarang 404. Berkas DB
  lama di `data/pembeli/` **sengaja tidak dihapus** (data pengguna) — hanya tidak dipakai.

Migrasi WAJIB (ada di `skemaHandle()` `src/db.js`, idempoten, URUTAN JANGAN DIBALIK):
1. bila ada akun `role='pemilik'` → tulis `lisensi_milik_sendiri='1'` (supaya server kantor penjual
   tidak mendadak terkunci karena `milikSendiri()` tidak lagi memakai akun itu sebagai tanda),
2. `lisensi_mode='pemilik'` → `'mati'`,
3. hapus sesi + akun ber-peran `pemilik`.
Dijaga `test/uji-coba.js` bagian **6 & 6b** (404 `/pemilik`, menu hilang, peran pemilik tak bisa
dibuat, akun lama terhapus, instalasi tetap terbuka).

Uji yang DIHAPUS bersama fiturnya: `test/lisensi.js` (model dua aplikasi sisi penjual),
`test/terpusat.js`, `test/tenant-perpanjang.js`. Penggantinya: `test/lisensi-server.js`
(aplikasi pembeli ↔ `lisensi-7x4q`). Tabel `lisensi_terbit`, `lisensi_bayar`, `pembeli`, dan kolom
`sessions.pembeli` **dibiarkan** di skema/database lama (menghapus tabel SQLite berisiko) tetapi
tidak dipakai lagi — jangan menulis kode baru yang membacanya tanpa alasan jelas.

## MODE LISENSI DIHAPUS + DUITKU UNTUK PELANGGAN (18 Des 2026)

Permintaan user (4 poin):
1. **"mode dan pengaturan lisensi hapus karena aplikasi fokus hanya untuk pembeli dan mode
   aplikasi wajib ke pembeli"** + **"di menu lisensi cukup kode lisensi saja"**.
2. **"di pembayaran online perpanjangan lisensi hapus dan tambahkan duitku di pembayaran
   pelanggan"**.
3. **"alamat server lisensi saya sudah instal di lokal dan harus menuju ke server lisensi lokal"**.

### 1. Mode & pengaturan lisensi DIHAPUS — selalu `pembeli`
- `src/lib/lisensi.js` ditulis ulang: `MODE`, `mode()`, `milikSendiri()`, `ujiCoba()`,
  `pastikanUjiCoba()` **hilang**. `status()` hanya punya keadaan `belum_aktif`, `aktif`,
  `segera_berakhir`, `tenggang`, `berakhir`. **Tidak ada uji coba dan tidak ada pengecualian**
  (pilihan user: "ikut aturan pembeli — wajib kode lisensi, terkunci sebelum kode dimasukkan").
- Migrasi `skemaHandle()` (`src/db.js`) memaksa `lisensi_mode='pembeli'` untuk SEMUA nilai lama
  (`uji`/`mati`/`pemilik`) dan menghapus pengaruh `lisensi_milik_sendiri` (diset `'0'`).
  **Konsekuensi yang disengaja: server kantor penjual + instalasi platform ikut terkunci sampai
  kode lisensi dimasukkan.** Jangan "melunakkan" ini tanpa bertanya.
- Instalasi baru: terkunci sejak boot. Yang tetap terbuka (daftar `BEBAS` di
  `src/middleware/lisensi.js`): `/setup`, `/lisensi*`, `/lisensi-berakhir`, `/bayar`, statis,
  `/logout`. `/login` TETAP terkunci (permintaan lama, jangan diubah).
- `views/lisensi/index.ejs` + `views/lisensi/berakhir.ejs` **hanya** meminta KODE. Isian mode,
  masa uji coba, harga, masa bulan, tenggang, "milik saya sendiri", dan alamat server lisensi
  DIHAPUS dari kedua halaman. `views/setup.ejs` juga tidak lagi menyebut masa uji coba.
- `POST /lisensi/simpan` **dipertahankan hanya untuk sisi server/dukungan** (menunjuk
  `lisensi_url`, `harga`, `masa_bulan`, `tenggang`; `mode` selalu dipaksa `pembeli`). Jangan
  menghidupkan kembali kartu pengaturannya di UI.
- `views/partials/kepala.ejs`: bilah lisensi hanya untuk `segera_berakhir`/`tenggang`.
- `server.js` tidak lagi memanggil `pastikanUjiCoba()`; hanya mencatat status kode lisensi ke
  `data/aplikasi.log`.

### 2. Kartu Payment Gateway lisensi DIHAPUS, Duitku masuk ke pembayaran PELANGGAN
- Kartu "Pembayaran Online – Perpanjangan Lisensi" di Pengaturan → Pembayaran Online dihapus
  beserta kunci `gateway_*` (dari `settings.DEFAULT`, `BAGIAN`/`CENTANG`/`rahasia` di
  `src/routes/pengaturan.js`, dan `statistik.statusIntegrasi()`).
  **Panel "Payment Gateway" di beranda sekarang membaca `bayar_*` + `GB.siap()`** (gateway
  pembayaran PELANGGAN), bukan `gateway_*` lagi. Jangan menambahkan kembali `gateway_*`.
- Duitku ditambahkan di `src/lib/gateway-bayar.js` (`PENYEDIA = ['manual','duitku','tripay','midtrans']`):
  * `GET metode` → `POST {dasar}/merchant/paymentmethod/getpaymentmethod`, tanda tangan
    `HMAC_SHA256(merchantcode+amount+datetime, apiKey)`; hasil di-cache 10 menit (`metodeDuitku()`).
  * transaksi → `POST {dasar}/merchant/v2/inquiry`, `signatureVersion:'2'`, tanda tangan
    `HMAC_SHA256(merchantCode+merchantOrderId+paymentAmount+email+paymentMethod, apiKey)`;
    jawaban `paymentUrl` dipakai untuk mengalihkan pelanggan (halaman pembayaran Duitku).
  * callback `POST /callback/bayar/duitku` (form-urlencoded) diverifikasi
    `HMAC_SHA256(merchantCode+amount+merchantOrderId, apiKey)`; formula V1 lama
    `MD5(merchantCode+amount+merchantOrderId+apiKey)` **juga diterima** (keduanya butuh API key),
    nomor `amount` dipakai APA ADANYA (string) saat menghitung tanda tangan.
  * Duitku butuh alamat publik untuk `callbackUrl`/`returnUrl` → `alamatPublik(req)` =
    `protokol://host` + `req.BASE`. Tanpa alamat publik, transaksi ditolak dengan pesan jelas
    (jangan membuat transaksi yang callback-nya pasti tidak sampai).
  * `DUITKU_API_URL` (env) menimpa alamat API — **hanya untuk uji/lokal** (uji memakai server
    Duitku tiruan), bukan fitur antarmuka.
- Halaman `/bayar/t/:token` menampilkan **pilihan metode** Duitku (dari `metodeDuitku()`);
  metode kiriman pelanggan divalidasi (kode ≤8 karakter alfanumerik DAN harus ada di daftar
  aktif) sebelum dikirim ke gateway — jangan pernah meneruskan teks bebas pelanggan.
  `bayar_metode` di Pengaturan = metode bawaan bila daftar gagal dibaca.
- **Uji wajib tetap lulus:** `test/fitur-baru.js` bagian **5b** (server Duitku tiruan menghitung
  ulang tanda tangan; pilihan metode, inquiry, callback sah/palsu, signature V1 MD5).

### 3e. GOTCHA NYATA: "Uji port" memakai port PENGATURAN, bukan port NAS (18 Des 2026)
User melaporkan "di menu nas masih gagal" dengan pesan
`Gagal menghubungi 103.175.238.186:8728 — connect ECONNREFUSED`, padahal NAS disimpan di
**port 8120**. Penyebabnya: form "Uji port" mengirim `<input type="hidden" name="port"
value="<%= set.mikrotik_port || 8728 %>">`, jadi tombol uji selalu memakai port dari Pengaturan.
- Perbaikan: hidden input itu DIHAPUS; `POST /nas/:id/uji` memakai **port NAS baris itu**
  (`n.port`, kecuali alamatnya sendiri membawa `:port`) dan menyimpan kembali port hasil
  normalisasi. Pesan galat sekarang memberi TINDAKAN (ECONNREFUSED → cek `/ip service` api &
  port; ETIMEDOUT/EHOSTUNREACH → VPN/DDNS/port forward; ENOTFOUND → DNS/DDNS).
- Kredensial router (`mk.kredensial()`) memang sudah memakai `nas.port`, jadi sinkron/secret
  tidak terpengaruh bug ini — hanya tombol uji.
- Diverifikasi nyata dari sandbox: `103.175.238.186:8120` TERBUKA dan menjawab tantangan
  `/login` RouterOS (jadi memang API), sedangkan `:8728` ECONNREFUSED. Uji regresi:
  `test/smoke.js` bagian 8b ("tombol Uji port memakai port NAS sendiri").
- Redirect aksi `router-uji`/`router-sinkron`/`router-tarik-sesi`/`token-baru` diarahkan ke
  `?bagian=sistem` (tombolnya di sana), bukan `/nas`. Pesan `bukaKlien` juga tidak lagi menyebut
  "Pengaturan → Integrasi" (tab itu sudah dihapus).

### 3d. Alamat NAS boleh IP publik / VPN / lokal / domain (18 Des 2026)
Permintaan user: **"bagian nas ip/host bisa pake ip publi, vpn, lokal"**.
- `src/lib/mikrotik.js`: `normalisasiHost(teks, portBawaan)` membuang skema
  (`http://`, `https://`, `ssh://`), path/query, `user:pass@`, dan **memindahkan port yang
  menempel** (`ip:8729`) ke kolom port; mendukung IPv6 `[2001:db8::1]:8728`.
  `alamatSah(host)` menolak spasi/tanda garis miring (pesan galat jelas, data tidak disimpan).
  `jenisAlamat(host)` → `lokal` (10/8, 172.16/12, 192.168/16, 169.254), `vpn` (CGNAT 100.64/10 —
  WireGuard/Tailscale/ZeroTier — serta IPv6 ULA/link-local), `publik`, `domain`.
  **Jangan dijadikan pembatas**: semua jenis SAH, RouterOS API hanya butuh TCP terjangkau.
- Normalisasi juga dipasang di `new KlienApi({host, port})` dan di `kredensial()`
  (isian lama `mikrotik_host` yang berbentuk `http://ip:port` ikut dirapikan, pencocokan ke tabel
  `nas` memakai `lower(trim(host))`).
- `routes/jaringan.js`: `/nas/simpan` menormalisasi + memvalidasi; `/nas/:id/uji` memakai
  `normalisasiHost` dan menampilkan host hasil normalisasi; `/nas` mengirim `jenis` per baris.
- `views/jaringan/nas.ejs`: label **"Host / IP router"**, petunjuk eksplisit (publik/VPN/lokal/
  DDNS, `http://ip:port` dirapikan), dan keterangan jenis alamat di kolom Host : Port.
- Uji: `test/smoke.js` bagian **8b** (tempel `http://10.8.0.2:8729/` → host+port rapi, IP publik,
  DDNS, alamat tidak sah ditolak, halaman menandai jenis alamat).
- Batasan lapangan yang harus tetap dikatakan jujur: router di belakang IP dinamis/NAT **harus**
  dijangkau (VPN/DDNS/port forward). API RouterOS (`/ip service` api, 8728) wajib aktif dan user
  API butuh policy `read`,`write`,`ppp`,`test`.

### 3c. Rapian 18 Des 2026 (4 permintaan user)
1. **Daftar penyewa dirapikan** (`views/pembeli/index.ejs`): tabel 6 kolom yang berdesakan di HP
   DIGANTI **kartu per penyewa** (`.grid` bawaan → gap 18px). Isi kartu: nama + badge status,
   rincian singkat (kode, WA, email, kode lisensi, berlaku sampai + sisa hari, jumlah pengguna,
   status akun), tombol **Cek lisensi** / **Nonaktifkan**, dan `<details>` "Kelola lisensi &
   sandi admin". **JANGAN** kembali ke tabel lebar.
   *Pesan lisensi* hanya ditampilkan bila perlu tindakan (`perluKunci`/`tenggang`/`segera_berakhir`);
   pesan "Aktif sampai …" tidak diulang karena tanggalnya sudah ada di baris "Berlaku sampai"
   (dulu tampil dua kali sehingga kolom lisensi membengkak).
2. **Kartu "Sinkron API MikroTik" DIHAPUS dari halaman NAS** ("bagian nas sinkron api hapus saja").
   *CATATAN: ini DIBATALKAN 18 Des 2026 (lihat bagian "TIGA PERMINTAAN TERAKHIR" di bawah) — kartu
   itu sekarang ADA LAGI di halaman NAS dan DIHAPUS dari Pengaturan → Sistem.*
   `/nas` kembali hanya: daftar perangkat + form Tambah/Ubah NAS. Setelan sinkron
   (`router_sinkron_aktif`, `router_sesi_otomatis`, jeda, tenggang, `mikrotik_nas_id`, tombol
   uji/sinkron/tarik sesi) pindah ke **Pengaturan → Sistem → kartu "Sinkron MikroTik"**.
   Form-nya TETAP `bagian=router` (kunci `router_*` disimpan handler `router`). Tautan pintasan di
   Paket/Sesi/Akun PPPoE diarahkan ke `?bagian=sistem`.
3. **Bilah status lisensi di kepala halaman DIHAPUS** (`views/partials/kepala.ejs`) — "di beranda
   lisensi hapus karna ada di pengaturan atas". Kotak menu **Lisensi juga disembunyikan dari
   beranda HP** (`views/dashboard/index-hp.ejs`), diganti satu baris tautan "Lisensi aplikasi" di
   **Pengaturan → Sistem → Informasi Sistem**. Sidebar web tetap punya menu Lisensi.
4. **Menu OPERATOR disamakan dengan peran "teknisi" di wifi-billing** (`src/lib/menu.js`):
   Utama (Dashboard) → **Data & Peta** (Member, Pembayaran, Peta Pelanggan) → **Perangkat**
   (Sesi / Online, Akun PPPoE) → **Layanan** (Voucher Hotspot, Profil Hotspot, Kas & Buku Besar)
   → **Lainnya** (Profil Saya). Tab bilah bawah HP operator: Beranda · Member · Pembayaran ·
   Sesi · Akun (tab `/pembayaran` ditambahkan ke `INFO_TAB_HP`). Rute admin (NAS, ACS, Paket,
   Pengguna, Pengaturan, Penyewa) tetap TIDAK muncul dan tetap 403.
   Uji: `test/smoke.js` bagian 7 (grup menu operator + tanpa menu admin).

### 3b. Tab Pengaturan → Integrasi DIHAPUS (18 Des 2026)
Permintaan user: **"di pengaturan aplikasi universal menu integrasi hapus saja karna sudah ada nas"**.
- Tab `integrasi` dihapus dari `views/pengaturan/index.ejs` + daftar `bagian` di
  `src/routes/pengaturan.js` (tautan lama `?bagian=integrasi` DIALIHKAN ke `/nas`).
  `BAGIAN.integrasi` juga dihapus, jadi isian `mikrotik_host/port/user/password` tidak bisa
  disimpan lagi dari UI (kunci lama tetap dibaca `router-sync` sebagai cadangan).
- **Kredensial perangkat** tetap di kartu NAS (`/nas`, sumber utama `router-sync`).
- **Setelan sinkron** (`router_sinkron_aktif`, `router_sesi_otomatis`, jeda, tenggang,
  `mikrotik_nas_id`, tombol uji/sinkron/sinkron paksa/tarik sesi) DIPINDAH ke kartu
  **"Sinkron API MikroTik"** di `/nas` (anchor `#sinkron`). Form-nya TETAP mengirim
  `bagian=router` — jangan diubah ke `bagian=nas`, kunci `router_*` disimpan handler `router`.
- **Token API laporan sesi** (`/api/sesi/lapor`) dipindah ke **Pengaturan → Sistem**
  (kartu Informasi Sistem) — JANGAN ditaruh di halaman NAS: bagian "Lapor Sesi" di NAS sudah
  dihapus atas permintaan user 16 Des 2026 (`test/hp.js` menjaganya).
- Tombol pintasan di beranda/Paket/Sesi/PPPoE diarahkan ke `/nas#sinkron`.
- Uji: `test/visual.js` bagian **3b** (tab Integrasi tidak ada, setelan/tombol ada di NAS,
  `?bagian=integrasi` dialihkan), `test/smoke.js` + `test/visual.js` mengambil token dari
  `/pengaturan?bagian=sistem`.

### 3. Alamat server lisensi = server lokal penjual
- Alamat TIDAK bisa diubah dari UI dan tidak pernah dikirim ke browser. Sumber tunggal:
  `src/config.js` → `URL_LISENSI` = **`https://lisensi.keyshanet.my.id`** (server lisensi lokal
  penjual; env `LISENSI_URL` menimpanya), dipakai `settings.DEFAULT.lisensi_url`.
- Migrasi `src/db.js` mengganti nilai yang PERSIS sama dengan `URL_LISENSI_LAMA`
  (alamat platform lama) menjadi `URL_LISENSI`. Alamat yang diisi sendiri (mis. IP LAN) TIDAK
  pernah ditimpa.

### 4. Uji: aplikasi kini TERKUNCI tanpa kode
Semua uji yang menyalakan aplikasi harus memberi lisensi lebih dulu — helper
**`test/bantu.js`** (`beriLisensi(dbFile)`, menolak path di luar /tmp) menulis kode + masa berlaku
setahun ke database uji SEBELUM server dinyalakan. Dipakai `smoke`, `visual`, `hp`, `fitur-baru`,
`subpath`, `router`. `test/uji-coba.js` ditulis ulang (37 cek) menguji: terkunci by default,
halaman lisensi hanya kode, aktivasi gagal tidak membuka, aktivasi berhasil membuka, migrasi
`uji/mati/pemilik` → `pembeli`, penggantian alamat server lisensi, `/pemilik` 404.
`test/lisensi-server.js` tetap 23 cek (aktivasi + perpanjangan server-ke-server).

## MODEL TERPUSAT DIHIDUPKAN LAGI — PENYEWA (18 Des 2026)

Permintaan user (3 jawaban): **(1)** "terpusat tetapi akun pembeli dibuatkan Bapak (tanpa formulir
daftar publik)", **(2)** "satu alamat, setelah login otomatis masuk ke akunnya sendiri",
**(3)** "kode lisensi per pembeli dari lisensi.keyshanet.my.id, dicek berkala".

### Bentuk yang dipakai
- **Satu alamat, tanpa awalan URL.** Tidak ada lagi `/t/<kode>` dan TIDAK ada pendaftaran publik
  (`/daftar` harus tetap 404).
- **Penyewa ditentukan dari SESI**, bukan dari URL: `sessions.pembeli` (di database utama) mencatat
  penyewa pemilik sesi. `auth.sesi` (`src/middleware/auth.js`) membaca sesi dari `db.utama`, lalu
  menjalankan **seluruh sisa permintaan** di dalam `db.jalankanDalam(kode, ...)`. Karena itu semua
  `db.prepare(...)`/view/route lama otomatis memakai database penyewa tanpa diubah.
- **Login satu pintu**: `POST /login` mencari akun di database utama DULU, lalu di setiap penyewa
  (`cariAkunSemua`). Kecocokan **password** yang menentukan akun mana yang dipakai (satu email boleh
  ada di dua penyewa — jangan menebak). `req.kodeTenant` diisi hasil pencarian, lalu `auth.buatSesi`
  menyimpan sesi dengan kolom `pembeli`.
- Data tiap penyewa: `data/pembeli/<kode>.db` (dibuat `db.buatPembeli`), terpisah total.

### Panel pemilik: `/pembeli` (`src/routes/pembeli.js`, `views/pembeli/index.ejs`)
- HANYA admin di **database utama** (`router.use` menolak 403 bila `req.tenant`).
- Membuat penyewa = buat database + `set.seed()` + admin pertama (email/WA + sandi) + baris master
  `pembeli` (+ kode lisensi). Menu sidebar: **"Pembeli / Penyewa"** (admin utama saja).
- Aksi: pasang/ganti kode lisensi (+ verifikasi), **Cek lisensi** (paksa), aktif/nonaktifkan
  (menonaktifkan juga menghapus sesi penyewa itu), atur ulang sandi admin penyewa.
- **TIDAK ADA hapus penyewa** (data pelanggan ISP berharga) — cukup nonaktifkan.

### Lisensi per penyewa (`src/lib/lisensi-tenant.js`, `src/middleware/tenant.js`)
- Data lisensi disimpan di tabel **master `pembeli`** (`lisensi_kode`, `lisensi_sampai`,
  `lisensi_dicek_pada`, `lisensi_jaringan`, `lisensi_pesan`) — BUKAN di database penyewa, supaya
  penjual bisa mengelola tanpa masuk akun penyewa dan penyewa tidak bisa mengubahnya.
- **Sidik per penyewa** (`sidikTenant(kode)` = sha256(hostname + `tenant:<kode>` + sidik instalasi)).
  Wajib berbeda per penyewa: semua penyewa ada di server yang sama, jadi tanpa ini kode penyewa A
  akan ditolak "sudah dipakai di instalasi lain" saat penyewa B aktivasi.
- Pemeriksaan **server-ke-server** ke `${lisensi_url}/api/lisensi/daftar` (kontrak `lisensi-7x4q`),
  cache 2 jam (`JEDA_CEK_MS`) + cache proses 30 detik yang **ikut berubah bila baris master berubah**
  (kunci cache = sidik baris; pernah bikin perubahan panel tidak langsung terasa saat uji).
- Aturan kunci: server **menjawab** dan menolak (kode salah/nonaktif) → penyewa langsung terkunci.
  Server **tidak terjangkau** → masa tenggang `TENGGANG_HARI = 3` (jangan memutus layanan ISP
  karena server lisensi mati).
- Halaman terkunci penyewa: `views/lisensi/tenant-berakhir.ejs` (402). Yang bebas: `/logout`,
  `/login`, `/api/sesi`, `/callback`, `/manifest.webmanifest`.
- `/lisensi` untuk penyewa = **hanya status** (`views/lisensi/tenant.ejs`); aktivasi/perpanjangan/
  alamat server lisensi TIDAK ditampilkan (rute POST menolak dari konteks penyewa).

### Penjaga instalasi vs penjaga penyewa (JANGAN DITUKAR)
- `penjagaLisensi` (instalasi) **dilewati** bila `req.kodeTenant !== 'utama'` — lisensi induk habis
  TIDAK boleh memutus semua penyewa.
- Sebaliknya, saat server punya penyewa (`db.daftarPembeli().length > 0`), `/login` **tidak** ikut
  dikunci oleh penjaga instalasi (penyewa harus bisa masuk). Instalasi biasa tetap mengunci `/login`
  seperti permintaan lama. Dijaga `test/tenant.js` bagian 7 + `test/uji-coba.js`.
- Sesi penyewa nonaktif / dihapus dibersihkan saat panel menonaktifkan penyewa.

### Pembaruan kode & MIGRASI PENYEWA (penting)
- **Kode aplikasi dipakai bersama** oleh pemilik + semua penyewa (satu proses, banyak database).
  Jadi begitu aplikasi diperbarui & **dimulai ulang**, SEMUA penyewa ikut versi baru — tidak ada
  versi terpisah per penyewa.
- **Skema database penyewa ikut dimigrasi otomatis**: `db.init()` memanggil `skemaHandle(h)` untuk
  database utama DAN setiap `data/pembeli/<kode>.db` (dan `ambilHandle()` mengulanginya saat
  database penyewa dibuka). Kolom/tabel baru otomatis ada di semua penyewa setelah restart.
- **Seed pengaturan per penyewa**: `server.js` (setelah `set.seed()` utama) menjalankan
  `set.seed()` di dalam konteks SETIAP penyewa. Tanpa ini kunci pengaturan baru hanya terbaca
  lewat nilai bawaan dan tidak ada barisnya di tabel `pengaturan` penyewa. `seed()` hanya mengisi
  kunci yang belum ada → branding/pilihan penyewa TIDAK pernah tertimpa.
- Kegagalan satu database penyewa dicatat (`GAGAL seed pengaturan penyewa "x"`) dan **tidak**
  menggagalkan penyewa lain/aplikasi. Penyewa yang benar-benar rusak bisa dibuat ulang DB-nya.
- **Cara memperbarui server terpusat**: `/pro.php` → Push to GitHub → di server
  `Pengaturan → Sistem → Perbarui sekarang` → **Mulai ulang aplikasi** (WAJIB: `git pull` saja
  meninggalkan modul `src/` lama di memori — lihat gotcha 14 Des 2026).
- Sebelum memperbarui: backup `data/billing.db` + seluruh `data/pembeli/*.db`. Satu bug pada rilis
  baru berdampak ke SEMUA penyewa sekaligus (tidak ada staging per penyewa) — uji dulu di demo.

### Uji
`npm run test:tenant` (`test/tenant.js`, **40 cek**): tanpa daftar publik, buat 2 penyewa, sidik
beda per penyewa, login satu alamat, isolasi data antar penyewa & pemilik, penyewa tidak bisa buka
`/pembeli` atau mengubah lisensi, lisensi habis/nonaktif → hanya penyewa itu terkunci, lisensi induk
habis → pemilik terkunci tetapi penyewa tetap jalan, penonaktifan penyewa.
`npm run test:semua` sudah memasukkan uji ini. Catatan: `test/hp.js` sekarang menetapkan
`process.env.DB_PATH` ke DB /tmp karena ia me-`require` modul aplikasi langsung.

## MODEL TERPUSAT — banyak pembeli, data terpisah (30 Sep 2026 — **DIHAPUS 17 Des 2026**, lihat bagian di atas; disimpan hanya sebagai catatan sejarah)
Permintaan user: pembeli yang tidak mau pasang sendiri memakai aplikasi terpusat milik penjual, dan
**datanya tidak boleh tercampur**; login tetap diblokir saat masa berlaku habis.

Bentuk yang dipilih: **satu file database per pembeli** (`data/pembeli/<kode>.db`) + jalur
**`/t/<kode>`** untuk mengaksesnya. Alasannya: pemisahan paling nyata (bukan sekadar kolom tenant),
backup/pindah per pembeli mudah, dan **pemakaian lama tidak berubah** (jalur tanpa `/t/...` tetap
memakai database utama).

### Cara kerjanya (jangan diubah tanpa membaca ini)
- `src/db.js` sekarang **proxy**, bukan `better-sqlite3.Database` langsung:
  `db.prepare/exec/pragma/transaction/siapkan` diarahkan ke database yang AKTIF. Database aktif
  ditentukan `AsyncLocalStorage` (`db.kodeAktif()`, default `'utama'`). Karena seluruh aplikasi sudah
  memakai `db.prepare(...)`, tidak ada satu pun rute/view yang perlu diubah untuk jadi multi-pembeli.
  API tambahan: `db.utama` (handle database utama — untuk tabel master `pembeli`/lisensi),
  `db.jalankanDalam(kode, fn)`, `db.buatPembeli(kode)`, `db.berkasPembeli(kode)`, `db.tutupSemua()`,
  `db.init()` (menyiapkan utama + SEMUA database pembeli, dipanggil saat modul dimuat & oleh server.js).
- `src/middleware/tenant.js` → `deteksi` (SEBELUM `auth.sesi`: membaca `/t/<kode>` dari `req.url`,
  memastikan pembeli terdaftar, **membuang awalan dari `req.url`** supaya router lama tetap cocok,
  mengisi `req.baseTambahan`), dan `penjaga` (SETELAH globals: mengunci pembeli yang habis masa
  berlakunya, memblokir `/pemilik` di dalam pembeli, menurunkan peran `pemilik`→`admin`).
- **Awalan pembeli masuk lewat `req.BASE`**: `tampilan.hitungBase(req)` = `X-Public-Base-Path` +
  `req.baseTambahan`. Jadi SEMUA link/redirect/aset di view otomatis berawalan `/t/<kode>` —
  **jangan** menambahkan logika awalan di view mana pun.
- **Sesi login DIPUSATKAN di database utama** (tabel `sessions`, kolom baru `pembeli`; NULL =
  penyedia). Ini memperbaiki bug nyata: dulu sesi disimpan per database pembeli sehingga membuka
  halaman pembeli lain membuat server "tidak menemukan sesi" lalu menghapus cookie → pengguna
  ter-logout dari sesinya sendiri. Sekarang `auth.sesi` membaca dari `db.utama`, memuat pengguna dari
  database pembeli yang tercatat, dan bila sesi itu milik pembeli lain **cookie TIDAK dihapus**
  (hanya tidak dipakai di jalur ini). Setiap tempat yang menghapus sesi (reset sandi, hapus pengguna,
  logout, `/akun`) memakai `db.utama` + filter `COALESCE(pembeli,'utama')`.
- **Cache WAJIB per database**: `settings.js` (`cache` Map per kode) dan badge menu di `auth.js`
  (`cacheBadge` Map per kode). Kalau global, branding/angka pembeli A muncul di pembeli B.
- **Tidak boleh `db.prepare()` di tingkat modul** (statement terikat ke database saat itu juga):
  `audit.js` sudah memakai `db.siapkan(sql)` yang meng-cache per database. Ikuti pola itu.
- Halaman galat yang dirender SEBELUM middleware globals (mis. "pembeli tidak ditemukan", kunci
  pembeli, galat 500 di jalur pembeli) WAJIB memakai `tampilan.lokalCadangan(req, judul)` — tanpa itu
  view 404/500/403 gagal karena `set`/`ikon`/`base`/`aset` belum ada, dan kegagalan itu menutupi
  galat aslinya.
- **Menu & halaman penyedia TIDAK boleh tampil di akun pembeli** (permintaan pemilik aplikasi):
  `tenant.netralkan` dipasang SEGERA setelah `auth.sesi` (sebelum menu dibangun) untuk menurunkan
  peran `pemilik`→`admin` + menolak `/pemilik` di jalur pembeli; `menu.js` juga memeriksa
  `req.tenant` (`diPembeli`) dan tidak pernah menambahkan entri "Panel Pemilik". Halaman `/lisensi`
  di jalur pembeli menyembunyikan chip milik penyedia (server lisensi & payment gateway).
  Urutan middleware ini penting — kalau penetralan dipindah setelah `auth.globals`, menu penyedia
  akan tetap muncul (dulu begitu). Uji: `test/terpusat.js` bagian 6.
- **Kompatibel domain sendiri (Cloudflare)**: tidak ada alamat platform yang di-hardcode (hanya nama
  berkas token media). Semua link memakai `req.BASE` = `X-Public-Base-Path` + awalan pembeli, jadi
  saat pembeli memasang domainnya sendiri (header itu menjadi kosong) link tetap benar dan jalur
  `/t/<kode>` tetap jalan. Jangan menambahkan alamat absolut apa pun ke view/route.
- Panel pemilik (`/pemilik`, rute di `src/routes/lisensi.js`) menangani pembeli terpusat:
  `POST /pemilik/pembeli` (buat DB + admin pertama + baris master + `set.seed()` di DB pembeli),
  `/pemilik/pembeli/:id/perpanjang|status|sandi`. Perpanjangan otomatis lewat gateway memakai jalur
  yang SAMA dengan lisensi: `lisensi_bayar.lisensi_id` dibiarkan NULL dan `kode` = kode pembeli →
  `selesaikan()` memperpanjang `pembeli.sampai` (bukan `lisensi_terbit`).
- Locking pembeli memakai `tenant.statusPembeli()` (status + `sampai`, tanpa masa tenggang —
  tenggang hanya untuk lisensi pasang-sendiri yang butuh menghubungi server lisensi).
- `/api/sesi` dan `/callback` tetap boleh saat pembeli terkunci (router pelanggan pembeli tidak
  diputus, gateway tetap bisa mengabari pembayaran).

### Uji
`npm run test:terpusat` (`test/terpusat.js`, 66 cek) menjalankan satu aplikasi + gateway tiruan:
buat 2 pembeli (2 file database) → login lewat `/t/<kode>` → isolasi data (daftar, paket, export CSV)
→ isolasi branding → sesi tidak terhapus saat mengunjungi jalur pembeli lain → pembeli tidak bisa
membuka `/pemilik` → reset sandi dari panel → pembeli A terkunci & B normal → perpanjangan otomatis
lewat callback gateway → nonaktif/aktifkan → restart aplikasi (semua database pembeli ikut dimigrasi)
→ tampilan HP 390px (tidak melebar, semua tautan berawalan `/t/<kode>`).

### Gotcha lingkungan (penting)
`/tmp` **tidak bertahan antar perintah Bash** di sandbox ini: jangan menulis log uji ke `/tmp` lalu
membacanya di perintah berikutnya (file hilang dan menyesatkan). Tulis di folder kerja lalu hapus,
atau baca keluaran langsung di perintah yang sama.

## TIGA PERMINTAAN TERAKHIR (18 Des 2026) — ANGKA PPPoE, KARTU SINKRON PINDAH KE NAS, AUTO TARIK SESI

Permintaan user (3 poin, dikirim bersama dua foto layar HP):

### 1. "pppoe online dan offline masih 0 padahal di sesi sudah ada"
Penyebab nyata: `S.ringkasPppoe()` DULU hanya menghitung dari tabel **`pppoe_akun`**
(`EXISTS sesi … WHERE s.username = a.username`). Di instalasi yang router-nya sudah punya PPP
secret sendiri tetapi akunnya belum dipetakan di aplikasi, tabel akun kosong → ketiga kartu
(Online/Offline/Suspend) selalu 0 walaupun halaman Sesi berisi ratusan baris hasil
"Tarik sesi". `online`/`offline` juga case-sensitive, padahal RouterOS bisa melaporkan nama
sesi dengan kapitalisasi berbeda.

Sekarang (`src/lib/statistik.js`, satu sumber untuk beranda web, beranda HP, `/sesi`, `/pppoe`):
- `online` = **jumlah sesi PPP aktif dari router** (unik per nama, `lower(trim())`), **voucher
  hotspot dikecualikan** (`sesi` dipakai voucher juga) — bukan lagi hanya akun.
- `offline` = akun PPPoE berstatus aktif yang tidak sedang online (`akunAktif − akunOnline`).
- `suspend`/`nonaktif` = dari akun (tetap).
- `akunOnline`, `akunAktif`, `sesiTanpaAkun` dikembalikan untuk keterangan.
- Peran **reseller**: `online` dibatasi ke akun miliknya (bukan seluruh sesi router).
- Kartu beranda HP **Online → `/sesi`** (daftar = sesi aktif, angka yang sama); Offline →
  `/pppoe?status=offline`, Suspend → `/pppoe?status=isolir`.
- Bila `sesiTanpaAkun > 0`, beranda (HP `.hp-catatan` di `hp.css`, web `.huruf-kecil`) dan
  halaman `/pppoe` (`.pesan pesan-info`) menampilkan satu baris keterangan: sesi di router itu
  belum punya akun PPPoE di aplikasi → angka Offline/Isolir baru akurat setelah username PPPoE
  diisi di data Member atau akunnya dibuat. **Jangan menghapus keterangan itu**: tanpa itu
  angka 0 terlihat seperti bug.
- Filter `/pppoe?status=online|offline` dan subselect kolom "Koneksi" memakai pencocokan
  `lower(trim(a.username)) = lower(trim(s.username))` — definisi HARUS sama dengan statistik.

### 2. "yang saya tandai pindah ke menu nas dan kolom sinkron hapus saja"
Kartu **"Sinkron MikroTik"** (saklar sinkron tulis, saklar ambil status, jeda, tenggang,
pilihan NAS, dan tombol **🔌 Uji koneksi API · 🔄 Sinkronkan Semua · 📡 Tarik sesi ·
🔍 Bandingkan**) **PINDAH dari Pengaturan → Sistem ke halaman `/nas`** (anchor `#sinkron`) dan
**DIHAPUS dari Pengaturan**. Ini membatalkan langkah 3c (yang memindahkannya ke Pengaturan).
- Form tetap mengirim `<input hidden name="bagian" value="router">`; handler `BAGIAN.router`
  di `src/routes/pengaturan.js` yang menyimpannya. **Jangan diubah ke `bagian=nas`** — semua
  isian akan diam-diam tidak tersimpan.
- Redirect setelah aksi router (`/pppoe/uji-router`, `/pengaturan/router-uji`,
  `/pengaturan/router-sinkron`, `/pengaturan/router-tarik-sesi`, dan simpan `bagian=router`)
  sekarang ke `${BASE}/nas#sinkron`.
- Tautan pintasan "Atur sinkron router" di Paket, Sesi, dan Akun PPPoE → `/nas#sinkron`.
- `GET /pengaturan` tidak lagi mengirim locals `router`/`nasList` (kartunya sudah tidak ada);
  `GET /nas` mengirim `router` + `nasList` (dari `daftarNas()`).
- Halaman NAS jadi: daftar perangkat → form Tambah/Ubah NAS → kartu Sinkron MikroTik. Bagian
  "Lapor Sesi"/token API **tetap** di Pengaturan → Sistem (jangan dipindah ke NAS).
- Pesan galat `mikrotik.js`/`router-sync.js` yang menyebut "Pengaturan → Integrasi/Sistem"
  sudah diarahkan ke menu NAS / Router.

### 3. "saat simpan ip di nas otomatis tarik sesi supaya tidak manual lagi"
`POST /nas/simpan` sekarang **langsung memanggil `RouterSync.tarikSesi({ timeout: 8000 })`**
setelah NAS disimpan (tambah maupun ubah). Pesan hasilnya ditambahkan sebagai flash:
"Sesi ditarik otomatis: …" atau "NAS tersimpan, tetapi sesi belum bisa ditarik: …".
- Kegagalan menarik **TIDAK** menggagalkan penyimpanan dan **TIDAK** menutup sesi (aturan lama
  tetap: hanya penarikan yang BERHASIL yang boleh menutup sesi).
- `tarikSesi()` menerima opsi baru `timeout` (diteruskan ke `mk.sesiPppAktif`).
- Kalau host/user API belum lengkap → flash "Sesi belum ditarik karena Host/User API router
  belum lengkap."
- Penarikan **berkala** tetap hanya jalan bila saklar "Ambil status online/offline … berkala"
  dicentang (`router_sesi_otomatis` + `router-jadwal.js`).

Uji: `test/smoke.js` (angka `ringkasPppoe` dari sesi + keterangan sesi tanpa akun + auto tarik
sesi saat simpan NAS), `test/visual.js` 3b (kartu sinkron ada di NAS & tidak ada di Pengaturan),
`test/hp.js` (kartu sinkron di NAS, kartu Online → `/sesi`).

## RAPIAN BERANDA HP & LEMBAR (18 Des 2026, lanjutan)

Permintaan user (3 poin):

### 1. "beranda jual vocer hapus karna sudah ada vocer hotspot"
Kotak menu **Jual Voucher** (`/penjualan`) **TIDAK lagi ditampilkan di beranda HP**
(`views/dashboard/index-hp.ejs`, filter `it.url !== base + '/penjualan'` — pola yang sama dengan
Lisensi). **Sidebar WEB tetap punya menu Jual Voucher** (jangan dihapus dari `src/lib/menu.js`).
Supaya penjualan tetap bisa dilakukan dari HP, halaman **Voucher Hotspot** sekarang punya tombol
**🛒 Jual Voucher** di kepala halaman (`views/hotspot/voucher.ejs`, hanya admin & reseller).
Reseller juga bisa dari tab **Saldo → Jual Voucher**. Rute `/penjualan` tidak berubah.

### 2. "saat buka menu kadang2 reclose" (lembar menutup sendiri)
Dua sebab nyata di `public/js/app.js` (blok `a[data-lembar]`), keduanya sudah ditutup:
- **Timer tutup-otomatis tidak dibatalkan.** Setelah simpan, lembar dijadwalkan menutup 900 ms
  kemudian; kalau pengguna menutup lembar & membuka menu lain sebelum timer itu berbunyi, timer
  sisa menutup **lembar yang baru dibuka**. Sekarang ada `nomorBuka` (sesi buka) + `batalJadwal()`
  yang dipanggil di `buka()`/`tutup()`; timer hanya berlaku untuk sesi yang sama.
- **popstate milik penutupan sebelumnya.** `tutup()` memanggil `history.back()`; popstate-nya bisa
  tiba setelah pengguna membuka menu lain sehingga lembar baru ikut tertutup. Sekarang ada penanda
  `menungguBack` — popstate pertama setelah `tutup()` diakui sebagai back() kita sendiri.
- **Hanya pesan FLASH yang boleh menutup lembar.** Dulu `dok.querySelector('.pesan-sukses')`;
  halaman yang memuat kotak `.pesan-sukses` STATIS (mis. `views/lisensi/tenant.ejs`,
  `views/bayar/detail.ejs`, `views/notifikasi/index.ejs`) menutup lembarnya sendiri begitu dibuka.
  Sekarang pemeriksaannya `dok.querySelector('[data-flash].pesan-sukses')`, dan markup flash di
  `views/partials/kepala.ejs` diberi atribut **`data-flash="1"`**. Jangan menghapus atribut itu —
  tanpa itu auto-close setelah simpan berhenti bekerja (dijaga `test/hp.js`).
- `buka()` tidak lagi `pushState` bila lembar memang sudah terbuka (tap ganda tidak menumpuk entri).

### 3. "di beranda pembayaran ganti namanya dengan riwayat pembayaran dan isi menu catat bayar dihapus"
- Label menu **Pembayaran → "Riwayat Pembayaran"** (`src/lib/menu.js`, admin & operator), judul
  halaman `/pembayaran` (`views/tagihan/pembayaran.ejs` + `judul` di `src/routes/tagihan.js`), dan
  label tab bilah bawah HP operator menjadi **"Riwayat"** (pendek, supaya muat).
- **Form "Catat Pembayaran" DIHAPUS untuk ADMIN** (pencatatan pembayaran ada di Tagihan → detail
  tagihan → "Terima Pembayaran"); halaman menampilkan tombol pintasan **"🧾 Catat bayar di Tagihan"**
  (`/tagihan?status=belum`). Kartu untuk admin tinggal **"Tagihan Belum Lunas"** (daftar pintasan
  Kasir). **Untuk OPERATOR form itu DIPERTAHANKAN** — menu Tagihan tidak ada di menu operator,
  jadi tanpa form ini operator kehilangan satu-satunya jalan mencatat pembayaran.
  Rute `POST /pembayaran/catat` TIDAK dihapus (dipakai form operator + uji).

Uji: `test/hp.js` (tanpa kotak Jual Voucher, label Riwayat Pembayaran, lembar tidak menutup sendiri
walau halaman di dalamnya punya kotak sukses statis, dan lembar baru tidak tertutup oleh back()
penutupan sebelumnya), `test/smoke.js` (halaman /pembayaran untuk admin tanpa form, untuk operator
dengan form, tombol Jual Voucher di halaman Voucher, sidebar web tetap).

## TOMBOL "MULAI ULANG" DIHAPUS — PEMBARUAN MULAI ULANG SENDIRI (19 Des 2026)

Permintaan user: *"tombol mulai ulang dihapus, nanti saat proses update aplikasi langsung otomatis
mulai ulang supaya tidak banyak tombol"*.

- **Tombol "🔄 Mulai ulang aplikasi" DIHAPUS** dari kartu Pembaruan Sistem
  (`views/pengaturan/index.ejs`). Jangan dihidupkan lagi di halaman itu (dijaga `test/hp.js`:
  "tombol 'Mulai ulang aplikasi' sudah dihapus").
- `POST /pengaturan/pembaruan/tarik` sekarang: setelah `git pull` berhasil
  (`hasil.ok && hasil.perluMulaiUlang`) DAN `Pembaruan.bisaMulaiUlang()` (systemd `Restart=always`,
  terdeteksi dari `INVOCATION_ID`) → balas halaman `halamanMulaiUlang()` lalu
  `setTimeout(process.exit(0), 800)`. systemd menyalakan ulang proses dengan kode baru
  (migrasi skema berjalan saat boot). Flash "Pembaruan terpasang…" tetap tersimpan di sesi,
  jadi halaman Pengaturan menampilkannya setelah aplikasi hidup lagi.
- **Tanpa systemd** (`npm start` di terminal) aplikasi TIDAK mematikan dirinya sendiri (akan mati
  permanen). Yang tampil hanya keterangan `sudo systemctl restart billing` — tanpa tombol.
- Penanda `pembaruan_perlu_mulai_ulang` dikembalikan ke `'0'` **saat boot** (`server.js`, setelah
  `set.seed()`): boot = kode baru sudah dipakai. Tanpa ini keterangan "belum dijalankan ulang"
  menetap selamanya setelah pembaruan.
- Rute `POST /pengaturan/pembaruan/mulai-ulang` DIPERTAHANKAN (tanpa tombol di UI) untuk pemanggilan
  manual/langsung; perintahnya tetap sama.
- Dokumen ikut diperbarui: `docs/PASANG-GITHUB.md` §2 & §4, `docs/JUAL-LISENSI.md`.

## Peran & hak akses
- `admin`: semua. `operator`: member, tagihan/kasir, PPPoE, sesi, voucher, profil hotspot, kas — TIDAK
  boleh pengaturan/pengguna/NAS/log. `reseller`: member & tagihan MILIKNYA, voucher, saldo, penjualan.
- `pelanggan`: hanya portal (`/dashboard` = portal) + `/akun`; menu lain tidak ditampilkan
  (`menu.js` keluar lebih awal untuk peran pelanggan).

## Testing
- `npm test` → `test/smoke.js` (156 cek, alur 4 peran, API sesi, unggah logo, CSV). DB sementara di
  `/tmp` (`DB_PATH`), JANGAN diarahkan ke `data/billing.db`.
- `npm run test:visual` → `test/visual.js` (93 cek).
- `npm run test:hp` → `test/hp.js` (205 cek). Bila EADDRINUSE: `PORT=3993 node test/visual.js`.
- `npm run test:lisensi-server` → `test/lisensi-server.js` (23 cek): aplikasi pembeli ↔ server lisensi
  terpisah (`lisensi-7x4q`), termasuk memastikan alamat server tidak bocor ke halaman pembeli.
- `npm run test:subpath` → `test/subpath.js` (14 cek): meniru header `X-Public-Base-Path=/billing-universal`
  dan memastikan redirect, link sidebar, aset, form, dan manifest ikut berprefix.
- `npm run test:router` → `test/router.js` (73 cek) dengan router MikroTik tiruan (protokol asli).
- `npm run test:migrasi` → `test/migrasi.js` (21 cek): upgrade dari skema v1 + data lama tetap utuh.
- `npm run test:lisensi` → `test/lisensi.js` (50 cek): dua aplikasi + gateway tiruan (lihat bagian lisensi).
- `npm run test:terpusat` → `test/terpusat.js` (71 cek): banyak pembeli dalam satu aplikasi, isolasi
  data, sesi terpusat, penguncian per pembeli, perpanjangan otomatis, migrasi semua DB pembeli.
- `npm run test:uji` → `test/uji-coba.js` (33 cek): masa uji coba, terkunci otomatis, aktivasi
  yang gagal tidak memindahkan mode, mode `mati`/`pemilik` tidak terkunci, `/t/<kode>` tidak ikut terkunci.
- `npm run test:pembaruan` → `test/pembaruan.js` (32 cek): `git pull` sungguhan di repo sementara
  (remote bare + kerja + clone), termasuk penolakan folder kotor dan pemanggilan `npm install`.
- `npm run test:fitur` → `test/fitur-baru.js` (48 cek): WhatsApp, bayar online + callback,
  peta, ACS memakai server tiruan.
- `npm run test:semua` → semuanya (urutan: migrasi, smoke, router, lisensi, terpusat, uji,
  pembaruan, fitur, hp, visual, subpath).
- Saat menambah halaman baru, tambahkan ke daftar halaman di kedua uji (200 + tidak melebar 390px).

## Berkas penting
- `src/lib/tagihan.js` (mesin tagihan/pembayaran + alokasi & pembatalan), `src/lib/statistik.js`
  (semua angka dashboard/laporan), `src/lib/settings.js` (pengaturan + nilai bawaan `DEFAULT`),
  `src/middleware/auth.js` (sesi, globals, `requireRole`, `flashSimpan`, badge menu),
  `src/lib/menu.js` (sidebar), `src/lib/media.js`, `src/lib/tampilan.js` (manifest + versi aset).
- `deploy/` (systemd, Caddyfile, nginx, `pasang-layanan.sh`, `backup-harian.sh`), `docs/PASANG-SERVER.md`,
  `public/pratinjau/dashboard.png` (+ versi HP) untuk pratinjau tampilan.

## Batasan versi ini (jujur)
- Model terpusat **sudah ada** (lihat bagian "MODEL TERPUSAT" di atas). Keterbatasan yang harus
  tetap disampaikan ke pembeli: seluruh data pembeli terpusat berada di server penyedia (perlu
  cadangan & kepercayaan), dan lisensi pasang-sendiri tetap bisa dilewati pembeli teknis karena
  aplikasinya ada di server pembeli.
- **Sudah ada**: login MikroTik API (tulis PPP secret & profil, tarik sesi), uji port/koneksi NAS,
  jalur cadangan `POST /api/sesi/lapor` (token `X-Api-Token`), pencatatan sesi manual.
- **Lisensi (10 Des 2026)**: instalasi baru berjalan di mode **uji coba** lalu terkunci sampai kode
  lisensi dimasukkan, dan pembaruan satu klik tersedia untuk pemasangan lewat **`git clone`** dari
  repo publik. Yang harus tetap dikatakan jujur: kode lisensi berjalan di server pembeli sehingga
  pembeli teknis bisa melewatinya, dan pemasangan dari zip tidak punya tombol pembaruan otomatis.
- **Belum termasuk**: pemasangan voucher ke hotspot router,
  api-ssl 8729, pengujian di RouterOS v6, dan pemanggilan payment gateway (kredensialnya disimpan,
  pembayaran masih manual + invoice). Jangan mengklaim fitur ini ada.
- WhatsApp: hanya tautan `wa.me` dari template pesan (tidak ada pengiriman otomatis).

## PANEL PENYEWA: GANTI / HAPUS KODE LISENSI (19 Des 2026)

Permintaan user: **"di menu penyewa bisa edit/hapus lisensi supaya gampang klo lisensi ganti"**.

- Form kode lisensi di kartu penyewa (`views/pembeli/index.ejs`) **tidak lagi disembunyikan di
  `<details>`**: satu baris isian + tombol **💾 Ganti & cek** (teks "Pasang & cek" bila masih kosong),
  di bawahnya tombol **🗑 Hapus lisensi** (hanya dirender bila penyewa masih punya kode).
  Reset sandi admin tetap di `<details>` sendiri. Jangan mengembalikan form kode ke dalam `<details>`
  atau memakai tabel lebar.
- Rute baru `POST /pembeli/:id/lisensi/hapus` (panel pemilik, `requireLogin` + `requireRole('admin')`):
  mengosongkan `lisensi_kode`, `lisensi_sampai`, `lisensi_dicek_pada`, `lisensi_jaringan`,
  `lisensi_pesan` di tabel master `pembeli`, memanggil `Tenant.lupakanCache(kode)` supaya status
  langsung berubah, lalu audit `PENYEWA_LISENSI_HAPUS`. **Yang dihapus HANYA data lisensi** —
  database penyewa (`data/pembeli/<kode>.db`) dan seluruh data pelanggan TIDAK disentuh; akun penyewa
  langsung terkunci (`belum_aktif`) sampai kode dipasang lagi.
- Sidik di server lisensi tidak diubah dari sini. Kode yang sama boleh ditempel ulang (sidik penyewa
  deterministik dari `kode` + `sidik_instalasi`, jadi tidak perlu "Lepas pengikatan"); kalau kodenya
  mau dipakai penyewa LAIN, "Lepas pengikatan" harus dilakukan di panel server lisensi (`lisensi-7x4q`).
- Masa berlaku TIDAK bisa diubah dari panel ini (dijaga jujur): diatur di server lisensi, lalu tekan
  **Cek lisensi**. Keterangan ini ditulis di bawah isian kode.
- Uji: `node test/tenant.js` bagian **6b** (hapus → kode & tanggal kosong, penyewa 402, DB penyewa
  tetap ada, tombol Hapus hilang saat kode kosong, tempel ulang kode → penyewa terbuka lagi).
  `test/visual.js` juga merender `/pembeli` di 390px (tidak melebar).

## OFFLINE PPPoE DARI PPP SECRET ROUTER + TAGIHAN BOLEH DIBAYAR KURANG (20 Des 2026)

Permintaan user: *"untuk bagian offline pppoe ambil dari data secret mikrotik yang tidak ada di
online"* dan *"untuk tagihan prinsipnya bisa pembayaran kurang dan bisa di partial ke bulan
berikutnya"* → dipilih: **sisa kurang tetap menempel di bulan itu (status `sebagian`), bisa
dicicil kapan saja.**

### 1. `router_secret` (cermin secret router) + angka offline

- Tabel baru `router_secret` (di `src/schema.sql`, jadi otomatis dibuat di semua database):
  `username, password, profile, disabled, komentar, router_id, nas_id, terakhir_lihat`.
  Isinya **CERMIN** — sumber kebenaran tetap router; ditimpa penuh tiap penarikan.
- `RouterSync.tarikSesi()` sekarang membuka SATU koneksi (`mk.bukaKlien`) lalu membaca
  `/ppp/active` DAN `/ppp/secret`; daftar secret disimpan lewat `simpanSecretRouter()`
  (diekpor juga untuk uji). Kalau `/ppp/secret` gagal dibaca, penarikan sesi tetap jalan.
  Pesan hasil ikut menyebut jumlah secret (`… 123 PPP secret di router.`).
- `S.ringkasPppoe()` — definisi offline BARU (dipakai beranda + kartu + halaman):
  `offline` = username unik dari **gabungan** (akun `pppoe_akun` status aktif) ∪
  (`router_secret` dengan `disabled = 0`) yang **TIDAK punya sesi aktif**.
  Tambahan field: `routerSecret` (jumlah secret di router) dan `offlineRouterSaja`
  (secret offline yang belum punya akun aplikasi). Untuk peran reseller tetap rumus lama
  (`akunAktif − akunOnline`) karena secret router tidak terikat reseller.
- Halaman `/pppoe`: baris `router_secret` yang belum ada di `pppoe_akun` ikut tampil di tabel
  yang SAMA (badge **"di router"**, kolom Router), disaring mengikuti `?status` (offline /
  online / semua) + `?q`, dan punya tombol **➕ Impor** → `POST /pppoe/impor-router`
  (membuat akun aplikasi: paket dicocokkan dari nama `profile`, `disabled` → nonaktif).
  Jangan menambah definisi offline kedua di route — angka dan daftar harus satu definisi.
- Uji: `test/router.js` bagian **6a** (cermin tersimpan, `disabled` tidak dihitung offline,
  offline = gabungan), `test/smoke.js` (daftar `/pppoe?status=offline` memuat baris secret
  router, tanda "di router", impor jadi akun dengan paket cocok).

### 2. Pembayaran kurang = cicilan (sisa menempel di bulan itu)

- Mesin `src/lib/tagihan.js` SUDAH benar untuk cicilan (dibayar sebagian → `sebagian`,
  alokasi tercatat per pembayaran). Yang ditambah di 20 Des 2026 hanya **kejelasan**:
  - `POST /tagihan/:id/bayar`: setelah menyimpan, sisa tagihan dibaca ulang → pesan flash
    menyebut *"Dibayar sebagian — sisa Rp X tetap di tagihan <bulan> (status: sebagian) dan
    bisa dicicil kapan saja"*; `POST /pembayaran/catat` menyebut sisa tunggakan.
  - WhatsApp `pembayaranDiterima()` menerima `sisa` & `status` → template `pesan_pembayaran`
    bisa memakai `%sisa%` dan `%status%` (variabel baru di `isiPesan`).
  - `views/tagihan/detail.ejs`: label "Nominal diterima (boleh kurang — cicilan)" + penjelasan
    sisa menempel di bulan itu; judul riwayat jadi "Riwayat Pembayaran / Cicilan".
- **JANGAN** memindahkan sisa ke tagihan bulan berikutnya dan **JANGAN** menghapus sisa:
  keputusan user = sisa tetap di tagihan bulan itu, bisa dicicil berkali-kali.
- Uji: `test/smoke.js` bagian **3c** (bayar 60rb dari 150rb → sebagian, tidak ada tagihan
  bulan berikutnya, cicilan ke-2 & pelunasan, 3 baris alokasi + 3 baris kas, pesan sisa).
