// Offline support: network first, cached copy when there is no connection.
const CACHE = 'rukko-v5';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'src/engine.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/logo.svg', 'try.html', 'try.js', 'guide.html', 'server/app.css', 'server/theme.js'];
const FONTS = ['https://api.fontshare.com', 'https://cdn.fontshare.com'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('rukko-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || (url.origin !== location.origin && !FONTS.includes(url.origin))) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request);
      if (res.ok || res.type === 'opaque') await cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: url.origin === location.origin })) ?? Response.error();
    }
  })());
});
