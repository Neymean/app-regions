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
const storeUrl = (id, country = HOME) => `https://apps.apple.com/${country}/app/id${encodeURIComponent(id)}`;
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
  if (name === 'settings') { refreshOpenPanels(); renderPush(); renderInstall(); loadChannels(); }
  $('nav-title').textContent = { feed: 'Новинки', check: 'Где доступно', settings: 'Настройки' }[name];
  $('scroller').scrollTo({ top: 0 });
  onScroll();
}
// большой заголовок уезжает — в верхней строке появляется компактный, а сама строка становится «стеклянной»
function onScroll() { $('nav').classList.toggle('solid', $('scroller').scrollTop > 44); }
$('scroller').addEventListener('scroll', onScroll, { passive: true });
document.querySelectorAll('.tabbar button').forEach(b => b.onclick = () => {
  if (b.dataset.tab === tab) { $('scroller').scrollTo({ top: 0, behavior: 'smooth' }); return; }
  switchTab(b.dataset.tab);
});

/* =========================================================
   Лента новинок
   ========================================================= */
const TAG = { added: 'Каталог', tg: 'Telegram', chart: 'Топ RU', appeared: 'Вернулось', removed: 'Пропало', version: 'Обновление' };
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
let feedRequest = null;
const feedCacheKey = userId => 'feedCache:' + userId;
const feedNotice = document.createElement('p');
feedNotice.className = 'feed-notice';
feedNotice.setAttribute('role', 'status');
feedNotice.hidden = true;
$('chips').before(feedNotice);
try { localStorage.removeItem('feedCache'); } catch { /* storage unavailable */ }

function loadFeed() {
  if (!me) return Promise.resolve(false);
  if (feedRequest) return feedRequest;
  const userId = me.id;
  feedRequest = updateFeed(userId).finally(() => { feedRequest = null; });
  return feedRequest;
}

