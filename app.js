'use strict';

/* ---------- Справочники ---------- */
// Витрины App Store (175 стран), коды ISO 3166-1 alpha-2.
const STORES = ('ae af ag ai al am ao ar at au az ba bb be bf bg bh bj bm bn bo br bs bt bw by bz ca cd cg ch ci cl cm cn co cr cv cy cz ' +
  'de dk dm do dz ec ee eg es fi fj fm fr ga gb gd ge gh gm gr gt gw gy hk hn hr hu id ie il in iq is it jm jo jp ke kg kh kn kr kw ' +
  'ky kz la lb lc lk lr lt lu lv ly ma md me mg mk ml mm mn mo mr ms mt mu mv mw mx my mz na ne ng ni nl no np nr nz om pa pe pg ph ' +
  'pk pl pt pw py qa ro rs ru rw sa sb sc se sg si sk sl sn sr st sv sz tc td th tj tm tn to tr tt tw tz ua ug us uy uz vc ve vg vn ' +
  'vu xk ye za zm zw').split(' ');
const PRIORITY = ['ru', 'kz', 'by', 'ua', 'us', 'gb', 'de', 'tr', 'pl', 'cn'];
const SHORT = { us: 'США', gb: 'Великобритания', ae: 'ОАЭ', kr: 'Южная Корея', hk: 'Гонконг', cn: 'Китай', mo: 'Макао', xk: 'Косово' };
const regionNames = new Intl.DisplayNames(['ru'], { type: 'region' });
const countryName = c => SHORT[c] || (() => { try { return regionNames.of(c.toUpperCase()); } catch { return c.toUpperCase(); } })();
const flag = c => String.fromCodePoint(...[...c.toUpperCase()].map(ch => 0x1F1A5 + ch.charCodeAt(0)));
const prio = c => { const i = PRIORITY.indexOf(c); return i < 0 ? 99 : i; };
const HOME = 'ru'; // страна, статус которой выводится отдельной строкой
const storeUrl = id => `https://apps.apple.com/${HOME}/app/id${encodeURIComponent(id)}`;

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const sleep = ms => new Promise(r => setTimeout(r, ms));

function toast(text) {
  const t = $('toast'); t.textContent = text; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ---------- Запросы к iTunes API ---------- */
let useJsonp = false;
function jsonp(url) {
  return new Promise((resolve, reject) => {
    const cb = '_cb' + Math.random().toString(36).slice(2);
    const s = document.createElement('script');
    const done = () => { clearTimeout(timer); delete window[cb]; s.remove(); };
    const timer = setTimeout(() => { done(); reject(new Error('timeout')); }, 9000);
    window[cb] = data => { done(); resolve(data); };
    s.onerror = () => { done(); reject(new Error('jsonp')); };
    s.src = url + (url.includes('?') ? '&' : '?') + 'callback=' + cb;
    document.head.append(s);
  });
}
async function itunes(path, params) {
  const url = 'https://itunes.apple.com/' + path + '?' + new URLSearchParams(params);
  if (!useJsonp) {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 9000);
      const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' }); clearTimeout(t);
      if (r.ok) return await r.json();
    } catch { /* переходим на JSONP */ }
  }
  const d = await jsonp(url); useJsonp = true; return d;
}

/* ---------- Разбор ввода ---------- */
function parseId(s) {
  s = (s || '').trim();
  if (/^\d{6,}$/.test(s)) return s;
  const m = s.match(/\/id(\d{6,})/) || s.match(/[?&]id=(\d{6,})/);
  return m ? m[1] : null;
}

/* ---------- Каталог (собирается GitHub Action в data/catalog.json) ---------- */
let catalog = [];
fetch('data/catalog.json').then(r => r.ok ? r.json() : []).then(d => { catalog = d.apps || d || []; }).catch(() => {});
const searchCatalog = q => { q = q.toLowerCase(); return catalog.filter(a => (a.name + ' ' + (a.kw || '') + ' ' + (a.cat || '')).toLowerCase().includes(q)).slice(0, 8); };

/* ---------- Проверка по странам ---------- */
const rows = STORES.map(c => ({ c, n: countryName(c), r: null, price: '', err: false }));
let filter = 'all', runId = 0, checked = 0, currentId = null;

function priceText(a) {
  if (typeof a.price !== 'number') return '';
  return a.price === 0 ? 'Бесплатно' : (a.formattedPrice || (a.price + ' ' + (a.currency || '')));
}

