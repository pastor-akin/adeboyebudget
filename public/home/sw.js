// Shows meal ideas as notifications. It stores no pages, so the app is always the latest version.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let m = {}; try { m = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(m.title || 'Meal idea', { body: m.body || '', icon: 'icon-512.png', tag: 'meal-idea', data: { url: m.url } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = e.notification.data && e.notification.data.url || './';
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(async cs => {
    const c = cs.find(x => x.url.startsWith(self.registration.scope));
    if (!c) return self.clients.openWindow(url);
    await c.focus(); c.postMessage({ open: new URL(url).searchParams.get('p') });
  }));
});