async function updateFeed(userId) {
  let fresh = false;
  try {
    const { data, error } = await sb.from('events').select('*').order('date', { ascending: false }).limit(600)
      .abortSignal(AbortSignal.timeout(12000));
    if (error) throw error;
    if (me?.id !== userId) return false;
    feed = { events: data.map(fromRow) };
    store.set(feedCacheKey(userId), JSON.stringify(feed));
    fresh = true;
  } catch {
    if (me?.id !== userId) return false;
    if (!feed) {
      try {
        const cached = JSON.parse(store.get(feedCacheKey(userId)));
        if (Array.isArray(cached?.events)) feed = cached;
      } catch { /* no saved feed */ }
    }
  }
  feedNotice.hidden = fresh;
  feedNotice.textContent = fresh ? '' : feed
    ? 'Не удалось обновить ленту. Показана сохранённая версия.'
    : 'Не удалось загрузить ленту. Нажми «Обновить», чтобы попробовать снова.';
  if (feed) {
    if (!seenAt() && feed.events[0]) store.set(SEEN, feed.events[0].date);
    if (tab === 'feed') renderFeed();
    updateBadge();
  } else {
    $('feed').replaceChildren();
  }
  return fresh;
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

// Удалено ли приложение из App Store сейчас: последнее событие о доступности — «пропало»,
// или о нём вообще нет данных (ни иконки, ни разработчика)
let availability = new Map();
function rebuildAvailability() {
  availability = new Map();
  for (const e of feed?.events || []) {           // события отсортированы от новых к старым
    if ((e.t === 'removed' || e.t === 'appeared') && !availability.has(e.id)) availability.set(e.id, e.t);
  }
}
const isGone = e => availability.get(e.id) === 'removed' || (!e.icon && !e.dev);
const big = url => url ? url.replace(/\/\d+x\d+bb\./, '/512x512bb.') : url;
const iconHtml = (e, cls = 'app-ic') => e.icon
  ? `<img class="${cls}" src="${esc(e.icon)}" alt="" loading="lazy">`
  : `<span class="${cls} ph">${esc((e.name || '?').trim()[0] || '?')}</span>`;
const subOf = e => e.t === 'version' && e.ver ? `Версия ${e.prev ? e.prev + ' → ' : ''}${e.ver}` : (e.dev || e.cat || '');

function rowHtml(e, i, unseen) {
  return `<div class="feed-row s-${esc(e.t)}" role="button" tabindex="0" data-i="${i}">${unseen ? '<span class="new-dot" aria-label="новое"></span>' : ''}${iconHtml(e)}
    <div class="feed-main"><div class="feed-name">${esc(e.name)}</div>${subOf(e) ? `<div class="feed-sub">${esc(subOf(e))}</div>` : ''}
    <div class="feed-meta"><span class="src-dot"></span><b>${TAG[e.t] || esc(e.t)}</b><span>· ${ago(e.date)}</span></div></div>
    <a class="pill" href="${storeUrl(e.id)}" target="_blank" rel="noopener" aria-label="Открыть ${esc(e.name)} в App Store">ОТКРЫТЬ</a></div>`;
}
function goneHtml(e, i) {
  return `<div class="feed-row gone-row" role="button" tabindex="0" data-i="${i}">${iconHtml(e)}
    <div class="feed-main"><div class="feed-name">${esc(e.name)}</div><div class="feed-sub">${esc([e.cat, ago(e.date)].filter(Boolean).join(' · '))}</div></div></div>`;
}
function heroHtml(e, i) {
  return `<div class="hero" role="button" tabindex="0" data-i="${i}">
    <div class="hero-bg" style="background-image:url('${esc(big(e.icon))}')"></div>
    <div class="hero-in">
      <div class="hero-eyebrow">Самое свежее · ${ago(e.date)}</div>
      <img class="hero-ic" src="${esc(big(e.icon))}" alt="">
      <div class="hero-name">${esc(e.name)}</div>
      <div class="hero-dev">${esc(e.dev || e.cat || '')}</div>
      <div class="hero-row"><span class="hero-src">${esc(e.src || TAG[e.t])}</span>
        <a class="pill" href="${storeUrl(e.id)}" target="_blank" rel="noopener">ОТКРЫТЬ</a></div>
    </div></div>`;
}
let visible = [], goneOpen = false;
function renderFeed() {
  if (!feed) {
    if (!feedNotice.hidden) return;
    $('feed').innerHTML = '<div class="feed-group skeleton" style="margin-top:12px">' + Array.from({ length: 5 }, () =>
      '<div class="feed-row"><span class="app-ic"></span><div class="feed-main"><div class="sk" style="width:62%"></div><div class="sk" style="width:38%"></div></div></div>').join('') + '</div>';
    return;
  }
  renderChips();
  const fn = (FILTERS.find(f => f[0] === feedFilter) || FILTERS[0])[2];
  visible = feed.events.filter(fn);
  if (!visible.length) {
    $('feed').innerHTML = `<div class="empty"><svg><use href="#i-inbox"/></svg><b>Пока пусто</b>Как только появится новое приложение, оно окажется здесь, а на телефон придёт уведомление.</div>`;
    return;
  }
  const s = seenAt();
  const items = visible.map((e, i) => ({ e, i }));
  rebuildAvailability();
  const alive = items.filter(x => !isGone(x.e) || x.e.t === 'removed');
  const gone = items.filter(x => isGone(x.e) && x.e.t !== 'removed');
  let html = '';
  // главная карточка — самое свежее живое приложение с иконкой
  const heroItem = alive.find(x => x.e.icon && NEWS.has(x.e.t));
  if (heroItem && heroItem === alive[0]) html += heroHtml(heroItem.e, heroItem.i);
  const rest = alive.filter(x => x !== heroItem || heroItem !== alive[0]).slice(0, shown);
  let last = '', open = false;
  for (const { e, i } of rest) {
    const d = dayLabel(e.date);
    if (d !== last) {
      if (open) html += '</div>';
      html += `<div class="section-h"><h2>${esc(d)}</h2></div><div class="feed-group">`;
      last = d; open = true;
    }
    html += rowHtml(e, i, s && e.date > s);
  }
  if (open) html += '</div>';
  if (alive.length - (heroItem === alive[0] ? 1 : 0) > shown) html += `<button type="button" class="more" id="more">Показать ещё</button>`;
  if (!alive.length) html += `<div class="empty"><svg><use href="#i-inbox"/></svg><b>Сейчас доступных нет</b>Все приложения из этого списка уже удалены. Как только появится новое, придёт уведомление.</div>`;
  if (gone.length) {
    html += `<button type="button" class="gone-toggle${goneOpen ? ' open' : ''}" id="gone-toggle"><span>Уже удалены из App Store: ${gone.length}</span><svg><use href="#i-chev"/></svg></button>`;
    if (goneOpen) html += '<div class="feed-group">' + gone.slice(0, 100).map(x => goneHtml(x.e, x.i)).join('') + '</div>';
  }
  $('feed').innerHTML = html;
}
$('feed').addEventListener('click', e => {
  if (e.target.closest('#more')) { shown += 60; renderFeed(); return; }
  if (e.target.closest('#gone-toggle')) { goneOpen = !goneOpen; renderFeed(); return; }
  if (e.target.closest('a')) return;
  const c = e.target.closest('[data-i]'); if (c) openSheet(visible[+c.dataset.i]);
});
$('feed').addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-i]')) { e.preventDefault(); openSheet(visible[+e.target.dataset.i]); }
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
  if (!lastRun) { el.classList.add('stale'); txt.textContent = 'Статус слежения недоступен'; return; }
  const min = (Date.now() - Date.parse(lastRun.at)) / 60000;
  const stale = min > 10 || !lastRun.ok; // проверка идёт каждые 2 минуты: 10 минут тишины — повод насторожиться
  el.classList.toggle('stale', stale);
  txt.textContent = !lastRun.ok ? 'Последняя проверка с ошибкой' : stale ? `Давно не было проверки: ${ago(lastRun.at)}` : `Слежение активно · проверено ${ago(lastRun.at)}`;
  $('last-run').textContent = `Проверка идёт на сервере, даже когда приложение закрыто. Последняя: ${ago(lastRun.at)}.`;
}

