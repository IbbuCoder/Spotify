/* =========================================================================
   sw.js — a "service worker": a small script the browser keeps around in the
   background. Ours does ONE job: save copies of the app's own files (HTML,
   CSS, JS, icons) so the player can open even when you're offline.

   Strategy: "network first". When online we always fetch the newest files
   (so updates show up right away) and refresh the saved copies. When the
   network fails we fall back to the saved copy.

   It never touches requests to api.github.com (your music + token), those
   go straight to GitHub.
   ========================================================================= */
const APP_CACHE = 'ibr-app-v11';
const APP_FILES = [
  './',
  './index.html',
  './css/style.css',
  './js/util.js',
  './js/store.js',
  './js/github.js',
  './js/demo.js',
  './js/leveling.js',
  './js/library.js',
  './js/player.js',
  './js/sync.js',
  './js/ui.js',
  './js/upload.js',
  './js/covers.js',
  './js/app.js',
  './icons/icon.svg',
  './icons/logo-mark.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(APP_CACHE).then((c) => c.addAll(APP_FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  // Delete saved copies of OLD app versions (never your downloaded songs,
  // which live in caches with other names).
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith('ibr-app-') && n !== APP_CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // Only handle GET requests for this site's own files.
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.includes('__ibr_cache__')) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(APP_CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('./index.html')))
  );
});
