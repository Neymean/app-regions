// Отслеживание новых приложений. Запускается GitHub Action по расписанию (Node 20+, без зависимостей).
// 1) Скачивает каталог приложений (krohoborapp/krohobor, MIT).
// 2) Пакетно запрашивает iTunes Lookup API по российскому магазину.
// 3) Сравнивает с прошлым состоянием и дописывает события в data/feed.json.
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const CATALOG_URL = process.env.CATALOG_URL || 'https://raw.githubusercontent.com/krohoborapp/krohobor/main/catalog.txt';
const COUNTRY = process.env.COUNTRY || 'ru';
const DIR = new URL('../data/', import.meta.url);
const MAX_EVENTS = 600;
const MISSES_TO_REMOVE = 2;        // столько проверок подряд без ответа = «пропало»
const SEED_DAYS = 45;              // при первом запуске показать добавленные за последние N дней
const SEED_COMMITS = 50;
const ICON_STORES = ['us', 'kz', 'by', 'am', 'ge', 'uz', 'kg', 'tr', 'ae', 'de', 'gb', 'ca', 'au', 'rs', 'cy'];
const ICON_TRIES = 3;

const readJson = async (name, fallback) => { try { return JSON.parse(await readFile(new URL(name, DIR), 'utf8')); } catch { return fallback; } };
const writeJson = (name, data) => writeFile(new URL(name, DIR), JSON.stringify(data, null, 1) + '\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));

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

async function lookup(ids, country = COUNTRY) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(`https://itunes.apple.com/lookup?country=${country}&entity=software&id=${ids.join(',')}`);
      if (r.ok) return (await r.json()).results || [];
      console.warn('lookup HTTP', r.status);
    } catch (e) { console.warn('lookup error', e.message); }
    await sleep(3000 * (attempt + 1));
  }
  return null; // не удалось: эти ID в этот раз не трогаем
}