$('refresh').onclick = async () => {
  const b = $('refresh'); b.classList.add('spin');
  void loadStatus();
  try {
    const [fresh] = await Promise.all([loadFeed(), sleep(500)]);
    if (fresh) toast('Лента обновлена');
  } finally {
    b.classList.remove('spin');
  }
};

/* =========================================================
   Карточка приложения
   ========================================================= */
let sheetApp = null;
let sheetLookup = 0;
const CARD_REGIONS = ['ru', 'kz', 'us', 'de'];

async function loadCardRegions(id) {
  const lookup = ++sheetLookup;
  const regions = CARD_REGIONS.map(c => ({ c, n: countryName(c), r: null, price: '', err: false }));
  const draw = () => { $('sh-regions').innerHTML = regions.map(row => regionHtml(row, id)).join(''); };
  draw();
  await Promise.all(regions.map(async row => {
    try { await lookupRegion(row, id); } catch { row.err = true; }
    if (lookup === sheetLookup && $('sheet').open) draw();
  }));
}

function openSheet(e) {
  if (!e) return;
  sheetApp = e;
  $('sh-ic').hidden = !e.icon; if (e.icon) $('sh-ic').src = big(e.icon);
  $('sh-ph').hidden = !!e.icon; $('sh-ph').textContent = (e.name || '?').trim()[0] || '?';
  $('sh-bg').style.backgroundImage = e.icon ? `url('${big(e.icon)}')` : 'none';
  $('sh-name').textContent = e.name;
  renderFavoriteControl('sheet-favorite', e.id, e.name);
  $('sh-dev').textContent = e.dev || e.cat || '';
  const d = new Date(e.date);
  const cells = [
    ['Откуда', TAG[e.t] || e.t, e.src && e.src !== TAG[e.t] ? e.src : ''],
    ['Событие', ago(e.date), d.toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })],
    e.cat && ['Категория', e.cat, ''],
    e.ver && ['Версия', e.ver, e.prev ? 'было ' + e.prev : ''],
    ['ID', e.id, '']
  ].filter(Boolean);
  $('sh-info').innerHTML = cells.map(([k, v, s]) => `<div class="rb"><small>${k}</small><b>${esc(v)}</b><span>${esc(s) || '&nbsp;'}</span></div>`).join('');
  const dlg = $('sheet');
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  dlg.scrollTop = 0;
  loadCardRegions(e.id);
}
function closeSheet() { const d = $('sheet'); if (d.open) { if (d.close) d.close(); else d.removeAttribute('open'); } }
$('sh-close').onclick = closeSheet;
$('sheet').addEventListener('click', e => { if (e.target === $('sheet')) closeSheet(); }); // нажатие на фон
$('sh-check').onclick = () => { const id = sheetApp.id; closeSheet(); switchTab('check'); $('q').value = id; check(id); };
$('sh-share').onclick = () => {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('tab', 'check');
  url.searchParams.set('id', sheetApp.id);
  shareLink(sheetApp.name, url.href);
};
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
  const card = $('push-card'), foot = $('push-foot');
  const bell = `<span class="ri" style="--c:var(--red)"><svg><use href="#i-bell"/></svg></span>`;
  if (st.s === 'on') {
    card.innerHTML = `
      <div class="row">${bell}<div class="row-main"><b>Уведомления</b></div><span class="value on">Включены</span></div>
      <div class="row"><span class="ri" style="--c:var(--blue)"><svg><use href="#i-plane"/></svg></span><div class="row-main"><b>Проверить</b></div><button class="btn-small gray" type="button" id="p-test">Отправить</button></div>`;
    foot.textContent = 'Нажатие на уведомление откроет карточку приложения в «Новинках».';
    saveSub(st.sub).catch(() => {}); // на случай, если подписка обновилась или была сделана до входа
  } else if (st.s === 'off') {
    card.innerHTML = `<div class="row">${bell}<div class="row-main"><b>Уведомления</b></div><button class="btn-small" type="button" id="p-on">Включить</button></div>`;
    foot.textContent = 'Узнавай о новых приложениях сразу после выхода.';
  } else if (st.s === 'install') {
    card.innerHTML = `<div class="row">${bell}<div class="row-main"><b>Уведомления</b></div><span class="value">Выкл.</span></div>`;
    foot.innerHTML = `На iPhone уведомления работают только у приложения на экране «Домой»: в Safari нажми <svg class="inline-ic"><use href="#i-share"/></svg> «Поделиться» → «На экран Домой» и открой его с иконки.`;
  } else if (st.s === 'denied') {
    card.innerHTML = `<div class="row">${bell}<div class="row-main"><b>Уведомления</b></div><span class="value">Запрещены</span></div>`;
    foot.textContent = isIOS ? 'Разреши их в «Настройки» → «Уведомления» → «Регионы».' : 'Разреши уведомления для этого сайта в настройках браузера.';
  } else {
    card.innerHTML = `<div class="row">${bell}<div class="row-main"><b>Уведомления</b></div><span class="value">Недоступны</span></div>`;
    foot.textContent = 'Этот браузер не умеет push-уведомления. Открой сайт в Safari (iOS 16.4+), Chrome или Edge.';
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
  cta.hidden = false; cta.className = 'cta';
  const ic = '<span class="cta-ic"><svg><use href="#i-bell"/></svg></span>';
  if (st.s === 'install') {
    cta.innerHTML = `${ic}<div><b>Получай уведомления</b>
      <ol><li>Нажми <svg class="inline-ic"><use href="#i-share"/></svg> внизу Safari</li><li>Выбери «На экран Домой»</li><li>Открой «Регионы» с иконки</li></ol>
      <div class="acts"><button class="btn-small gray" type="button" id="cta-later">Позже</button></div></div>`;
  } else if (st.s === 'denied') {
    cta.innerHTML = `${ic}<div><b>Уведомления выключены</b><p>${isIOS ? 'Включи их в «Настройки» → «Уведомления» → «Регионы».' : 'Разреши уведомления для сайта в настройках браузера.'}</p>
      <div class="acts"><button class="btn-small gray" type="button" id="cta-later">Скрыть</button></div></div>`;
  } else {
    cta.innerHTML = `${ic}<div><b>Не пропусти новинку</b><p>Пришлю уведомление, как только приложение появится, и оно сразу откроется в App Store.</p>
      <div class="acts"><button class="btn-small" type="button" id="cta-on">Включить</button><button class="btn-small gray" type="button" id="cta-later">Позже</button></div></div>`;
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
  const ic = `<span class="ri" style="--c:var(--purple)"><svg><use href="#i-download"/></svg></span>`;
  if (standalone()) {
    c.innerHTML = `<div class="row">${ic}<div class="row-main"><b>Установлено</b></div><span class="value on">Готово</span></div>`;
  } else if (installEvt) {
    c.innerHTML = `<div class="row">${ic}<div class="row-main"><b>Установить</b><p>Иконка на рабочем столе, работа без интернета</p></div><button class="btn-small" type="button" id="inst">Установить</button></div>`;
    $('inst').onclick = async () => { installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; renderInstall(); };
  } else if (isIOS) {
    c.innerHTML = `<div class="row">${ic}<div class="row-main"><b>На экран «Домой»</b><p>В Safari: «Поделиться» → «На экран Домой»</p></div></div>`;
  } else {
    c.innerHTML = `<div class="row">${ic}<div class="row-main"><b>Установить</b><p>Меню браузера → «Установить приложение»</p></div></div>`;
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

function regionHtml(row, id) {
  const { c, n, r, price, err } = row;
  const body = `<img class="fl" src="https://flagcdn.com/w40/${c}.png" alt="" width="24" height="18" loading="lazy">` +
    `<span class="nn">${esc(n)}</span>`;
  if (r === true) {
    return `<a class="c ok" href="${esc(storeUrl(id, c))}" target="_blank" rel="noopener" aria-label="Открыть App Store: ${esc(n)}${price ? ', ' + esc(price) : ''}">${body}` +
      `<span class="pr">${esc(price || 'В App Store')}</span><svg class="chev" aria-hidden="true"><use href="#i-chev"/></svg></a>`;
  }
  const status = err ? 'Нет ответа' : r === false ? 'Недоступно' : 'Проверяем…';
  return `<div class="c${r === false ? ' no' : ''}">${body}<span class="pr">${status}</span></div>`;
}

function render() {
  const home = rows.find(x => x.c === HOME);
  const key = $('key');
  key.className = 'ru-badge' + (home.r === true ? ' yes' : home.r === false ? ' no' : '');
  key.textContent = home.r === null ? '' : home.r ? 'Есть в России' : 'Нет в России';
  const q = $('cf').value.trim().toLowerCase();
  const rank = x => x.r === true ? 0 : x.r === null ? 1 : 2;
  const list = rows.slice()
    .sort((a, b) => rank(a) - rank(b) || prio(a.c) - prio(b.c) || a.n.localeCompare(b.n, 'ru'))
    .filter(x => filter === 'all' || (filter === 'ok' ? x.r === true : x.r === false && !x.err))
    .filter(x => !q || x.n.toLowerCase().includes(q) || x.c === q);
  $('grid').innerHTML = list.map(row => regionHtml(row, currentId)).join('') || '<div class="c no"><span class="nn">Нет стран под этот фильтр</span></div>';
  const available = rows.filter(row => row.r === true).sort((a, b) => prio(a.c) - prio(b.c))[0];
  $('store').hidden = !available;
  if (available) {
    $('store').href = storeUrl(currentId, available.c);
    $('store').textContent = `App Store · ${available.c.toUpperCase()}`;
  }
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
  const src = big(a.artworkUrl512 || a.artworkUrl100 || a.artworkUrl60 || '');
  $('ic').src = src; $('ic').hidden = !src;
}
async function lookupRegion(row, id) {
  const data = await itunes('lookup', { id, country: row.c, _: Date.now().toString(36) });
  const app = data.resultCount > 0 ? data.results[0] : null;
  row.r = !!app;
  row.price = app ? priceText(app) : '';
  return app;
}

async function checkOne(row, id, my) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = { c: row.c };
      const app = await lookupRegion(result, id);
      if (my !== runId) return;
      Object.assign(row, result);
      if (app && (!$('nm').textContent || row.c === HOME)) showApp(app);
      return;
    } catch { await sleep(400 * (attempt + 1)); }
  }
  if (my === runId) row.err = true;
}
async function check(id) {
  const my = ++runId; checked = 0; currentId = id;
  renderFavoriteControl('result-favorite', id);
  rows.forEach(x => { x.r = null; x.price = ''; x.err = false; });
  $('nm').textContent = ''; $('dv').textContent = ''; $('ver').textContent = ''; $('ic').hidden = true;
  $('result').hidden = false; $('err').textContent = ''; $('pick').innerHTML = '';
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
  else if (!failed && !rows.some(x => x.r)) {
    $('err').textContent = 'Приложение не найдено ни в одной стране: возможно, его уже удалили.';
    const known = feed?.events.find(e => e.id === id) || (await sb.from('catalog').select('name').eq('id', id).maybeSingle()).data;
    if (my !== runId) return;
    $('nm').textContent = known ? known.name : 'ID ' + id;
  } else if (failed) $('err').textContent = `Нет ответа от App Store: ${failed} из ${rows.length} регионов. Повтори проверку.`;
  render();
}
function pickItem(img, title, sub, id) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'it';
  b.innerHTML = (img ? `<img class="app-ic" src="${esc(img)}" alt="" loading="lazy">` : `<span class="app-ic ph">${esc((title || '?')[0])}</span>`) +
    `<span class="feed-main"><b>${esc(title)}</b><small>${esc(sub)}</small></span><svg class="chev"><use href="#i-chev"/></svg>`;
  b.onclick = () => { $('q').value = id; check(id); };
  return b;
}
async function searchByName(term) {
  const my = ++runId;
  const box = $('pick');
  box.innerHTML = '<div class="feed-group skeleton" style="margin-top:16px">' + Array.from({ length: 3 }, () =>
    '<div class="it"><span class="app-ic"></span><div class="feed-main"><div class="sk" style="width:55%"></div><div class="sk" style="width:35%"></div></div></div>').join('') + '</div>';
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
  const section = (t, items) => {
    const h = document.createElement('h4'); h.textContent = t;
    const g = document.createElement('div'); g.className = 'feed-group'; items.forEach(x => g.append(x));
    box.append(h, g);
  };
  if (fromCat.length) section('Из каталога', fromCat.map(a => pickItem(a.icon, a.name, (a.cat ? a.cat + ' · ' : '') + 'ID ' + a.id, a.id)));
  if (fromStore.length) section('Из App Store', fromStore.map(a => pickItem(a.artworkUrl100, a.trackName, a.artistName, String(a.trackId))));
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
document.querySelectorAll('.segmented button[data-m]').forEach(b => b.onclick = () => {
  filter = b.dataset.m; document.querySelectorAll('.segmented button[data-m]').forEach(x => x.classList.toggle('on', x === b)); render();
});
$('cf').oninput = render;
$('share').onclick = () => {
  const u = new URL(location.pathname, location.origin); u.searchParams.set('tab', 'check'); u.searchParams.set('id', currentId);
  shareLink($('nm').textContent || 'Приложение', u.href);
};

/* =========================================================
   Переход из уведомления: открыть карточку приложения
   ========================================================= */
let pendingApp = null;
let openingPush = Promise.resolve();
const PUSH_OPEN_KEY = new URL('./pending-push-open', location.href).href;
const PUSH_OPEN_RECEIPT = 'app-regions:last-opened-push';
let openedPush = null;

function openPendingPush(intent) {
  openingPush = openingPush.then(async () => {
    if (!me || !entered) {
      if (intent) pendingApp = intent;
      return;
    }
    if (!intent && 'caches' in window) {
      const response = await caches.match(PUSH_OPEN_KEY, { cacheName: 'push-open' }).catch(() => null);
      const stored = await response?.json().catch(() => null);
      if (stored?.token && Date.now() - stored.time < 5 * 60 * 1000) intent = stored;
    }
    if (!/^\d+$/.test(String(intent?.id || ''))) return;
    let receipt = openedPush;
    try { receipt ||= localStorage.getItem(PUSH_OPEN_RECEIPT); } catch { /* хранилище недоступно */ }
    if (intent.token && intent.token === receipt) {
      if (new URLSearchParams(location.search).get('push') === intent.token) clearAppLink();
      return;
    }
    await openAppCard(intent.id);
    clearAppLink();
    if (intent.token) {
      openedPush = intent.token;
      try { localStorage.setItem(PUSH_OPEN_RECEIPT, openedPush); } catch { /* хранилище недоступно */ }
    }
  }).catch(error => console.warn('Не удалось открыть карточку из уведомления', error));
  return openingPush;
}

let pushRetryTimers = [];
function checkPushOnResume() {
  if (document.visibilityState !== 'visible') return;
  pushRetryTimers.forEach(timer => clearTimeout(timer));
  openPendingPush();
  pushRetryTimers = [setTimeout(openPendingPush, 700), setTimeout(openPendingPush, 1500)];
}

function clearAppLink() {
  // убираем ?app= из адреса, чтобы при обновлении страницы карточка не открывалась снова
  const u = new URL(location.href);
  if (u.searchParams.has('app')) {
    u.searchParams.delete('app');
    u.searchParams.delete('push');
    history.replaceState(null, '', u);
  }
}

async function openAppCard(id) {
  id = String(id);
  if (tab !== 'feed') switchTab('feed');
  if (!feed?.events.some(e => e.id === id)) await loadFeed(); // уведомление могло прийти раньше, чем обновилась лента
  let ev = feed?.events.find(e => e.id === id);
  if (!ev) {
    const { data } = await sb.from('events').select('*').eq('app_id', id).order('date', { ascending: false }).limit(1);
    if (data?.[0]) ev = fromRow(data[0]);
  }
  if (ev) { closeSheet(); openSheet(ev); return; }
  // приложения нет в ленте (например, тестовое уведомление) — показываем, где оно доступно
  switchTab('check'); $('q').value = id; check(id);
}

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
  $('me-avatar').textContent = (me.email || '?')[0].toUpperCase();
  $('admin').hidden = !me.is_admin;
  if (entered) { loadFeed(); return; }
  entered = true;
  const params = new URLSearchParams(location.search);
  const startId = parseId(params.get('id') || '');
  const startTab = startId ? 'check' : (['check', 'settings'].includes(params.get('tab')) ? params.get('tab') : 'feed');
  switchTab(startTab, { keepUrl: true });
  if (startId) { $('q').value = startId; check(startId); }
  await loadFeed();
  const startApp = (params.get('app') || '').replace(/\D/g, '');
  const intent = pendingApp || (startApp ? { id: startApp, token: params.get('push') } : null);
  pendingApp = null;
  await openPendingPush(intent);
  loadStatus(); renderPush(); renderInstall(); subscribeLive(); loadChannels();
  if (me.is_admin) loadUsers();
}