function render() {
  const home = rows.find(x => x.c === HOME);
  $('key').textContent = home.r === null ? '' : (home.r ? '✓ Есть в России' : '✕ Нет в России');
  const q = $('cf').value.trim().toLowerCase();
  const rank = x => x.r === true ? 0 : x.r === null ? 1 : 2;
  const list = rows.slice()
    .sort((a, b) => rank(a) - rank(b) || prio(a.c) - prio(b.c) || a.n.localeCompare(b.n, 'ru'))
    .filter(x => filter === 'all' || (filter === 'ok' ? x.r === true : x.r === false))
    .filter(x => !q || x.n.toLowerCase().includes(q) || x.c === q);
  $('grid').innerHTML = list.map(x => {
    const cls = x.r === true ? 'ok' : x.r === false ? 'no' : 'wait';
    const st = x.r === true ? '✓' : x.r === false ? '✕' : '';
    return `<div class="c ${cls}"><img class="fl" src="https://flagcdn.com/w40/${x.c}.png" alt="${flag(x.c)}" width="24" height="18" loading="lazy"><span class="nn">${esc(x.n)}</span>` +
      (x.r ? `<span class="pr">${esc(x.price)}</span>` : '') + `<span class="st">${st}</span></div>`;
  }).join('') || '<div class="empty">Ничего не подходит под фильтр</div>';
  const ok = rows.filter(x => x.r === true).length;
  $('sum').textContent = checked < rows.length
    ? `Проверено ${checked} из ${rows.length}, найдено: ${ok}`
    : `Доступно в ${ok} из ${rows.length} стран`;
  $('bar').style.width = (checked / rows.length * 100) + '%';
}

function showApp(a) {
  $('nm').textContent = a.trackName;
  $('dv').textContent = a.artistName || '';
  $('ver').textContent = [a.version && 'Версия ' + a.version, a.currentVersionReleaseDate && new Date(a.currentVersionReleaseDate).toLocaleDateString('ru')].filter(Boolean).join(' · ');
  $('ic').src = a.artworkUrl100 || a.artworkUrl60 || '';
  $('ic').hidden = !$('ic').src;
}

async function checkOne(row, id, my) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const d = await itunes('lookup', { id, country: row.c, _: Date.now().toString(36) });
      if (my !== runId) return;
      row.r = d.resultCount > 0;
      if (row.r) {
        const a = d.results[0];
        row.price = priceText(a);
        if (!$('nm').textContent || row.c === HOME) showApp(a); // название берём из российского магазина, если есть
      }
      return;
    } catch { await sleep(400 * (attempt + 1)); }
  }
  if (my === runId) { row.r = false; row.err = true; }
}

async function check(id) {
  const my = ++runId; checked = 0; currentId = id;
  rows.forEach(x => { x.r = null; x.price = ''; x.err = false; });
  $('nm').textContent = ''; $('dv').textContent = ''; $('ver').textContent = ''; $('ic').hidden = true;
  $('result').hidden = false; $('err').textContent = ''; $('pick').innerHTML = '';
  $('store').href = storeUrl(id);
  const u = new URL(location.href); u.searchParams.set('id', id); history.replaceState(null, '', u);
  render();
  const queue = rows.slice(); let i = 0;
  await Promise.all(Array.from({ length: 32 }, async () => {
    while (i < queue.length && my === runId) {
      const row = queue[i++];
      await checkOne(row, id, my);
      if (my === runId) { checked++; render(); }
    }
  }));
  if (my !== runId) return;
  const failed = rows.filter(x => x.err).length;
  if (failed > rows.length / 2) $('err').textContent = 'Apple ответил не на все запросы. Попробуй ещё раз чуть позже.';
  else if (!rows.some(x => x.r)) {
    $('err').textContent = 'Приложение не найдено ни в одной стране. Проверь номер.';
    const known = catalog.find(a => a.id === id); if (known) $('nm').textContent = known.name;
  } else if (failed) $('err').textContent = `В ${failed} странах Apple не ответил, они отмечены как «нет». Повтори проверку, чтобы уточнить.`;
  render();
}

