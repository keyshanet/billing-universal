'use strict';
const crypto = require('crypto');

// Password disimpan sebagai scrypt (tidak pernah mentah).
function hashPassword(sandi) {
  const garam = crypto.randomBytes(16).toString('hex');
  const kunci = crypto.scryptSync(String(sandi), garam, 32).toString('hex');
  return `scrypt$${garam}$${kunci}`;
}

function verifyPassword(sandi, tersimpan) {
  try {
    const [jenis, garam, kunci] = String(tersimpan || '').split('$');
    if (jenis !== 'scrypt' || !garam || !kunci) return false;
    const uji = crypto.scryptSync(String(sandi), garam, 32);
    const asli = Buffer.from(kunci, 'hex');
    if (uji.length !== asli.length) return false;
    return crypto.timingSafeEqual(uji, asli);
  } catch (e) {
    return false;
  }
}

module.exports = { hashPassword, verifyPassword };
