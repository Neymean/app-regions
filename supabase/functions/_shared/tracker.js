// Сборщик ленты новых приложений. Общий код для Supabase Edge Function (Deno) и GitHub Actions (Node).
// Зависимости передаются снаружи: createClient (supabase-js), loadWebPush (web-push), env, log.
//
// Источники:
//   1) каталог krohoborapp/krohobor (MIT): новые записи, появление/пропажа в RU, новые версии;
//   2) Telegram-каналы из таблицы channels (t.me/s/<канал>): ссылки на App Store, в том числе короткие;
//   3) топ бесплатных приложений российского App Store (общий и «Финансы»): свежие релизы.
// Всё хранится в Supabase: события в events, каталог в catalog, память сборщика в kv.

import { acquireForUser } from './apple.js';

const DEFAULT_CHANNELS = ['krohobortv', 'appbankRU', 'concertzaal', 'Romancev768'];
const ICON_STORES = ['us', 'kz', 'by', 'am', 'ge', 'uz', 'kg', 'tr', 'ae', 'de', 'gb', 'ca', 'au', 'rs', 'cy'];
const ICON_TRIES = 3, MISSES_TO_REMOVE = 2, MAX_EVENTS = 600;
const SHORTENERS = /^https?:\/\/(u\.to|clck\.ru|bit\.ly|vk\.cc|tinyurl\.com|goo\.su|cutt\.ly|t\.ly|is\.gd|apple\.co)\//i;
const APP_ID_RE = /apps\.apple\.com\/[^"'<>\s]*?\bid(\d{6,})/;
const TITLES = { added: 'Новое в каталоге', tg: 'Новое из Telegram', chart: 'Новинка в топе App Store', appeared: 'Появилось в App Store' };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const daysAgo = d => (Date.now() - Date.parse(d)) / 864e5;
const timeout = ms => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(ms) : undefined;

async function sha1(text) {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function parseCatalog(text) {
  const apps = []; let cat = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('## ')) { cat = line.slice(3).trim(); continue; }
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(.*?):\s*(\d{6,})\s*(?:\|\s*(.*))?$/);
    if (m) apps.push({ id: m[2], name: m[1].trim(), cat, kw: (m[3] || '').trim() });
  }
  const seen = new Set();
  return apps.filter(a => !seen.has(a.id) && seen.add(a.id));
}