/* ---------- Поиск по названию ---------- */
function pickItem(img, title, sub, id) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'it';
  b.innerHTML = (img ? `<img src="${esc(img)}" alt="" loading="lazy">` : '<span class="ph"></span>') +
    `<span><b>${esc(title)}</b><small>${esc(sub)}</small></span>`;
  b.onclick = () => { $('q').value = id; check(id); };
  return b;
}
async function searchByName(term) {
  const box = $('pick'); box.innerHTML = '<p class="muted">Ищу…</p>';
  const found = new Map();
  await Promise.all(['ru', 'us', 'kz', 'tr', 'gb', 'de'].map(async c => {
    try {
      const d = await itunes('search', { entity: 'software', limit: 6, term, country: c });
      for (const a of d.results || []) if (!found.has(a.trackId)) found.set(a.trackId, a);
    } catch { /* пропускаем страну */ }
  }));
  const fromCat = searchCatalog(term);
  const catIds = new Set(fromCat.map(a => a.id));
  const fromStore = [...found.values()].filter(a => !catIds.has(String(a.trackId))).slice(0, 12);
  box.innerHTML = '';
  if (!fromCat.length && !fromStore.length) { $('err').textContent = 'Ничего не нашлось. Попробуй по-английски или вставь ссылку из App Store.'; return; }
  const head = t => { const h = document.createElement('h4'); h.textContent = t; box.append(h); };
  if (fromCat.length) { head('Из каталога'); fromCat.forEach(a => box.append(pickItem(a.icon, a.name, (a.cat ? a.cat + ' · ' : '') + 'ID ' + a.id, a.id))); }
  if (fromStore.length) { head(fromCat.length ? 'Из App Store' : 'Выбери приложение'); fromStore.forEach(a => box.append(pickItem(a.artworkUrl100, a.trackName, a.artistName, String(a.trackId)))); }
}

/* ---------- Лента новых приложений ---------- */
const TAG = { added: 'В каталоге', tg: 'Telegram', chart: 'Новинка в топе', appeared: 'Появилось в RU', removed: 'Пропало из RU', version: 'Новая версия' };
let feed = { updated: null, events: [] }, feedFilter = 'all';
const SEEN_KEY = 'seenAt';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* приватный режим */ } }
};
async function setMeta(key, value) { // общий с service worker'ом ключ
  try { const c = await caches.open('meta'); await c.put('/__' + key, new Response(String(value))); } catch { /* нет Cache API */ }
}
async function getMeta(key) {
  try { const c = await caches.open('meta'); const r = await c.match('/__' + key); return r ? r.text() : null; } catch { return null; }
}

async function loadFeed() {
  try {
    const r = await fetch('data/feed.json', { cache: 'no-cache' });
    if (r.ok) feed = await r.json();
  } catch { /* офлайн: что есть в кэше SW */ }
  renderFeed(); updateBadge();
}
const seenAt = () => store.get(SEEN_KEY) || '';
function unseenCount() { const s = seenAt(); return feed.events.filter(e => e.date > s).length; }
function updateBadge() {
  const n = seenAt() ? unseenCount() : 0;
  $('badge').hidden = !n; $('badge').textContent = n > 99 ? '99+' : n;
  if ('setAppBadge' in navigator) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}
function markSeen() {
  const latest = feed.events[0]?.date || new Date().toISOString();
  store.set(SEEN_KEY, latest); setMeta('notified', latest); updateBadge();
}
function renderFeed() {
  $('feed-upd').textContent = feed.updated ? 'Обновлено: ' + new Date(feed.updated).toLocaleString('ru') : 'Лента ещё не собрана.';
  const s = seenAt();
  const list = feed.events.filter(e => feedFilter === 'all' || e.t === feedFilter).slice(0, 200);
  if (!list.length) { $('feed').innerHTML = '<li class="empty">Пока пусто</li>'; return; }
  let lastDay = '', html = '';
  for (const e of list) {
    const day = new Date(e.date).toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' });
    if (day !== lastDay) { html += `<li class="day">${esc(day)}</li>`; lastDay = day; }
    const gone = !e.icon && !e.dev;
    const sub = [e.cat, e.t === 'version' && e.ver ? (e.prev ? e.prev + ' → ' : '') + e.ver : e.dev,
      (e.t === 'tg' || e.t === 'chart') && e.src, gone && 'уже удалено из App Store',
      new Date(e.date).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })].filter(Boolean).join(' · ');
    html += `<li class="ev${s && e.date > s ? ' unseen' : ''}" data-id="${esc(e.id)}">` +
      (e.icon ? `<img src="${esc(e.icon)}" alt="" loading="lazy">` : `<span class="ph">${esc((e.name || '?').trim()[0])}</span>`) +
      `<span class="t"><b>${esc(e.name)}</b><small>${esc(sub)}</small></span>` +
      `<span class="side"><span class="tag ${esc(e.t)}">${TAG[e.t] || e.t}</span>` +
      (gone ? '' : `<a class="store-btn" href="${storeUrl(e.id)}" target="_blank" rel="noopener">App Store ↗</a>`) + `</span></li>`;
  }
  $('feed').innerHTML = html;
}
$('feed').addEventListener('click', e => {
  if (e.target.closest('a')) return; // ссылка в App Store открывается сама
  const li = e.target.closest('.ev'); if (!li) return;
  switchTab('check'); $('q').value = li.dataset.id; check(li.dataset.id);
});
$('feed-f').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  feedFilter = b.dataset.f; [...$('feed-f').children].forEach(x => x.classList.toggle('on', x === b)); renderFeed();
});

