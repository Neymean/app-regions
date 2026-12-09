'use strict';
const VERSION = 'v17';
const SHELL = 'shell-' + VERSION;
const DATA = 'data';
const SHELL_FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  // cache: 'reload' — мимо HTTP-кэша браузера, чтобы не закэшировать старые файлы
  e.waitUntil(caches.open(SHELL)
    .then(c => c.addAll(SHELL_FILES.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => (k.startsWith('shell-') && k !== SHELL) || k === 'meta').map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.hostname === 'cdn.jsdelivr.net') { // библиотека Supabase: версия зафиксирована, поэтому сначала кэш
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(SHELL).then(c => c.put(e.request, copy)); }
      return r;
    })));
    return;
  }
  if (url.origin !== location.origin) return; // Apple, Supabase, флаги — напрямую
  const isData = url.pathname.includes('/data/');
  // сначала сеть (с проверкой свежести), без сети — кэш
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(isData ? DATA : SHELL).then(c => c.put(isData ? url.pathname : e.request, copy)); }
    return r;
  }).catch(() => caches.match(isData ? url.pathname : e.request, { ignoreSearch: true })
    .then(hit => hit || (e.request.mode === 'navigate' ? caches.match('./') : Response.error()))));
});

/* ---- Web Push от сервера ---- */
self.addEventListener('push', e => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { p = { title: 'Новое приложение', body: e.data?.text() }; }
  e.waitUntil((async () => {
    if (self.navigator.setAppBadge) self.navigator.setAppBadge().catch(() => {});
    await self.registration.showNotification(p.title || 'Новое приложение', {
      body: p.body || '', tag: p.tag, renotify: true,
      icon: p.icon || 'icons/icon-192.png', badge: 'icons/icon-192.png',
      data: { url: p.url || './', app: p.app || null }
    });
    // открытые окна обновят ленту сразу
    for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage('feed-updated');
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || './', self.registration.scope).href;
  const inScope = target.startsWith(self.registration.scope);
  const app = e.notification.data?.app || new URL(target).searchParams.get('app');
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async list => {
    // приложение уже открыто: показываем в нём нужную карточку, без перезагрузки
    if (inScope) for (const c of list) {
      if (!('focus' in c)) continue;
      await c.focus();
      if (app) c.postMessage({ type: 'open-app', id: app }); else c.navigate(target);
      return;
    }
    // закрыто: запускаем наше приложение сразу на этой карточке
    return self.clients.openWindow(inScope ? target : self.registration.scope);
  }));
});
