'use strict';
const VERSION = 'v4';
const SHELL = 'shell-' + VERSION;
const DATA = 'data';
const SHELL_FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  // cache: 'reload' — мимо HTTP-кэша браузера, иначе можно закэшировать старую версию файлов
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(SHELL_FILES.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('shell-') && k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // запросы к Apple идут напрямую
  if (url.pathname.includes('/data/')) {
    // данные: сначала сеть, при офлайне кэш
    e.respondWith(fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(DATA).then(c => c.put(url.pathname, copy)); }
      return r;
    }).catch(() => caches.match(url.pathname)));
    return;
  }
  // оболочка: сначала сеть (с проверкой свежести), без сети — кэш
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(SHELL).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

/* ---- Фоновая проверка ленты (Periodic Background Sync, Chromium) ---- */
async function meta(key, value) {
  const c = await caches.open('meta');
  if (value === undefined) { const r = await c.match('/__' + key); return r ? r.text() : null; }
  await c.put('/__' + key, new Response(String(value)));
}
const TAG = { added: 'добавлено в каталог', appeared: 'появилось в RU App Store', removed: 'пропало из RU App Store', version: 'новая версия' };

async function checkFeed() {
  const r = await fetch(new URL('data/feed.json', self.registration.scope), { cache: 'no-cache' });
  if (!r.ok) return;
  const feed = await r.json();
  const events = feed.events || [];
  if (!events.length) return;
  const last = await meta('notified');
  if (!last) { await meta('notified', events[0].date); return; }
  const fresh = events.filter(e => e.date > last);
  if (!fresh.length) return;
  await meta('notified', events[0].date);
  if (self.navigator.setAppBadge) self.navigator.setAppBadge(fresh.length).catch(() => {});
  const first = fresh[0];
  const title = fresh.length === 1 ? first.name : `Новых событий: ${fresh.length}`;
  const body = fresh.length === 1
    ? `${TAG[first.t] || ''}${first.ver ? ' · ' + first.ver : ''}`
    : fresh.slice(0, 4).map(e => `${e.name}: ${TAG[e.t] || e.t}`).join('\n');
  await self.registration.showNotification(title, {
    body, tag: 'feed', renotify: true,
    icon: first.icon || 'icons/icon-192.png', badge: 'icons/icon-192.png',
    data: { url: fresh.length === 1 ? `./?id=${first.id}` : './?tab=feed' }
  });
}
self.addEventListener('periodicsync', e => { if (e.tag === 'feed-check') e.waitUntil(checkFeed()); });
self.addEventListener('message', e => { if (e.data === 'check-feed') e.waitUntil(checkFeed()); });

/* ---- Web Push от сервера (GitHub Action) ---- */
self.addEventListener('push', e => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { p = { title: 'Новое приложение', body: e.data?.text() }; }
  e.waitUntil((async () => {
    if (self.navigator.setAppBadge) self.navigator.setAppBadge().catch(() => {});
    await self.registration.showNotification(p.title || 'Новое приложение', {
      body: p.body || '', tag: p.tag, renotify: true,
      icon: p.icon || 'icons/icon-192.png', badge: 'icons/icon-192.png',
      data: { url: p.url || './?tab=feed' }
    });
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || './', self.registration.scope).href;
  const inScope = target.startsWith(self.registration.scope);
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    // ссылки на App Store открываем напрямую — iOS сразу переключится в App Store
    if (inScope) for (const c of list) if ('focus' in c) { c.navigate(target); return c.focus(); }
    return self.clients.openWindow(target);
  }));
});
