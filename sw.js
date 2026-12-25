// Offline cache. Bump VERSION when app files change.
const VERSION = 'tt-v24';
const NET_TIMEOUT_MS = 4000;
const SHELL = ['./', './index.html', './styles.css', './app.js', './plan.json', './exercises.json', './manifest.webmanifest',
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
  // Network first, but never wait longer than ~4 s: a hanging connection falls back to the offline copy (14 Dec 2026).
  const net = fetch(e.request).then((res) => {
    const copy = res.clone();
    caches.open(VERSION).then((c) => c.put(e.request, copy));
    return res;
  });
  const cached = () => caches.match(e.request, { ignoreSearch: true }).then((r) => r || (e.request.mode === 'navigate' ? caches.match('./index.html') : undefined));
  e.respondWith(
    Promise.race([net, new Promise((resolve) => setTimeout(() => resolve(null), NET_TIMEOUT_MS))])
      .then((res) => res || cached().then((r) => r || net))
      .catch(() => cached().then((r) => r || caches.match('./index.html')))
  );
});
