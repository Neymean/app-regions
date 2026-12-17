begin;
alter table public.events add column if not exists published_at timestamptz;
alter table public.events add column if not exists detected_at timestamptz;
create table if not exists public.push_preferences (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  event_types text[] not null default array['added','tg','chart','appeared'],
  muted_channels text[] not null default '{}',
  check (event_types <@ array['added','tg','chart','appeared','removed','version'])
);
create table if not exists public.favorites (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  app_id text not null check (app_id ~ '^[0-9]{6,15}$'),
  country text not null check (country ~ '^[a-z]{2}$'),
  name text not null check (char_length(name) between 1 and 250),
  available boolean,
  misses integer not null default 0,
  checked_at timestamptz,
  primary key(user_id, app_id, country)
);
create index if not exists favorites_due on public.favorites(checked_at asc nulls first);
create table if not exists public.push_jobs (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  subscription_id bigint not null,
  dedupe text not null,
  app_id text not null,
  title text not null,
  body text not null,
  source text,
  published_at timestamptz,
  detected_at timestamptz not null default now(),
  attempts integer not null default 0,
  next_at timestamptz not null default now(),
  status text not null default 'queued' check (status in ('queued','accepted','failed')),
  accepted_at timestamptz,
  last_error text,
  unique(subscription_id, dedupe)
);
create index if not exists push_jobs_due on public.push_jobs(next_at) where status='queued';
create index if not exists push_jobs_user on public.push_jobs(user_id, detected_at desc);
alter table public.push_preferences enable row level security;
alter table public.favorites enable row level security;
alter table public.push_jobs enable row level security;
revoke all on public.push_preferences, public.favorites, public.push_jobs from anon, authenticated;
grant select,insert,update on public.push_preferences to authenticated;
grant select,delete on public.favorites to authenticated;
grant insert (app_id,country,name) on public.favorites to authenticated;
grant select on public.push_jobs to authenticated;
grant all on public.push_preferences, public.favorites, public.push_jobs to service_role;
drop policy if exists preference_owner on public.push_preferences;
create policy preference_owner on public.push_preferences to authenticated using (user_id=auth.uid()) with check (user_id=auth.uid());
drop policy if exists favorite_owner on public.favorites;
create policy favorite_owner on public.favorites to authenticated using (user_id=auth.uid()) with check (user_id=auth.uid());
drop policy if exists push_job_owner on public.push_jobs;
create policy push_job_owner on public.push_jobs for select to authenticated using (user_id=auth.uid());
create or replace function public.enqueue_feed_push() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.push_jobs(user_id,subscription_id,dedupe,app_id,title,body,source,published_at,detected_at)
  select s.user_id,s.id,'event:'||new.id,new.app_id,new.name,
    case new.t when 'tg' then 'Новое из Telegram' when 'added' then 'Новое в каталоге'
      when 'chart' then 'Новинка в топе App Store' when 'appeared' then 'Появилось в App Store'
      when 'removed' then 'Пропало из App Store' else 'Новая версия' end,
    new.src,new.published_at,coalesce(new.detected_at,new.date)
  from public.push_subs s left join public.push_preferences p on p.user_id=s.user_id
  where new.t=any(coalesce(p.event_types,array['added','tg','chart','appeared']))
    and (new.t<>'tg' or not (lower(split_part(coalesce(new.src,''),'/',2))=any(coalesce(p.muted_channels,'{}'))))
  on conflict do nothing;
  return new;
end $$;
create or replace function public.enqueue_favorite_push() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.push_jobs(user_id,subscription_id,dedupe,app_id,title,body,source,detected_at)
  select s.user_id,s.id,'favorite:'||new.app_id||':'||new.country||':'||new.checked_at,
    new.app_id,new.name,'Снова доступно в App Store ('||upper(new.country)||')','Избранное',new.checked_at
  from public.push_subs s where s.user_id=new.user_id on conflict do nothing;
  return new;
end $$;
revoke all on function public.enqueue_feed_push(), public.enqueue_favorite_push() from public, anon, authenticated;
drop trigger if exists enqueue_feed_push on public.events;
create trigger enqueue_feed_push after insert on public.events for each row execute function public.enqueue_feed_push();
drop trigger if exists enqueue_favorite_push on public.favorites;
create trigger enqueue_favorite_push after update of available on public.favorites for each row
when (old.available is false and new.available is true) execute function public.enqueue_favorite_push();
commit;
