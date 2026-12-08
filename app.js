'use strict';

/* =========================================================
   Общее
   ========================================================= */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* приватный режим */ } }
};
function toast(text) {
  const t = $('toast'); t.textContent = text; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, 2400);
}
const HOME = 'ru';
const storeUrl = id => `https://apps.apple.com/${HOME}/app/id${encodeURIComponent(id)}`;
const REPO = (() => {
  const owner = location.hostname.endsWith('.github.io') ? location.hostname.split('.')[0] : 'neymean';
  const repo = location.hostname.endsWith('.github.io') ? (location.pathname.split('/').filter(Boolean)[0] || 'app-regions') : 'app-regions';
  return owner + '/' + repo;
})();
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!isFinite(s)) return '';
  if (s < 60) return 'только что';
  if (s < 3600) return Math.floor(s / 60) + ' мин назад';
  if (s < 86400) return Math.floor(s / 3600) + ' ч назад';
  if (s < 7 * 86400) return Math.floor(s / 86400) + ' дн назад';
  return new Date(iso).toLocaleDateString('ru', { day: 'numeric', month: 'short' });
}
function dayLabel(iso) {
  const d = new Date(iso), t = new Date();
  const k = x => x.toDateString();
  if (k(d) === k(t)) return 'Сегодня';
  const y = new Date(t); y.setDate(t.getDate() - 1);
  if (k(d) === k(y)) return 'Вчера';
  return d.toLocaleDateString('ru', { day: 'numeric', month: 'long', year: d.getFullYear() === t.getFullYear() ? undefined : 'numeric' });
}

/* =========================================================
   Вкладки
   ========================================================= */
let tab = 'feed';
function switchTab(name, { keepUrl } = {}) {
  tab = name;
  for (const v of ['feed', 'check', 'settings']) $('v-' + v).hidden = v !== name;
  document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  if (!keepUrl) {
    const u = new URL(location.href);
    if (name === 'feed') u.searchParams.delete('tab'); else u.searchParams.set('tab', name);
    if (name !== 'check') u.searchParams.delete('id');
    history.replaceState(null, '', u);
  }
  if (name === 'feed') { renderFeed(); scheduleSeen(); }
  if (name === 'settings') { renderPush(); renderInstall(); }
  window.scrollTo({ top: 0 });
}
document.querySelectorAll('.tabbar button').forEach(b => b.onclick = () => {
  if (b.dataset.tab === tab) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  switchTab(b.dataset.tab);
});

/* =========================================================
   Лента новинок
   ========================================================= */
const TAG = { added: 'Каталог', tg: 'Telegram', chart: 'Топ RU', appeared: 'Вернулось в RU', removed: 'Пропало из RU', version: 'Обновление' };
const NEWS = new Set(['added', 'tg', 'chart', 'appeared']);
const FILTERS = [
  ['news', 'Новинки', e => NEWS.has(e.t)],
  ['added', 'Каталог', e => e.t === 'added'],
  ['tg', 'Telegram', e => e.t === 'tg'],
  ['chart', 'Топ RU', e => e.t === 'chart'],
  ['appeared', 'Вернулись', e => e.t === 'appeared'],
  ['removed', 'Пропали', e => e.t === 'removed'],
  ['version', 'Обновления', e => e.t === 'version'],
  ['all', 'Все события', () => true]
];
let feed = null, feedFilter = store.get('feedFilter') || 'news', shown = 60;
const SEEN = 'seenAt';
const seenAt = () => store.get(SEEN) || '';

async function loadFeed() {
  try {
    const r = await fetch('data/feed.json', { cache: 'no-cache' });
    if (r.ok) feed = await r.json();
  } catch { /* офлайн — service worker отдаст копию */ }
  feed ||= { events: [] };
  if (!seenAt() && feed.events[0]) store.set(SEEN, feed.events[0].date); // первый визит: старое не считаем новым
  if (tab === 'feed') renderFeed();
  updateBadge();
}