/* ---- Telegram-каналы ---- */
async function loadChannels() {
  if (!me) return;
  $('ch-form').hidden = !me.is_admin;
  const { data, error } = await sb.from('channels').select('name,status,created_at').order('created_at');
  if (error) { $('channels').innerHTML = `<div class="row"><div class="row-main"><p>Не удалось загрузить: ${esc(error.message)}</p></div></div>`; return; }
  $('channels').innerHTML = data.map(c => {
    const s = c.status;
    const cls = !s ? '' : s.ok ? 'ok' : 'bad';
    const line = !s ? 'Проверяется, подожди пару минут'
      : s.ok ? `Работает · ссылок на App Store: ${s.links} · ${ago(s.at)}`
      : `Ошибка: ${s.error || 'неизвестно'}`;
    return `<div class="row"><span class="ri" style="--c:var(--tg)"><svg><use href="#i-tg"/></svg></span>` +
      `<div class="row-main"><b><a href="https://t.me/${esc(c.name)}" target="_blank" rel="noopener" style="color:inherit">@${esc(c.name)}</a></b><p>${esc(line)}</p></div>` +
      `<span class="ch-state ${cls}" title="${cls === 'ok' ? 'работает' : cls === 'bad' ? 'ошибка' : 'проверяется'}"></span>` +
      (me.is_admin ? `<button class="del" type="button" data-del="${esc(c.name)}" aria-label="Удалить @${esc(c.name)}"><svg><use href="#i-x"/></svg></button>` : '') + '</div>';
  }).join('') || '<div class="row"><div class="row-main"><p>Каналов пока нет</p></div></div>';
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
  try { localStorage.removeItem(feedCacheKey(me.id)); } catch { /* storage unavailable */ }
  await sb.auth.signOut();
  location.replace(location.pathname);
};

