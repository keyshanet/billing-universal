/* Billing Universal — interaksi halaman (tanpa pustaka luar) */
(function () {
  'use strict';
  var BASE = window.BASE_APP || '';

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
        if (lembar.classList.contains('terbuka')) tutup(true);
      });
    };

    var buka = function (url) {
      buatLembar();
      judulEl.textContent = 'Memuat…';
      bingkai.setAttribute('src', url);
      lembar.classList.add('terbuka');
      lembar.setAttribute('aria-hidden', 'false');
      document.body.classList.add('lembar-terbuka');
      try { history.pushState({ hpLembar: 1 }, ''); } catch (e) { /* diabaikan */ }
    };

    var tutup = function (dariRiwayat) {
      if (!lembar) return;
      lembar.classList.remove('terbuka');
      lembar.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('lembar-terbuka');
      bingkai.setAttribute('src', 'about:blank');
      if (dariRiwayat !== true) {
        try { if (history.state && history.state.hpLembar) history.back(); } catch (e) { /* diabaikan */ }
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

  // ---- Service worker (agar bisa dipasang sebagai aplikasi) ----
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register(BASE + '/sw.js').catch(function () { /* diabaikan */ });
  }
})();
