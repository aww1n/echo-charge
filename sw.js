const CACHE = 'echo-charge-shell-v3';
const shell = [
  './index.html', './styles.css', './data.js', './map.js', './app.js', './manifest.webmanifest',
  './assets/maplibre-gl.js', './assets/maplibre-gl.css', './assets/moscow-stations.js',
  './assets/inter-latin.woff2', './assets/inter-cyrillic.woff2', './assets/icon.svg',
  './assets/icon-192.png', './assets/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(shell)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((name) => name.startsWith('echo-charge-shell-') && name !== CACHE).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match('./index.html')));
    return;
  }
  if (shell.some((path) => new URL(path, self.registration.scope).href === request.url)) {
    event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
  }
});