export async function runTracker({ env, createClient, loadWebPush, log = console.log, test = null }) {
  const COUNTRY = env.COUNTRY || 'ru';
  const CATALOG_REPO = env.CATALOG_REPO || 'krohoborapp/krohobor';
  const CATALOG_PATH = env.CATALOG_PATH || 'catalog.txt';
  const CHART_FEEDS = (env.CHART_FEEDS ?? 'topfreeapplications/limit=200,topfreeapplications/limit=200/genre=6015').split(',').filter(Boolean);
  const CHART_MAX_AGE_DAYS = +(env.CHART_MAX_AGE_DAYS || 7);
  const TG_MAX_AGE_DAYS = +(env.TG_MAX_AGE_DAYS || 90);
  const PUSH_TYPES = new Set((env.PUSH_TYPES || 'added,tg,chart,appeared').split(','));
  const AUTO_TYPES = new Set((env.AUTO_TYPES || 'added,tg,appeared').split(','));   // что получать на Apple ID автоматически (топ RU — нет: там много случайных игр)
  const SITE = env.SITE_URL || 'https://neymean.github.io/app-regions/';
  const gh = { 'User-Agent': 'app-regions-tracker', Accept: 'application/vnd.github+json', ...(env.GITHUB_TOKEN ? { Authorization: 'Bearer ' + env.GITHUB_TOKEN } : {}) };

  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!env.SUPABASE_URL || !key) throw new Error('нет SUPABASE_URL или ключа сервера');
  if (key.startsWith('sb_publishable_')) throw new Error('вместо секретного ключа Supabase указан публичный (sb_publishable_)');
  const sb = createClient(env.SUPABASE_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const must = ({ data, error }, what) => { if (error) throw new Error(`${what}: ${error.message}`); return data; };
  const kvGet = async k => must(await sb.from('kv').select('value').eq('key', k).maybeSingle(), 'kv get ' + k)?.value;
  const kvSet = async (k, value) => must(await sb.from('kv').upsert({ key: k, value, updated_at: new Date().toISOString() }), 'kv set ' + k);

  /* ---------- push ---------- */
  async function sendPush(events, onlyUser = null) {
    const fresh = events.filter(e => PUSH_TYPES.has(e.t));
    if (!fresh.length) return 0;
    if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) { log('push: нет ключей VAPID'); return 0; }
    let q = sb.from('push_subs').select('endpoint, sub');
    if (onlyUser) q = q.eq('user_id', onlyUser);
    const subs = new Map(must(await q, 'push_subs').map(r => [r.endpoint, r.sub]));
    if (!onlyUser && env.PUSH_SUBSCRIPTIONS) {
      try { const s = JSON.parse(env.PUSH_SUBSCRIPTIONS); for (const x of (Array.isArray(s) ? s : [s])) if (x?.endpoint) subs.set(x.endpoint, x); } catch { /* не JSON */ }
    }
    const webpush = await loadWebPush();
    webpush.setVapidDetails(SITE, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
    const store = id => `https://apps.apple.com/${COUNTRY}/app/id${id}`;
    const payloads = fresh.length <= 4
      ? fresh.map(e => ({ title: e.name, body: `${TITLES[e.t] || ''}${e.dev ? ' · ' + e.dev : ''}\nНажми, чтобы открыть в App Store`, icon: e.icon, url: store(e.id), tag: 'app-' + e.id }))
      : [{ title: `Новых приложений: ${fresh.length}`, body: fresh.slice(0, 5).map(e => e.name).join(', '), url: SITE, tag: 'feed' }];
    let sent = 0;
    for (const [endpoint, sub] of subs) for (const p of payloads) {
      try { await webpush.sendNotification(sub, JSON.stringify(p), { TTL: 6 * 3600, urgency: 'high' }); sent++; }
      catch (e) {
        log('push fail', e.statusCode, e.body || e.message);
        if (e.statusCode === 404 || e.statusCode === 410) { await sb.from('push_subs').delete().eq('endpoint', endpoint); break; }
      }
    }
    log(`push: отправлено ${sent} (подписок ${subs.size})`);
    return sent;
  }
  // отдельные уведомления одному пользователю (например, «получено на Apple ID»)
  async function pushToUser(userId, payload) {
    if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return;
    const subs = must(await sb.from('push_subs').select('endpoint, sub').eq('user_id', userId), 'push_subs');
    if (!subs.length) return;
    const webpush = await loadWebPush();
    webpush.setVapidDetails(SITE, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
    for (const s of subs) {
      try { await webpush.sendNotification(s.sub, JSON.stringify(payload), { TTL: 6 * 3600, urgency: 'high' }); }
      catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await sb.from('push_subs').delete().eq('endpoint', s.endpoint); }
    }
  }
  // автополучение бесплатных новинок на подключённые Apple ID
  async function autoAcquire(events) {
    const fresh = events.filter(e => AUTO_TYPES.has(e.t) && (e.icon || e.dev));
    if (!fresh.length) return 0;
    const accounts = must(await sb.from('apple_accounts').select('user_id, apple_id').eq('auto', true).eq('status', 'ok'), 'apple_accounts');
    let got = 0;
    for (const acc of accounts) {
      for (const e of fresh) {
        const r = await acquireForUser(sb, acc.user_id, { id: e.id, name: e.name, icon: e.icon }, { auto: true });
        log('apple:', e.name, r.status, r.message);
        if (r.status === 'ok') {
          got++;
          await pushToUser(acc.user_id, { title: 'Получено: ' + e.name, body: `Приложение добавлено в покупки ${acc.apple_id}. Скачать можно в App Store → «Покупки».`, icon: e.icon, url: `https://apps.apple.com/${COUNTRY}/app/id${e.id}`, tag: 'got-' + e.id });
        }
        if (r.status === 'expired') {
          await pushToUser(acc.user_id, { title: 'Переподключи Apple ID', body: 'Сессия Apple ID истекла — автополучение остановлено. Открой «Настройки» в приложении.', url: SITE + '?tab=settings', tag: 'apple-expired' });
          break;
        }
      }
    }
    return got;
  }

  if (test) {
    const sent = await sendPush([{ t: 'added', id: '1629869891', name: 'Проверка уведомлений', dev: 'Сервер работает' }], test.userId);
    return { test: true, sent };
  }

  // один запуск за раз: если предыдущий начался меньше LOCK секунд назад — выходим
  const LOCK = +(env.LOCK_SECONDS || 90);
  const got = must(await sb.rpc('tracker_lock', { ttl_seconds: LOCK }), 'lock');
  if (!got) { log('lock: другой запуск ещё идёт, пропускаю'); return { skipped: true }; }

  /* ---------- Apple ---------- */
  async function lookup(ids, country = COUNTRY) {
    if (!ids.length) return [];
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(`https://itunes.apple.com/lookup?country=${country}&entity=software&id=${ids.join(',')}`, { signal: timeout(15000) });
        if (r.ok) return (await r.json()).results || [];
        log('lookup HTTP', r.status);
      } catch (e) { log('lookup error', e.message); }
      await sleep(2000 * (attempt + 1));
    }
    return null;
  }
  async function lookupMany(ids, country) {
    const map = new Map(), failed = new Set();
    for (let i = 0; i < ids.length; i += 150) {
      const part = ids.slice(i, i + 150);
      const out = await lookup(part, country);
      if (!out) part.forEach(id => failed.add(id)); else for (const a of out) map.set(String(a.trackId), a);
      if (i + 150 < ids.length) await sleep(500);
    }
    return { map, failed };
  }
  async function fetchCatalog() {
    try {
      const r = await fetch(`https://api.github.com/repos/${CATALOG_REPO}/contents/${CATALOG_PATH}`, { headers: { ...gh, Accept: 'application/vnd.github.raw' }, signal: timeout(15000) });
      if (r.ok) return r.text();
    } catch { /* запасной вариант ниже */ }
    const r = await fetch(`https://raw.githubusercontent.com/${CATALOG_REPO}/main/${CATALOG_PATH}`, { signal: timeout(15000) });
    if (!r.ok) throw new Error('catalog HTTP ' + r.status);
    return r.text();
  }
  async function charts() {
    const out = new Map();
    for (const f of CHART_FEEDS) {
      try {
        const r = await fetch(`https://itunes.apple.com/${COUNTRY}/rss/${f}/json`, { signal: timeout(15000) });
        if (!r.ok) { log('chart', f, r.status); continue; }
        ((await r.json()).feed?.entry || []).forEach((e, i) => {
          const id = e.id?.attributes?.['im:id']; if (!id || out.has(id)) return;
          out.set(id, { id, name: e['im:name']?.label, dev: e['im:artist']?.label, cat: e.category?.attributes?.label,
            icon: e['im:image']?.at(-1)?.label, released: e['im:releaseDate']?.label, rank: i + 1, chart: f.includes('genre=6015') ? 'Финансы' : 'Все' });
        });
      } catch (e) { log('chart', f, e.message); }
    }
    return out;
  }
  async function readChannel(ch, state) {
    const res = { ok: false, posts: 0, links: 0, at: new Date().toISOString(), error: null, ids: new Set() };
    try {
      const r = await fetch(`https://t.me/s/${encodeURIComponent(ch)}`, { headers: { 'User-Agent': 'Mozilla/5.0 (app-regions-tracker)' }, redirect: 'manual', signal: timeout(15000) });
      if (r.status >= 300 && r.status < 400) { res.error = 'канал не найден или закрыт'; return res; }
      if (!r.ok) { res.error = 'Telegram ответил ' + r.status; return res; }
      const html = await r.text();
      res.posts = (html.match(/tgme_widget_message_wrap/g) || []).length;
      if (!res.posts) { res.error = html.includes('tgme_page_title') ? 'нет открытых постов (закрытый канал?)' : 'канал не найден'; return res; }
      for (const m of html.matchAll(new RegExp(APP_ID_RE.source, 'g'))) res.ids.add(m[1]);
      const shorts = new Set([...html.matchAll(/href="(https?:\/\/[^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&')).filter(u => SHORTENERS.test(u)));
      for (const u of shorts) {
        if (!(u in state.short)) {
          try {
            const rr = await fetch(u, { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0' }, signal: timeout(8000) });
            state.short[u] = rr.url.match(APP_ID_RE)?.[1] || null;
          } catch { state.short[u] = null; }
        }
        if (state.short[u]) res.ids.add(state.short[u]);
      }
      res.links = res.ids.size; res.ok = true;
    } catch (e) { res.error = e.message; }
    return res;
  }

  /* ---------- состояние ---------- */
  const t0 = Date.now();
  const state = (await kvGet('state')) || { apps: {} };
  state.apps ||= {}; state.seen ||= {}; state.sources ||= {}; state.short ||= {};
  const feedRows = must(await sb.from('events').select('t,app_id,icon,dev,date').order('date', { ascending: false }).limit(MAX_EVENTS), 'events');
  const firstRun = Object.keys(state.apps).length === 0;
  const now = new Date().toISOString();
  const events = [];
  const announce = e => { if (state.seen[e.id]) return; state.seen[e.id] = now; events.push(e); };
  for (const r of feedRows) if (['added', 'tg', 'chart'].includes(r.t)) state.seen[r.app_id] ||= new Date(r.date).toISOString();

  /* 1. каталог (раз в CATALOG_EVERY секунд, по умолчанию 4 минуты — чтобы не упираться в лимиты Apple) */
  const catalog = parseCatalog(await fetchCatalog());
  if (catalog.length < 10) throw new Error('каталог пустой');
  const inCatalog = new Set(catalog.map(a => a.id));
  const catalogDue = firstRun || !state.catalogAt || Date.now() - Date.parse(state.catalogAt) > (+(env.CATALOG_EVERY || 240)) * 1000
    || catalog.some(a => !state.apps[a.id]);
  if (catalogDue) {
    const { map: info, failed } = await lookupMany(catalog.map(a => a.id));
    const extra = new Map();
    let noIcon = catalog.filter(a => !info.has(a.id) && !failed.has(a.id) && !state.apps[a.id]?.icon && (state.apps[a.id]?.iconTries || 0) < ICON_TRIES).map(a => a.id);
    for (const c of ICON_STORES) {
      if (!noIcon.length) break;
      const { map } = await lookupMany(noIcon, c);
      map.forEach((v, k) => extra.set(k, v));
      noIcon = noIcon.filter(id => !extra.has(id));
    }
    const iconTried = new Set(noIcon);
    log(`catalog ${catalog.length}, в ${COUNTRY}: ${info.size}, ошибок: ${failed.size}`);
    for (const app of catalog) {
      const prev = state.apps[app.id];
      const a = info.get(app.id);
      const base = { id: app.id, name: app.name, cat: app.cat, src: 'Каталог' };
      const pic = a || extra.get(app.id);
      if (pic) Object.assign(base, { icon: pic.artworkUrl100 || pic.artworkUrl60, dev: pic.artistName });
      else if (prev) Object.assign(base, { icon: prev.icon, dev: prev.dev });
      if (failed.has(app.id)) continue;
      const cur = {
        name: app.name, cat: app.cat, icon: base.icon || null, dev: base.dev || null,
        ru: !!a, ver: a?.version || prev?.ver || null,
        misses: a ? 0 : Math.min((prev?.misses || 0) + 1, MISSES_TO_REMOVE),
        since: prev?.since || now,
        iconTries: base.icon ? 0 : Math.min((prev?.iconTries || 0) + (iconTried.has(app.id) ? 1 : 0), ICON_TRIES)
      };
      if (!prev) { if (!firstRun) announce({ t: 'added', ...base, ver: a?.version, date: now }); else state.seen[app.id] ||= now; }
      else {
        if (a && !prev.ru) events.push({ t: 'appeared', ...base, ver: a.version, date: now });
        if (!a && prev.ru && cur.misses >= MISSES_TO_REMOVE) events.push({ t: 'removed', ...base, date: now });
        if (!a && prev.ru && cur.misses < MISSES_TO_REMOVE) cur.ru = true;
        if (a && prev.ver && a.version && a.version !== prev.ver) events.push({ t: 'version', ...base, ver: a.version, prev: prev.ver, date: now });
      }
      state.apps[app.id] = cur;
    }
    for (const id of Object.keys(state.apps)) if (!inCatalog.has(id)) delete state.apps[id];
    state.catalogAt = now;
  }

  /* 2. Telegram */
  let channelRows = must(await sb.from('channels').select('name'), 'channels');
  const channels = channelRows.length ? channelRows.map(r => r.name) : DEFAULT_CHANNELS;
  const tg = new Map();
  for (const ch of channels) {
    const res = await readChannel(ch, state);
    const { ids, ...status } = res;
    await sb.from('channels').update({ status }).eq('name', ch);
    if (!res.ok) { log('tg', ch, res.error); continue; }
    const k = 'tg:' + ch;
    if (!state.sources[k]) { // новый канал: то, что в нём уже есть, считаем старым
      ids.forEach(id => { state.seen[id] ||= now; });
      state.sources[k] = now; log('tg: новый канал', ch, ids.size);
      continue;
    }
    for (const id of ids) if (!tg.has(id)) tg.set(id, ch);
  }
  const tgFresh = [...tg.keys()].filter(id => !state.seen[id] && !inCatalog.has(id));
  if (tgFresh.length) {
    const { map } = await lookupMany(tgFresh);
    const rest = tgFresh.filter(id => !map.has(id));
    if (rest.length) (await lookupMany(rest, 'us')).map.forEach((v, k) => map.set(k, v));
    for (const id of tgFresh) {
      const a = map.get(id);
      if (!a || daysAgo(a.releaseDate) > TG_MAX_AGE_DAYS) { state.seen[id] = now; continue; }
      announce({ t: 'tg', id, name: a.trackName, dev: a.artistName, icon: a.artworkUrl100, cat: a.primaryGenreName, ver: a.version, src: 't.me/' + tg.get(id), date: now });
    }
  }
  const shortKeys = Object.keys(state.short);
  if (shortKeys.length > 2000) for (const k of shortKeys.slice(0, shortKeys.length - 2000)) delete state.short[k];

  /* 3. чарты */
  if (CHART_FEEDS.length) {
    const ch = await charts();
    const fresh = [...ch.values()].filter(a => !state.seen[a.id] && !inCatalog.has(a.id) && a.released && daysAgo(a.released) <= CHART_MAX_AGE_DAYS);
    if (!state.sources.chart) { fresh.forEach(a => { state.seen[a.id] = now; }); state.sources.chart = now; }
    else for (const a of fresh) announce({ t: 'chart', id: a.id, name: a.name, dev: a.dev, icon: a.icon, cat: a.cat, src: `Топ ${a.chart}, #${a.rank}`, date: now });
  }

  /* сохранение */
  for (const [id, d] of Object.entries(state.seen)) if (daysAgo(d) > 120 && !inCatalog.has(id)) delete state.seen[id];
  if (events.length) {
    const rows = events.map(e => ({ t: e.t, app_id: e.id, name: e.name, dev: e.dev ?? null, icon: e.icon ?? null, cat: e.cat ?? null, src: e.src ?? null, ver: e.ver ?? null, prev: e.prev ?? null, date: e.date }));
    must(await sb.from('events').upsert(rows, { onConflict: 't,app_id,date', ignoreDuplicates: true }), 'events insert');
  }
  // иконки к старым событиям, если нашлись позже
  for (const r of feedRows) {
    const s = state.apps[r.app_id];
    if (!r.icon && s?.icon) await sb.from('events').update({ icon: s.icon, dev: r.dev || s.dev }).match({ t: r.t, app_id: r.app_id, date: r.date });
  }
  await kvSet('state', state);
  if (catalogDue) {
    const catalogRows = catalog.map(a => ({ ...a, icon: state.apps[a.id]?.icon || null, ru: state.apps[a.id]?.ru ?? null }));
    const hash = await sha1(JSON.stringify(catalogRows));
    if (hash !== await kvGet('catalog_hash')) {
      for (let i = 0; i < catalogRows.length; i += 500) must(await sb.from('catalog').upsert(catalogRows.slice(i, i + 500)), 'catalog');
      const stale = must(await sb.from('catalog').select('id'), 'catalog ids').map(r => r.id).filter(id => !inCatalog.has(id));
      if (stale.length) await sb.from('catalog').delete().in('id', stale);
      await kvSet('catalog_hash', hash);
    }
  }
  const pushed = firstRun ? 0 : await sendPush(events);
  let acquired = 0;
  if (!firstRun) { try { acquired = await autoAcquire(events); } catch (e) { log('apple: ошибка автополучения', e.message); } }
  const summary = { at: now, ok: true, events: events.length, pushed, acquired, catalog: catalogDue, ms: Date.now() - t0, by: env.RUNNER || 'unknown' };
  await kvSet('status', summary);
  log('готово:', JSON.stringify(summary), events.map(e => `${e.t}:${e.name}`).join('; '));
  return summary;
}
