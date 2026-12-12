// Offline cache. Bump VERSION when app files change.
const VERSION = 'tt-v12';
const SHELL = ['./', './index.html', './styles.css', './app.js', './plan.json', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
  './fitbod-history.json'];

self.addEventListener('install', (e) => {
  // No skipWaiting: a new version waits until the app is fully closed, so an open session is never interrupted.
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k))))); // No clients.claim: never take over an already-open page.
});
// Network first (so plan.json updates show up online), cache fallback (offline at the gym).
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html')))
  );
});
