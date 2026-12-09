'use strict';
const VERSION = 'v20';
const SHELL = 'shell-' + VERSION;
const DATA = 'data';
const SHELL_FILES = [
  './', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest',
  'icons/regions-touch-180.png', 'icons/regions-192.png', 'icons/regions-512.png', 'icons/icon-192.png'
];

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
      icon: p.icon || 'icons/regions-192.png', badge: 'icons/icon-192.png',
      data: { url: p.url || './', app: p.app || null }
    });
    // открытые окна обновят ленту сразу
    for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage('feed-updated');
  })());
});

const PUSH_OPEN_CACHE = 'push-open';
const PUSH_OPEN_KEY = new URL('./pending-push-open', self.registration.scope);

async function openNotification(data) {
  const scope = self.registration.scope;
  const target = new URL(data?.url || './', scope);
  const inScope = target.href.startsWith(scope);
  const app = String(data?.app || (inScope && target.searchParams.get('app')) || '');
  const intent = /^\d+$/.test(app) ? { id: app, token: crypto.randomUUID(), time: Date.now() } : null;
  if (intent) {
    // iOS может восстановить окно, пока обработчик сообщений ещё не работает.
    try {
      const cache = await caches.open(PUSH_OPEN_CACHE);
      await cache.put(PUSH_OPEN_KEY, new Response(JSON.stringify(intent)));
    } catch { /* остаются сообщение и адрес запуска */ }
  }

  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const client = list.find(c => c.url.startsWith(scope));
  if (client && (intent || inScope)) {
    if (intent) client.postMessage({ type: 'open-app', ...intent });
    try {
      if (await client.focus()) {
        if (!intent) await client.navigate(target.href);
        return;
      }
    } catch { /* окно могло закрыться или iOS могла отклонить фокус */ }
  }

  const launch = inScope ? target : new URL(scope);
  if (intent) {
    launch.searchParams.set('app', intent.id);
    launch.searchParams.set('push', intent.token);
  }
  await self.clients.openWindow(launch.href);
}

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(openNotification(e.notification.data));
});
