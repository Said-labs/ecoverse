// ECOVERSE service worker: caches flat root static assets, never touches Supabase/API traffic.
const CACHE = 'ecoverse-static-v2';
const ASSETS = [
  './', './index.html', './manifest.json',
  './variables.css', './layout.css', './components.css', './ecosystem.css',
  './config.js', './supabase.js', './utils.js', './validation.js', './db-offline.js', './router.js', './app.js',
  './view-dashboard.js', './view-customers.js', './view-materials.js', './view-deposits.js',
  './view-transactions.js', './view-wallet.js', './view-inventory.js', './view-sales.js',
  './view-reports.js', './view-settings.js', './view-pickups.js', './view-invite.js', './view-leaderboard.js', './view-sorting-coach.js', './view-b2b-marketplace.js', './view-citizen-portal.js'
];

self.addEventListener('install', (event) => {
  // allSettled: one missing file must not block installation
  event.waitUntil(
    caches.open(CACHE).then((cache) => Promise.allSettled(ASSETS.map((a) => cache.add(a))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Bypass: any cross-origin request (Supabase REST/Auth/RPC, CDNs, fonts) goes straight to network
  if (url.origin !== self.location.origin) return;

  // Navigations: network first, fall back to cached shell
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match('./index.html')));
    return;
  }
  // Static assets: stale-while-revalidate
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req).then((res) => {
        if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
