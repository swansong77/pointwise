/* PointWise service worker: offline app shell, the offline "Which card to use" page, and web-push notifications.
 *
 * Privacy rules (see docs/guides/07-phone-app.md):
 *   - never caches /api/* (account data, tokens) or any page's HTML: pages always come from the server
 *   - caches only the app's versioned scripts and styles (/_next/static), its icons and the offline page
 *   - the one piece of data kept on the device is the small "Which card to use" sheet the app saves itself in PRIVATE_CACHE;
 *     the app deletes it on sign-out and on the sign-in page
 */
const VERSION = 'v2';
const STATIC_CACHE = 'pw-static-' + VERSION;
const PRIVATE_CACHE = 'pw-private-v1';
const OFFLINE_URL = '/offline.html';
const PRECACHE = [OFFLINE_URL, '/icons/icon-192.png'];

/** What to do with a request: 'static' (cache first), 'page' (network, offline page on failure) or 'pass' (leave to the browser). */
function routeFor(url, method, mode, origin) {
  if (method !== 'GET') return 'pass';
  let u;
  try {
    u = new URL(url);
  } catch (e) {
    return 'pass';
  }
  if (u.origin !== origin) return 'pass';
  const p = u.pathname;
  if (p.startsWith('/api/') || p.startsWith('/__pw/')) return 'pass';
  if (p.startsWith('/_next/static/') || p.startsWith('/icons/') || p.startsWith('/logo/')) return 'static';
  if (mode === 'navigate') return 'page';
  return 'pass';
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('install', (event) => {
    event.waitUntil(
      caches
        .open(STATIC_CACHE)
        .then((c) => c.addAll(PRECACHE))
        .then(() => self.skipWaiting()),
    );
  });

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      caches
        .keys()
        .then((keys) => Promise.all(keys.filter((k) => k.startsWith('pw-static-') && k !== STATIC_CACHE).map((k) => caches.delete(k))))
        .then(() => self.clients.claim()),
    );
  });

  self.addEventListener('fetch', (event) => {
    const req = event.request;
    const route = routeFor(req.url, req.method, req.mode, self.location.origin);
    if (route === 'static') {
      event.respondWith(
        caches.open(STATIC_CACHE).then((c) =>
          c.match(req).then(
            (hit) =>
              hit ||
              fetch(req).then((res) => {
                if (res.ok && res.type === 'basic') c.put(req, res.clone());
                return res;
              }),
          ),
        ),
      );
    } else if (route === 'page') {
      event.respondWith(fetch(req).catch(() => caches.match(OFFLINE_URL, { cacheName: STATIC_CACHE }).then((r) => r || Response.error())));
    }
  });

  self.addEventListener('push', (event) => {
    let data = { title: 'PointWise', body: '', link: '/notifications' };
    try {
      data = Object.assign(data, event.data ? event.data.json() : {});
    } catch (e) {
      /* non-JSON payload: keep defaults */
    }
    event.waitUntil(self.registration.showNotification(data.title, { body: data.body, data: { link: data.link }, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png' }));
  });

  self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const link = (event.notification.data && event.notification.data.link) || '/notifications';
    // only same-origin paths are opened
    const url = new URL(link.startsWith('/') ? link : '/notifications', self.location.origin);
    event.waitUntil(self.clients.openWindow(url.href));
  });
}

if (typeof module !== 'undefined') module.exports = { routeFor, STATIC_CACHE, PRIVATE_CACHE, OFFLINE_URL };
