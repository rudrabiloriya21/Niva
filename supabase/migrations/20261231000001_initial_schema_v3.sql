-- ============================================================================
-- Niva — Milestone 001 Initial Schema v3 (Sustainable Local-First AI Edition)
-- Exact inventory: 16 tables, 16 functions (6 triggers/helpers + 5 authenticated
--                  RPCs + 5 service_role RPCs).
-- Audited for: true TIMESTAMPTZ now(), zero quota-reset exploit, server-scoped
--              rate limits, monotonic schedule_version dedupe, fencing tokens,
--              composite ownership FKs, dual OCR/AI quotas, DB circuit breaker,
--              and recoverable account deletion state machine.
-- Target: Supabase PostgreSQL 15+ (ap-south-1 Mumbai recommended)
-- ============================================================================

set lock_timeout = '5s';
set statement_timeout = '30s';

create extension if not exists pgcrypto;

-- ============================================================================
-- TRIGGERS & HELPERS (Functions 1–6)
-- ============================================================================

-- Function 1: auto-update updated_at with true TIMESTAMPTZ now()
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Function 2: UTC calendar month date strictly for monthly quota keys
create or replace function public.utc_month_start(p_ts timestamptz default now())
returns date
language sql
immutable
set search_path = ''
as $$
  select date_trunc('month', p_ts at time zone 'UTC')::date;
$$;

-- ============================================================================
-- TABLE 1: profiles
-- ============================================================================
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text check (full_name is null or char_length(full_name) <= 120),
  avatar_url text,
  timezone text not null default 'Asia/Kolkata',
  locale text not null default 'en-IN',
  currency char(3) not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  plan_tier text not null default 'free' check (plan_tier in ('free', 'plus', 'family')),
  monthly_capture_limit integer not null default 100 check (monthly_capture_limit >= 0),
  monthly_ai_limit integer not null default 10 check (monthly_ai_limit >= 0),
  account_status text not null default 'active' check (account_status in ('active', 'pending_deletion')),
  ai_consent_at timestamptz,
  ai_consent_version text,
  ai_consent_withdrawn_at timestamptz,
  data_retention_days integer not null default 365 check (data_retention_days between 30 and 3650),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;

create policy "profiles_select_own" on public.profiles
  for select using ((select auth.uid()) = id);

create policy "profiles_update_own" on public.profiles
  for update using ((select auth.uid()) = id and account_status = 'active')
  with check ((select auth.uid()) = id and account_status = 'active');

-- Block direct client edits to protected billing, quota, status & consent cols
revoke update (
  plan_tier,
  monthly_capture_limit,
  monthly_ai_limit,
  account_status,
  ai_consent_at,
  ai_consent_version,
  ai_consent_withdrawn_at
) on public.profiles from authenticated, anon;

-- Function 3: active account check used inside RLS policies
create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and account_status = 'active'
  );
$$;

revoke execute on function public.is_active_user() from public, anon;
grant execute on function public.is_active_user() to authenticated;

-- ============================================================================
-- TABLE 2: subscriptions
-- ============================================================================
create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  plan_tier text not null default 'free' check (plan_tier in ('free', 'plus', 'family')),
  status text not null default 'active' check (status in ('active', 'trialing', 'past_due', 'canceled')),
  provider text check (provider in ('razorpay', 'stripe', 'manual')),
  provider_subscription_id text,
  current_period_start timestamptz,
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_subscriptions_updated_at
  before update on public.subscriptions
  for each row execute function public.set_updated_at();

alter table public.subscriptions enable row level security;

create policy "subscriptions_select_own" on public.subscriptions
  for select using ((select auth.uid()) = user_id);

-- Function 4: auto-provision profile + free subscription on auth signup
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name)
  values (
    new.id,
    left(nullif(trim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), ''), 120)
  );

  insert into public.subscriptions (user_id, plan_tier, status)
  values (new.id, 'free', 'active');

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================================
-- TABLE 3: items
-- ============================================================================
create table public.items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source_type text not null default 'image'
    check (source_type in ('image', 'screenshot', 'pdf', 'text', 'voice', 'share')),
  title text check (title is null or char_length(title) <= 200),
  mime_type text,
  file_size_bytes bigint check (file_size_bytes is null or file_size_bytes > 0),
  image_width integer check (image_width is null or image_width > 0),
  image_height integer check (image_height is null or image_height > 0),
  storage_path text,
  content_sha256 char(64),
  raw_text text check (raw_text is null or char_length(raw_text) <= 65536),
  status text not null default 'uploaded'
    check (status in ('uploaded', 'processing', 'extracted', 'needs_clarification', 'reviewed', 'failed', 'retention_expired')),
  processing_token uuid,
  processing_started_at timestamptz,
  processing_lease_until timestamptz,
  processing_attempts integer not null default 0 check (processing_attempts >= 0),
  error_code text,
  error_message text,
  retention_until timestamptz,
  storage_deleted_at timestamptz,
  captured_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create index idx_items_user_created on public.items (user_id, created_at desc);
create index idx_items_user_status on public.items (user_id, status);
create index idx_items_user_sha256 on public.items (user_id, content_sha256) where content_sha256 is not null;
create index idx_items_stuck_lease on public.items (processing_lease_until) where status = 'processing';
create index idx_items_retention_due on public.items (retention_until) where retention_until is not null and storage_deleted_at is null;