async function loadUsers() {
  const { data } = await sb.from('profiles').select('email,is_admin,created_at').order('created_at');
  $('users').innerHTML = (data || []).map(u => `<div class="row user-row"><span class="avatar" style="width:30px;height:30px;font-size:14px">${esc((u.email || '?')[0].toUpperCase())}</span>` +
    `<div class="row-main"><b>${esc(u.email)}</b></div><span class="value" style="font-size:15px">${u.is_admin ? 'админ' : new Date(u.created_at).toLocaleDateString('ru', { day: 'numeric', month: 'short' })}</span></div>`).join('');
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
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data === 'feed-updated') loadFeed();
    if (e.data?.type === 'open-app') openPendingPush(e.data);
  });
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
  checkPushOnResume();
  loadFeed(); renderPush(); loadStatus();
  if (tab === 'feed') scheduleSeen();
});
window.addEventListener('focus', checkPushOnResume);
window.addEventListener('pageshow', checkPushOnResume);
setInterval(() => { if (document.visibilityState === 'visible' && me) { loadFeed(); loadStatus(); } }, 60000);

// iOS поднимает «прилипшие» к низу элементы вместе с клавиатурой — пока вводится текст, прячем нижнюю панель
const isTextField = el => el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['button', 'submit', 'checkbox', 'radio'].includes(el.type)));
document.addEventListener('focusin', e => { if (isTextField(e.target)) document.body.classList.add('kb'); });
document.addEventListener('focusout', () => setTimeout(() => { if (!isTextField(document.activeElement)) document.body.classList.remove('kb'); }, 50));

