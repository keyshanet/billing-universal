'use strict';
// Pusat notifikasi dalam aplikasi (lonceng di bilah atas).
const express = require('express');
const Notif = require('../lib/notifikasi');
const { requireLogin } = require('../middleware/auth');

const router = express.Router();

router.get('/notifikasi', requireLogin, (req, res) => {
  res.render('notifikasi/index', {
    judul: 'Notifikasi',
    rows: Notif.daftar({ userId: req.user.id, batas: 200 }),
    belum: Notif.jumlahBelumDibaca(req.user.id),
  });
});

router.post('/notifikasi/baca', requireLogin, (req, res) => {
  Notif.tandaiDibaca(req.body.id ? Number(req.body.id) : null, req.user.id);
  res.redirect(`${req.BASE}/notifikasi`);
});

module.exports = router;
