-- В новых проектах Supabase таблицы не открыты для Data API автоматически — выдаём права явно.
-- Анонимам (без входа) не выдаётся ничего. Что именно видно вошедшим, дополнительно ограничивают правила RLS.

-- сервер (сборщик и функция приглашений)
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- вошедшие пользователи
grant usage on schema public to authenticated;
grant select on public.events, public.catalog, public.kv, public.profiles to authenticated;
grant select, insert, update, delete on public.push_subs to authenticated;
grant usage, select on sequence public.push_subs_id_seq to authenticated;
grant execute on function public.is_admin() to authenticated;
