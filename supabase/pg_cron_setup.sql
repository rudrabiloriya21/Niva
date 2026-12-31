-- ============================================================================
-- Niva — Supabase pg_cron + pg_net Setup (Run in Supabase SQL Editor)
-- Prerequisites:
--   1. Enable extensions: pg_cron, pg_net (Dashboard -> Database -> Extensions)
--   2. Store secrets in Supabase Vault (Dashboard -> Project Settings -> Vault):
--        name = 'niva_app_url'      value = 'https://your-production-domain.com'
--        name = 'niva_cron_secret'  value = '<exact match of CRON_SECRET env>'
-- NEVER hardcode real secrets into this SQL file!
-- ============================================================================

-- 1. Dispatch due notifications every 1 minute (at-least-once delivery)
select cron.schedule(
  'niva-dispatch-notifications',
  '* * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'niva_app_url')
           || '/api/internal/notifications/dispatch',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'niva_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  );
  $$
);

-- 2. Retry pending deletion requests, purge retention-expired images, clean ops tables (every 15 min)
select cron.schedule(
  'niva-maintenance-cleanup',
  '*/15 * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'niva_app_url')
           || '/api/internal/maintenance/cleanup',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'niva_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000
  );
  $$
);

-- 3. Prune cron.job_run_details weekly (prevents 500 MB Free DB bloat!)
select cron.schedule(
  'niva-prune-cron-logs',
  '0 3 * * 0',
  $$
  delete from cron.job_run_details where start_time < now() - interval '7 days';
  $$
);

-- ============================================================================
-- Monitoring queries (note: cron 'succeeded' only means pg_net queued the POST!)
-- ============================================================================
-- Check async HTTP delivery errors from the last hour:
--   select id, status_code, error_msg, created
--   from net._http_response
--   where created > now() - interval '1 hour'
--     and (status_code >= 300 or error_msg is not null)
--   order by created desc limit 20;
--
-- Check overdue notification backlog:
--   select status, count(*) from public.notifications
--   where status in ('scheduled', 'retry_pending', 'processing', 'failed')
--   group by status;
