-- Telegram-каналы, которыми управляет администратор, блокировка сборщика и запуск по расписанию в самой базе.

-- ---------- Каналы ----------
create table if not exists public.channels (
  name text primary key check (name ~ '^[A-Za-z0-9_]{4,64}$'),
  added_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  status jsonb            -- {ok, posts, links, at, error} — пишет сборщик
);
alter table public.channels enable row level security;
drop policy if exists "channels: вошедшие читают" on public.channels;
create policy "channels: вошедшие читают" on public.channels for select to authenticated using (true);
drop policy if exists "channels: админ добавляет" on public.channels;
create policy "channels: админ добавляет" on public.channels for insert to authenticated with check (public.is_admin());
drop policy if exists "channels: админ удаляет" on public.channels;
create policy "channels: админ удаляет" on public.channels for delete to authenticated using (public.is_admin());
grant select, insert, delete on public.channels to authenticated;
grant all on public.channels to service_role;

insert into public.channels (name, added_by) values
  ('krohobortv', null), ('appbankRU', null), ('concertzaal', null), ('Romancev768', null)
on conflict do nothing;

-- ---------- Блокировка: не больше одного запуска сборщика за ttl секунд ----------
create or replace function public.tracker_lock(ttl_seconds int) returns boolean
language plpgsql security definer set search_path = public as $$
declare ok boolean;
begin
  insert into public.kv (key, value, updated_at) values ('lock', jsonb_build_object('at', now()), now())
  on conflict (key) do update set value = excluded.value, updated_at = now()
    where public.kv.updated_at < now() - make_interval(secs => ttl_seconds)
  returning true into ok;
  return coalesce(ok, false);
end $$;
revoke all on function public.tracker_lock(int) from public, anon, authenticated;
grant execute on function public.tracker_lock(int) to service_role;

-- ---------- Расписание: pg_cron вызывает функцию track каждые 2 минуты ----------
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule(jobid) from cron.job where jobname = 'app-regions-track';
select cron.schedule('app-regions-track', '*/2 * * * *', $$
  select net.http_post(
    url := 'https://sdzyfcmwetetrzivbyce.supabase.co/functions/v1/track',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  );
$$);
