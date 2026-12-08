-- Регионы App Store: закрытая лента, аккаунты по приглашениям, push-подписки.
-- Все таблицы закрыты RLS: читать могут только вошедшие пользователи, писать — сервер (service role).

-- ---------- Профили ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  is_admin boolean not null default false,
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;

-- профиль создаётся автоматически для каждого нового пользователя
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, invited_by)
  values (new.id, new.email, nullif(new.raw_user_meta_data->>'invited_by', '')::uuid)
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

drop policy if exists "profiles: свой или админ" on public.profiles;
create policy "profiles: свой или админ" on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());

-- ---------- Лента ----------
create table if not exists public.events (
  id bigserial primary key,
  t text not null,             -- added | tg | chart | appeared | removed | version
  app_id text not null,
  name text not null,
  dev text, icon text, cat text, src text, ver text, prev text,
  date timestamptz not null default now(),
  unique (t, app_id, date)
);
create index if not exists events_date_idx on public.events (date desc);
alter table public.events enable row level security;
drop policy if exists "events: вошедшие читают" on public.events;
create policy "events: вошедшие читают" on public.events for select to authenticated using (true);

-- ---------- Каталог для поиска ----------
create table if not exists public.catalog (
  id text primary key,
  name text not null, cat text, kw text, icon text, ru boolean
);
alter table public.catalog enable row level security;
drop policy if exists "catalog: вошедшие читают" on public.catalog;
create policy "catalog: вошедшие читают" on public.catalog for select to authenticated using (true);

-- ---------- Состояние сборщика и статус ----------
create table if not exists public.kv (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.kv enable row level security;
drop policy if exists "kv: статус видят вошедшие" on public.kv;
create policy "kv: статус видят вошедшие" on public.kv for select to authenticated using (key = 'status');

-- ---------- Push-подписки ----------
create table if not exists public.push_subs (
  id bigserial primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint text not null unique,
  sub jsonb not null,
  ua text,
  created_at timestamptz not null default now()
);
alter table public.push_subs enable row level security;
drop policy if exists "push_subs: свои" on public.push_subs;
create policy "push_subs: свои" on public.push_subs for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------- Реалтайм: новые события сразу приходят в открытое приложение ----------
do $$ begin
  alter publication supabase_realtime add table public.events;
exception when duplicate_object then null; when undefined_object then null; end $$;