/* ---------------------------------------------------------
   Ошибка iOS: в приложении с экрана «Домой» с прозрачной строкой состояния страница сдвигается
   под строку состояния, но высота окна остаётся «экран минус строка состояния». Снизу появляется
   пустая полоса, которую iOS не рисует. Измеряем её и прижимаем нижнюю панель к краю видимой области.
   --------------------------------------------------------- */
// Проба: невидимый слой с position:fixed. Его нижний край — то место, где iOS на самом деле
// заканчивает окно для «прилипших» элементов. innerHeight в iOS 26 бывает полным, хотя слой короче.
const vpProbe = document.createElement('div');
vpProbe.style.cssText = 'position:fixed;left:0;top:0;bottom:0;width:1px;visibility:hidden;pointer-events:none;z-index:-1';
document.documentElement.append(vpProbe);
function fixViewport() {
  let fix = 0;
  const portrait = innerHeight >= innerWidth;
  const screenH = portrait ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
  const probeB = vpProbe.getBoundingClientRect().bottom;
  const heights = [innerHeight, document.documentElement.clientHeight, probeB, visualViewport ? visualViewport.height : innerHeight].filter(h => h > 0);
  const visible = Math.min(...heights);
  const gap = Math.round(screenH - visible);
  if (isIOS && standalone() && !isTextField(document.activeElement)) {
    if (gap > 8 && gap < 120) fix = gap; // больше 120 — это уже клавиатура или что-то другое, не трогаем
  }
  // Ниже укороченного окна iOS ничего не рисует, растягивать туда бесполезно (панель обрезается).
  // Поэтому при ошибке панель прижимается к нижнему краю видимой области: полоска «домой» и так за ней.
  document.documentElement.classList.toggle('vp-short', fix > 0);
}
fixViewport();
addEventListener('load', fixViewport);
setTimeout(fixViewport, 600); // iOS иногда меняет размеры окна уже после первой отрисовки
addEventListener('orientationchange', () => setTimeout(fixViewport, 350));
addEventListener('resize', () => { if (!isTextField(document.activeElement)) fixViewport(); });

