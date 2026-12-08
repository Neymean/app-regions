-- Подключённый Apple ID для автоматического получения бесплатных приложений.
-- Каждый пользователь видит только свой аккаунт. Токен сессии лежит в отдельной таблице,
-- к которой у пользователей доступа нет вообще: читать её может только сервер (service role).

create table if not exists public.apple_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  apple_id text not null,
  name text,
  storefront text,
  country text,
  auto boolean not null default true,       -- получать новинки автоматически
  status text not null default 'ok',        -- ok | expired | error
  status_msg text,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.apple_accounts enable row level security;
drop policy if exists "apple_accounts: свой" on public.apple_accounts;
create policy "apple_accounts: свой" on public.apple_accounts for select to authenticated using (user_id = auth.uid());
drop policy if exists "apple_accounts: свой переключатель" on public.apple_accounts;
create policy "apple_accounts: свой переключатель" on public.apple_accounts for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select on public.apple_accounts to authenticated;
grant update (auto) on public.apple_accounts to authenticated;   -- менять можно только переключатель
grant all on public.apple_accounts to service_role;

create table if not exists public.apple_secrets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  guid text not null,
  dsid text not null,
  token text not null,
  pod text,
  storefront text,
  cookies text,
  updated_at timestamptz not null default now()
);
alter table public.apple_secrets enable row level security;   -- политик нет: пользователям недоступно ничего
revoke all on public.apple_secrets from anon, authenticated;
grant all on public.apple_secrets to service_role;

create table if not exists public.apple_purchases (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  app_id text not null,
  name text,
  icon text,
  status text not null,          -- ok | owned | paid | failed | expired
  message text,
  auto boolean not null default false,
  at timestamptz not null default now(),
  unique (user_id, app_id)
);
alter table public.apple_purchases enable row level security;
drop policy if exists "apple_purchases: свои" on public.apple_purchases;
create policy "apple_purchases: свои" on public.apple_purchases for select to authenticated using (user_id = auth.uid());
grant select on public.apple_purchases to authenticated;
grant all on public.apple_purchases to service_role;
grant all on all sequences in schema public to service_role;
