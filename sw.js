// Versioned cache. Versioned assets (?v=) are cache-first, everything else network-first,
// so a new deploy (new ?v=) always shows up on iPhone Safari.
const VERSION = new URL(self.location).searchParams.get('v') || 'dev';
const CACHE = 'tunnel-ritmo-' + VERSION;
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  const versioned = new URL(req.url).searchParams.has('v');
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (versioned) {
      const hit = await cache.match(req);
      if (hit) return hit;
    }
    try {
      // always revalidate with the server (ETag), so a versioned URL can never keep an outdated file
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok && res.status === 200) cache.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(req);
      if (hit) return hit;
      throw err;
    }
  })());
});