/* Настройки доставки и избранное */
const alertTypes = [
  ['added', 'Новое в каталоге'], ['tg', 'Новое из Telegram'], ['chart', 'Новинки из топа'],
  ['appeared', 'Снова доступно'], ['removed', 'Пропало из магазина'], ['version', 'Новые версии']
];

async function loadAlertSettings() {
  const button = $('alert-form').querySelector('button');
  button.disabled = true;
  const [preferences, channels] = await Promise.all([
    sb.from('push_preferences').select('event_types,muted_channels').eq('user_id', me.id).maybeSingle(),
    sb.from('channels').select('name').order('name')
  ]);
  if (preferences.error || channels.error) {
    $('alert-types').textContent = 'Не удалось загрузить фильтры. Закрой раздел и открой снова.';
    $('alert-channels').replaceChildren();
    return;
  }
  const enabled = preferences.data?.event_types || alertTypes.slice(0, 4).map(([id]) => id);
  const muted = preferences.data?.muted_channels || [];
  const checkbox = (name, value, label, checked) => '<label><input type="checkbox" name="' + name
    + '" value="' + esc(value) + '"' + (checked ? ' checked' : '') + '> ' + esc(label) + '</label>';
  $('alert-types').innerHTML = alertTypes.map(([id, label]) => checkbox('event', id, label, enabled.includes(id))).join('');
  $('alert-channels').innerHTML = channels.data.map(({ name }) => checkbox('channel', name.toLowerCase(), '@' + name,
    !muted.includes(name.toLowerCase()))).join('') || '<p>Нет подключённых каналов.</p>';
  button.disabled = false;
}

