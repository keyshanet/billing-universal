'use strict';
/**
 * ACS / GenieACS (TR-069) — daftar perangkat pelanggan, WiFi, reboot, refresh.
 *
 * Memakai Northbound Interface (NBI) GenieACS apa adanya:
 *   GET  /devices/?query=<json>&projection=<kolom>
 *   POST /devices/<id>/tasks?timeout=…   (refreshObject / setParameterValues / reboot)
 *
 * ATURAN:
 *  - Tanpa `acs_url` diisi, modul ini TIDAK melakukan apa pun (jangan menebak alamat).
 *  - "Perintah diterima" BUKAN "nilai berubah": GenieACS menjawab 200 saat tugas masuk
 *    antrean. Nilai baru hanya terlihat setelah perangkat melakukan inform. Karena itu
 *    `setWifi()` mengembalikan pesan yang jujur, dan UI meminta operator menekan
 *    "Refresh" lalu memeriksa hasilnya (bukan mengklaim berhasil).
 *  - Indeks SSID mengikuti fakta perangkat yang dipakai pengguna: **index 1 = 2,4G,
 *    index 5 = 5G**. Nomor index selalu ditampilkan supaya operator tahu apa yang diubah.
 */
const set = require('./settings');

function konfig() {
  const s = set.semua();
  return {
    aktif: String(s.acs_aktif) === '1',
    url: String(s.acs_url || '').trim().replace(/\/+$/, ''),
    user: String(s.acs_user || '').trim(),
    password: String(s.acs_password || ''),
    timeout: Math.max(1000, Number(s.acs_timeout) || 8000),
  };
}

function siap() {
  const k = konfig();
  return Boolean(k.aktif && k.url);
}

function alasanBelumSiap() {
  const k = konfig();
  if (!k.aktif) return 'ACS belum diaktifkan (Pengaturan → ACS).';
  if (!k.url) return 'Alamat GenieACS (NBI) belum diisi di Pengaturan → ACS.';
  return '';
}

async function minta(jalur, opsi = {}) {
  const k = konfig();
  if (!siap()) throw new Error(alasanBelumSiap());
  const headers = { accept: 'application/json', ...(opsi.headers || {}) };
  if (k.user) headers.authorization = `Basic ${Buffer.from(`${k.user}:${k.password}`).toString('base64')}`;
  let body = opsi.body;
  if (body && typeof body !== 'string') {
    body = JSON.stringify(body);
    headers['content-type'] = 'application/json';
  }
  const res = await fetch(`${k.url}${jalur}`, {
    method: opsi.method || (body ? 'POST' : 'GET'),
    headers, body, signal: AbortSignal.timeout(k.timeout + (opsi.tunggu || 0)),
  });
  const teks = await res.text();
  let json = null;
  try { json = teks ? JSON.parse(teks) : null; } catch (e) { /* bukan JSON */ }
  if (!res.ok) {
    const pesan = (json && (json.message || json.error)) || teks.slice(0, 200) || `HTTP ${res.status}`;
    throw new Error(`GenieACS menjawab ${res.status}: ${pesan}`);
  }
  return json;
}

/* ------------------------------------------------------------------ baca data */

function nilai(obj, jalur) {
  let cur = obj;
  for (const bagian of String(jalur).split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[bagian];
  }
  if (cur && typeof cur === 'object' && '_value' in cur) return cur._value;
  return cur;
}

const JALUR = {
  ssid24: 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID',
  ssid5: 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.SSID',
  sandi24: 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.KeyPassphrase',
  sandi5: 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.KeyPassphrase',
  ip: 'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANIPConnection.1.ExternalIPAddress',
  model: 'InternetGatewayDevice.DeviceInfo.ModelName',
  vendor: 'InternetGatewayDevice.DeviceInfo.Manufacturer',
  serial: 'InternetGatewayDevice.DeviceInfo.SerialNumber',
};

/** Ubah satu dokumen perangkat GenieACS menjadi objek ringkas yang dipakai UI. */
function ringkas(d) {
  const id = String(d._id || '');
  const last = d._lastInform || '';
  const ms = last ? new Date(last).getTime() : NaN;
  return {
    id,
    serial: String(nilai(d, JALUR.serial) || id),
    model: String(nilai(d, JALUR.model) || ''),
    vendor: String(nilai(d, JALUR.vendor) || ''),
    ssid24: String(nilai(d, JALUR.ssid24) || ''),
    ssid5: String(nilai(d, JALUR.ssid5) || ''),
    ip: String(nilai(d, JALUR.ip) || ''),
    lastInform: last ? String(last).replace('T', ' ').slice(0, 19) : '',
    online: Number.isFinite(ms) ? (Date.now() - ms) < 10 * 60 * 1000 : false,
    mentah: d,
  };
}

const PROYEKSI = [
  '_id', '_lastInform', JALUR.serial, JALUR.model, JALUR.vendor, JALUR.ssid24, JALUR.ssid5, JALUR.ip,
].join(',');

async function daftarPerangkat({ cari = '', batas = 100 } = {}) {
  const query = {};
  const c = String(cari || '').trim();
  if (c) {
    // Cari berdasarkan serial atau SSID (dua kolom yang paling sering dipakai operator).
    query.$or = [{ [JALUR.serial]: c }, { [JALUR.ssid24]: c }, { _id: c }];
  }
  const jalur = `/devices/?query=${encodeURIComponent(JSON.stringify(query))}`
    + `&projection=${encodeURIComponent(PROYEKSI)}&limit=${Math.max(1, Math.min(500, Number(batas) || 100))}`;
  const data = await minta(jalur);
  return (Array.isArray(data) ? data : []).map(ringkas);
}