create trigger trg_items_updated_at
  before update on public.items
  for each row execute function public.set_updated_at();

alter table public.items enable row level security;

create policy "items_select_own" on public.items
  for select using ((select auth.uid()) = user_id);
create policy "items_insert_own" on public.items
  for insert with check ((select auth.uid()) = user_id and public.is_active_user());
create policy "items_update_own" on public.items
  for update using ((select auth.uid()) = user_id and public.is_active_user())
  with check ((select auth.uid()) = user_id and public.is_active_user());
create policy "items_delete_own" on public.items
  for delete using ((select auth.uid()) = user_id and public.is_active_user());

-- ============================================================================
-- TABLE 4: extracted_data
-- ============================================================================
create table public.extracted_data (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  category text not null default 'other'
    check (category in ('bill', 'notice', 'school', 'medical', 'travel', 'insurance', 'appointment', 'document', 'subscription', 'government', 'invoice', 'other')),
  summary text not null,
  sender_or_vendor text,
  reference_number text,
  document_date date,
  due_date date,
  renewal_date date,
  amount numeric(14, 2) check (amount is null or amount >= 0),
  currency char(3) not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  location text,
  people jsonb not null default '[]'::jsonb,
  required_documents jsonb not null default '[]'::jsonb,
  important_instructions jsonb not null default '[]'::jsonb,
  field_metadata jsonb not null default '{}'::jsonb,
  correction_history jsonb not null default '[]'::jsonb,
  extraction_engine text not null default 'deterministic_ocr'
    check (extraction_engine in ('deterministic_ocr', 'ai_provider', 'hybrid_ocr_ai', 'manual')),
  ocr_verifier_name text not null default 'tesseract-client',
  is_readable boolean not null default true,
  document_detected boolean not null default true,
  needs_clarification boolean not null default false,
  clarification_questions jsonb not null default '[]'::jsonb,
  schema_version integer not null default 3,
  prompt_version text,
  model_used text,
  user_corrected boolean not null default false,
  user_corrected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fk_extracted_data_item_owner
    foreign key (item_id, user_id) references public.items (id, user_id) on delete cascade
);

create index idx_extracted_user_due on public.extracted_data (user_id, due_date) where due_date is not null;
create index idx_extracted_user_category on public.extracted_data (user_id, category);

create trigger trg_extracted_data_updated_at
  before update on public.extracted_data
  for each row execute function public.set_updated_at();

alter table public.extracted_data enable row level security;

create policy "extracted_select_own" on public.extracted_data
  for select using ((select auth.uid()) = user_id);
create policy "extracted_update_own" on public.extracted_data
  for update using ((select auth.uid()) = user_id and public.is_active_user())
  with check ((select auth.uid()) = user_id and public.is_active_user());
create policy "extracted_delete_own" on public.extracted_data
  for delete using ((select auth.uid()) = user_id and public.is_active_user());

-- ============================================================================
-- TABLE 5: actions
-- ============================================================================
create table public.actions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source_item_id uuid,
  suggestion_key text,
  action_type text not null default 'reminder'
    check (action_type in ('reminder', 'payment', 'event', 'follow_up', 'save_info')),
  title text not null check (char_length(title) between 1 and 200),
  description text check (description is null or char_length(description) <= 2000),
  status text not null default 'suggested'
    check (status in ('suggested', 'pending', 'snoozed', 'completed', 'dismissed')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  due_at timestamptz,
  remind_at timestamptz,
  schedule_version integer not null default 0 check (schedule_version >= 0),
  snoozed_until timestamptz,
  recurrence_rule text,
  approved_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  constraint fk_actions_item_owner
    foreign key (source_item_id, user_id) references public.items (id, user_id) on delete set null (source_item_id)
);

create unique index idx_actions_unique_suggestion
  on public.actions (user_id, source_item_id, suggestion_key)
  where source_item_id is not null and suggestion_key is not null and status = 'suggested';

create index idx_actions_user_status_remind on public.actions (user_id, status, remind_at asc);
create index idx_actions_user_item on public.actions (user_id, source_item_id) where source_item_id is not null;

create trigger trg_actions_updated_at
  before update on public.actions
  for each row execute function public.set_updated_at();

alter table public.actions enable row level security;

create policy "actions_select_own" on public.actions
  for select using ((select auth.uid()) = user_id);
create policy "actions_insert_own" on public.actions
  for insert with check ((select auth.uid()) = user_id and public.is_active_user());
create policy "actions_update_own" on public.actions
  for update using ((select auth.uid()) = user_id and public.is_active_user())
  with check ((select auth.uid()) = user_id and public.is_active_user());
create policy "actions_delete_own" on public.actions
  for delete using ((select auth.uid()) = user_id and public.is_active_user());

-- ============================================================================
-- TABLE 6: relationships (Personal Obligation Graph)
-- ============================================================================
create table public.relationships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source_type text not null check (source_type in ('item', 'action')),
  source_id uuid not null,
  target_type text not null check (target_type in ('item', 'action')),
  target_id uuid not null,
  relation_type text not null
    check (relation_type in ('generates', 'related_to', 'renewal_of', 'requires_document', 'part_of', 'follow_up_for')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (user_id, source_type, source_id, target_type, target_id, relation_type),
  check (not (source_type = target_type and source_id = target_id))
);

