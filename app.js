'use strict';

/* =========================================================
   Supabase (ключ публичный, доступ к данным закрыт правилами RLS)
   ========================================================= */
const SUPABASE_URL = 'https://sdzyfcmwetetrzivbyce.supabase.co';
const SUPABASE_KEY = 'sb_publishable_l1g-9lF0G1T0X5o6dyEoEA_P2D5x99c';
// тип ссылки из письма (приглашение или сброс пароля) — запоминаем до того, как клиент разберёт адрес
const LINK_TYPE = new URLSearchParams(location.hash.slice(1)).get('type');
const LINK_ERROR = new URLSearchParams(location.hash.slice(1)).get('error_description');
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' }
});
let me = null; // { id, email, is_admin }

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
  if (name === 'settings') { renderPush(); renderInstall(); loadChannels(); }
  $('scroller').scrollTo({ top: 0 });
}
document.querySelectorAll('.tabbar button').forEach(b => b.onclick = () => {
  if (b.dataset.tab === tab) { $('scroller').scrollTo({ top: 0, behavior: 'smooth' }); return; }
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

const fromRow = r => ({ t: r.t, id: r.app_id, name: r.name, dev: r.dev, icon: r.icon, cat: r.cat, src: r.src, ver: r.ver, prev: r.prev, date: new Date(r.date).toISOString() });
async function loadFeed() {
  if (!me) return;
  const { data, error } = await sb.from('events').select('*').order('date', { ascending: false }).limit(600);
  if (!error) {
    feed = { events: data.map(fromRow) };
    store.set('feedCache', JSON.stringify(feed));
  } else if (!feed) {
    try { feed = JSON.parse(store.get('feedCache')); } catch { /* нет копии */ }
  }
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
let lastRun = null;
async function loadStatus() {
  if (!me) return;
  const { data } = await sb.from('kv').select('value').eq('key', 'status').maybeSingle();
  if (data?.value?.at) lastRun = { at: data.value.at, ok: data.value.ok !== false };
  renderStatus();
}
// новые события приходят сразу, пока приложение открыто
let live = null;
function subscribeLive() {
  if (live) return;
  live = sb.channel('events-live')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'events' }, ({ new: row }) => {
      const e = fromRow(row);
      if (!feed || feed.events.some(x => x.t === e.t && x.id === e.id && x.date === e.date)) return;
      feed.events.unshift(e);
      if (NEWS.has(e.t)) toast('Новое: ' + e.name);
      if (tab === 'feed') renderFeed();
      updateBadge();
    })
    .subscribe();
}
function renderStatus() {
  const el = $('live'), txt = $('live-text');
  if (!lastRun) { el.classList.remove('stale'); txt.textContent = 'Слежение · каждые 2 мин'; return; }
  const min = (Date.now() - Date.parse(lastRun.at)) / 60000;
  const stale = min > 10 || !lastRun.ok; // проверка идёт каждые 2 минуты: 10 минут тишины — повод насторожиться
  el.classList.toggle('stale', stale);
  txt.textContent = !lastRun.ok ? 'Последняя проверка с ошибкой' : stale ? `Давно не было проверки: ${ago(lastRun.at)}` : `Слежение активно · проверено ${ago(lastRun.at)}`;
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
// подписка этого устройства хранится в базе за текущим пользователем — сервер шлёт push всем подписанным
async function saveSub(sub) {
  if (!me || !sub) return;
  const { error } = await sb.from('push_subs').upsert(
    { user_id: me.id, endpoint: sub.endpoint, sub: sub.toJSON(), ua: navigator.userAgent.slice(0, 200) },
    { onConflict: 'endpoint' });
  if (error) throw new Error(error.message);
}
async function dropSub() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await sb.from('push_subs').delete().eq('endpoint', sub.endpoint); await sub.unsubscribe(); }
  } catch { /* нечего удалять */ }
}
async function enablePush() {
  try {
    const p = await Notification.requestPermission();
    if (p !== 'granted') { toast('Разрешение не получено'); renderPush(); return; }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription() ||
      await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(VAPID_PUBLIC) });
    await saveSub(sub);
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
      <div class="row"><div><b>Проверить</b><p class="muted small">Сервер пришлёт настоящее уведомление на твои устройства. Заблокируй экран, чтобы увидеть его как обычно.</p></div><button class="btn" type="button" id="p-test">Тест</button></div>`;
    saveSub(st.sub).catch(() => {}); // на случай, если подписка обновилась или была сделана до входа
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
    const b = $('p-test'); b.disabled = true;
    try {
      await saveSub(st.sub);
      const { data, error } = await sb.functions.invoke('track', { body: { test: true } });
      if (error || data?.error) throw new Error(data?.error || error.message);
      toast(data.sent ? 'Сервер отправил уведомление' : 'Сервер не нашёл подписок этого аккаунта');
    } catch (err) { toast('Ошибка: ' + err.message); }
    b.disabled = false;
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

async function searchCatalog(q) {
  const s = q.replace(/[%_,()]/g, ' ').trim();
  if (!s) return [];
  const { data } = await sb.from('catalog').select('id,name,cat,icon').or(`name.ilike.%${s}%,kw.ilike.%${s}%,cat.ilike.%${s}%`).limit(8);
  return data || [];
}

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
    const known = feed?.events.find(e => e.id === id) || (await sb.from('catalog').select('name').eq('id', id).maybeSingle()).data;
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
  const fromCat = await searchCatalog(term);
  if (my !== runId) return;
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
   Вход, пароль, аккаунт
   ========================================================= */
let authMode = 'login'; // login | reset | setpw
function showAuth(mode, msg = '') {
  authMode = mode;
  document.body.classList.remove('booting'); document.body.classList.add('locked');
  $('auth').hidden = false;
  const T = {
    login: ['Вход', 'Приложение доступно только по приглашению.', 'Войти', 'Забыли пароль?'],
    reset: ['Сброс пароля', 'Пришлю на почту ссылку, по которой можно задать новый пароль.', 'Отправить ссылку', 'Вернуться ко входу'],
    setpw: ['Придумай пароль', 'Не короче 8 символов. Им ты будешь входить в приложение.', 'Сохранить и войти', '']
  }[mode];
  $('auth-title').textContent = T[0]; $('auth-sub').textContent = T[1]; $('auth-btn').textContent = T[2];
  $('auth-alt').textContent = T[3]; $('auth-alt').hidden = !T[3];
  $('f-email-l').hidden = mode === 'setpw';
  $('f-pass-l').hidden = mode === 'reset';
  $('f-pass2-l').hidden = mode !== 'setpw';
  $('f-pass-t').textContent = mode === 'setpw' ? 'Новый пароль' : 'Пароль';
  $('f-pass').autocomplete = mode === 'setpw' ? 'new-password' : 'current-password';
  $('auth-err').textContent = msg;
  setTimeout(() => (mode === 'setpw' ? $('f-pass') : $('f-email')).focus(), 50);
}
$('auth-alt').onclick = () => showAuth(authMode === 'login' ? 'reset' : 'login');
const AUTH_ERRORS = {
  'Invalid login credentials': 'Неверная почта или пароль.',
  'Email not confirmed': 'Почта не подтверждена: открой ссылку из письма.',
  'New password should be different from the old password.': 'Новый пароль должен отличаться от старого.'
};
$('auth-form').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('auth-btn'), err = $('auth-err'); err.textContent = '';
  const email = $('f-email').value.trim(), pass = $('f-pass').value;
  if (authMode !== 'setpw' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { err.textContent = 'Введи почту.'; return; }
  if (authMode !== 'reset' && pass.length < (authMode === 'setpw' ? 8 : 1)) { err.textContent = authMode === 'setpw' ? 'Пароль не короче 8 символов.' : 'Введи пароль.'; return; }
  if (authMode === 'setpw' && pass !== $('f-pass2').value) { err.textContent = 'Пароли не совпадают.'; return; }
  btn.disabled = true;
  try {
    if (authMode === 'login') {
      const { error } = await sb.auth.signInWithPassword({ email, password: pass });
      if (error) throw error;
    } else if (authMode === 'reset') {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      if (error) throw error;
      showAuth('login'); toast('Ссылка отправлена, проверь почту');
    } else {
      const { error } = await sb.auth.updateUser({ password: pass });
      if (error) throw error;
      toast('Пароль сохранён');
      history.replaceState(null, '', location.pathname + location.search);
      await enter();
    }
  } catch (ex) { err.textContent = AUTH_ERRORS[ex.message] || ex.message || 'Не получилось, попробуй ещё раз.'; }
  btn.disabled = false;
});

let entered = false, entering = null;
// вход может запросить и загрузка страницы, и событие SIGNED_IN — выполняем один раз за раз
function enter() { return entering ||= doEnter().finally(() => { entering = null; }); }
async function doEnter() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { showAuth('login'); return; }
  const { data: prof } = await sb.from('profiles').select('is_admin,email').eq('id', session.user.id).maybeSingle();
  me = { id: session.user.id, email: session.user.email, is_admin: !!prof?.is_admin };
  $('auth').hidden = true;
  document.body.classList.remove('booting', 'locked');
  $('me-email').textContent = me.email;
  $('me-role').textContent = me.is_admin ? 'Администратор' : 'Участник';
  $('admin').hidden = !me.is_admin;
  if (entered) { loadFeed(); return; }
  entered = true;
  const params = new URLSearchParams(location.search);
  const startId = parseId(params.get('id') || '');
  const startTab = startId ? 'check' : (['check', 'settings'].includes(params.get('tab')) ? params.get('tab') : 'feed');
  switchTab(startTab, { keepUrl: true });
  if (startId) { $('q').value = startId; check(startId); }
  await loadFeed();
  loadStatus(); renderPush(); renderInstall(); subscribeLive(); loadChannels();
  if (me.is_admin) loadUsers();
}

/* ---- Telegram-каналы ---- */
async function loadChannels() {
  if (!me) return;
  $('ch-form').hidden = !me.is_admin;
  const { data, error } = await sb.from('channels').select('name,status,created_at').order('created_at');
  if (error) { $('channels').innerHTML = `<div class="ch"><div><p>Не удалось загрузить: ${esc(error.message)}</p></div></div>`; return; }
  $('channels').innerHTML = data.map(c => {
    const s = c.status;
    const cls = !s ? '' : s.ok ? 'ok' : 'bad';
    const line = !s ? 'ещё не проверялся, подожди пару минут'
      : s.ok ? `${s.posts} постов на странице · ссылок на App Store: ${s.links} · ${ago(s.at)}`
      : `ошибка: ${s.error || 'неизвестно'} · ${ago(s.at)}`;
    return `<div class="ch"><span class="ch-dot ${cls}"></span><div><b><a href="https://t.me/${esc(c.name)}" target="_blank" rel="noopener">@${esc(c.name)}</a></b><p>${esc(line)}</p></div>` +
      (me.is_admin ? `<button class="ch-del" type="button" data-del="${esc(c.name)}" aria-label="Удалить @${esc(c.name)}">✕</button>` : '') + '</div>';
  }).join('') || '<div class="ch"><div><p>Каналов нет</p></div></div>';
}
function channelName(raw) {
  const s = raw.trim().replace(/^@/, '').replace(/^https?:\/\//, '').replace(/^(www\.)?(t|telegram)\.me\/(s\/)?/i, '').split(/[/?#]/)[0];
  return /^[A-Za-z0-9_]{4,64}$/.test(s) ? s : null;
}
$('ch-form').addEventListener('submit', async e => {
  e.preventDefault();
  const name = channelName($('ch-name').value);
  if (!name) { toast('Нужно имя канала: @name или ссылка t.me/name'); return; }
  $('ch-add').disabled = true;
  const { error } = await sb.from('channels').insert({ name });
  $('ch-add').disabled = false;
  if (error) { toast(error.code === '23505' ? 'Этот канал уже есть' : 'Ошибка: ' + error.message); return; }
  $('ch-name').value = ''; toast('Канал @' + name + ' добавлен'); loadChannels();
});
$('channels').addEventListener('click', async e => {
  const b = e.target.closest('[data-del]'); if (!b) return;
  if (!confirm('Убрать канал @' + b.dataset.del + '?')) return;
  const { error } = await sb.from('channels').delete().eq('name', b.dataset.del);
  if (error) toast('Ошибка: ' + error.message); else { toast('Канал убран'); loadChannels(); }
});
$('signout').onclick = async () => {
  if (!confirm('Выйти из аккаунта? Уведомления на этом устройстве перестанут приходить.')) return;
  await dropSub();
  await sb.auth.signOut();
  location.replace(location.pathname);
};

async function loadUsers() {
  const { data } = await sb.from('profiles').select('email,is_admin,created_at').order('created_at');
  $('users').innerHTML = (data || []).map(u => `<div class="user"><span>${esc(u.email)}</span><span class="muted">${u.is_admin ? 'админ' : new Date(u.created_at).toLocaleDateString('ru')}</span></div>`).join('');
}
$('invite-form').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('invite-email').value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast('Введи почту'); return; }
  $('invite-btn').disabled = true;
  const { data, error } = await sb.functions.invoke('invite', { body: { email } });
  $('invite-btn').disabled = false;
  let msg = data?.error;
  if (error) { try { msg = (await error.context.json()).error; } catch { msg = error.message; } }
  if (msg) { toast(msg); return; }
  $('invite-email').value = ''; toast('Приглашение отправлено на ' + email); loadUsers();
});

/* =========================================================
   Запуск
   ========================================================= */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (e.data === 'feed-updated') loadFeed(); });
}
sb.auth.onAuthStateChange((event, session) => {
  if (event === 'PASSWORD_RECOVERY') { setTimeout(() => showAuth('setpw'), 0); return; }
  if (event === 'SIGNED_IN' && !entered && LINK_TYPE !== 'invite' && LINK_TYPE !== 'recovery') setTimeout(enter, 0);
  if (event === 'SIGNED_OUT') { me = null; entered = false; showAuth('login'); }
});
(async () => {
  await sb.auth.getSession(); // разбирает токен из ссылки письма, если он есть
  if (LINK_ERROR) { showAuth('login', 'Ссылка из письма недействительна или устарела. Попроси новое приглашение или сбрось пароль.'); history.replaceState(null, '', location.pathname); return; }
  if (LINK_TYPE === 'invite' || LINK_TYPE === 'recovery') {
    const { data: { session } } = await sb.auth.getSession();
    if (session) { showAuth('setpw'); return; }
  }
  enter();
})();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !me) return;
  loadFeed(); renderPush(); loadStatus();
  if (tab === 'feed') scheduleSeen();
});
setInterval(() => { if (document.visibilityState === 'visible' && me) { loadFeed(); loadStatus(); } }, 60000);

// iOS поднимает «прилипшие» к низу элементы вместе с клавиатурой — пока вводится текст, прячем нижнюю панель
const isTextField = el => el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['button', 'submit', 'checkbox', 'radio'].includes(el.type)));
document.addEventListener('focusin', e => { if (isTextField(e.target)) document.body.classList.add('kb'); });
document.addEventListener('focusout', () => setTimeout(() => { if (!isTextField(document.activeElement)) document.body.classList.remove('kb'); }, 50));