function renderChips() {
  const evs = feed?.events || [];
  $('chips').innerHTML = FILTERS.map(([k, label, fn]) => {
    const n = evs.filter(fn).length;
    if (!n && k !== 'news' && k !== feedFilter) return '';
    return `<button type="button" class="chip${k === feedFilter ? ' on' : ''}" role="tab" aria-selected="${k === feedFilter}" data-f="${k}">${label}<i>${n}</i></button>`;
  }).join('');
}
$('chips').addEventListener('click', e => {
  const b = e.target.closest('.chip'); if (!b) return;
  feedFilter = b.dataset.f; store.set('feedFilter', feedFilter); shown = 60; renderFeed();
});

function cardHtml(e, i, unseen) {
  const gone = !e.icon && !e.dev;
  const sub = e.t === 'version' && e.ver ? `${e.prev ? e.prev + ' → ' : ''}${e.ver}` : (e.dev || e.cat || '');
  const icon = e.icon ? `<img class="ic" src="${esc(e.icon)}" alt="" loading="lazy">`
    : `<span class="ic ph">${esc((e.name || '?').trim()[0] || '?')}</span>`;
  const get = gone ? '<span class="get off">Удалено</span>'
    : `<a class="get" href="${storeUrl(e.id)}" target="_blank" rel="noopener" aria-label="Открыть ${esc(e.name)} в App Store">ОТКРЫТЬ</a>`;
  return `<div class="card${unseen ? ' unseen' : ''}${gone ? ' gone' : ''}" role="button" tabindex="0" data-i="${i}">${icon}
    <div class="c-meta"><div class="c-name">${esc(e.name)}</div>${sub ? `<div class="c-sub">${esc(sub)}</div>` : ''}
    <div class="c-row"><span class="tag t-${esc(e.t)}">${TAG[e.t] || esc(e.t)}</span><span class="time">${ago(e.date)}</span></div></div>${get}</div>`;
}
let visible = [];
function renderFeed() {
  if (!feed) {
    $('feed').innerHTML = '<div class="skeleton">' + Array.from({ length: 5 }, () =>
      '<div class="card"><span class="ic"></span><div class="c-meta"><div class="bar-s" style="width:60%"></div><div class="bar-s" style="width:35%"></div></div></div>').join('') + '</div>';
    return;
  }
  renderChips();
  const fn = (FILTERS.find(f => f[0] === feedFilter) || FILTERS[0])[2];
  visible = feed.events.filter(fn);
  if (!visible.length) {
    $('feed').innerHTML = `<div class="empty"><b>Пока пусто</b>Как только появится новое приложение, оно будет здесь, а на телефон придёт уведомление.</div>`;
    return;
  }
  const s = seenAt(); let html = '', last = '';
  visible.slice(0, shown).forEach((e, i) => {
    const d = dayLabel(e.date);
    if (d !== last) { html += `<div class="day">${esc(d)}</div>`; last = d; }
    html += cardHtml(e, i, s && e.date > s);
  });
  if (visible.length > shown) html += `<button type="button" class="btn more" id="more">Показать ещё (${visible.length - shown})</button>`;
  $('feed').innerHTML = html;
}
$('feed').addEventListener('click', e => {
  if (e.target.id === 'more') { shown += 60; renderFeed(); return; }
  if (e.target.closest('a')) return;
  const c = e.target.closest('.card[data-i]'); if (c) openSheet(visible[+c.dataset.i]);
});
$('feed').addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.card[data-i]')) { e.preventDefault(); openSheet(visible[+e.target.dataset.i]); }
});

function unseenCount() { const s = seenAt(); return s ? (feed?.events || []).filter(e => e.date > s && NEWS.has(e.t)).length : 0; }
function updateBadge() {
  const n = unseenCount();
  $('badge').hidden = !n; $('badge').textContent = n > 99 ? '99+' : n;
  if ('setAppBadge' in navigator) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}
let seenTimer;
function scheduleSeen() {
  clearTimeout(seenTimer);
  seenTimer = setTimeout(() => {
    if (tab !== 'feed' || document.visibilityState !== 'visible' || !feed?.events[0]) return;
    store.set(SEEN, feed.events[0].date); updateBadge(); // подсветка карточек останется до следующего обновления
  }, 2500);
}

