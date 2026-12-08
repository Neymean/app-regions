// Запасной запуск сборщика из GitHub Actions (основной — функция track в Supabase по расписанию pg_cron).
// Логика общая: supabase/functions/_shared/tracker.js. Блокировка в базе не даёт двум запускам идти одновременно.
import { createClient } from '@supabase/supabase-js';
import { runTracker } from '../supabase/functions/_shared/tracker.js';

const env = { ...process.env, RUNNER: 'github' };
try {
  const loadWebPush = async () => (await import('web-push')).default;
  // TEST_PUSH: тестовое уведомление всем подписанным устройствам вместо обычного прохода
  const r = await runTracker({ env, createClient, loadWebPush, test: env.TEST_PUSH ? { userId: null } : null });
  console.log(JSON.stringify(r));
} catch (e) {
  console.error(e);
  process.exit(1);
}