create index idx_rel_user_source on public.relationships (user_id, source_type, source_id);
create index idx_rel_user_target on public.relationships (user_id, target_type, target_id);

-- Function 5: enforce ownership on both ends of polymorphic relationships
create or replace function public.enforce_relationship_ownership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  src_ok boolean := false;
  tgt_ok boolean := false;
begin
  if new.source_type = 'item' then
    select exists(select 1 from public.items where id = new.source_id and user_id = new.user_id) into src_ok;
  else
    select exists(select 1 from public.actions where id = new.source_id and user_id = new.user_id) into src_ok;
  end if;

  if new.target_type = 'item' then
    select exists(select 1 from public.items where id = new.target_id and user_id = new.user_id) into tgt_ok;
  else
    select exists(select 1 from public.actions where id = new.target_id and user_id = new.user_id) into tgt_ok;
  end if;

  if not (src_ok and tgt_ok) then
    raise exception 'Relationship endpoints must exist and belong to the same user';
  end if;

  return new;
end;
$$;

create trigger trg_relationships_ownership
  before insert or update on public.relationships
  for each row execute function public.enforce_relationship_ownership();

alter table public.relationships enable row level security;

create policy "rel_select_own" on public.relationships
  for select using ((select auth.uid()) = user_id);
create policy "rel_insert_own" on public.relationships
  for insert with check ((select auth.uid()) = user_id and public.is_active_user());
create policy "rel_delete_own" on public.relationships
  for delete using ((select auth.uid()) = user_id and public.is_active_user());

-- ============================================================================
-- TABLE 7: push_subscriptions
-- ============================================================================
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null check (char_length(endpoint) between 12 and 2048),
  endpoint_sha256 char(64) not null,
  p256dh text not null check (char_length(p256dh) between 80 and 120),
  auth text not null check (char_length(auth) between 20 and 40),
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  known_provider boolean not null default false,
  is_active boolean not null default true,
  failure_count integer not null default 0 check (failure_count >= 0),
  deactivated_reason text,
  last_success_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, endpoint_sha256)
);

create index idx_push_subs_user_active on public.push_subscriptions (user_id) where is_active = true;

-- Function 6: cap active push subscriptions at 10 per user
create or replace function public.enforce_push_subscription_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_active_count integer;
begin
  if new.is_active then
    select count(*) into v_active_count
    from public.push_subscriptions
    where user_id = new.user_id
      and is_active = true
      and id <> coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid);

    if v_active_count >= 10 then
      raise exception 'Maximum of 10 active push subscriptions reached';
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_push_subs_limit
  before insert or update of is_active on public.push_subscriptions
  for each row execute function public.enforce_push_subscription_limit();

create trigger trg_push_subs_updated_at
  before update on public.push_subscriptions
  for each row execute function public.set_updated_at();

alter table public.push_subscriptions enable row level security;

create policy "push_subs_select_own" on public.push_subscriptions
  for select using ((select auth.uid()) = user_id);
create policy "push_subs_insert_own" on public.push_subscriptions
  for insert with check ((select auth.uid()) = user_id and public.is_active_user());
create policy "push_subs_update_own" on public.push_subscriptions
  for update using ((select auth.uid()) = user_id and public.is_active_user())
  with check ((select auth.uid()) = user_id and public.is_active_user());
create policy "push_subs_delete_own" on public.push_subscriptions
  for delete using ((select auth.uid()) = user_id);

-- ============================================================================
-- TABLE 8: notifications
-- ============================================================================
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  action_id uuid not null,
  channel text not null default 'web_push' check (channel in ('web_push', 'in_app', 'email')),
  dedupe_key text not null unique,
  scheduled_for timestamptz not null,
  status text not null default 'scheduled'
    check (status in (
      'scheduled', 'processing', 'retry_pending', 'sent',
      'failed', 'canceled', 'skipped_no_subscription', 'expired_overdue'
    )),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 5),
  next_retry_at timestamptz,
  claim_token uuid,
  lease_until timestamptz,
  locked_by text,
  sent_at timestamptz,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  constraint fk_notifications_action_owner
    foreign key (action_id, user_id) references public.actions (id, user_id) on delete cascade
);

create index idx_notif_scheduled_due on public.notifications (scheduled_for) where status = 'scheduled';
create index idx_notif_retry_due on public.notifications (next_retry_at) where status = 'retry_pending';
create index idx_notif_lease_expired on public.notifications (lease_until) where status = 'processing';
create index idx_notif_action_status on public.notifications (action_id, status);
create index idx_notif_user_created on public.notifications (user_id, created_at desc);

create trigger trg_notifications_updated_at
  before update on public.notifications
  for each row execute function public.set_updated_at();

alter table public.notifications enable row level security;

create policy "notifications_select_own" on public.notifications
  for select using ((select auth.uid()) = user_id);

-- ============================================================================
-- TABLE 9: notification_attempts
-- ============================================================================
create table public.notification_attempts (
  id uuid primary key default gen_random_uuid(),
  notification_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  subscription_id uuid references public.push_subscriptions (id) on delete set null,
  attempt_number integer not null check (attempt_number > 0),
  outcome text not null check (outcome in ('sent', 'ambiguous', 'retryable_error', 'permanent_error', 'gone')),
  http_status integer,
  error_code text,
  created_at timestamptz not null default now(),
  constraint fk_notif_attempts_owner
    foreign key (notification_id, user_id) references public.notifications (id, user_id) on delete cascade
);