/* ---- статус слежения: время последней проверки на сервере ---- */
let lastRun = (() => { try { return JSON.parse(store.get('lastRun')); } catch { return null; } })();
async function loadStatus() {
  // у API GitHub лимит 60 запросов в час на IP — спрашиваем не чаще раза в 3 минуты
  const asked = +(store.get('lastRunAsked') || 0);
  if (Date.now() - asked > 3 * 60000) {
    store.set('lastRunAsked', Date.now());
    try {
      const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/track.yml/runs?per_page=1&status=completed`, { cache: 'no-store' });
      if (r.ok) {
        const run = (await r.json()).workflow_runs?.[0];
        if (run) { lastRun = { at: run.updated_at, ok: run.conclusion === 'success' }; store.set('lastRun', JSON.stringify(lastRun)); }
      }
    } catch { /* лимит API или офлайн */ }
  }
  renderStatus();
}
function renderStatus() {
  const el = $('live'), txt = $('live-text');
  const min = lastRun ? (Date.now() - Date.parse(lastRun.at)) / 60000 : Infinity;
  if (!lastRun || min > 120) { el.classList.remove('stale'); txt.textContent = 'Слежение активно · каждые 5 мин'; return; }
  const stale = min > 45 || !lastRun.ok;
  el.classList.toggle('stale', stale);
  txt.textContent = !lastRun.ok ? 'Последняя проверка с ошибкой' : `Проверено ${ago(lastRun.at)}`;
  $('last-run').textContent = `Проверка идёт на сервере, даже когда приложение закрыто. Последняя: ${ago(lastRun.at)}.`;
}

$('refresh').onclick = async () => {
  const b = $('refresh'); b.classList.add('spin');
  await Promise.all([loadFeed(), loadStatus(), sleep(500)]);
  b.classList.remove('spin'); toast('Лента обновлена');
};

/* =========================================================
   Карточка приложения
   ========================================================= */
let sheetApp = null;
function openSheet(e) {
  if (!e) return;
  sheetApp = e;
  const gone = !e.icon && !e.dev;
  $('sh-ic').hidden = !e.icon; if (e.icon) $('sh-ic').src = e.icon.replace('100x100bb', '256x256bb');
  $('sh-ph').hidden = !!e.icon; $('sh-ph').textContent = (e.name || '?').trim()[0] || '?';
  $('sh-name').textContent = e.name;
  $('sh-dev').textContent = e.dev || (gone ? 'Уже удалено из App Store' : '');
  $('sh-tag').innerHTML = `<span class="tag t-${esc(e.t)}">${TAG[e.t] || esc(e.t)}</span>`;
  const rows = [
    ['Когда', new Date(e.date).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) + ` (${ago(e.date)})`],
    ['Источник', e.src || TAG[e.t]],
    ['Категория', e.cat],
    ['Версия', e.t === 'version' && e.prev ? `${e.prev} → ${e.ver}` : e.ver],
    ['ID', e.id]
  ].filter(r => r[1]);
  $('sh-info').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
  $('sh-store').href = storeUrl(e.id);
  $('sh-store').textContent = gone ? 'Попробовать открыть в App Store' : 'Открыть в App Store';
  const d = $('sheet');
  if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
}
function closeSheet() { const d = $('sheet'); if (d.open) { if (d.close) d.close(); else d.removeAttribute('open'); } }
$('sh-close').onclick = closeSheet;
$('sheet').addEventListener('click', e => { if (e.target === $('sheet')) closeSheet(); }); // нажатие на фон
$('sh-check').onclick = () => { const id = sheetApp.id; closeSheet(); switchTab('check'); $('q').value = id; check(id); };
$('sh-share').onclick = () => shareLink(sheetApp.name, storeUrl(sheetApp.id));
async function shareLink(title, url) {
  try {
    if (navigator.share) await navigator.share({ title, url });
    else { await navigator.clipboard.writeText(url); toast('Ссылка скопирована'); }
  } catch (err) { if (err?.name !== 'AbortError') toast('Не удалось поделиться'); }
}

/* =========================================================
   Push-уведомления
   ========================================================= */
const VAPID_PUBLIC = 'BJ1JRXpElXb3zHFPT8Yyy3LT4KghjqK-fS8Iqv-7p1yiSzVHou3wFMwgH6KKkjRBHqf_ZtsCOwddqWuaOEt799k';
const b64uToBytes = s => { const b = atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)); };
const SHARE_ICON = '<svg class="ios-share" viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M12 3v12M8 7l4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

async function pushState() {
  if (isIOS && !standalone()) return { s: 'install' };
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return { s: 'unsupported' };
  if (Notification.permission === 'denied') return { s: 'denied' };
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === 'granted') return { s: 'on', sub };
  } catch { /* нет SW */ }
  return { s: 'off' };
}
async function enablePush() {
  try {
    const p = await Notification.requestPermission();
    if (p !== 'granted') { toast('Разрешение не получено'); renderPush(); return; }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription() ||
      await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(VAPID_PUBLIC) });
    store.set('subEndpoint', sub.endpoint);
    toast('Уведомления включены');
  } catch (err) { toast('Не удалось включить: ' + err.message); }
  renderPush();
}

async function renderPush() {
  const st = await pushState();
  // карточка в настройках
  const card = $('push-card');
  if (st.s === 'on') {
    card.innerHTML = `
      <div class="row"><div><b>Push-уведомления</b><p class="muted small">Новинка придёт на это устройство в течение нескольких минут. Нажатие откроет её в App Store.</p></div><span class="state on">Включены</span></div>
      <div class="row"><div><b>Проверить</b><p class="muted small">Показать пример уведомления.</p></div><button class="btn" type="button" id="p-test">Тест</button></div>
      <details class="code"><summary>Код подписки этого устройства</summary>
        <p class="muted small">Сервер присылает уведомления только устройствам, чей код добавлен в секрет <b>PUSH_SUBSCRIPTIONS</b> репозитория. Для нового телефона добавь его код (несколько кодов: JSON-массив).</p>
        <textarea readonly rows="4" id="p-code">${esc(JSON.stringify(st.sub))}</textarea>
        <div class="row-btns"><button class="btn" type="button" id="p-copy">Скопировать</button>
        <a class="btn" href="https://github.com/${REPO}/settings/secrets/actions" target="_blank" rel="noopener">Секреты GitHub</a></div>
      </details>`;
  } else if (st.s === 'off') {
    card.innerHTML = `<div class="row"><div><b>Push-уведомления</b><p class="muted small">Узнавай о новых приложениях сразу после выхода.</p></div><button class="btn primary" type="button" id="p-on">Включить</button></div>`;
  } else if (st.s === 'install') {
    card.innerHTML = `<div class="row"><div><b>Сначала установи приложение</b><p class="muted small">На iPhone уведомления работают только у приложения на экране «Домой»: в Safari нажми ${SHARE_ICON} «Поделиться» → «На экран Домой», затем открой его с иконки.</p></div><span class="state off">Выкл.</span></div>`;
  } else if (st.s === 'denied') {
    card.innerHTML = `<div class="row"><div><b>Уведомления запрещены</b><p class="muted small">${isIOS ? 'Разреши их в «Настройки» → «Уведомления» → «Регионы».' : 'Разреши уведомления для этого сайта в настройках браузера.'}</p></div><span class="state off">Выкл.</span></div>`;
  } else {
    card.innerHTML = `<div class="row"><div><b>Не поддерживается</b><p class="muted small">Этот браузер не умеет push-уведомления. Открой сайт в Chrome, Edge или Safari (iOS 16.4+).</p></div></div>`;
  }
  $('p-on') && ($('p-on').onclick = enablePush);
  $('p-test') && ($('p-test').onclick = async () => {
    const reg = await navigator.serviceWorker.ready;
    reg.showNotification('Пример: новое приложение', { body: 'Так выглядит уведомление о новинке. Нажатие откроет App Store.', icon: 'icons/icon-192.png', tag: 'test', data: { url: './' } });
  });
  $('p-copy') && ($('p-copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('p-code').value); } catch { $('p-code').select(); document.execCommand('copy'); }
    toast('Код скопирован');
  });

  // баннер в ленте
  const cta = $('cta');
  const later = +(store.get('ctaLater') || 0) > Date.now();
  if (st.s === 'on' || st.s === 'unsupported' || later) { cta.hidden = true; return; }
  cta.hidden = false;
  if (st.s === 'install') {
    cta.innerHTML = `<b>Получай уведомления о новинках</b>
      <ol><li>Нажми ${SHARE_ICON} «Поделиться» внизу Safari</li><li>Выбери «На экран Домой»</li><li>Открой «Регионы» с иконки и включи уведомления</li></ol>
      <div class="row-btns"><button class="btn ghost" type="button" id="cta-later">Позже</button></div>`;
  } else if (st.s === 'denied') {
    cta.innerHTML = `<b>Уведомления выключены</b><p>${isIOS ? 'Включи их в «Настройки» → «Уведомления» → «Регионы».' : 'Разреши уведомления для сайта в настройках браузера.'}</p>
      <div class="row-btns"><button class="btn ghost" type="button" id="cta-later">Скрыть</button></div>`;
  } else {
    cta.innerHTML = `<b>Не пропусти новое приложение</b><p>Пришлю уведомление, как только приложение появится. Нажатие сразу откроет App Store.</p>
      <div class="row-btns"><button class="btn" type="button" id="cta-on">Включить уведомления</button><button class="btn ghost" type="button" id="cta-later">Позже</button></div>`;
  }
  $('cta-on') && ($('cta-on').onclick = enablePush);
  $('cta-later') && ($('cta-later').onclick = () => { store.set('ctaLater', Date.now() + 3 * 864e5); cta.hidden = true; });
}

/* =========================================================
   Установка приложения
   ========================================================= */
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; renderInstall(); });
window.addEventListener('appinstalled', () => { installEvt = null; renderInstall(); toast('Приложение установлено'); });
function renderInstall() {
  const c = $('install-card');
  if (standalone()) {
    c.innerHTML = `<div class="row"><div><b>Установлено</b><p class="muted small">Работает как отдельное приложение, в том числе без интернета.</p></div><span class="state on">Готово</span></div>`;
  } else if (installEvt) {
    c.innerHTML = `<div class="row"><div><b>Установить на устройство</b><p class="muted small">Иконка на рабочем столе, работа без интернета.</p></div><button class="btn primary" type="button" id="inst">Установить</button></div>`;
    $('inst').onclick = async () => { installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; renderInstall(); };
  } else if (isIOS) {
    c.innerHTML = `<div class="row"><div><b>Добавить на экран «Домой»</b><p class="muted small">В Safari нажми ${SHARE_ICON} «Поделиться» → «На экран Домой».</p></div></div>`;
  } else {
    c.innerHTML = `<div class="row"><div><b>Установить на устройство</b><p class="muted small">Открой меню браузера и выбери «Установить приложение».</p></div></div>`;
  }
}

/* =========================================================
   Проверка по странам
   ========================================================= */
const STORES = ('ae af ag ai al am ao ar at au az ba bb be bf bg bh bj bm bn bo br bs bt bw by bz ca cd cg ch ci cl cm cn co cr cv cy cz ' +
  'de dk dm do dz ec ee eg es fi fj fm fr ga gb gd ge gh gm gr gt gw gy hk hn hr hu id ie il in iq is it jm jo jp ke kg kh kn kr kw ' +
  'ky kz la lb lc lk lr lt lu lv ly ma md me mg mk ml mm mn mo mr ms mt mu mv mw mx my mz na ne ng ni nl no np nr nz om pa pe pg ph ' +
  'pk pl pt pw py qa ro rs ru rw sa sb sc se sg si sk sl sn sr st sv sz tc td th tj tm tn to tr tt tw tz ua ug us uy uz vc ve vg vn ' +
  'vu xk ye za zm zw').split(' ');
const PRIORITY = ['ru', 'kz', 'by', 'ua', 'us', 'gb', 'de', 'tr', 'pl', 'cn'];
const SHORT = { us: 'США', gb: 'Великобритания', ae: 'ОАЭ', kr: 'Южная Корея', hk: 'Гонконг', cn: 'Китай', mo: 'Макао', xk: 'Косово' };
const regionNames = (() => { try { return new Intl.DisplayNames(['ru'], { type: 'region' }); } catch { return null; } })();
const countryName = c => SHORT[c] || (() => { try { return regionNames.of(c.toUpperCase()); } catch { return c.toUpperCase(); } })();
const flagEmoji = c => String.fromCodePoint(...[...c.toUpperCase()].map(ch => 0x1F1A5 + ch.charCodeAt(0)));
const prio = c => { const i = PRIORITY.indexOf(c); return i < 0 ? 99 : i; };

let useJsonp = false;
function jsonp(url) {
  return new Promise((resolve, reject) => {
    const cb = '_cb' + Math.random().toString(36).slice(2);
    const s = document.createElement('script');
    const done = () => { clearTimeout(timer); delete window[cb]; s.remove(); };
    const timer = setTimeout(() => { done(); reject(new Error('timeout')); }, 9000);
    window[cb] = data => { done(); resolve(data); };
    s.onerror = () => { done(); reject(new Error('jsonp')); };
    s.src = url + '&callback=' + cb;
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
    } catch { /* дальше JSONP */ }
  }
  const d = await jsonp(url); useJsonp = true; return d;
}
function parseId(s) {
  s = (s || '').trim();
  if (/^\d{6,}$/.test(s)) return s;
  const m = s.match(/\/id(\d{6,})/) || s.match(/[?&]id=(\d{6,})/);
  return m ? m[1] : null;
}

let catalog = [];
fetch('data/catalog.json').then(r => r.ok ? r.json() : {}).then(d => { catalog = d.apps || []; }).catch(() => {});
const searchCatalog = q => { q = q.toLowerCase(); return catalog.filter(a => (a.name + ' ' + (a.kw || '') + ' ' + (a.cat || '')).toLowerCase().includes(q)).slice(0, 8); };

const rows = STORES.map(c => ({ c, n: countryName(c), r: null, price: '', err: false }));
let filter = 'all', runId = 0, checked = 0, currentId = null;
const priceText = a => typeof a.price !== 'number' ? '' : a.price === 0 ? 'Бесплатно' : (a.formattedPrice || `${a.price} ${a.currency || ''}`);

function render() {
  const home = rows.find(x => x.c === HOME);
  const key = $('key');
  key.className = 'ru-key' + (home.r === true ? ' yes' : home.r === false ? ' no' : '');
  key.textContent = home.r === null ? '' : home.r ? '✓ Есть в России' : '✕ Нет в России';
  const q = $('cf').value.trim().toLowerCase();
  const rank = x => x.r === true ? 0 : x.r === null ? 1 : 2;
  const list = rows.slice()
    .sort((a, b) => rank(a) - rank(b) || prio(a.c) - prio(b.c) || a.n.localeCompare(b.n, 'ru'))
    .filter(x => filter === 'all' || (filter === 'ok' ? x.r === true : x.r === false))
    .filter(x => !q || x.n.toLowerCase().includes(q) || x.c === q);
  $('grid').innerHTML = list.map(x => {
    const cls = x.r === true ? 'ok' : x.r === false ? 'no' : 'wait';
    return `<div class="c ${cls}"><img class="fl" src="https://flagcdn.com/w40/${x.c}.png" alt="${flagEmoji(x.c)}" width="22" height="16" loading="lazy">` +
      `<span class="nn">${esc(x.n)}</span>${x.r ? `<span class="pr">${esc(x.price)}</span>` : ''}<span class="st">${x.r === true ? '✓' : x.r === false ? '✕' : ''}</span></div>`;
  }).join('') || '<div class="empty">Нет стран под этот фильтр</div>';
  const ok = rows.filter(x => x.r === true).length;
  $('sum-n').textContent = ok;
  $('sum-t').textContent = checked < rows.length ? `найдено · проверено ${checked} из ${rows.length}` : `из ${rows.length} стран`;
  $('bar').style.width = (checked / rows.length * 100) + '%';
  $('bar').parentElement.style.visibility = checked < rows.length ? 'visible' : 'hidden';
}
function showApp(a) {
  $('nm').textContent = a.trackName;
  $('dv').textContent = a.artistName || '';
  $('ver').textContent = [a.version && 'Версия ' + a.version, a.currentVersionReleaseDate && new Date(a.currentVersionReleaseDate).toLocaleDateString('ru')].filter(Boolean).join(' · ');
  const src = (a.artworkUrl100 || a.artworkUrl60 || '').replace('100x100bb', '256x256bb');
  $('ic').src = src; $('ic').hidden = !src;
}
async function checkOne(row, id, my) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const d = await itunes('lookup', { id, country: row.c, _: Date.now().toString(36) });
      if (my !== runId) return;
      row.r = d.resultCount > 0;
      if (row.r) { const a = d.results[0]; row.price = priceText(a); if (!$('nm').textContent || row.c === HOME) showApp(a); }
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
  const u = new URL(location.href); u.searchParams.set('tab', 'check'); u.searchParams.set('id', id); history.replaceState(null, '', u);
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
    $('err').textContent = 'Приложение не найдено ни в одной стране: возможно, его уже удалили.';
    const known = catalog.find(a => a.id === id) || feed?.events.find(e => e.id === id);
    $('nm').textContent = known ? known.name : 'ID ' + id;
  } else if (failed) $('err').textContent = `В ${failed} странах Apple не ответил, они отмечены как «нет». Повтори проверку.`;
  render();
}
function pickItem(img, title, sub, id) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'it';
  b.innerHTML = (img ? `<img class="ic" src="${esc(img)}" alt="" loading="lazy">` : `<span class="ic ph">${esc((title || '?')[0])}</span>`) +
    `<span><b>${esc(title)}</b><small>${esc(sub)}</small></span>`;
  b.onclick = () => { $('q').value = id; check(id); };
  return b;
}
async function searchByName(term) {
  const my = ++runId;
  const box = $('pick'); box.innerHTML = '<p class="muted small" style="margin:12px 4px">Ищу…</p>';
  const found = new Map();
  await Promise.all(['ru', 'us', 'kz', 'tr', 'gb', 'de'].map(async c => {
    try {
      const d = await itunes('search', { entity: 'software', limit: 6, term, country: c });
      for (const a of d.results || []) if (!found.has(a.trackId)) found.set(a.trackId, a);
    } catch { /* пропускаем страну */ }
  }));
  if (my !== runId) return;
  const fromCat = searchCatalog(term);
  const catIds = new Set(fromCat.map(a => a.id));
  const fromStore = [...found.values()].filter(a => !catIds.has(String(a.trackId))).slice(0, 12);
  box.innerHTML = '';
  if (!fromCat.length && !fromStore.length) { $('err').textContent = 'Ничего не нашлось. Попробуй по-английски или вставь ссылку из App Store.'; return; }
  const head = t => { const h = document.createElement('h4'); h.textContent = t; box.append(h); };
  if (fromCat.length) { head('Из каталога'); fromCat.forEach(a => box.append(pickItem(a.icon, a.name, (a.cat ? a.cat + ' · ' : '') + 'ID ' + a.id, a.id))); }
  if (fromStore.length) { head('Из App Store'); fromStore.forEach(a => box.append(pickItem(a.artworkUrl100, a.trackName, a.artistName, String(a.trackId)))); }
}
$('form').addEventListener('submit', e => {
  e.preventDefault();
  $('q').blur();
  const raw = $('q').value.trim(); const id = parseId(raw);
  $('err').textContent = '';
  if (id) { check(id); return; }
  if (raw.length < 2) { $('err').textContent = 'Вставь ссылку из App Store, ID или название приложения.'; return; }
  $('result').hidden = true; searchByName(raw);
});
document.querySelectorAll('.seg button[data-m]').forEach(b => b.onclick = () => {
  filter = b.dataset.m; document.querySelectorAll('.seg button[data-m]').forEach(x => x.classList.toggle('on', x === b)); render();
});
$('cf').oninput = render;
$('share').onclick = () => {
  const u = new URL(location.pathname, location.origin); u.searchParams.set('tab', 'check'); u.searchParams.set('id', currentId);
  shareLink($('nm').textContent || 'Приложение', u.href);
};

/* =========================================================
   Запуск
   ========================================================= */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (e.data === 'feed-updated') loadFeed(); });
}
const params = new URLSearchParams(location.search);
const startId = parseId(params.get('id') || '');
const startTab = startId ? 'check' : (['check', 'settings'].includes(params.get('tab')) ? params.get('tab') : 'feed');
switchTab(startTab, { keepUrl: true });
if (startId) { $('q').value = startId; check(startId); }
loadFeed();
loadStatus();
renderPush();
renderInstall();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  loadFeed(); renderPush();
  if (!lastRun || Date.now() - Date.parse(lastRun.at) > 4 * 60000) loadStatus();
  if (tab === 'feed') scheduleSeen();
});
setInterval(() => { if (document.visibilityState === 'visible') { loadFeed(); renderStatus(); } }, 60000);
setInterval(() => { if (document.visibilityState === 'visible') loadStatus(); }, 5 * 60000);
