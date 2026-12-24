// Offline cache for static shell only. Game state is never cached as "synced";
// cloud saves always go to the backend when online.
const CACHE = 'chessforark-v1';
const ASSETS = ['./index.html', './bundle.js', './manifest.json'];
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws') return; // never cache API
  event.respondWith(
    caches.match(event.request).then((hit) => hit || fetch(event.request)),
  );
});