// Первый запуск: берём даты добавления из истории коммитов каталога, чтобы лента не была пустой.
async function catalogHistory() {
  const out = new Map();
  const m = CATALOG_URL.match(/githubusercontent\.com\/([^/]+\/[^/]+)\/([^/]+)\/(.+)$/);
  if (!m) return out;
  const [, repo, , path] = m;
  const headers = { 'User-Agent': 'app-regions-tracker', Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN;
  try {
    const list = await (await fetch(`https://api.github.com/repos/${repo}/commits?path=${path}&per_page=${SEED_COMMITS}`, { headers })).json();
    for (const c of Array.isArray(list) ? list : []) {
      const date = new Date(c.commit.committer.date).toISOString();
      if (Date.now() - Date.parse(date) > SEED_DAYS * 864e5) continue;
      const full = await (await fetch(c.url, { headers })).json();
      const patch = (full.files || []).find(f => f.filename === path)?.patch || '';
      const lines = patch.split('\n');
      const ids = id => new Set(lines.filter(l => l.startsWith(id) && !l.startsWith(id.repeat(3))).map(l => l.match(/:\s*(\d{6,})/)?.[1]).filter(Boolean));
      const plus = ids('+'), minus = ids('-');
      const added = [...plus].filter(id => !minus.has(id)); // перенос строки или правка — не новинка
      if (added.length > 15) continue; // массовая правка каталога
      for (const id of added) if (!out.has(id)) out.set(id, date); // список идёт от новых к старым
    }
  } catch (e) { console.warn('history:', e.message); }
  console.log('history seed:', out.size);
  return out;
}

async function main() {
  await mkdir(DIR, { recursive: true });
  const res = await fetch(CATALOG_URL);
  if (!res.ok) throw new Error('catalog HTTP ' + res.status);
  const catalog = parseCatalog(await res.text());
  if (catalog.length < 10) throw new Error('catalog looks empty');
  console.log('catalog entries:', catalog.length);

  const state = await readJson('state.json', { apps: {} });
  const feed = await readJson('feed.json', { updated: null, events: [] });
  const firstRun = Object.keys(state.apps).length === 0;
  const now = new Date().toISOString();
  const events = [];
  let changed = false;
  const history = firstRun ? await catalogHistory() : new Map();

  const info = new Map(); const failed = new Set();
  for (let i = 0; i < catalog.length; i += 150) {
    const ids = catalog.slice(i, i + 150).map(a => a.id);
    const out = await lookup(ids);
    if (!out) ids.forEach(id => failed.add(id));
    else for (const a of out) info.set(String(a.trackId), a);
    await sleep(1500);
  }
  console.log('found in', COUNTRY, ':', info.size, 'failed:', failed.size);

  // Иконки для тех, кого нет в основном магазине: ищем по другим странам (только картинка и разработчик).
  // Удалённые Apple приложения нигде не находятся, поэтому на каждое даём ограниченное число попыток.
  const extra = new Map();
  let noIcon = catalog.filter(a => !info.has(a.id) && !failed.has(a.id) && !state.apps[a.id]?.icon
    && (state.apps[a.id]?.iconTries || 0) < ICON_TRIES).map(a => a.id);
  console.log('icon search for', noIcon.length);
  for (const c of ICON_STORES) {
    if (!noIcon.length) break;
    for (let i = 0; i < noIcon.length; i += 150) {
      const out = await lookup(noIcon.slice(i, i + 150), c);
      for (const a of out || []) extra.set(String(a.trackId), a);
      await sleep(800);
    }
    noIcon = noIcon.filter(id => !extra.has(id));
  }
  const iconTried = new Set(noIcon);

  for (const app of catalog) {
    const prev = state.apps[app.id];
    const a = info.get(app.id);
    const base = { id: app.id, name: app.name, cat: app.cat };
    const pic = a || extra.get(app.id);
    if (pic) Object.assign(base, { icon: pic.artworkUrl100 || pic.artworkUrl60, dev: pic.artistName });
    else if (prev) Object.assign(base, { icon: prev.icon, dev: prev.dev });

    if (failed.has(app.id)) { if (prev) prev.name = app.name; continue; }

    const cur = {
      name: app.name, cat: app.cat, icon: base.icon || null, dev: base.dev || null,
      ru: !!a, ver: a?.version || prev?.ver || null, misses: a ? 0 : (prev?.misses || 0) + 1,
      since: prev?.since || now,
      iconTries: base.icon ? 0 : (prev?.iconTries || 0) + (iconTried.has(app.id) ? 1 : 0)
    };

    if (!prev) {
      if (firstRun) {
        const date = history.get(app.id);
        if (date) events.push({ t: 'added', ...base, ver: a?.version, date });
      } else {
        events.push({ t: 'added', ...base, ver: a?.version, date: now });
      }
    } else {
      if (a && !prev.ru) events.push({ t: 'appeared', ...base, ver: a.version, date: now });
      if (!a && prev.ru && cur.misses >= MISSES_TO_REMOVE) events.push({ t: 'removed', ...base, date: now });
      if (!a && prev.ru && cur.misses < MISSES_TO_REMOVE) cur.ru = true; // ждём подтверждения
      if (a && prev.ver && a.version && a.version !== prev.ver) events.push({ t: 'version', ...base, ver: a.version, prev: prev.ver, date: now });
    }
    cur.checked = now;
    state.apps[app.id] = cur;
  }

  // приложения, убранные из каталога, забываем
  const inCatalog = new Set(catalog.map(a => a.id));
  for (const id of Object.keys(state.apps)) if (!inCatalog.has(id)) delete state.apps[id];

  // дописать иконки к старым событиям, если они нашлись позже
  for (const e of feed.events) {
    const s = state.apps[e.id];
    if (!e.icon && s?.icon) { e.icon = s.icon; e.dev = e.dev || s.dev; changed = true; }
  }

  if (events.length || changed) {
    feed.events = [...events, ...feed.events].sort((x, y) => y.date.localeCompare(x.date)).slice(0, MAX_EVENTS);
    feed.updated = now;
  }
  if (!feed.updated) feed.updated = now;
  console.log('new events:', events.length);

  // checked обновляется каждый запуск; в репозиторий кладём его без даты, чтобы не плодить коммиты
  const slimState = { apps: Object.fromEntries(Object.entries(state.apps).map(([id, s]) => { const { checked, ...rest } = s; return [id, rest]; })) };
  await writeJson('state.json', slimState);
  await writeJson('feed.json', feed);
  await writeJson('catalog.json', {
    source: CATALOG_URL,
    apps: catalog.map(a => ({ ...a, icon: state.apps[a.id]?.icon || null, ru: state.apps[a.id]?.ru ?? null }))
  });
}

main().catch(e => { console.error(e); process.exit(1); });
