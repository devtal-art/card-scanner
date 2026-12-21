/* CardCapture service worker. Keeps the app itself available offline.
   It never stores API answers or card images, so no contact data is left in the browser cache. */
const CACHE = 'cardcapture-__VERSION__';
const FILES = ['/', '/manifest.webmanifest', '/icons/icon-192.png', ...__FILES__];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((url) => new Request(url, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key.startsWith('cardcapture-') && key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (event.request.mode === 'navigate') {
    // Newest page when there is a connection, the saved one when there is not.
    event.respondWith(fetch(event.request, { signal: AbortSignal.timeout(5000) }).catch(() => caches.match('/', { cacheName: CACHE })));
    return;
  }
  event.respondWith(caches.match(event.request, { cacheName: CACHE }).then((hit) => hit ?? fetch(event.request)));
});