create index idx_notif_attempts_notif on public.notification_attempts (notification_id, created_at desc);

alter table public.notification_attempts enable row level security;

create policy "notif_attempts_select_own" on public.notification_attempts
  for select using ((select auth.uid()) = user_id);

-- ============================================================================
-- TABLE 10: activity_logs (zero-PII audit + usage/cost telemetry)
-- ============================================================================
create table public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  entity_type text not null,
  entity_id uuid,
  event_type text not null,
  model_used text,
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  estimated_cost_usd numeric(10, 6) check (estimated_cost_usd is null or estimated_cost_usd >= 0),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index idx_activity_user_created on public.activity_logs (user_id, created_at desc);
create index idx_activity_user_event_created on public.activity_logs (user_id, event_type, created_at desc);

alter table public.activity_logs enable row level security;

create policy "activity_select_own" on public.activity_logs
  for select using ((select auth.uid()) = user_id);

-- ============================================================================
-- TABLE 11: usage_counters (dual OCR capture + optional AI quota)
-- ============================================================================
create table public.usage_counters (
  user_id uuid not null references auth.users (id) on delete cascade,
  period_month date not null,
  captures_used integer not null default 0 check (captures_used >= 0),
  ai_calls_used integer not null default 0 check (ai_calls_used >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, period_month)
);

alter table public.usage_counters enable row level security;

create policy "usage_select_own" on public.usage_counters
  for select using ((select auth.uid()) = user_id);

-- ============================================================================
-- TABLE 12: quota_reservations (prevents arbitrary release / double-release)
-- ============================================================================
create table public.quota_reservations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  item_id uuid not null,
  processing_token uuid not null unique,
  period_month date not null,
  quota_type text not null default 'ocr' check (quota_type in ('ocr', 'ai')),
  status text not null default 'reserved' check (status in ('reserved', 'consumed', 'released')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  constraint fk_quota_res_item_owner
    foreign key (item_id, user_id) references public.items (id, user_id) on delete cascade
);

create index idx_quota_res_status on public.quota_reservations (status, created_at) where status = 'reserved';

alter table public.quota_reservations enable row level security;

create policy "quota_res_select_own" on public.quota_reservations
  for select using ((select auth.uid()) = user_id);

-- ============================================================================
-- TABLE 13: rate_limits (DB-backed serverless limiter; RPC-only)
-- ============================================================================
create table public.rate_limits (
  bucket_key text not null,
  window_start timestamptz not null,
  request_count integer not null default 1 check (request_count >= 0),
  primary key (bucket_key, window_start)
);

create index idx_rate_limits_window on public.rate_limits (window_start);
alter table public.rate_limits enable row level security;

-- ============================================================================
-- TABLE 14: idempotency_keys
-- ============================================================================
create table public.idempotency_keys (
  user_id uuid not null references auth.users (id) on delete cascade,
  scope text not null check (scope in ('upload', 'extract', 'approve', 'push_subscribe')),
  key text not null check (char_length(key) between 8 and 128),
  request_hash char(64) not null,
  status text not null default 'in_progress' check (status in ('in_progress', 'completed')),
  locked_until timestamptz not null default (now() + interval '60 seconds'),
  response_status integer,
  response_body jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  primary key (user_id, scope, key)
);

create index idx_idemp_expires on public.idempotency_keys (expires_at);
alter table public.idempotency_keys enable row level security;

create policy "idemp_select_own" on public.idempotency_keys
  for select using ((select auth.uid()) = user_id);
create policy "idemp_insert_own" on public.idempotency_keys
  for insert with check ((select auth.uid()) = user_id and public.is_active_user());
create policy "idemp_update_own" on public.idempotency_keys
  for update using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- ============================================================================
-- TABLE 15: deletion_requests (recoverable account deletion state machine)
-- ============================================================================
create table public.deletion_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique,
  user_id_hash char(64) not null,
  status text not null default 'requested'
    check (status in ('requested', 'purging_storage', 'purging_db', 'deleting_auth', 'completed', 'failed')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 10,
  storage_files_remaining integer,
  next_retry_at timestamptz not null default now(),
  last_error_code text,
  requested_at timestamptz not null default now(),
  completed_at timestamptz,
  updated_at timestamptz not null default now()
);

create index idx_deletion_pending on public.deletion_requests (next_retry_at)
  where status not in ('completed', 'failed');

create trigger trg_deletion_updated_at
  before update on public.deletion_requests
  for each row execute function public.set_updated_at();

alter table public.deletion_requests enable row level security;

-- ============================================================================
-- TABLE 16: ai_provider_state (DB-backed circuit breaker; service_role ONLY)
-- ============================================================================
create table public.ai_provider_state (
  provider_name text primary key check (char_length(provider_name) between 1 and 64),
  state text not null default 'closed' check (state in ('closed', 'open', 'half_open')),
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  open_until timestamptz,
  last_error_code text,
  last_success_at timestamptz,
  updated_at timestamptz not null default now()
);

create trigger trg_ai_provider_state_updated_at
  before update on public.ai_provider_state
  for each row execute function public.set_updated_at();

alter table public.ai_provider_state enable row level security;

-- ============================================================================
-- AUTHENTICATED RPCs (Functions 7–11)
-- ============================================================================

