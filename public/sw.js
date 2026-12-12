/* Service worker sederhana: cache aset statis, halaman HTML selalu dari jaringan. */
const CACHE = 'billing-universal-v1';
const ASET = ['./css/style.css', './js/app.js', './ikon/ikon-192.png', './offline.html'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASET)).then(() => self.skipWaiting()).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const statis = /\.(css|js|png|jpg|jpeg|webp|svg|ico|woff2?)$/.test(url.pathname);
  if (statis) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const salinan = res.clone();
      caches.open(CACHE).then((c) => c.put(req, salinan)).catch(() => {});
      return res;
    }).catch(() => caches.match(req))));
  }
});