$('alert-form').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  const muted_channels = [...form.querySelectorAll('input[name=channel]:not(:checked)')].map(input => input.value);
  const event_types = new FormData(form).getAll('event');
  button.disabled = true;
  try {
    const { error } = await sb.from('push_preferences').upsert({ user_id: me.id, event_types, muted_channels });
    toast(error ? 'Не удалось сохранить фильтры' : 'Фильтры сохранены');
  } finally { button.disabled = false; }
};

async function loadDeliveryHistory() {
  const list = $('history-list');
  list.textContent = 'Загружаю…';
  const { data, error } = await sb.from('push_jobs')
    .select('title,source,published_at,detected_at,accepted_at,status,attempts,last_error')
    .eq('user_id', me.id).order('detected_at', { ascending: false }).limit(25);
  if (error || !data.length) {
    list.textContent = error ? 'Не удалось загрузить журнал' : 'Записей пока нет';
    return;
  }
  const time = stamp => new Date(stamp).toLocaleString('ru');
  list.innerHTML = data.map(job => {
    const state = { accepted: 'Принято push-сервисом', failed: 'Не отправлено', queued: 'В очереди' }[job.status];
    const dates = [
      job.published_at && 'Пост ' + time(job.published_at),
      'Обнаружено ' + time(job.detected_at),
      job.accepted_at && 'Принято ' + time(job.accepted_at)
    ].filter(Boolean);
    return '<div class="center-entry"><b>' + esc(job.title) + '</b><small>'
      + esc([job.source, state, ...dates, job.last_error, job.attempts && 'Попыток ' + job.attempts].filter(Boolean).join(' · '))
      + '</small></div>';
  }).join('');
}
$('history-refresh').onclick = loadDeliveryHistory;

function renderFavoriteControl(containerId, id, name) {
  const container = $(containerId);
  container.replaceChildren();
  const form = document.createElement('form');
  form.className = 'favorite-form';
  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Регион избранного');
  const countries = rows.slice().sort((a, b) => a.c === 'ru' ? -1 : b.c === 'ru' ? 1 : a.n.localeCompare(b.n, 'ru'));
  for (const country of countries) select.add(new Option(country.n, country.c));
  const button = document.createElement('button');
  button.className = 'btn-small';
  button.textContent = 'В избранное';
  form.append(select, button);
  container.append(form);
  form.onsubmit = async event => {
    event.preventDefault();
    button.disabled = true;
    try {
      const currentName = name || $('nm').textContent.trim() || 'ID ' + id;
      const { error } = await sb.from('favorites').insert({ app_id: id, country: select.value, name: currentName.slice(0, 250) });
      toast(!error ? 'Добавлено в избранное' : error.code === '23505' ? 'Уже отслеживается в этом регионе' : 'Не удалось добавить');
    } finally { button.disabled = false; }
  };
}

async function loadFavorites() {
  const list = $('favorite-list');
  list.textContent = 'Загружаю…';
  const { data, error } = await sb.from('favorites').select('app_id,country,name,available,checked_at')
    .eq('user_id', me.id).order('name');
  if (error || !data.length) {
    list.textContent = error ? 'Не удалось загрузить избранное' : 'В избранном пока пусто';
    return;
  }
  list.innerHTML = data.map((item, index) => {
    const status = item.available === null ? 'Ожидает проверки' : item.available ? 'Доступно' : 'Недоступно';
    return '<div class="center-entry"><a href="' + esc(storeUrl(item.app_id, item.country))
      + '" target="_blank" rel="noopener">' + esc(item.name) + '</a><small>'
      + esc(countryName(item.country) + ' · ' + status) + '</small><button type="button" class="btn-small" data-remove-favorite="'
      + index + '">Убрать</button></div>';
  }).join('');
  list.onclick = async event => {
    const button = event.target.closest('[data-remove-favorite]');
    if (!button) return;
    const favorite = data[Number(button.dataset.removeFavorite)];
    button.disabled = true;
    const { error } = await sb.from('favorites').delete().match({
      user_id: me.id, app_id: favorite.app_id, country: favorite.country
    });
    if (error) { toast('Не удалось убрать приложение'); button.disabled = false; }
    else loadFavorites();
  };
}

const notificationPanels = [
  ['notification-settings', loadAlertSettings],
  ['delivery-history', loadDeliveryHistory],
  ['favorites-panel', loadFavorites]
];
for (const [id, load] of notificationPanels) {
  $(id).addEventListener('toggle', () => { if ($(id).open && me) void load(); });
}
function refreshOpenPanels() {
  if (!me) return;
  for (const [id, load] of notificationPanels) if ($(id).open) void load();
}
