// Сборщик ленты в Supabase. Вызывается планировщиком pg_cron каждые 2 минуты.
// Без авторизации: повторные вызовы безопасны — блокировка в базе пропускает запуски чаще раза в 90 секунд.
// POST {"test": true} с токеном администратора отправляет тестовое уведомление на его устройства.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import webpush from 'npm:web-push@3.6.7';
import { runTracker } from '../_shared/tracker.js';

const VAPID_PUBLIC = 'BJ1JRXpElXb3zHFPT8Yyy3LT4KghjqK-fS8Iqv-7p1yiSzVHou3wFMwgH6KKkjRBHqf_ZtsCOwddqWuaOEt799k';
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const env = { ...Deno.env.toObject(), RUNNER: 'supabase' };
  env.VAPID_PUBLIC_KEY ||= VAPID_PUBLIC;
  const deps = { env, createClient, loadWebPush: async () => webpush, log: (...a: unknown[]) => console.log(...a) };

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* пустое тело */ }

  if (body.test) {
    const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data } = await admin.auth.getUser(token);
    if (!data?.user) return json({ error: 'Нужно войти' }, 401);
    try { return json(await runTracker({ ...deps, test: { userId: data.user.id } })); }
    catch (e) { return json({ error: (e as Error).message }, 500); }
  }

  // работа идёт в фоне, планировщику сразу отвечаем
  const job = runTracker(deps).catch(async e => {
    console.error('tracker error', e);
    try {
      const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
      await sb.from('kv').upsert({ key: 'status', value: { at: new Date().toISOString(), ok: false, error: String((e as Error).message || e), by: 'supabase' } });
    } catch { /* нечего делать */ }
  });
  // @ts-ignore EdgeRuntime есть в среде Supabase
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(job); else await job;
  return json({ started: true }, 202);
});
