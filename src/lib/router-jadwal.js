'use strict';
/**
 * Penjadwal penarikan sesi PPP dari router MikroTik.
 *
 * Dinyalakan dari `server.js` saat aplikasi start, dan diatur ulang dari halaman
 * kartu "Sinkron MikroTik" di halaman NAS (#sinkron) supaya perubahan jeda/tombol langsung
 * berlaku tanpa restart.
 *
 * Aturan:
 *  - Timer `unref()` → tidak menahan proses tetap hidup (penting untuk `npm test`).
 *  - Hanya berjalan bila `router_sesi_otomatis = '1'`.
 *  - Tidak boleh ada dua penarikan berjalan bersamaan (`sedangJalan`).
 *  - Bila penarikan gagal, sesi TIDAK langsung ditutup; `tutupSesiRouterBasi()`
 *    yang menanganinya setelah beberapa kegagalan beruntun.
 */
const set = require('./settings');
const audit = require('./audit');
const RouterSync = require('./router-sync');

let timer = null;
let sedangJalan = false;

async function jalankanSekali({ catatLog = false } = {}) {
  const cfg = set.semua();
  if (!RouterSync.tarikSesiAktif(cfg)) return { ok: false, pesan: 'Penarikan sesi otomatis sedang dimatikan.' };
  if (sedangJalan) return { ok: false, pesan: 'Penarikan sebelumnya masih berjalan.' };
  sedangJalan = true;
  try {
    const hasil = await RouterSync.tarikSesi({ catatLog });
    if (!hasil.ok) {
      console.warn(`[router] tarik sesi gagal: ${hasil.pesan}`);
      try {
        const jaga = RouterSync.tutupSesiRouterBasi();
        if (jaga.ditutup) {
          console.warn(`[router] penjaga sesi beku: ${jaga.pesan}`);
          audit.sistem('SESI_BEKU', jaga.pesan);
        }
      } catch (e) { /* diabaikan */ }
    }
    return hasil;
  } catch (e) {
    console.warn(`[router] penarikan sesi bermasalah: ${e.message}`);
    return { ok: false, pesan: e.message };
  } finally {
    sedangJalan = false;
  }
}

function aturUlang() {
  if (timer) { clearInterval(timer); timer = null; }
  const cfg = set.semua();
  if (!RouterSync.tarikSesiAktif(cfg)) return { aktif: false, jeda: null };
  const menit = RouterSync.jedaMenit(cfg);
  timer = setInterval(() => { jalankanSekali(); }, menit * 60 * 1000);
  if (timer.unref) timer.unref();
  // Jalankan sekali di awal (jeda singkat supaya server selesai menyala dulu).
  const awal = setTimeout(() => { jalankanSekali(); }, 4000);
  if (awal.unref) awal.unref();
  return { aktif: true, jeda: menit };
}

function hentikan() {
  if (timer) { clearInterval(timer); timer = null; }
}

function keadaan() {
  return {
    aktif: Boolean(timer),
    sedangJalan,
    jeda: timer ? RouterSync.jedaMenit(set.semua()) : null,
  };
}

module.exports = { aturUlang, hentikan, keadaan, jalankanSekali };
