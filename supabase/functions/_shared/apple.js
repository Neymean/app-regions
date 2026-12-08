// Вход в Apple ID и получение бесплатных приложений через внутренний интерфейс App Store
// (тот же протокол, что у открытой утилиты ipatool). Работает и в Deno, и в Node 20+: только fetch.
//
// Безопасность: пароль используется один раз для входа и нигде не сохраняется.
// Сохраняются только токен сессии (passwordToken), DSID и cookies — в закрытой таблице apple_secrets.

const UA = 'Configurator/2.17 (Macintosh; OS X 15.2; 24C101) AppleWebKit/0620.1.16.11.6';
const AUTH_URLS = [
  'https://auth.itunes.apple.com/auth/v1/native/fast',
  'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate'
];

// Магазин аккаунта → код страны (для проверки цены). Остальные страны просто не проверяются заранее.
export const STOREFRONTS = {
  143469: 'ru', 143441: 'us', 143517: 'kz', 143565: 'by', 143492: 'ua', 143444: 'gb', 143443: 'de', 143480: 'tr',
  143524: 'am', 143615: 'ge', 143566: 'uz', 143586: 'kg', 143603: 'tj', 143481: 'ae', 143455: 'ca', 143460: 'au',
  143442: 'fr', 143450: 'it', 143454: 'es', 143478: 'pl', 143467: 'in', 143462: 'jp', 143465: 'cn', 143466: 'kr'
};

/* ---------- минимальный XML plist ---------- */
const xmlEsc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function plistValue(v) {
  if (v === true) return '<true/>';
  if (v === false) return '<false/>';
  if (typeof v === 'number') return Number.isInteger(v) ? `<integer>${v}</integer>` : `<real>${v}</real>`;
  if (Array.isArray(v)) return `<array>${v.map(plistValue).join('')}</array>`;
  if (v && typeof v === 'object') return `<dict>${Object.entries(v).map(([k, x]) => `<key>${xmlEsc(k)}</key>${plistValue(x)}`).join('')}</dict>`;
  return `<string>${xmlEsc(v ?? '')}</string>`;
}
export const toPlist = obj => `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0">${plistValue(obj)}</plist>`;

export function parsePlist(xml) {
  const unesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const re = /<(\/?)(dict|array|key|string|integer|real|date|data|true|false)(\/?)>|([^<]+)/g;
  const tokens = []; let m;
  const body = xml.slice(Math.max(0, xml.indexOf('<plist')));
  while ((m = re.exec(body))) {
    if (m[4] !== undefined) { if (tokens.length && tokens[tokens.length - 1].open) tokens[tokens.length - 1].text = (tokens[tokens.length - 1].text || '') + m[4]; continue; }
    tokens.push({ close: !!m[1], tag: m[2], self: !!m[3] || m[2] === 'true' || m[2] === 'false', open: !m[1] && !m[3] });
  }
  let i = 0;
  function read() {
    while (i < tokens.length && tokens[i].close) i++;
    const t = tokens[i++]; if (!t) return undefined;
    switch (t.tag) {
      case 'true': return true;
      case 'false': return false;
      case 'string': case 'date': case 'data': { const v = unesc(t.text || ''); if (!t.self) i++; return v; }
      case 'integer': { const v = parseInt(t.text, 10); i++; return v; }
      case 'real': { const v = parseFloat(t.text); i++; return v; }
      case 'array': { const a = []; if (t.self) return a; while (i < tokens.length && !(tokens[i].close && tokens[i].tag === 'array')) a.push(read()); i++; return a; }
      case 'dict': {
        const o = {}; if (t.self) return o;
        while (i < tokens.length && !(tokens[i].close && tokens[i].tag === 'dict')) {
          const k = tokens[i++]; if (k.tag !== 'key') continue;
          const key = unesc(k.text || ''); i++; o[key] = read();
        }
        i++; return o;
      }
      default: return undefined;
    }
  }
  return read() || {};
}