/* ---------- Уведомления ---------- */
// Публичный ключ VAPID (закрытый хранится в секрете репозитория VAPID_PRIVATE_KEY)
const VAPID_PUBLIC = 'BJ1JRXpElXb3zHFPT8Yyy3LT4KghjqK-fS8Iqv-7p1yiSzVHou3wFMwgH6KKkjRBHqf_ZtsCOwddqWuaOEt799k';
const b64uToBytes = s => { const b = atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)); };
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;

function showSubscription(sub) {
  $('sub-box').hidden = false;
  $('sub-json').value = JSON.stringify(sub);
}
async function notifStatus() {
  const btn = $('notif'), st = $('notif-st');
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    btn.disabled = true;
    st.textContent = isIOS && !standalone
      ? 'На iPhone: в Safari нажми «Поделиться» → «На экран Домой», открой приложение с иконки и включи уведомления там (нужна iOS 16.4+).'
      : 'Этот браузер не поддерживает push-уведомления.';
    return;
  }
  if (Notification.permission === 'denied') { btn.disabled = true; st.textContent = 'Уведомления запрещены в настройках браузера.'; return; }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub && Notification.permission === 'granted') {
    btn.textContent = 'Push включены'; btn.disabled = true;
    st.textContent = 'Это устройство подписано.';
    showSubscription(sub);
  }
}
$('notif').onclick = async () => {
  try {
    const p = await Notification.requestPermission();
    if (p !== 'granted') { notifStatus(); return; }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription() ||
      await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(VAPID_PUBLIC) });
    showSubscription(sub);
    await setMeta('notified', feed.events[0]?.date || new Date().toISOString());
    toast('Подписка создана, осталось добавить код в GitHub');
  } catch (err) { $('notif-st').textContent = 'Не удалось подписаться: ' + err.message; }
  notifStatus();
};
$('sub-copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('sub-json').value); toast('Код скопирован'); }
  catch { $('sub-json').select(); document.execCommand('copy'); toast('Код скопирован'); }
};
$('sub-test').onclick = async () => {
  const reg = await navigator.serviceWorker.ready;
  reg.showNotification('Проверка уведомлений', { body: 'Так будет выглядеть сообщение о новом приложении.', icon: 'icons/icon-192.png', data: { url: './?tab=feed' } });
};
// Первый визит: всё, что уже есть в ленте, считаем просмотренным, чтобы бейдж показывал только новое.
async function initSeen() {
  if (!feed.events.length) return;
  if (!seenAt()) { store.set(SEEN_KEY, feed.events[0].date); updateBadge(); }
  if (!(await getMeta('notified'))) await setMeta('notified', feed.events[0].date);
}

/* ---------- Вкладки и события ---------- */
function switchTab(name) {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  $('tab-check').hidden = name !== 'check'; $('tab-feed').hidden = name !== 'feed';
  if (name === 'feed') { renderFeed(); setTimeout(markSeen, 1500); }
  const u = new URL(location.href);
  if (name === 'feed') u.searchParams.set('tab', 'feed'); else u.searchParams.delete('tab');
  history.replaceState(null, '', u);
}
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => switchTab(b.dataset.tab));

$('form').addEventListener('submit', e => {
  e.preventDefault();
  const raw = $('q').value.trim(); const id = parseId(raw);
  $('err').textContent = '';
  if (id) return check(id);
  if (raw.length < 2) { $('err').textContent = 'Вставь ссылку из App Store, номер или название приложения.'; return; }
  runId++; $('result').hidden = true; searchByName(raw);
});
document.querySelectorAll('.seg button[data-m]').forEach(b => b.onclick = () => {
  filter = b.dataset.m; document.querySelectorAll('.seg button[data-m]').forEach(x => x.classList.toggle('on', x === b)); render();
});
$('cf').oninput = render;
$('share').onclick = async () => {
  const url = new URL(location.pathname, location.origin); url.searchParams.set('id', currentId);
  const data = { title: $('nm').textContent || 'Приложение', url: url.href };
  try { if (navigator.share) await navigator.share(data); else { await navigator.clipboard.writeText(url.href); toast('Ссылка скопирована'); } } catch { /* отмена */ }
};

/* ---------- Старт ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').then(notifStatus).catch(() => {});
else notifStatus();
const params = new URLSearchParams(location.search);
if (params.get('tab') === 'feed') switchTab('feed');
const startId = parseId(params.get('id') || '');
if (startId) { $('q').value = startId; check(startId); }
loadFeed().then(initSeen);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') loadFeed(); });
