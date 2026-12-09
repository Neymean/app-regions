-- Автополучение через Apple ID убрано: Apple отклоняет вход с сервера (HTTP 403).
-- Таблицы были пустыми: ни один аккаунт так и не подключился.
drop table if exists public.apple_purchases;
drop table if exists public.apple_secrets;
drop table if exists public.apple_accounts;
