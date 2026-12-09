-- Чистка ленты от ложных событий, которые появились из-за вперемешку свежих и устаревших ответов Apple
-- (исправлено в сборщике: версия только растёт, смена доступности перепроверяется).

-- 1) «Новая версия», где версия на самом деле не выросла (откат на устаревшую)
delete from public.events
where t = 'version'
  and string_to_array(regexp_replace(coalesce(ver, ''), '[^0-9.]', '', 'g'), '.')::int[]
   <= string_to_array(regexp_replace(coalesce(prev, ''), '[^0-9.]', '', 'g'), '.')::int[];

-- 2) Повторы одного и того же обновления: оставляем самое раннее
delete from public.events e
using public.events e2
where e.t = 'version' and e2.t = 'version'
  and e.app_id = e2.app_id and e.ver = e2.ver and e.date > e2.date;

-- 3) «Пропало/вернулось» по кругу: для каждого приложения оставляем только первое «пропало»,
--    а последующие «вернулось»/«пропало» в течение суток после него удаляем
delete from public.events e
using (select app_id, min(date) first_removed from public.events where t = 'removed' group by app_id) f
where e.app_id = f.app_id
  and e.t in ('appeared', 'removed')
  and e.date > f.first_removed
  and e.date < f.first_removed + interval '1 day';