export const newGuid = () => [...crypto.getRandomValues(new Uint8Array(6))].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();

function cookiesFrom(res, prev = '') {
  const jar = new Map(prev.split(/;\s*/).filter(Boolean).map(c => [c.split('=')[0], c]));
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const c of list) { const kv = c.split(';')[0]; if (kv.includes('=')) jar.set(kv.split('=')[0], kv); }
  return [...jar.values()].join('; ');
}

async function postPlist(url, body, headers = {}, cookies = '') {
  let target = url, jar = cookies;
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(target, {
      method: 'POST', redirect: 'manual',
      headers: { 'User-Agent': UA, 'Content-Type': 'application/x-apple-plist', Accept: '*/*', ...(jar ? { Cookie: jar } : {}), ...headers },
      body: toPlist(body)
    });
    jar = cookiesFrom(res, jar);
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { target = new URL(res.headers.get('location'), target).href; continue; }
    const text = await res.text();
    return { status: res.status, headers: res.headers, data: text.includes('<plist') ? parsePlist(text) : {}, raw: text, cookies: jar };
  }
  throw new Error('слишком много перенаправлений');
}

/**
 * Вход в Apple ID. Если включена двухфакторная проверка, первый вызов без кода вернёт { needCode: true }
 * (Apple в этот момент показывает код на устройствах пользователя). Второй вызов — с кодом.
 */
export async function appleLogin({ appleId, password, code = '', guid }) {
  let lastErr = 'Apple не ответил';
  for (const base of AUTH_URLS) {
    const url = `${base}?guid=${guid}`;
    let r;
    try {
      r = await postPlist(url, { appleId, attempt: code ? '2' : '4', createSession: 'true', guid, password: password + (code || ''), rmp: '0', why: 'signIn' });
    } catch (e) { lastErr = e.message; continue; }
    const d = r.data;
    if (r.status === 404 || (!r.raw && r.status >= 400)) { lastErr = 'HTTP ' + r.status; continue; }
    const msg = d.customerMessage || d.dialog?.message || '';
    if (d.failureType === '' && /BadLogin\.Configurator|двухэтап|two-factor|verification code|код/i.test(msg) && !code) return { needCode: true };
    if (!code && d.failureType === '' && !d.passwordToken && /Configurator_message/.test(msg)) return { needCode: true };
    if (d.passwordToken && d.dsPersonId) {
      const sf = r.headers.get('x-set-apple-store-front') || '';
      return {
        ok: true,
        dsid: String(d.dsPersonId), token: d.passwordToken,
        storefront: sf, country: STOREFRONTS[parseInt(sf, 10)] || null,
        pod: r.headers.get('pod') || '', cookies: r.cookies,
        name: [d.accountInfo?.address?.firstName, d.accountInfo?.address?.lastName].filter(Boolean).join(' '),
        email: d.accountInfo?.appleId || appleId
      };
    }
    lastErr = msg || d.failureType || 'Apple отказал во входе (HTTP ' + r.status + ')';
    if (d.failureType === '-5000' || /password|пароль|invalid/i.test(msg)) break; // неверный пароль — второй адрес не поможет
  }
  return { ok: false, error: humanize(lastErr) };
}

function humanize(msg) {
  const s = String(msg);
  if (/BadLogin|password|-5000/i.test(s)) return 'Неверный Apple ID, пароль или код подтверждения.';
  if (/locked|заблок/i.test(s)) return 'Apple ID заблокирован. Разблокируй его на iforgot.apple.com.';
  return s.replace(/MZFinance\.[\w.]+/g, '').trim() || 'Apple отказал во входе.';
}

/**
 * Получить приложение (только бесплатное: цена передаётся как 0, платное Apple отклонит).
 * Возвращает { status: 'ok'|'owned'|'expired'|'paid'|'failed', message }.
 */
