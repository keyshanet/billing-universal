/* Billing Universal — interaksi halaman (tanpa pustaka luar) */
(function () {
  'use strict';
  // Awalan aplikasi (mis. '/billing-universal' + '/t/<kode>'). Halaman yang memakai partial
  // kaki sudah mengisi window.BASE_APP; halaman PUBLIK (login/setup/bayar) tidak — dulu
  // akibatnya service worker didaftarkan ke '/sw.js' (salah → 404/redirect → aplikasi tidak
  // bisa dipasang). Sekarang diturunkan dari lokasi skrip ini sendiri: …<base>/js/app.js.
  var BASE = window.BASE_APP;
  if (typeof BASE !== 'string') {
    var skripIni = document.currentScript && document.currentScript.src ? document.currentScript.src : '';
    var potong = skripIni.indexOf('/js/app.js');
    var dasar = potong >= 0 ? skripIni.slice(0, potong) : '';
    // `src` berupa URL penuh — ambil bagian jalurnya saja ('/billing-universal').
    try { dasar = new URL(dasar, location.href).pathname; } catch (e) { /* diabaikan */ }
    BASE = String(dasar).replace(/\/+$/, '');
  }
  // Simpan hasilnya supaya skrip lain / uji bisa membacanya (halaman publik dulu tidak
  // pernah mengisi nilai ini).
  window.BASE_APP = BASE;

  // ---- Buka/tutup sidebar di HP ----
  document.querySelectorAll('[data-tutup="sidebar"]').forEach(function (el) {
    el.addEventListener('click', function (e) {
      if (el.classList.contains('tombol-menu')) e.preventDefault();
      document.body.classList.toggle('menu-terbuka');
    });
  });

  // ---- Jam server (waktu perangkat + label zona) ----
  var jamEl = document.getElementById('jam-server');
  if (jamEl) {
    var jalan = function () {
      var d = new Date();
      var hari = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'][d.getDay()];
      var bulan = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'][d.getMonth()];
      var p = function (n) { return String(n).padStart(2, '0'); };
      jamEl.textContent = hari + ', ' + d.getDate() + ' ' + bulan + ' ' + d.getFullYear() + ' · ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    };
    jalan();
    setInterval(jalan, 1000);
  }

  // ---- Konfirmasi (tombol / form ber-data-konfirmasi) ----
  document.querySelectorAll('form[data-konfirmasi]').forEach(function (f) {
    f.addEventListener('submit', function (e) {
      if (!window.confirm(f.getAttribute('data-konfirmasi'))) e.preventDefault();
    });
  });
  document.querySelectorAll('button[data-konfirmasi]').forEach(function (b) {
    b.addEventListener('click', function (e) {
      if (!window.confirm(b.getAttribute('data-konfirmasi'))) e.preventDefault();
    });
  });

  // ---- Salin ke papan klip ----
  document.querySelectorAll('[data-salin]').forEach(function (t) {
    t.addEventListener('click', function () {
      var target = document.getElementById(t.getAttribute('data-salin'));
      if (!target) return;
      var teks = target.value !== undefined ? target.value : target.textContent;
      var info = t.parentElement ? t.parentElement.querySelector('.salin-info') : null;
      var tandai = function (pesan) { if (info) { info.textContent = pesan; setTimeout(function () { info.textContent = ''; }, 2500); } };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(teks).then(function () { tandai('tersalin ✓'); }, function () { tandai('gagal menyalin — pilih manual'); });
      } else {
        var ta = document.createElement('textarea');
        ta.value = teks; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); tandai('tersalin ✓'); } catch (e) { tandai('gagal menyalin'); }
        document.body.removeChild(ta);
      }
    });
  });

  // ---- Lihat password ----
  document.querySelectorAll('[data-lihat-sandi]').forEach(function (b) {
    b.addEventListener('click', function () {
      var input = document.getElementById(b.getAttribute('data-lihat-sandi'));
      if (!input) return;
      input.type = input.type === 'password' ? 'text' : 'password';
    });
  });

  // ---- Isi otomatis: harga profil -> total penjualan ----
  var formJual = document.querySelector('[data-jual="1"]');
  if (formJual) {
    var pilihProfil = formJual.querySelector('#jual-profil');
    var isiJumlah = formJual.querySelector('#jual-jumlah');
    var isiHarga = formJual.querySelector('#jual-harga');
    var totalEl = document.getElementById('jual-total');
    var hitung = function () {
      var opsi = pilihProfil ? pilihProfil.options[pilihProfil.selectedIndex] : null;
      var harga = isiHarga && isiHarga.value !== '' ? Number(String(isiHarga.value).replace(/[^0-9]/g, '')) : (opsi ? Number(opsi.getAttribute('data-harga') || 0) : 0);
      var jumlah = isiJumlah ? Math.max(1, Number(isiJumlah.value) || 1) : 1;
      if (totalEl) totalEl.textContent = 'Rp ' + (harga * jumlah).toLocaleString('id-ID');
    };
    ['change', 'input'].forEach(function (ev) {
      if (pilihProfil) pilihProfil.addEventListener(ev, function () {
        var o = pilihProfil.options[pilihProfil.selectedIndex];
        if (isiHarga && o) isiHarga.value = o.getAttribute('data-harga');
        hitung();
      });
      if (isiJumlah) isiJumlah.addEventListener(ev, hitung);
      if (isiHarga) isiHarga.addEventListener(ev, hitung);
    });
    hitung();
  }

  // ---- Monitor trafik (canvas sederhana) ----
  var grafik = document.getElementById('grafik-trafik');
  if (grafik && grafik.getContext) {
    var data = [];
    try { data = JSON.parse(grafik.getAttribute('data-nilai') || '[]'); } catch (e) { data = []; }
    var ctx = grafik.getContext('2d');
    var gambar = function () {
      var skala = window.devicePixelRatio || 1;
      var w = grafik.clientWidth || 600;
      var hgt = grafik.clientHeight || 150;
      grafik.width = w * skala; grafik.height = hgt * skala;
      ctx.setTransform(skala, 0, 0, skala, 0, 0);
      ctx.clearRect(0, 0, w, hgt);
      if (!data.length) {
        ctx.fillStyle = '#9aa1b8'; ctx.font = '13px Inter, sans-serif';
        ctx.fillText('Belum ada data trafik. Data terkumpul otomatis setiap menit saat ada sesi aktif.', 10, hgt / 2);
        return;
      }
      var maks = Math.max.apply(null, data.map(function (d) { return Math.max(d.unduh || 0, d.unggah || 0); }).concat([1]));
      var garis = function (kunci, warna) {
        ctx.beginPath(); ctx.strokeStyle = warna; ctx.lineWidth = 2;
        data.forEach(function (d, i) {
          var x = data.length === 1 ? w / 2 : (i / (data.length - 1)) * (w - 8) + 4;
          var y = hgt - 8 - ((d[kunci] || 0) / maks) * (hgt - 20);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.stroke();
      };
      ctx.strokeStyle = '#eef0f6'; ctx.lineWidth = 1;
      for (var g = 1; g < 4; g++) {
        var y = (hgt / 4) * g;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      }
      garis('unduh', '#10b981');
      garis('unggah', '#ef4444');
      ctx.fillStyle = '#9aa1b8'; ctx.font = '11px Inter, sans-serif';
      ctx.fillText('maks ' + maks.toFixed(2) + ' Mbps', 6, 12);
    };
    gambar();
    var tunggu;
    window.addEventListener('resize', function () { clearTimeout(tunggu); tunggu = setTimeout(gambar, 200); });
  }

  // ---- Laporan: kirim filter saat pilihan berubah ----
  document.querySelectorAll('[data-kirim-otomatis]').forEach(function (el) {
    el.addEventListener('change', function () {
      if (el.form) el.form.submit();
    });
  });

  // ---- Tampilan HP: kotak menu membuka halaman sebagai LEMBAR di atas beranda ----
  // Permintaan user 13 Des 2026: "semua sub menu tampilan bergaya modal" — jadi kotak
  // menu di beranda HP (atribut `data-lembar`) TIDAK pindah halaman, melainkan membuka
  // halaman itu di dalam lembar (iframe) yang menutup layar penuh.
  //
  // Kenapa iframe: halaman aslinya (tabel, form, peta, grafik) tetap apa adanya dan
  // skripnya berjalan normal — tidak ada HTML yang ditambal-tambal di sini.
  // Di dalam iframe, tombol/tautan/form tetap bekerja dan tetap di dalam lembar karena
  // tautannya bernavigasi di frame itu sendiri; bilah tab bawah tidak ada sehingga tidak
  // ada jalan keluar yang membingungkan — tombol ✕ menutup lembar.
  // Halaman di dalam lembar menandai dirinya (html.hp-lembar-anak, lihat <head>) supaya
  // judul panjangnya tidak dobel dengan judul bilah lembar.
  var kotakLembar = document.querySelectorAll('a[data-lembar]');
  if (kotakLembar.length) {
    var lembar = null; var bingkai = null; var judulEl = null;
    // Penjaga "lembar menutup sendiri" (keluhan user 18 Des 2026: "saat buka menu
    // kadang-kadang reclose"). Dua sebab nyata yang ditutup di sini:
    //  1. Timer tutup-otomatis setelah simpan TIDAK dibatalkan saat lembar ditutup/dibuka
    //     lagi → timer sisa dari lembar sebelumnya menutup lembar yang baru dibuka.
    //  2. Penutupan lewat tombol ✕ memanggil history.back() yang barunya tiba belakangan;
    //     kalau pengguna langsung membuka menu lain, popstate itu menutup lembar baru.
    //     Karena itu popstate hanya menutup lembar bila bukan back() milik kita sendiri.
    var nomorBuka = 0;      // sesi buka; timer hanya berlaku untuk sesi yang sama
    var jadwalTutup = 0;    // id timer tutup-otomatis (0 = tidak ada)
    var menungguBack = false; // popstate berikutnya adalah back() dari tutup() kita sendiri
    var batalJadwal = function () {
      if (jadwalTutup) { clearTimeout(jadwalTutup); jadwalTutup = 0; }
    };

    var buatLembar = function () {
      if (lembar) return;
      lembar = document.createElement('div');
      lembar.className = 'hp-sheet';
      lembar.id = 'hp-sheet';
      lembar.setAttribute('aria-hidden', 'true');
      lembar.innerHTML = '<div class="hp-sheet-bar">'
        + '<button type="button" class="hp-sheet-tutup" data-sheet-tutup aria-label="Tutup">✕</button>'
        + '<span class="hp-sheet-judul"></span>'
        + '<button type="button" class="hp-sheet-muat" data-sheet-muat aria-label="Muat ulang">⟳</button>'
        + '</div>'
        + '<iframe class="hp-sheet-isi" title="Isi halaman" src="about:blank"></iframe>';
      document.body.appendChild(lembar);
      bingkai = lembar.querySelector('.hp-sheet-isi');
      judulEl = lembar.querySelector('.hp-sheet-judul');

      // Setiap kali isi lembar berganti halaman, judulnya diambil dari judul halaman.
      bingkai.addEventListener('load', function () {
        var judul = 'Menu';
        try {
          var dok = bingkai.contentDocument;
          if (dok) {
            var h1 = dok.querySelector('.kepala-halaman h1') || dok.querySelector('.konten h1');
            if (h1 && h1.textContent.trim()) judul = h1.textContent.trim();
            // Tandai isi lembar (jaga-jaga bila <head> di dalam frame dilewati).
            if (dok.body) dok.body.classList.add('hp-dalam-lembar');

            // Simpan berhasil (ada pesan FLASH sukses) → tutup lembar & segarkan beranda/
            // daftar di belakangnya. Ini yang membuat tombol "Tambah" gaya modal
            // terasa seperti modal sungguhan: isi form, simpan, modal menutup sendiri.
            //
            // HANYA pesan flash ([data-flash], lihat views/partials/kepala.ejs) yang boleh
            // menutup lembar — kotak `.pesan-sukses` STATIS milik halaman (mis. halaman
            // Lisensi) dulu ikut menutup lembar sehingga menu "kadang-kadang reclose".
            // Timer juga diikat ke nomorBuka supaya tidak menutup lembar yang dibuka belakangan.
            if (dok.querySelector('[data-flash].pesan-sukses')) {
              batalJadwal();
              var sesi = nomorBuka;
              jadwalTutup = setTimeout(function () {
                jadwalTutup = 0;
                if (sesi !== nomorBuka) return;                              // sudah buka/tutup lain
                if (!lembar || !lembar.classList.contains('terbuka')) return;
                tutup(true);
                try { location.reload(); } catch (e2) { /* diabaikan */ }
              }, 900);
            }
          }
        } catch (e) { /* lintas-asal: biarkan judul apa adanya */ }
        judulEl.textContent = judul;
      });

      lembar.querySelector('[data-sheet-tutup]').addEventListener('click', function () { tutup(); });
      lembar.querySelector('[data-sheet-muat]').addEventListener('click', function () {
        try { bingkai.contentWindow.location.reload(); } catch (e) { /* diabaikan */ }
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && lembar.classList.contains('terbuka')) tutup();
      });
      window.addEventListener('popstate', function () {
        // popstate pertama setelah tutup() adalah back() kita sendiri — jangan dipakai
        // untuk menutup lembar yang mungkin baru saja dibuka lagi (dulu: "reclose").
        if (menungguBack) { menungguBack = false; return; }
        if (lembar.classList.contains('terbuka')) tutup(true);
      });
    };

    var buka = function (url) {
      buatLembar();
      // Lembar yang sudah terbuka tidak perlu menumpuk entri riwayat baru (tap ganda).
      var sudahTerbuka = lembar.classList.contains('terbuka');
      batalJadwal();
      nomorBuka++;
      judulEl.textContent = 'Memuat…';
      bingkai.setAttribute('src', url);
      lembar.classList.add('terbuka');
      lembar.setAttribute('aria-hidden', 'false');
      document.body.classList.add('lembar-terbuka');
      if (!sudahTerbuka) {
        try { history.pushState({ hpLembar: 1 }, ''); } catch (e) { /* diabaikan */ }
      }
    };

    var tutup = function (dariRiwayat) {
      if (!lembar) return;
      batalJadwal();
      nomorBuka++;               // batalkan timer tutup-otomatis milik sesi sebelumnya
      lembar.classList.remove('terbuka');
      lembar.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('lembar-terbuka');
      bingkai.setAttribute('src', 'about:blank');
      if (dariRiwayat !== true) {
        try {
          if (history.state && history.state.hpLembar) {
            menungguBack = true;
            history.back();
          }
        } catch (e) { /* diabaikan */ }
      }
    };

    kotakLembar.forEach(function (a) {
      a.addEventListener('click', function (e) {
        // Biarkan Ctrl/Cmd-klik & klik tengah membuka tab baru seperti biasa.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
        var url = a.getAttribute('href');
        if (!url || url.charAt(0) === '#') return;
        e.preventDefault();
        buka(url);
      });
    });
  }

  // ======================================================================
  // TOMBOL "TAMBAH" GAYA MODAL (permintaan user 15 Des 2026)
  //   `a[data-tambah]` / `a[data-lembar]` → halaman form dibuka sebagai LEMBAR (iframe),
  //   ditangani blok `data-lembar` di atas (cukup tambahkan atribut itu).
  //   `a[data-modal="#form-x"]` → kartu form yang SUDAH ADA di halaman itu dipindahkan ke
  //   dalam modal (tanpa muat halaman baru). Dipakai tombol "+ Tambah" di semua menu
  //   supaya seragam gaya modal, bukan pindah halaman/scroll.
  // ======================================================================
  // Halaman yang punya tombol "Tambah" mengambang butuh ruang bawah ekstra supaya
  // kartu terakhir tidak tertutup tombolnya (kelas dipakai hp.css).
  if (document.querySelector('.hp-fab')) document.body.classList.add('ada-fab');

  var modal = null; var modalIsi = null; var modalJudul = null; var modalTempat = null;

  var buatModal = function () {
    if (modal) return;
    modal = document.createElement('div');
    modal.className = 'hp-modal';
    modal.id = 'hp-modal';
    modal.setAttribute('aria-hidden', 'true');
    modal.innerHTML = '<div class="hp-modal-kotak" role="dialog" aria-modal="true">'
      + '<div class="hp-modal-bar">'
      + '<button type="button" class="hp-modal-tutup" data-modal-tutup aria-label="Tutup">✕</button>'
      + '<span class="hp-modal-judul"></span>'
      + '</div>'
      + '<div class="hp-modal-isi"></div>'
      + '</div>';
    document.body.appendChild(modal);
    modalIsi = modal.querySelector('.hp-modal-isi');
    modalJudul = modal.querySelector('.hp-modal-judul');
    modal.querySelector('[data-modal-tutup]').addEventListener('click', function () { tutupModal(); });
    modal.addEventListener('click', function (e) { if (e.target === modal) tutupModal(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal.classList.contains('terbuka')) tutupModal();
    });
  };

  var tutupModal = function () {
    if (!modal) return;
    // Kembalikan kartu form ke tempat aslinya supaya halaman tidak kehilangan form.
    if (modalTempat && modalTempat.parentNode && modalIsi.firstChild) {
      modalTempat.parentNode.insertBefore(modalIsi.firstChild, modalTempat);
      modalTempat.parentNode.removeChild(modalTempat);
    }
    modalTempat = null;
    modal.classList.remove('terbuka');
    modal.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('modal-terbuka');
  };

  var bukaModal = function (isi, judul) {
    buatModal();
    modalIsi.innerHTML = '';
    if (typeof isi === 'string') modalIsi.innerHTML = isi;
    else {
      modalTempat = document.createComment('tempat form');
      isi.parentNode.insertBefore(modalTempat, isi);
      modalIsi.appendChild(isi);
    }
    modalJudul.textContent = judul || 'Tambah';
    modal.classList.add('terbuka');
    modal.setAttribute('aria-hidden', 'false');
    document.body.classList.add('modal-terbuka');
    var fokus = modalIsi.querySelector('input:not([type=hidden]), select, textarea');
    if (fokus) { try { fokus.focus({ preventScroll: true }); } catch (e) { /* diabaikan */ } }
  };

  // Buka form (kartu di halaman ini) sebagai modal.
  var judulDari = function (el, cadangan) {
    var h = el.querySelector('.kepala-kartu h2, h2, h3');
    var t = h && h.textContent.trim();
    return t || cadangan || 'Tambah';
  };
  // HANYA di tampilan HP: di WEB tautan "+ Tambah" tetap melompat ke form seperti biasa
  // (tampilan web tidak boleh berubah).
  if (document.body.classList.contains('hp-app')) {
    document.querySelectorAll('a[data-modal]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        var sel = a.getAttribute('data-modal');
        if (!sel) return;
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
        var el = document.querySelector(sel);
        if (!el) return;                      // target tidak ada → biarkan tautan biasa
        e.preventDefault();
        bukaModal(el, judulDari(el, a.getAttribute('data-judul')));
      });
    });
  }

  // ======================================================================
  // PASANG APLIKASI DI HP (PWA)
  //   `[data-pasang-app]` memanggil window.pasangApp(): memakai dialog pemasangan bawaan
  //   browser bila tersedia (beforeinstallprompt). Bila tidak (mis. dibuka di dalam
  //   browser WhatsApp/Facebook, atau iPhone), tampilkan panduan singkat — jangan
  //   menjanjikan pemasangan otomatis yang tidak bisa dilakukan browser.
  // ======================================================================
  var promptPasang = null;
  var sudahTerpasang = function () {
    try {
      return window.matchMedia('(display-mode: standalone)').matches
        || window.navigator.standalone === true;
    } catch (e) { return false; }
  };
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    promptPasang = e;
  });

  var panduanPasang = function () {
    var ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
    var dalam = /FBAN|FBAV|Instagram|Line|WhatsApp|Twitter/i.test(navigator.userAgent);
    var langkah = ios
      ? 'Di Safari: ketuk tombol <b>Bagikan</b> (kotak dengan panah ke atas) → pilih '
        + '<b>Tambah ke Layar Utama</b> → <b>Tambah</b>.'
      : 'Di Chrome: ketuk menu <b>⋮</b> di kanan atas → pilih '
        + '<b>Instal aplikasi</b> / <b>Tambahkan ke Layar Utama</b> → <b>Instal</b>.';
    bukaModal('<div class="petunjuk" style="margin:0">'
      + '<b>Pasang di layar utama HP</b><br>'
      + langkah
      + (dalam ? '<br><br><b>Penting:</b> halaman ini sedang dibuka di dalam aplikasi lain '
        + '(WhatsApp/Instagram). Pemasangan hanya bisa dari browser — buka alamat ini di '
        + 'Chrome/Safari lebih dulu.' : '')
      + '<br><br>Aplikasi yang sudah dipasang akan terbuka tanpa bilah alamat, seperti aplikasi biasa.'
      + '</div>', 'Instal aplikasi');
  };

  window.pasangApp = function () {
    if (sudahTerpasang()) {
      bukaModal('<div class="petunjuk" style="margin:0">Aplikasi ini <b>sudah terpasang</b> di HP Anda '
        + '(dibuka dari layar utama).</div>', 'Instal aplikasi');
      return;
    }
    if (promptPasang && promptPasang.prompt) {
      promptPasang.prompt();
      var hasil = promptPasang;
      promptPasang = null;
      if (hasil.userChoice && hasil.userChoice.then) {
        hasil.userChoice.then(function (p) {
          if (p && p.outcome === 'accepted') {
            bukaModal('<div class="petunjuk" style="margin:0">Aplikasi sedang dipasang. '
              + 'Setelah selesai, ikon aplikasi muncul di layar utama HP Anda.</div>', 'Instal aplikasi');
          }
        });
      }
      return;
    }
    panduanPasang();
  };
  document.querySelectorAll('[data-pasang-app]').forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      window.pasangApp();
    });
  });

  // ---- Service worker (agar bisa dipasang sebagai aplikasi) ----
  // HTTPS wajib untuk PWA; localhost/127.0.0.1 dianggap aman oleh browser (untuk uji lokal).
  var aman = location.protocol === 'https:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  if ('serviceWorker' in navigator && aman) {
    navigator.serviceWorker.register(BASE + '/sw.js').catch(function () { /* diabaikan */ });
  }
})();
