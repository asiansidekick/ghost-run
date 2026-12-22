// Offline support: the app itself is cached; map tiles and road data always come from the network.
const VERSION = 'sl-v54';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/analysis.js', 'js/charts.js', 'js/compare.js', 'js/directions.js', 'js/export.js', 'js/guide.js', 'js/turns.js', 'js/livemap.js', 'js/plan.js', 'js/basemap.js', 'js/map3d.js', 'js/planmap.js', 'js/activity.js', 'js/terrain.js', 'js/elevation.js', 'vendor/maplibre-contour.min.js',
  'js/limits.js', 'js/livelimit.js', 'js/hud.js', 'js/pocket.js', 'js/perms.js', 'js/recorder.js', 'js/sample.js', 'js/share.js', 'js/store.js',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'icons/icon-192.png',
  'vendor/fonts/chakra-500-latin.woff2', 'vendor/fonts/chakra-600-latin.woff2', 'vendor/fonts/chakra-700-latin.woff2', 'vendor/fonts/jbmono-latin.woff2',
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // network first so updates arrive straight away, cache when offline
  e.respondWith(
    // always check with the server (GitHub Pages lets browsers cache files for 10 minutes otherwise)
    fetch(e.request, { cache: 'no-cache' }).then(res => {
      const copy = res.clone();
      caches.open(VERSION).then(c => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
