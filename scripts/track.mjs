// Отслеживание новых приложений. Запускается GitHub Action каждые 5 минут (Node 20+).
// Источники:
//   1) каталог приложений (krohoborapp/krohobor, MIT) — новые записи, появление/пропажа в RU, новые версии;
//   2) публичные Telegram-каналы (t.me/s/<канал>) — ссылки на App Store в свежих постах;
//   3) топ бесплатных приложений российского App Store (общий и «Финансы») — свежие релизы в топе.
// Результат: data/feed.json (лента), data/catalog.json (поиск), data/state.json (память между запусками).
// Новые события отправляются Web Push на подписанные устройства (секреты VAPID_PRIVATE_KEY и PUSH_SUBSCRIPTIONS).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const env = process.env;
const CATALOG_REPO = env.CATALOG_REPO || 'krohoborapp/krohobor';
const CATALOG_PATH = env.CATALOG_PATH || 'catalog.txt';
const COUNTRY = env.COUNTRY || 'ru';
const TG_CHANNELS = (env.TG_CHANNELS ?? 'krohobortv,appbankRU,concertzaal,Romancev768').split(',').map(s => s.trim()).filter(Boolean);
const CHART_FEEDS = (env.CHART_FEEDS ?? 'topfreeapplications/limit=200,topfreeapplications/limit=200/genre=6015').split(',').filter(Boolean);
const CHART_MAX_AGE_DAYS = +(env.CHART_MAX_AGE_DAYS || 7);   // «новинка» в чарте — вышла не раньше N дней назад
const TG_MAX_AGE_DAYS = +(env.TG_MAX_AGE_DAYS || 90);        // из Telegram берём только недавно вышедшие
const PUSH_TYPES = new Set((env.PUSH_TYPES || 'added,tg,chart,appeared').split(','));
const SITE = env.SITE_URL || 'https://neymean.github.io/app-regions/';

const DIR = new URL('../data/', import.meta.url);
const MAX_EVENTS = 600;
const MISSES_TO_REMOVE = 2;
const SEED_DAYS = 45, SEED_COMMITS = 50;
const ICON_STORES = ['us', 'kz', 'by', 'am', 'ge', 'uz', 'kg', 'tr', 'ae', 'de', 'gb', 'ca', 'au', 'rs', 'cy'];
const ICON_TRIES = 3;

