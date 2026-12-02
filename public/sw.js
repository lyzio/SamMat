// SamMat service worker: makes the site installable as an app.
// Always goes to the network (orders and rounds must be live); only shows a small page when offline.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
// Web push (2.16.3): show what the server sends, and open the page when it is tapped
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'SamMat', { body: d.body || '', icon: '/img/icon-192.png', badge: '/img/icon-192.png', data: { url: d.url || '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    for (const c of cs) { if ('focus' in c) { c.navigate(url).catch(() => {}); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<body style="background:#1e272e;color:#f1f2f6;font-family:system-ui;padding:40px;text-align:center">' +
    '<h1 style="color:#f53b57">SamMat</h1><p>Ingen anslutning just nu. Försök igen om en stund.</p></body>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
