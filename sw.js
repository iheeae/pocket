// Кэширует только оболочку приложения. Запросы к api.github.com не трогает и не кэширует.
const CACHE = 'pocket-v1.16.7';
const SHELL = [
  './',
  './index.html',
  './app.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/core.js',
  './js/gh.js',
  './js/vault.js',
  './js/ui.js',
  './js/charts.js',
  './js/xlsx.js',
  './js/dropdown.js',
  './js/offline.js',
  './js/qr.js',
  './js/mascot.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // сеть в приоритете, кэш — если офлайн
  e.respondWith(
    // no-cache: всегда сверяемся с сервером, чтобы обновления не залипали в HTTP-кэше
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        const copy = res.clone();
        if (res.ok) caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('./index.html'))),
  );
});