const readJson = async (name, fallback) => { try { return JSON.parse(await readFile(new URL(name, DIR), 'utf8')); } catch { return fallback; } };
const writeJson = (name, data) => writeFile(new URL(name, DIR), JSON.stringify(data, null, 1) + '\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const daysAgo = d => (Date.now() - Date.parse(d)) / 864e5;
const ghHeaders = { 'User-Agent': 'app-regions-tracker', Accept: 'application/vnd.github+json', ...(env.GITHUB_TOKEN ? { Authorization: 'Bearer ' + env.GITHUB_TOKEN } : {}) };

/* ---------------- каталог ---------------- */
function parseCatalog(text) {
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
async function fetchCatalog() {
  // API GitHub отдаёт свежую версию сразу; raw.githubusercontent кэширует до 5 минут — запасной вариант
  try {
    const r = await fetch(`https://api.github.com/repos/${CATALOG_REPO}/contents/${CATALOG_PATH}`, { headers: { ...ghHeaders, Accept: 'application/vnd.github.raw' } });
    if (r.ok) return r.text();
    console.warn('catalog API', r.status);
  } catch (e) { console.warn('catalog API', e.message); }
  const r = await fetch(`https://raw.githubusercontent.com/${CATALOG_REPO}/main/${CATALOG_PATH}`);
  if (!r.ok) throw new Error('catalog HTTP ' + r.status);
  return r.text();
}
async function catalogHistory() {
  const out = new Map();
  try {
    const list = await (await fetch(`https://api.github.com/repos/${CATALOG_REPO}/commits?path=${CATALOG_PATH}&per_page=${SEED_COMMITS}`, { headers: ghHeaders })).json();
    for (const c of Array.isArray(list) ? list : []) {
      const date = new Date(c.commit.committer.date).toISOString();
      if (daysAgo(date) > SEED_DAYS) continue;
      const full = await (await fetch(c.url, { headers: ghHeaders })).json();
      const lines = ((full.files || []).find(f => f.filename === CATALOG_PATH)?.patch || '').split('\n');
      const ids = p => new Set(lines.filter(l => l.startsWith(p) && !l.startsWith(p.repeat(3))).map(l => l.match(/:\s*(\d{6,})/)?.[1]).filter(Boolean));
      const plus = ids('+'), minus = ids('-');
      const added = [...plus].filter(id => !minus.has(id));
      if (added.length > 15) continue;
      for (const id of added) if (!out.has(id)) out.set(id, date);
    }
  } catch (e) { console.warn('history:', e.message); }
  return out;
}

/* ---------------- Apple ---------------- */
async function lookup(ids, country = COUNTRY) {
  if (!ids.length) return [];
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(`https://itunes.apple.com/lookup?country=${country}&entity=software&id=${ids.join(',')}`);
      if (r.ok) return (await r.json()).results || [];
      console.warn('lookup HTTP', r.status);
    } catch (e) { console.warn('lookup error', e.message); }
    await sleep(3000 * (attempt + 1));
  }
  return null;
}
async function lookupMany(ids, country) {
  const map = new Map(); const failed = new Set();
  for (let i = 0; i < ids.length; i += 150) {
    const part = ids.slice(i, i + 150);
    const out = await lookup(part, country);
    if (!out) part.forEach(id => failed.add(id)); else for (const a of out) map.set(String(a.trackId), a);
    if (i + 150 < ids.length) await sleep(800);
  }
  return { map, failed };
}
async function charts() {
  const out = new Map();
  for (const f of CHART_FEEDS) {
    try {
      const r = await fetch(`https://itunes.apple.com/${COUNTRY}/rss/${f}/json`);
      if (!r.ok) { console.warn('chart', f, r.status); continue; }
      const entries = (await r.json()).feed?.entry || [];
      entries.forEach((e, i) => {
        const id = e.id?.attributes?.['im:id']; if (!id || out.has(id)) return;
        out.set(id, {
          id, name: e['im:name']?.label, dev: e['im:artist']?.label, cat: e.category?.attributes?.label,
          icon: e['im:image']?.at(-1)?.label, released: e['im:releaseDate']?.label, rank: i + 1,
          chart: f.includes('genre=6015') ? 'Финансы' : 'Все'
        });
      });
    } catch (e) { console.warn('chart', f, e.message); }
  }
  return out;
}

