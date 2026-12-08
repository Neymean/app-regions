// Приглашение нового пользователя по почте. Вызывать может только администратор.
// Пользователь получает письмо со ссылкой и сам задаёт пароль на сайте.
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';

const SITE = Deno.env.get('SITE_URL') ?? 'https://neymean.github.io/app-regions/';
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Только POST' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

  // кто вызывает
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: who, error: whoErr } = await admin.auth.getUser(token);
  if (whoErr || !who?.user) return json({ error: 'Нужно войти' }, 401);
  const { data: prof } = await admin.from('profiles').select('is_admin').eq('id', who.user.id).single();
  if (!prof?.is_admin) return json({ error: 'Приглашать может только администратор' }, 403);

  let email = '';
  try { email = String((await req.json()).email ?? '').trim().toLowerCase(); } catch { /* пусто */ }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Неверная почта' }, 400);

  const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
    redirectTo: SITE,
    data: { invited_by: who.user.id }
  });
  if (error) {
    const exists = /already|registered|exists/i.test(error.message);
    return json({ error: exists ? 'Этот пользователь уже приглашён или зарегистрирован' : error.message }, exists ? 409 : 400);
  }
  return json({ ok: true, id: data.user?.id });
});