-- Function 7: self-scoped rate limiter (no victim spoofing)
create or replace function public.check_my_rate_limit(p_scope text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_max integer;
  v_win_sec integer := 60;
  v_window timestamptz;
  v_count integer;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;

  v_max := case p_scope
    when 'upload' then 10
    when 'extract' then 5
    when 'approve' then 30
    when 'push_subscribe' then 10
    when 'export' then 3
    else null
  end;

  if v_max is null then raise exception 'Invalid rate limit scope'; end if;

  v_window := to_timestamp(floor(extract(epoch from now()) / v_win_sec) * v_win_sec);

  insert into public.rate_limits (bucket_key, window_start, request_count)
  values (v_uid::text || ':' || p_scope, v_window, 1)
  on conflict (bucket_key, window_start)
  do update set request_count = public.rate_limits.request_count + 1
  returning request_count into v_count;

  return v_count <= v_max;
end;
$$;

revoke execute on function public.check_my_rate_limit(text) from public, anon;
grant execute on function public.check_my_rate_limit(text) to authenticated;

-- Function 8: record explicit external AI consent
create or replace function public.record_ai_consent(p_version text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;

  update public.profiles
  set ai_consent_at = now(),
      ai_consent_version = left(trim(p_version), 40),
      ai_consent_withdrawn_at = null
  where id = v_uid and account_status = 'active';

  insert into public.activity_logs (user_id, entity_type, entity_id, event_type, metadata)
  values (v_uid, 'profile', v_uid, 'consent.ai_granted', jsonb_build_object('version', left(trim(p_version), 40)));
end;
$$;

revoke execute on function public.record_ai_consent(text) from public, anon;
grant execute on function public.record_ai_consent(text) to authenticated;

-- Function 9: withdraw external AI consent (OCR & reminders remain active!)
create or replace function public.withdraw_ai_consent()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;

  update public.profiles
  set ai_consent_withdrawn_at = now()
  where id = v_uid and account_status = 'active';

  insert into public.activity_logs (user_id, entity_type, entity_id, event_type)
  values (v_uid, 'profile', v_uid, 'consent.ai_withdrawn');
end;
$$;

revoke execute on function public.withdraw_ai_consent() from public, anon;
grant execute on function public.withdraw_ai_consent() to authenticated;

-- Function 10: approve or reschedule action with monotonic schedule_version
create or replace function public.approve_action_and_schedule(
  p_action_id uuid,
  p_title text,
  p_description text,
  p_remind_at timestamptz,
  p_due_at timestamptz default null
)
returns public.actions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_action public.actions;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;

  update public.actions
  set title = coalesce(nullif(left(trim(p_title), 200), ''), title),
      description = left(p_description, 2000),
      remind_at = p_remind_at,
      due_at = coalesce(p_due_at, due_at),
      status = 'pending',
      schedule_version = schedule_version + 1,
      approved_at = coalesce(approved_at, now()),
      updated_at = now()
  where id = p_action_id
    and user_id = v_uid
    and status in ('suggested', 'pending', 'snoozed')
    and public.is_active_user()
  returning * into v_action;

  if v_action.id is null then
    raise exception 'Action not found or cannot be approved in its current state';
  end if;

  update public.notifications
  set status = 'canceled', claim_token = null, lease_until = null, updated_at = now()
  where action_id = v_action.id
    and user_id = v_uid
    and status in ('scheduled', 'retry_pending', 'processing');

  if p_remind_at is not null then
    insert into public.notifications (user_id, action_id, channel, dedupe_key, scheduled_for, status)
    values (
      v_uid,
      v_action.id,
      'web_push',
      v_action.id::text || ':v' || v_action.schedule_version::text,
      p_remind_at,
      'scheduled'
    )
    on conflict (dedupe_key) do nothing;
  end if;

  insert into public.activity_logs (user_id, entity_type, entity_id, event_type)
  values (v_uid, 'action', v_action.id, 'action.scheduled');

  return v_action;
end;
$$;

revoke execute on function public.approve_action_and_schedule(uuid, text, text, timestamptz, timestamptz) from public, anon;
grant execute on function public.approve_action_and_schedule(uuid, text, text, timestamptz, timestamptz) to authenticated;

-- Function 11: complete, dismiss, or reschedule action atomically
create or replace function public.transition_action(
  p_action_id uuid,
  p_new_status text,
  p_remind_at timestamptz default null
)
returns public.actions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_action public.actions;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if p_new_status not in ('completed', 'dismissed', 'pending') then
    raise exception 'Invalid status transition';
  end if;

  update public.actions
  set status = p_new_status,
      completed_at = case when p_new_status = 'completed' then now() else null end,
      remind_at = case when p_new_status = 'pending' then coalesce(p_remind_at, remind_at) else remind_at end,
      schedule_version = case when p_new_status = 'pending' and p_remind_at is not null then schedule_version + 1 else schedule_version end,
      updated_at = now()
  where id = p_action_id and user_id = v_uid and public.is_active_user()
  returning * into v_action;

  if v_action.id is null then raise exception 'Action not found'; end if;

  update public.notifications
  set status = 'canceled', claim_token = null, lease_until = null, updated_at = now()
  where action_id = v_action.id and user_id = v_uid and status in ('scheduled', 'retry_pending', 'processing');

  if p_new_status = 'pending' and p_remind_at is not null then
    insert into public.notifications (user_id, action_id, channel, dedupe_key, scheduled_for, status)
    values (
      v_uid, v_action.id, 'web_push',
      v_action.id::text || ':v' || v_action.schedule_version::text,
      p_remind_at, 'scheduled'
    );
  end if;

  return v_action;
end;
$$;

revoke execute on function public.transition_action(uuid, text, timestamptz) from public, anon;
grant execute on function public.transition_action(uuid, text, timestamptz) to authenticated;

-- ============================================================================
-- SERVICE_ROLE RPCs (Functions 12–16 — server-only, never callable by clients)
-- ============================================================================

-- Function 12: fenced extraction claim + atomic dual quota ('ocr' | 'ai')
create or replace function public.begin_item_extraction(
  p_user_id uuid,
  p_item_id uuid,
  p_processing_token uuid,
  p_lease_seconds integer default 90,
  p_quota_type text default 'ai'
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_capture_limit integer;
  v_ai_limit integer;
  v_month date := public.utc_month_start(now());
  v_claimed uuid;
  v_used integer;
begin
  if p_quota_type not in ('ocr', 'ai') then
    raise exception 'Invalid quota type';
  end if;

  select monthly_capture_limit, monthly_ai_limit
    into v_capture_limit, v_ai_limit
  from public.profiles
  where id = p_user_id and account_status = 'active'
  for share;

  if v_capture_limit is null then return 'not_found'; end if;

  update public.items
  set status = 'processing',
      processing_token = p_processing_token,
      processing_started_at = now(),
      processing_lease_until = now() + make_interval(secs => greatest(30, least(p_lease_seconds, 180))),
      processing_attempts = processing_attempts + 1,
      error_code = null,
      error_message = null
  where id = p_item_id
    and user_id = p_user_id
    and (
      status in ('uploaded', 'failed', 'extracted', 'needs_clarification')
      or (status = 'processing' and processing_lease_until < now())
    )
  returning id into v_claimed;

  if v_claimed is null then
    if exists (select 1 from public.items where id = p_item_id and user_id = p_user_id) then
      return 'already_processing';
    end if;
    return 'not_found';
  end if;

  if p_quota_type = 'ai' then
    insert into public.usage_counters (user_id, period_month, ai_calls_used)
    values (p_user_id, v_month, 1)
    on conflict (user_id, period_month)
    do update set
      ai_calls_used = public.usage_counters.ai_calls_used + 1,
      updated_at = now()
    where public.usage_counters.ai_calls_used < v_ai_limit
    returning ai_calls_used into v_used;
  else
    insert into public.usage_counters (user_id, period_month, captures_used)
    values (p_user_id, v_month, 1)
    on conflict (user_id, period_month)
    do update set
      captures_used = public.usage_counters.captures_used + 1,
      updated_at = now()
    where public.usage_counters.captures_used < v_capture_limit
    returning captures_used into v_used;
  end if;

  if v_used is null then
    update public.items
    set status = 'failed',
        processing_token = null,
        processing_lease_until = null,
        error_code = 'quota_exceeded',
        error_message = case when p_quota_type = 'ai' then 'Monthly AI enhancement limit reached.' else 'Monthly capture limit reached.' end
    where id = p_item_id and user_id = p_user_id and processing_token = p_processing_token;
    return 'quota_exceeded';
  end if;

  insert into public.quota_reservations (user_id, item_id, processing_token, period_month, quota_type, status)
  values (p_user_id, p_item_id, p_processing_token, v_month, p_quota_type, 'reserved');

  return 'ok';
end;
$$;

revoke execute on function public.begin_item_extraction(uuid, uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.begin_item_extraction(uuid, uuid, uuid, integer, text) to service_role;

-- Function 13: fenced failure handler & safe reservation release
create or replace function public.fail_item_extraction(
  p_user_id uuid,
  p_item_id uuid,
  p_processing_token uuid,
  p_error_code text,
  p_error_message text,
  p_release_quota boolean default true
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_res public.quota_reservations;
begin
  update public.items
  set status = 'failed',
      processing_token = null,
      processing_lease_until = null,
      error_code = left(p_error_code, 64),
      error_message = left(p_error_message, 300)
  where id = p_item_id and user_id = p_user_id and processing_token = p_processing_token;

  if not found then return false; end if;

  if p_release_quota then
    update public.quota_reservations
    set status = 'released', resolved_at = now()
    where user_id = p_user_id
      and item_id = p_item_id
      and processing_token = p_processing_token
      and status = 'reserved'
    returning * into v_res;

    if v_res.id is not null then
      if v_res.quota_type = 'ai' then
        update public.usage_counters
        set ai_calls_used = greatest(0, ai_calls_used - 1), updated_at = now()
        where user_id = p_user_id and period_month = v_res.period_month;
      else
        update public.usage_counters
        set captures_used = greatest(0, captures_used - 1), updated_at = now()
        where user_id = p_user_id and period_month = v_res.period_month;
      end if;
    end if;
  else
    update public.quota_reservations
    set status = 'consumed', resolved_at = now()
    where user_id = p_user_id and item_id = p_item_id and processing_token = p_processing_token and status = 'reserved';
  end if;

  insert into public.activity_logs (user_id, entity_type, entity_id, event_type, metadata)
  values (p_user_id, 'item', p_item_id, 'extraction.failed', jsonb_build_object('error_code', left(p_error_code, 64)));

  return true;
end;
$$;

revoke execute on function public.fail_item_extraction(uuid, uuid, uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.fail_item_extraction(uuid, uuid, uuid, text, text, boolean) to service_role;

-- Function 14: fenced transactional save_extraction_result
create or replace function public.save_extraction_result(
  p_user_id uuid,
  p_item_id uuid,
  p_processing_token uuid,
  p_item_title text,
  p_item_status text,
  p_extracted jsonb,
  p_suggested_actions jsonb,
  p_extraction_engine text,
  p_model_used text,
  p_prompt_tokens integer,
  p_output_tokens integer,
  p_estimated_cost_usd numeric
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action jsonb;
  v_action_id uuid;
begin
  if p_item_status not in ('extracted', 'needs_clarification') then
    raise exception 'Invalid extraction status';
  end if;
  if p_extraction_engine not in ('deterministic_ocr', 'ai_provider', 'hybrid_ocr_ai', 'manual') then
    raise exception 'Invalid extraction engine';
  end if;

  update public.items
  set status = p_item_status,
      title = coalesce(nullif(left(trim(p_item_title), 200), ''), title),
      processing_token = null,
      processing_lease_until = null,
      error_code = null,
      error_message = null
  where id = p_item_id and user_id = p_user_id and processing_token = p_processing_token;

  if not found then return false; end if;

  update public.quota_reservations
  set status = 'consumed', resolved_at = now()
  where user_id = p_user_id
    and item_id = p_item_id
    and processing_token = p_processing_token
    and status = 'reserved';

  insert into public.extracted_data (
    item_id, user_id, category, summary, sender_or_vendor, reference_number,
    document_date, due_date, renewal_date, amount, currency, location,
    people, required_documents, important_instructions, field_metadata,
    extraction_engine, ocr_verifier_name, is_readable, document_detected,
    needs_clarification, clarification_questions, schema_version, prompt_version, model_used
  ) values (
    p_item_id, p_user_id,
    coalesce(p_extracted ->> 'category', 'other'),
    coalesce(p_extracted ->> 'summary', 'No summary available.'),
    p_extracted ->> 'sender_or_vendor',
    p_extracted ->> 'reference_number',
    nullif(p_extracted ->> 'document_date', '')::date,
    nullif(p_extracted ->> 'due_date', '')::date,
    nullif(p_extracted ->> 'renewal_date', '')::date,
    nullif(p_extracted ->> 'amount', '')::numeric(14,2),
    coalesce(nullif(p_extracted ->> 'currency', ''), 'INR'),
    p_extracted ->> 'location',
    coalesce(p_extracted -> 'people', '[]'::jsonb),
    coalesce(p_extracted -> 'required_documents', '[]'::jsonb),
    coalesce(p_extracted -> 'important_instructions', '[]'::jsonb),
    coalesce(p_extracted -> 'field_metadata', '{}'::jsonb),
    p_extraction_engine,
    coalesce(p_extracted ->> 'ocr_verifier_name', 'tesseract-client'),
    coalesce((p_extracted ->> 'is_readable')::boolean, true),
    coalesce((p_extracted ->> 'document_detected')::boolean, true),
    coalesce((p_extracted ->> 'needs_clarification')::boolean, false),
    coalesce(p_extracted -> 'clarification_questions', '[]'::jsonb),
    coalesce((p_extracted ->> 'schema_version')::integer, 3),
    p_extracted ->> 'prompt_version',
    p_model_used
  )
  on conflict (item_id) do update set
    category = excluded.category,
    summary = excluded.summary,
    sender_or_vendor = excluded.sender_or_vendor,
    reference_number = excluded.reference_number,
    document_date = excluded.document_date,
    due_date = excluded.due_date,
    renewal_date = excluded.renewal_date,
    amount = excluded.amount,
    currency = excluded.currency,
    location = excluded.location,
    people = excluded.people,
    required_documents = excluded.required_documents,
    important_instructions = excluded.important_instructions,
    field_metadata = excluded.field_metadata,
    extraction_engine = excluded.extraction_engine,
    ocr_verifier_name = excluded.ocr_verifier_name,
    is_readable = excluded.is_readable,
    document_detected = excluded.document_detected,
    needs_clarification = excluded.needs_clarification,
    clarification_questions = excluded.clarification_questions,
    schema_version = excluded.schema_version,
    prompt_version = excluded.prompt_version,
    model_used = excluded.model_used,
    updated_at = now();

  delete from public.actions
  where user_id = p_user_id and source_item_id = p_item_id and status = 'suggested';

  for v_action in select * from jsonb_array_elements(coalesce(p_suggested_actions, '[]'::jsonb))
  loop
    insert into public.actions (
      user_id, source_item_id, suggestion_key, action_type, title, description,
      status, priority, due_at, remind_at
    ) values (
      p_user_id, p_item_id,
      v_action ->> 'suggestion_key',
      coalesce(v_action ->> 'action_type', 'reminder'),
      left(coalesce(v_action ->> 'title', 'Follow up'), 200),
      left(v_action ->> 'description', 2000),
      'suggested',
      coalesce(v_action ->> 'priority', 'normal'),
      nullif(v_action ->> 'due_at', '')::timestamptz,
      nullif(v_action ->> 'remind_at', '')::timestamptz
    )
    on conflict do nothing
    returning id into v_action_id;

    if v_action_id is not null then
      insert into public.relationships (user_id, source_type, source_id, target_type, target_id, relation_type)
      values (p_user_id, 'item', p_item_id, 'action', v_action_id, 'generates')
      on conflict do nothing;
    end if;
  end loop;

  insert into public.activity_logs (
    user_id, entity_type, entity_id, event_type, model_used,
    input_tokens, output_tokens, estimated_cost_usd, metadata
  ) values (
    p_user_id, 'item', p_item_id, 'extraction.completed', p_model_used,
    p_prompt_tokens, p_output_tokens, p_estimated_cost_usd,
    jsonb_build_object('engine', p_extraction_engine)
  );

  return true;
end;
$$;

revoke execute on function public.save_extraction_result(uuid, uuid, uuid, text, text, jsonb, jsonb, text, text, integer, integer, numeric) from public, anon, authenticated;
grant execute on function public.save_extraction_result(uuid, uuid, uuid, text, text, jsonb, jsonb, text, text, integer, integer, numeric) to service_role;

-- Function 15: claim due notifications with stale expiry & pending check
create or replace function public.claim_due_notifications(
  p_batch_size integer default 25,
  p_worker_id text default 'dispatch',
  p_lease_seconds integer default 120
)
returns table (
  id uuid,
  user_id uuid,
  action_id uuid,
  claim_token uuid,
  attempt_count integer,
  max_attempts integer,
  scheduled_for timestamptz,
  action_title text,
  action_type text,
  is_delayed boolean
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.notifications
  set status = 'expired_overdue', claim_token = null, lease_until = null, last_error_code = 'overdue_24h', updated_at = now()
  where status in ('scheduled', 'retry_pending')
    and scheduled_for < now() - interval '24 hours';

  update public.notifications n
  set status = 'canceled', claim_token = null, lease_until = null, updated_at = now()
  from public.actions a
  where n.action_id = a.id
    and n.user_id = a.user_id
    and n.status in ('scheduled', 'retry_pending')
    and a.status <> 'pending';

  return query
  with candidates as (
    select n.id
    from public.notifications n
    join public.actions a on a.id = n.action_id and a.user_id = n.user_id and a.status = 'pending'
    join public.profiles p on p.id = n.user_id and p.account_status = 'active'
    where (
      (n.status = 'scheduled' and n.scheduled_for <= now())
      or (n.status = 'retry_pending' and n.next_retry_at <= now())
      or (n.status = 'processing' and n.lease_until < now())
    )
    order by coalesce(n.next_retry_at, n.scheduled_for) asc
    limit greatest(1, least(p_batch_size, 100))
    for update of n skip locked
  ),
  claimed as (
    update public.notifications n
    set status = 'processing',
        claim_token = gen_random_uuid(),
        attempt_count = n.attempt_count + 1,
        lease_until = now() + make_interval(secs => greatest(30, least(p_lease_seconds, 300))),
        locked_by = left(p_worker_id, 64),
        updated_at = now()
    from candidates c
    where n.id = c.id
    returning n.id, n.user_id, n.action_id, n.claim_token, n.attempt_count, n.max_attempts, n.scheduled_for
  )
  select
    cl.id, cl.user_id, cl.action_id, cl.claim_token, cl.attempt_count, cl.max_attempts,
    cl.scheduled_for, a.title as action_title, a.action_type,
    (now() - cl.scheduled_for > interval '15 minutes') as is_delayed
  from claimed cl
  join public.actions a on a.id = cl.action_id and a.user_id = cl.user_id;
end;
$$;

revoke execute on function public.claim_due_notifications(integer, text, integer) from public, anon, authenticated;
grant execute on function public.claim_due_notifications(integer, text, integer) to service_role;

-- Function 16: fenced notification completion helper
create or replace function public.finalize_notification_delivery(
  p_notification_id uuid,
  p_claim_token uuid,
  p_status text,
  p_next_retry_at timestamptz default null,
  p_error_code text default null
)
returns boolean
language sql
security definer
set search_path = ''
as $$
  update public.notifications
  set status = p_status,
      claim_token = null,
      lease_until = null,
      next_retry_at = case when p_status = 'retry_pending' then p_next_retry_at else null end,
      sent_at = case when p_status = 'sent' then now() else sent_at end,
      last_error_code = left(p_error_code, 64),
      updated_at = now()
  where id = p_notification_id
    and claim_token = p_claim_token
    and p_status in ('sent', 'retry_pending', 'failed', 'skipped_no_subscription')
  returning true;
$$;

revoke execute on function public.finalize_notification_delivery(uuid, uuid, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.finalize_notification_delivery(uuid, uuid, text, timestamptz, text) to service_role;

-- ============================================================================
-- STORAGE: private bucket 'captures' + active-user RLS
-- ============================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('captures', 'captures', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy "captures_select_own" on storage.objects
  for select using (
    bucket_id = 'captures' and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "captures_insert_own" on storage.objects
  for insert with check (
    bucket_id = 'captures'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.is_active_user()
  );

create policy "captures_delete_own" on storage.objects
  for delete using (
    bucket_id = 'captures' and (storage.foldername(name))[1] = (select auth.uid())::text
  );