/* ---------------- Telegram ---------------- */
const SHORTENERS = /^https?:\/\/(u\.to|clck\.ru|bit\.ly|vk\.cc|tinyurl\.com|goo\.su|cutt\.ly|t\.ly|is\.gd|apple\.co)\//i;
const APP_ID_RE = /apps\.apple\.com\/[^"'<>\s]*?\bid(\d{6,})/;
// Возвращает Map<канал, Set<id>>. Короткие ссылки раскрываются один раз и запоминаются в state.short.
async function telegramIds(state) {
  const out = new Map();
  state.short ||= {};
  let resolved = 0;
  for (const ch of TG_CHANNELS) {
    const ids = new Set();
    try {
      const r = await fetch(`https://t.me/s/${encodeURIComponent(ch)}`, { headers: { 'User-Agent': 'Mozilla/5.0 (app-regions-tracker)' } });
      if (!r.ok) { console.warn('tg', ch, r.status); continue; }
      const html = await r.text();
      for (const m of html.matchAll(new RegExp(APP_ID_RE.source, 'g'))) ids.add(m[1]);
      const shorts = new Set([...html.matchAll(/href="(https?:\/\/[^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&')).filter(u => SHORTENERS.test(u)));
      for (const u of shorts) {
        if (!(u in state.short) && resolved < 25) {
          resolved++;
          try {
            const rr = await fetch(u, { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) });
            state.short[u] = rr.url.match(APP_ID_RE)?.[1] || null;
          } catch { state.short[u] = null; }
        }
        if (state.short[u]) ids.add(state.short[u]);
      }
    } catch (e) { console.warn('tg', ch, e.message); continue; }
    out.set(ch, ids);
  }
  // не даём кэшу коротких ссылок расти бесконечно
  const keys = Object.keys(state.short);
  if (keys.length > 2000) for (const k of keys.slice(0, keys.length - 2000)) delete state.short[k];
  return out;
}

/* ---------------- Web Push ---------------- */
const TITLES = { added: 'Новое в каталоге', tg: 'Новое из Telegram', chart: 'Новинка в топе App Store', appeared: 'Появилось в App Store' };
async function sendPush(events, db) {
  const fresh = events.filter(e => PUSH_TYPES.has(e.t));
  if (!fresh.length) return;
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) { console.log('push: нет ключей VAPID, пропускаю', fresh.length); return; }
  let subs = [];
  if (env.PUSH_SUBSCRIPTIONS) {
    try { const s = JSON.parse(env.PUSH_SUBSCRIPTIONS); subs.push(...(Array.isArray(s) ? s : [s])); } catch { console.warn('push: PUSH_SUBSCRIPTIONS не JSON'); }
  }
  try { subs.push(...await db.subs()); } catch (e) { console.warn('push: подписки из базы', e.message); }
  const uniq = new Map(); for (const s of subs) if (s?.endpoint) uniq.set(s.endpoint, s);
  subs = [...uniq.values()];
  console.log('push: подписок', subs.length);
  const webpush = (await import('web-push')).default;
  webpush.setVapidDetails(SITE, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  const store = id => `https://apps.apple.com/${COUNTRY}/app/id${id}`;
  const payloads = fresh.length <= 4
    ? fresh.map(e => ({ title: e.name, body: `${TITLES[e.t] || ''}${e.dev ? ' · ' + e.dev : ''}\nНажми, чтобы открыть в App Store`, icon: e.icon, url: store(e.id), tag: 'app-' + e.id }))
    : [{ title: `Новых приложений: ${fresh.length}`, body: fresh.slice(0, 5).map(e => e.name).join(', '), url: SITE + '?tab=feed', tag: 'feed' }];
  for (const sub of subs) for (const p of payloads) {
    try { await webpush.sendNotification(sub, JSON.stringify(p), { TTL: 6 * 3600, urgency: 'high' }); console.log('push ok', p.title); }
    catch (e) {
      console.warn('push fail', e.statusCode, e.body || e.message);
      if (e.statusCode === 404 || e.statusCode === 410) { await db.dropSub(sub.endpoint); break; } // подписка больше не действует
    }
  }
}

/* ---------------- основной проход ---------------- */
async function main() {
  await mkdir(DIR, { recursive: true });
  const catalog = parseCatalog(await fetchCatalog());
  if (catalog.length < 10) throw new Error('catalog looks empty');

  const db = await openDb();
  const state = await db.loadState();
  state.apps ||= {};
  state.seen ||= {};          // id, о которых уже сообщали (из любого источника) -> дата
  state.sources ||= {};       // какие источники уже проинициализированы
  const feed = await db.loadFeed();
  const firstRun = Object.keys(state.apps).length === 0;
  const now = new Date().toISOString();
  const events = []; let changed = false;
  const announce = (e) => { if (state.seen[e.id]) return; state.seen[e.id] = now; events.push(e); };
  for (const e of feed.events) if (['added', 'tg', 'chart'].includes(e.t)) state.seen[e.id] ||= e.date;

  /* 1. каталог */
  const history = firstRun ? await catalogHistory() : new Map();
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
  console.log(`catalog ${catalog.length}, in ${COUNTRY}: ${info.size}, failed: ${failed.size}`);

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
    if (!prev) {
      if (firstRun) { const date = history.get(app.id); if (date) { state.seen[app.id] = date; events.push({ t: 'added', ...base, ver: a?.version, date }); } }
      else announce({ t: 'added', ...base, ver: a?.version, date: now });
    } else {
      if (a && !prev.ru) events.push({ t: 'appeared', ...base, ver: a.version, date: now });
      if (!a && prev.ru && cur.misses >= MISSES_TO_REMOVE) events.push({ t: 'removed', ...base, date: now });
      if (!a && prev.ru && cur.misses < MISSES_TO_REMOVE) cur.ru = true;
      if (a && prev.ver && a.version && a.version !== prev.ver) events.push({ t: 'version', ...base, ver: a.version, prev: prev.ver, date: now });
    }
    state.apps[app.id] = cur;
  }
  const inCatalog = new Set(catalog.map(a => a.id));
  for (const id of Object.keys(state.apps)) if (!inCatalog.has(id)) delete state.apps[id];

  /* 2. Telegram */
  if (TG_CHANNELS.length) {
    const byChannel = await telegramIds(state);
    const tg = new Map(); // id -> канал (только каналы, которые уже читали раньше)
    for (const [ch, ids] of byChannel) {
      const key = 'tg:' + ch;
      if (!state.sources[key] && !(ch === 'krohobortv' && state.sources.tg)) {
        // новый канал: всё, что в нём уже есть, считаем старым — без уведомлений
        ids.forEach(id => { state.seen[id] ||= now; });
        state.sources[key] = now; console.log('tg: новый канал', ch, ids.size);
        continue;
      }
      state.sources[key] ||= now;
      for (const id of ids) if (!tg.has(id)) tg.set(id, ch);
    }
    const fresh = [...tg.keys()].filter(id => !state.seen[id] && !inCatalog.has(id));
    if (fresh.length) {
      const { map } = await lookupMany(fresh);
      const rest = fresh.filter(id => !map.has(id));
      if (rest.length) (await lookupMany(rest, 'us')).map.forEach((v, k) => map.set(k, v));
      for (const id of fresh) {
        const a = map.get(id);
        if (!a) { state.seen[id] = now; continue; }               // нигде нет — уже удалено
        if (daysAgo(a.releaseDate) > TG_MAX_AGE_DAYS) { state.seen[id] = now; continue; } // старое приложение
        announce({ t: 'tg', id, name: a.trackName, dev: a.artistName, icon: a.artworkUrl100, cat: a.primaryGenreName, ver: a.version, src: 't.me/' + tg.get(id), date: now });
      }
    }
    console.log('tg ids:', tg.size, 'new:', fresh.length);
  }

  /* 3. Чарты российского App Store */
  if (CHART_FEEDS.length) {
    const ch = await charts();
    const fresh = [...ch.values()].filter(a => !state.seen[a.id] && !inCatalog.has(a.id) && a.released && daysAgo(a.released) <= CHART_MAX_AGE_DAYS);
    if (!state.sources.chart) { fresh.forEach(a => { state.seen[a.id] = now; }); state.sources.chart = now; console.log('chart: первичная инициализация', fresh.length); }
    else for (const a of fresh) announce({ t: 'chart', id: a.id, name: a.name, dev: a.dev, icon: a.icon, cat: a.cat, src: `Топ ${a.chart}, #${a.rank}`, date: now });
    console.log('chart entries:', ch.size, 'fresh:', fresh.length);
  }

  // иконки к старым событиям, если нашлись позже
  const patched = [];
  for (const e of feed.events) {
    const s = state.apps[e.id];
    if (!e.icon && s?.icon) { e.icon = s.icon; e.dev = e.dev || s.dev; changed = true; patched.push(e); }
  }
  // забываем «seen» старше 120 дней, чтобы состояние не росло бесконечно
  for (const [id, d] of Object.entries(state.seen)) if (daysAgo(d) > 120 && !inCatalog.has(id)) delete state.seen[id];

  if (events.length || changed) {
    feed.events = [...events, ...feed.events].sort((x, y) => y.date.localeCompare(x.date)).slice(0, MAX_EVENTS);
    feed.updated = now;
  }
  feed.updated ||= now;
  console.log('new events:', events.length, events.map(e => `${e.t}:${e.name}`).join('; '));

  const catalogRows = catalog.map(a => ({ ...a, icon: state.apps[a.id]?.icon || null, ru: state.apps[a.id]?.ru ?? null }));
  await db.save({ state, feed, events, patched, catalogRows, now });

  if (!firstRun) await sendPush(events, db);
  if (env.TEST_PUSH) await sendPush([{ t: 'added', id: '1629869891', name: 'Тест с сервера', dev: 'GitHub Actions: ключи в порядке' }], db);
}

/* ---------------- хранилище: Supabase или локальные файлы ---------------- */
const toRow = e => ({ t: e.t, app_id: e.id, name: e.name, dev: e.dev ?? null, icon: e.icon ?? null, cat: e.cat ?? null, src: e.src ?? null, ver: e.ver ?? null, prev: e.prev ?? null, date: e.date });
const fromRow = r => ({ t: r.t, id: r.app_id, name: r.name, dev: r.dev, icon: r.icon, cat: r.cat, src: r.src, ver: r.ver, prev: r.prev, date: new Date(r.date).toISOString() });

async function openDb() {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.log('storage: локальные файлы data/');
    return {
      loadState: () => readJson('state.json', { apps: {} }),
      loadFeed: () => readJson('feed.json', { updated: null, events: [] }),
      subs: async () => [], dropSub: async () => {},
      async save({ state, feed, catalogRows }) {
        await writeJson('state.json', state);
        await writeJson('feed.json', feed);
        await writeJson('catalog.json', { source: `https://github.com/${CATALOG_REPO}/blob/main/${CATALOG_PATH}`, apps: catalogRows });
      }
    };
  }
  const k = env.SUPABASE_SERVICE_ROLE_KEY.trim();
  const kind = k.startsWith('sb_secret_') ? 'secret' : k.startsWith('sb_publishable_') ? 'publishable (НЕ ТОТ КЛЮЧ)' : k.startsWith('eyJ') ? 'jwt' : 'неизвестный формат';
  console.log('storage: Supabase, тип ключа:', kind, 'длина', k.length);
  if (k !== env.SUPABASE_SERVICE_ROLE_KEY) console.warn('storage: в секрете были лишние пробелы или переносы строки');
  env.SUPABASE_SERVICE_ROLE_KEY = k;
  const { createClient } = await import('@supabase/supabase-js');
  const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const must = ({ data, error }, what) => { if (error) throw new Error(`${what}: ${error.message}`); return data; };
  const kvGet = async key => must(await sb.from('kv').select('value').eq('key', key).maybeSingle(), 'kv get ' + key)?.value;
  const kvSet = async (key, value) => must(await sb.from('kv').upsert({ key, value, updated_at: new Date().toISOString() }), 'kv set ' + key);
  return {
    async loadState() {
      const s = await kvGet('state');
      if (s) return s;
      console.log('storage: состояния в базе нет, переношу из data/state.json');
      return readJson('state.json', { apps: {} });
    },
    async loadFeed() {
      let rows = must(await sb.from('events').select('*').order('date', { ascending: false }).limit(MAX_EVENTS), 'events');
      if (!rows.length) {
        const old = await readJson('feed.json', { events: [] });
        if (old.events.length) {
          console.log('storage: переношу ленту из data/feed.json:', old.events.length);
          must(await sb.from('events').upsert(old.events.map(toRow), { onConflict: 't,app_id,date', ignoreDuplicates: true }), 'events import');
          rows = must(await sb.from('events').select('*').order('date', { ascending: false }).limit(MAX_EVENTS), 'events');
        }
      }
      return { events: rows.map(fromRow) };
    },
    async subs() { return must(await sb.from('push_subs').select('endpoint, sub'), 'push_subs').map(r => r.sub); },
    async dropSub(endpoint) { await sb.from('push_subs').delete().eq('endpoint', endpoint); },
    async save({ state, events, patched, catalogRows, now }) {
      if (events.length) must(await sb.from('events').upsert(events.map(toRow), { onConflict: 't,app_id,date', ignoreDuplicates: true }), 'events insert');
      for (const e of patched) await sb.from('events').update({ icon: e.icon, dev: e.dev }).match({ t: e.t, app_id: e.id, date: e.date });
      await kvSet('state', state);
      const hash = createHash('sha1').update(JSON.stringify(catalogRows)).digest('hex');
      if (hash !== await kvGet('catalog_hash')) {
        for (let i = 0; i < catalogRows.length; i += 500) must(await sb.from('catalog').upsert(catalogRows.slice(i, i + 500)), 'catalog');
        const ids = catalogRows.map(a => a.id);
        const stale = must(await sb.from('catalog').select('id'), 'catalog ids').map(r => r.id).filter(id => !ids.includes(id));
        if (stale.length) await sb.from('catalog').delete().in('id', stale);
        await kvSet('catalog_hash', hash);
        console.log('storage: каталог обновлён');
      }
      await kvSet('status', { at: now, ok: true, events: events.length });
    }
  };
}

main().catch(e => { console.error(e); process.exit(1); });
