const CACHE_NAME = 'nowe-shell-v1';
const STATIC_EXTENSIONS = /\.(?:html|css|js|png|svg|ico|webmanifest)$/i;
const NEVER_CACHE = [
    '/proxy.php',
    '/didok-proxy.php',
    '/GTFS/',
    '/script/'
];

self.addEventListener('install', () => {
    self.skipWaiting();
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(
                keys
                    .filter(key => key !== CACHE_NAME)
                    .map(key => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

function isCacheable(request, url) {
    if (request.method !== 'GET') return false;
    if (url.origin !== self.location.origin) return false;
    if (NEVER_CACHE.some(prefix => url.pathname.startsWith(prefix))) return false;
    if (url.pathname.endsWith('.php')) return false;
    return request.mode === 'navigate' || STATIC_EXTENSIONS.test(url.pathname) || url.pathname.endsWith('/');
}

self.addEventListener('fetch', event => {
    const request = event.request;
    const url = new URL(request.url);
    if (!isCacheable(request, url)) return;
    const cacheKey = request.mode === 'navigate' ? new Request(url.origin + url.pathname) : request;
    event.respondWith(
        fetch(request)
            .then(response => {
                if (response.ok && response.type === 'basic') {
                    const copy = response.clone();
                    caches.open(CACHE_NAME).then(cache => cache.put(cacheKey, copy));
                }
                return response;
            })
            .catch(() => caches.match(cacheKey))
    );
});
