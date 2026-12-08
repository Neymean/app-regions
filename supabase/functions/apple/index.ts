// Подключение Apple ID и получение приложений. Вызывает только вошедший пользователь и только для себя.
//   { action: 'login', appleId, password, code? }  → подключить (пароль не сохраняется)
//   { action: 'disconnect' }                        → отключить и удалить токен
//   { action: 'buy', appId, name?, icon? }          → получить приложение сейчас
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import { appleLogin, acquireForUser, newGuid } from '../_shared/apple.js';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Только POST' }, 405);
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: who } = await sb.auth.getUser(token);
  const user = who?.user;
  if (!user) return json({ error: 'Нужно войти' }, 401);

  let body: Record<string, string> = {};
  try { body = await req.json(); } catch { /* пусто */ }

  try {
    if (body.action === 'login') {
      const appleId = String(body.appleId || '').trim(), password = String(body.password || '');
      const code = String(body.code || '').replace(/\D/g, '');
      if (!appleId || !password) return json({ error: 'Нужны Apple ID и пароль' }, 400);
      // GUID устройства постоянный для пользователя: так Apple видит «то же устройство» при повторных входах
      const { data: old } = await sb.from('apple_secrets').select('guid').eq('user_id', user.id).maybeSingle();
      const guid = old?.guid || newGuid();
      const r = await appleLogin({ appleId, password, code, guid });
      if (r.needCode) return json({ needCode: true });
      if (!r.ok) return json({ error: r.error }, 400);
      const now = new Date().toISOString();
      const e1 = (await sb.from('apple_secrets').upsert({ user_id: user.id, guid, dsid: r.dsid, token: r.token, pod: r.pod, storefront: r.storefront, cookies: r.cookies, updated_at: now })).error;
      const e2 = (await sb.from('apple_accounts').upsert({ user_id: user.id, apple_id: r.email, name: r.name || null, storefront: r.storefront, country: r.country,
        status: 'ok', status_msg: null, updated_at: now, connected_at: now })).error;
      if (e1 || e2) return json({ error: (e1 || e2)!.message }, 500);
      return json({ ok: true, appleId: r.email, country: r.country });
    }

    if (body.action === 'disconnect') {
      await sb.from('apple_secrets').delete().eq('user_id', user.id);
      await sb.from('apple_accounts').delete().eq('user_id', user.id);
      return json({ ok: true });
    }

    if (body.action === 'buy') {
      const appId = String(body.appId || '').replace(/\D/g, '');
      if (!appId) return json({ error: 'Нет ID приложения' }, 400);
      const r = await acquireForUser(sb, user.id, { id: appId, name: body.name, icon: body.icon }, { auto: false, force: true });
      return json(r);
    }
    return json({ error: 'Неизвестное действие' }, 400);
  } catch (e) {
    console.error('apple', (e as Error).message); // пароль в лог не попадает: логируем только текст ошибки
    return json({ error: 'Ошибка сервера: ' + (e as Error).message }, 500);
  }
});
