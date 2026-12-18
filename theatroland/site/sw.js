// Κρατά την εφαρμογή TheatroLand και τα τελευταία άρθρα διαθέσιμα χωρίς σύνδεση.
const C = 'theatroland-v1';
const SHELL = ['./', 'index.html', 'purify.min.js', 'manifest.webmanifest', 'apple-touch-icon-1.png', 'icon-192-1.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(C).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('theatroland-') && k !== C).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // πρώτα το δίκτυο, και αν δεν υπάρχει σύνδεση ό,τι έχει αποθηκευτεί
  e.respondWith(fetch(e.request, { cache: 'no-store' }).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(C).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))));
});