export async function applePurchase({ secret, appId }) {
  const host = secret.pod ? `https://p${secret.pod}-buy.itunes.apple.com` : 'https://buy.itunes.apple.com';
  const headers = {
    'iCloud-DSID': secret.dsid, 'X-Dsid': secret.dsid, 'X-Token': secret.token,
    ...(secret.storefront ? { 'X-Apple-Store-Front': secret.storefront } : {})
  };
  const attempt = async pricing => postPlist(`${host}/WebObjects/MZFinance.woa/wa/buyProduct`, {
    appExtVrsId: '0', hasAskedToFulfillPreorder: 'true', buyWithoutAuthorization: 'true', hasDoneAgeCheck: 'true',
    guid: secret.guid, needDiv: '0', origPage: `Software-${appId}`, origPageLocation: 'Buy',
    price: '0', pricingParameters: pricing, productType: 'C', salableAdamId: String(appId)
  }, headers, secret.cookies || '');
  let r = await attempt('STDQ');
  if (r.data.failureType === '2059' || /arcade/i.test(r.data.customerMessage || '')) r = await attempt('GAME');
  const d = r.data, msg = d.customerMessage || d.dialog?.message || '';
  if (d.jingleDocType === 'purchaseSuccess' && (d.status === 0 || d.status === undefined)) return { status: 'ok', message: 'Добавлено в покупки', cookies: r.cookies };
  if (d.failureType === '2034' || d.failureType === '2042' || /token.*expired|sign in|войдите/i.test(msg)) return { status: 'expired', message: 'Сессия Apple ID истекла — переподключи аккаунт' };
  if (/already|уже (купил|приобрел|загруж)/i.test(msg) || d.failureType === '5002') return { status: 'owned', message: 'Уже есть в покупках' };
  if (/price|цена|not free|mismatch/i.test(msg)) return { status: 'paid', message: 'Приложение платное — пропущено' };
  if (/not available|недоступ|storefront|country|стран/i.test(msg)) return { status: 'failed', message: 'Недоступно в стране аккаунта' };
  return { status: 'failed', message: (msg || d.failureType || 'HTTP ' + r.status).replace(/MZFinance\.[\w.]+/g, '').trim().slice(0, 200) || 'Apple отклонил запрос' };
}

/**
 * Получить приложение на подключённый Apple ID пользователя и записать результат в историю.
 * sb — клиент с ключом сервера. app = { id, name, icon }.
 */
export async function acquireForUser(sb, userId, app, { auto = false, force = false } = {}) {
  const { data: secret } = await sb.from('apple_secrets').select('*').eq('user_id', userId).maybeSingle();
  if (!secret) return { status: 'failed', message: 'Apple ID не подключён' };
  if (!force) {
    const { data: prev } = await sb.from('apple_purchases').select('status').eq('user_id', userId).eq('app_id', String(app.id)).maybeSingle();
    if (prev && ['ok', 'owned', 'paid'].includes(prev.status)) return { status: prev.status, message: 'Уже обработано раньше', skipped: true };
  }
  let res;
  try { res = await applePurchase({ secret, appId: app.id }); }
  catch (e) { res = { status: 'failed', message: 'Сеть: ' + e.message }; }
  const now = new Date().toISOString();
  if (res.cookies) await sb.from('apple_secrets').update({ cookies: res.cookies, updated_at: now }).eq('user_id', userId);
  if (res.status === 'expired') {
    await sb.from('apple_accounts').update({ status: 'expired', status_msg: res.message, updated_at: now }).eq('user_id', userId);
  } else {
    await sb.from('apple_purchases').upsert({ user_id: userId, app_id: String(app.id), name: app.name || null, icon: app.icon || null,
      status: res.status, message: res.message, auto, at: now }, { onConflict: 'user_id,app_id' });
    if (res.status === 'ok') await sb.from('apple_accounts').update({ status: 'ok', status_msg: null, updated_at: now }).eq('user_id', userId);
  }
  return { status: res.status, message: res.message };
}