async function detailPerangkat(id) {
  const data = await minta(`/devices/?query=${encodeURIComponent(JSON.stringify({ _id: String(id) }))}`);
  const d = Array.isArray(data) ? data[0] : null;
  return d ? ringkas(d) : null;
}

/* ------------------------------------------------------------------- tugas */

async function tugas(id, isi, tunggu = 6000) {
  return minta(`/devices/${encodeURIComponent(String(id))}/tasks?timeout=${tunggu}&connection_request=`, {
    body: isi, tunggu,
  });
}

async function refresh(id) {
  await tugas(id, { name: 'refreshObject' }, 20000);
  return {
    ok: true,
    pesan: 'Permintaan refresh dikirim. Nilai terbaru muncul setelah perangkat melakukan inform '
      + '(biasanya beberapa detik sampai beberapa menit).',
  };
}

async function reboot(id) {
  await tugas(id, { name: 'reboot' }, 5000);
  return { ok: true, pesan: 'Perintah reboot dikirim ke perangkat (bukan berarti sudah selesai reboot).' };
}

/**
 * Ubah SSID + password WiFi 2,4G (index 1) dan 5G (index 5).
 * @param {string} id  _id perangkat
 * @param {{ssid?:string, sandi?:string, band?:'dua'|'lima'|'semua'}} opsi
 */
async function setWifi(id, { ssid, sandi, band = 'semua' } = {}) {
  const nilaiBaru = [];
  const pasang = (bandIdx) => {
    if (String(ssid || '').trim()) {
      nilaiBaru.push([JALUR[`ssid${bandIdx}`], String(ssid).trim(), 'xsd:string']);
    }
    if (String(sandi || '').length) {
      // JANGAN memasang batas MINIMUM di sini: panjang password WiFi ditentukan perangkat
      // (sebagian ONU menerima 8 karakter, sebagian menerima lebih pendek). Hanya batas atas.
      if (String(sandi).length > 64) throw new Error('Password WiFi maksimal 64 karakter.');
      nilaiBaru.push([JALUR[`sandi${bandIdx}`], String(sandi), 'xsd:string']);
    }
  };
  if (band === 'dua' || band === 'semua') pasang(24);
  if (band === 'lima' || band === 'semua') pasang(5);
  if (!nilaiBaru.length) return { ok: false, pesan: 'SSID/password kosong — tidak ada yang diubah.' };
  await tugas(id, { name: 'setParameterValues', parameterValues: nilaiBaru }, 10000);
  const daftar = nilaiBaru.map(([p]) => p.split('.').slice(0, -1).pop());
  return {
    ok: true,
    pesan: `Perintah ubah WiFi dikirim (index SSID ${daftar.join(' & ')}). `
      + 'Ini BARU permintaan — periksa hasilnya dengan menekan Refresh setelah perangkat inform.',
    perubahan: nilaiBaru.length,
  };
}

/* --------------------------------------------------------------- sinkron DB */

/**
 * Tarik daftar perangkat dari GenieACS ke tabel `ont` + tautkan pelanggan lewat
 * `pelanggan.acs_serial` (bila diisi). Perangkat yang tidak ada lagi di ACS ditandai
 * `offline` (tidak dihapus — riwayat pelanggan tetap bisa dilacak).
 */
async function sinkron() {
  if (!siap()) return { ok: false, pesan: alasanBelumSiap(), jumlah: 0 };
  let daftar;
  try {
    daftar = await daftarPerangkat({ batas: 500 });
  } catch (e) {
    set.simpan({ acs_terakhir: `Gagal: ${e.message}` });
    return { ok: false, pesan: `Gagal menghubungi GenieACS: ${e.message}`, jumlah: 0 };
  }
  const db = require('../db');
  let baru = 0; let diperbarui = 0; let terhubung = 0;
  const kerja = db.transaction(() => {
    const cariPelanggan = db.prepare('SELECT id FROM pelanggan WHERE lower(trim(acs_serial)) = lower(?) LIMIT 1');
    for (const d of daftar) {
      const pel = cariPelanggan.get(d.serial || d.id);
      if (pel) terhubung++;
      const ada = db.prepare('SELECT id FROM ont WHERE serial = ?').get(d.id);
      if (ada) {
        db.prepare(`UPDATE ont SET model = ?, vendor = ?, ssid = ?, last_inform = ?, status = ?, ip = ?,
              pelanggan_id = COALESCE(?, pelanggan_id), sinkron_at = datetime('now','localtime') WHERE id = ?`)
          .run(d.model || null, d.vendor || null, d.ssid24 || null, d.lastInform || null,
            d.online ? 'online' : 'offline', d.ip || null, pel ? pel.id : null, ada.id);
        diperbarui++;
      } else {
        db.prepare(`INSERT INTO ont (pelanggan_id, serial, model, vendor, ssid, last_inform, status, ip, sinkron_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))`)
          .run(pel ? pel.id : null, d.id, d.model || null, d.vendor || null, d.ssid24 || null,
            d.lastInform || null, d.online ? 'online' : 'offline', d.ip || null);
        baru++;
      }
    }
  });
  kerja();
  const pesan = `Sinkron ACS: ${daftar.length} perangkat (${baru} baru, ${diperbarui} diperbarui, `
    + `${terhubung} tertaut ke pelanggan).`;
  set.simpan({ acs_terakhir: pesan });
  return { ok: true, pesan, jumlah: daftar.length, baru, diperbarui, terhubung };
}

module.exports = {
  konfig, siap, alasanBelumSiap, minta, daftarPerangkat, detailPerangkat,
  refresh, reboot, setWifi, sinkron, JALUR, nilai,
};
