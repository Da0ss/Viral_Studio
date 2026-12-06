-- Billing: Free / Pro / Studio plans with a monthly generation budget.
--   Free   — 3 generations and at most $1 of provider cost per calendar month (UTC).
--   Pro    — $5 of provider cost per paid period, $10/month (Stripe) or KZT via Kaspi.
--   Studio — $10 of provider cost per paid period, $20/month.
-- Card payments come from Stripe webhooks (service_role). Kaspi payments are manual:
-- the user creates a request with a reference code and an operator approves it.
-- The generation entry point checks the plan under the existing per-user budget lock.
set local lock_timeout = '5s';

create table private.billing_plans (
  plan text primary key check (plan in ('free','pro','studio')),
  monthly_budget_micro_usd bigint not null check (monthly_budget_micro_usd between 0 and 1000000000),
  monthly_generation_limit integer check (monthly_generation_limit is null or monthly_generation_limit between 1 and 100000),
  price_usd_cents integer not null check (price_usd_cents between 0 and 1000000),
  price_kzt integer not null check (price_kzt between 0 and 100000000),
  updated_at timestamptz not null default clock_timestamp()
);
alter table private.billing_plans enable row level security;
revoke all on private.billing_plans from public, anon, authenticated;
grant select, insert, update, delete on private.billing_plans to service_role;
insert into private.billing_plans(plan, monthly_budget_micro_usd, monthly_generation_limit, price_usd_cents, price_kzt) values
  ('free', 1000000, 3, 0, 0),
  ('pro', 5000000, null, 1000, 5000),
  ('studio', 10000000, null, 2000, 10000);

-- One current subscription row per user. Private: written and read only through the functions below.
create table private.billing_subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null check (plan in ('pro','studio')),
  provider text not null check (provider in ('stripe','kaspi')),
  status text not null check (status in ('active','trialing','past_due','canceled','incomplete','incomplete_expired','unpaid','paused')),
  provider_customer_id text check (provider_customer_id is null or provider_customer_id ~ '^cus_[A-Za-z0-9]{1,100}$'),
  provider_subscription_id text not null check (provider_subscription_id ~ '^[A-Za-z0-9_-]{1,120}$'),
  current_period_start timestamptz not null,
  current_period_end timestamptz not null,
  cancel_at_period_end boolean not null default false,
  provider_event_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint billing_subscriptions_period_check check (current_period_end > current_period_start),
  constraint billing_subscriptions_stripe_customer_check check (provider <> 'stripe' or provider_customer_id is not null)
);
alter table private.billing_subscriptions enable row level security;
revoke all on private.billing_subscriptions from public, anon, authenticated;
grant select, insert, update, delete on private.billing_subscriptions to service_role;

-- Kaspi (manual) payment requests.
create table private.billing_manual_requests (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique check (reference ~ '^VS-[0-9A-F]{6}$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  user_email text check (user_email is null or char_length(user_email) <= 320),
  plan text not null check (plan in ('pro','studio')),
  amount_kzt integer not null check (amount_kzt between 1 and 100000000),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default clock_timestamp(),
  decided_at timestamptz,
  decided_by text check (decided_by is null or char_length(decided_by) <= 320),
  constraint billing_manual_requests_decision_check check ((status = 'pending') = (decided_at is null))
);
create unique index billing_manual_requests_one_pending on private.billing_manual_requests(user_id) where status = 'pending';
create index billing_manual_requests_user_idx on private.billing_manual_requests(user_id, created_at desc);
create index billing_manual_requests_pending_idx on private.billing_manual_requests(created_at) where status = 'pending';
alter table private.billing_manual_requests enable row level security;
revoke all on private.billing_manual_requests from public, anon, authenticated;
grant select, insert, update, delete on private.billing_manual_requests to service_role;

-- Monthly usage is counted from generation_jobs; this keeps that lookup cheap.
create index generation_jobs_requester_created_idx on public.generation_jobs(requested_by, created_at);

-- The plan in force right now: an active paid period, otherwise Free for the UTC month.
create function private.billing_current_plan(target_user uuid)
returns table(plan text, source text, period_start timestamptz, period_end timestamptz,
  budget_micro_usd bigint, generation_limit integer)
language sql stable security definer set search_path = '' as $$
  with paid as (
    select s.plan, s.provider, s.current_period_start, s.current_period_end
    from private.billing_subscriptions s
    where s.user_id = target_user and s.status in ('active','trialing')
      and s.current_period_start <= clock_timestamp() and s.current_period_end > clock_timestamp()
  ), month as (
    select (pg_catalog.date_trunc('month', clock_timestamp() at time zone 'UTC') at time zone 'UTC') as starts
  )
  select p.plan, coalesce(paid.provider, 'free'),
    coalesce(paid.current_period_start, month.starts),
    coalesce(paid.current_period_end, month.starts + interval '1 month'),
    p.monthly_budget_micro_usd, p.monthly_generation_limit
  from month left join paid on true
  join private.billing_plans p on p.plan = coalesce(paid.plan, 'free');
$$;
revoke all on function private.billing_current_plan(uuid) from public, anon, authenticated;

-- Failed or cancelled jobs are settled with a zero charge, so they do not count.
create function private.billing_period_usage(target_user uuid, since timestamptz)
returns table(generations integer, used_micro_usd bigint)
language sql stable security definer set search_path = '' as $$
  select count(*)::integer, coalesce(sum(j.reservation_micro_usd + j.charged_micro_usd), 0)::bigint
  from public.generation_jobs j
  where j.requested_by = target_user and j.created_at >= since
    and (j.reservation_micro_usd > 0 or j.charged_micro_usd > 0);
$$;
revoke all on function private.billing_period_usage(uuid, timestamptz) from public, anon, authenticated;

-- What the signed-in user sees on the pricing page.
create function private.get_my_billing_status()
returns table(plan text, source text, period_start timestamptz, period_end timestamptz,
  budget_micro_usd bigint, generation_limit integer, generations_used integer, used_micro_usd bigint,
  subscription_status text, cancel_at_period_end boolean, pending_reference text, pending_plan text, pending_amount_kzt integer)
language plpgsql stable security definer set search_path = '' as $$
declare caller uuid := (select auth.uid()); current_plan record; usage record; sub private.billing_subscriptions; pending private.billing_manual_requests;
begin
  if caller is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into current_plan from private.billing_current_plan(caller);
  select * into usage from private.billing_period_usage(caller, current_plan.period_start);
  select * into sub from private.billing_subscriptions s where s.user_id = caller;
  select * into pending from private.billing_manual_requests r where r.user_id = caller and r.status = 'pending';
  return query select current_plan.plan, current_plan.source, current_plan.period_start, current_plan.period_end,
    current_plan.budget_micro_usd, current_plan.generation_limit, usage.generations, usage.used_micro_usd,
    sub.status, coalesce(sub.cancel_at_period_end, false), pending.reference, pending.plan, pending.amount_kzt;
end $$;
revoke all on function private.get_my_billing_status() from public, anon;
grant execute on function private.get_my_billing_status() to authenticated;

create function public.get_my_billing_status()
returns table(plan text, source text, period_start timestamptz, period_end timestamptz,
  budget_micro_usd bigint, generation_limit integer, generations_used integer, used_micro_usd bigint,
  subscription_status text, cancel_at_period_end boolean, pending_reference text, pending_plan text, pending_amount_kzt integer)
language sql stable security invoker set search_path = '' as $$
  select * from private.get_my_billing_status();
$$;
revoke all on function public.get_my_billing_status() from public, anon;
grant execute on function public.get_my_billing_status() to authenticated;

-- Kaspi: create (or reuse) the caller's pending request. A new plan replaces the pending one.
create function private.create_manual_payment_request(requested_plan text)
returns table(reference text, plan text, amount_kzt integer)
language plpgsql volatile security definer set search_path = '' as $$
declare caller uuid := (select auth.uid()); price integer; existing private.billing_manual_requests; created private.billing_manual_requests;
  caller_email text; code text;
begin
  if caller is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if requested_plan is null or requested_plan not in ('pro','studio') then raise exception 'Invalid billing plan' using errcode = '22023'; end if;
  select p.price_kzt into price from private.billing_plans p where p.plan = requested_plan;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('billing-manual:' || caller::text, 0));
  select * into existing from private.billing_manual_requests r where r.user_id = caller and r.status = 'pending' for update;
  if found then
    if existing.plan <> requested_plan then
      update private.billing_manual_requests r set plan = requested_plan, amount_kzt = price where r.id = existing.id returning * into existing;
    end if;
    return query select existing.reference, existing.plan, existing.amount_kzt; return;
  end if;
  select u.email into caller_email from auth.users u where u.id = caller;
  for attempt in 1..5 loop
    code := 'VS-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(gen_random_uuid()::text, '-', ''), 1, 6));
    begin
      insert into private.billing_manual_requests(reference, user_id, user_email, plan, amount_kzt)
        values (code, caller, pg_catalog.left(caller_email, 320), requested_plan, price) returning * into created;
      return query select created.reference, created.plan, created.amount_kzt; return;
    exception when unique_violation then
      if exists (select 1 from private.billing_manual_requests r where r.user_id = caller and r.status = 'pending') then raise; end if;
    end;
  end loop;
  raise exception 'Could not allocate payment reference' using errcode = 'P0001';
end $$;
revoke all on function private.create_manual_payment_request(text) from public, anon;
grant execute on function private.create_manual_payment_request(text) to authenticated;

create function public.create_manual_payment_request(requested_plan text)
returns table(reference text, plan text, amount_kzt integer)
language sql volatile security invoker set search_path = '' as $$
  select * from private.create_manual_payment_request(requested_plan);
$$;
revoke all on function public.create_manual_payment_request(text) from public, anon;
grant execute on function public.create_manual_payment_request(text) to authenticated;

-- Operator approves a Kaspi request: one paid month, extended if the same plan is still running.
create function public.billing_approve_manual_request(target_request uuid, operator text)
returns table(user_id uuid, plan text, period_end timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
declare req private.billing_manual_requests; sub private.billing_subscriptions; starts timestamptz := clock_timestamp(); ends timestamptz;
begin
  if operator is null or char_length(operator) not between 1 and 320 then raise exception 'Operator required' using errcode = '22023'; end if;
  select * into req from private.billing_manual_requests r where r.id = target_request for update;
  if not found or req.status <> 'pending' then raise exception 'Payment request is not pending' using errcode = 'P0002'; end if;
  select * into sub from private.billing_subscriptions s where s.user_id = req.user_id for update;
  if found and sub.provider = 'stripe' and sub.status in ('active','trialing','past_due') and sub.current_period_end > clock_timestamp() then
    raise exception 'User has an active card subscription' using errcode = 'P0001';
  end if;
  if found and sub.provider = 'kaspi' and sub.status = 'active' and sub.plan = req.plan and sub.current_period_end > clock_timestamp() then
    starts := sub.current_period_start; ends := sub.current_period_end + interval '1 month';
  else
    ends := starts + interval '1 month';
  end if;
  insert into private.billing_subscriptions as s(user_id, plan, provider, status, provider_customer_id, provider_subscription_id,
      current_period_start, current_period_end, cancel_at_period_end, provider_event_at)
    values (req.user_id, req.plan, 'kaspi', 'active', null, 'kaspi-' || req.reference, starts, ends, true, clock_timestamp())
    on conflict on constraint billing_subscriptions_pkey do update set plan = excluded.plan, provider = 'kaspi', status = 'active',
      provider_customer_id = null, provider_subscription_id = excluded.provider_subscription_id,
      current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
      cancel_at_period_end = true, provider_event_at = excluded.provider_event_at, updated_at = clock_timestamp();
  update private.billing_manual_requests r set status = 'approved', decided_at = clock_timestamp(), decided_by = operator where r.id = req.id;
  return query select req.user_id, req.plan, ends;
end $$;
revoke all on function public.billing_approve_manual_request(uuid, text) from public, anon, authenticated;
grant execute on function public.billing_approve_manual_request(uuid, text) to service_role;

create function public.billing_reject_manual_request(target_request uuid, operator text)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  if operator is null or char_length(operator) not between 1 and 320 then raise exception 'Operator required' using errcode = '22023'; end if;
  update private.billing_manual_requests r set status = 'rejected', decided_at = clock_timestamp(), decided_by = operator
    where r.id = target_request and r.status = 'pending';
  return found;
end $$;
revoke all on function public.billing_reject_manual_request(uuid, text) from public, anon, authenticated;
grant execute on function public.billing_reject_manual_request(uuid, text) to service_role;

-- Stripe webhook state. Older events never overwrite newer ones; a different subscription
-- replaces the stored one only when it is active, so a late event for an old one is ignored.
create function public.billing_apply_stripe_subscription(target_user uuid, plan text, status text,
  customer_id text, subscription_id text, period_start timestamptz, period_end timestamptz,
  cancel_at_period_end boolean, event_at timestamptz)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare changed integer;
begin
  if target_user is null or event_at is null then raise exception 'Invalid subscription event' using errcode = '22023'; end if;
  if not exists (select 1 from auth.users u where u.id = target_user) then raise exception 'Unknown user' using errcode = 'P0002'; end if;
  insert into private.billing_subscriptions as s(user_id, plan, provider, status, provider_customer_id, provider_subscription_id,
      current_period_start, current_period_end, cancel_at_period_end, provider_event_at)
    values (target_user, billing_apply_stripe_subscription.plan, 'stripe', billing_apply_stripe_subscription.status, customer_id, subscription_id,
      period_start, period_end, coalesce(billing_apply_stripe_subscription.cancel_at_period_end, false), event_at)
    on conflict on constraint billing_subscriptions_pkey do update set plan = excluded.plan, provider = 'stripe', status = excluded.status,
      provider_customer_id = excluded.provider_customer_id, provider_subscription_id = excluded.provider_subscription_id,
      current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
      cancel_at_period_end = excluded.cancel_at_period_end, provider_event_at = excluded.provider_event_at, updated_at = clock_timestamp()
    where (s.provider_subscription_id = excluded.provider_subscription_id and s.provider_event_at <= excluded.provider_event_at)
      or (s.provider_subscription_id <> excluded.provider_subscription_id and excluded.status in ('active','trialing'));
  get diagnostics changed = row_count;
  return changed = 1;
end $$;
revoke all on function public.billing_apply_stripe_subscription(uuid, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.billing_apply_stripe_subscription(uuid, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz) to service_role;

-- Create a generation: unchanged from 20261118090000 except for the plan check, which runs
-- after the per-user budget rows are locked so concurrent requests cannot both pass it.
create or replace function private.create_generation_job_internal(target_project uuid, request_key uuid, generation_prompt text, model_key text)
returns table(job_id uuid, job_status public.generation_status, was_reused boolean)
language plpgsql volatile security definer set search_path = '' as $$
declare caller uuid := (select auth.uid()); existing public.generation_jobs; policy private.generation_budget_settings;
  model_row private.generation_models;
  day_key date := (clock_timestamp() at time zone 'UTC')::date; global_bucket constant uuid := '00000000-0000-0000-0000-000000000000';
  used_global bigint; used_user bigint; created_job public.generation_jobs; quota_bytes bigint; media_used bigint; normalized_prompt text := trim(generation_prompt);
  reserve_micro_usd bigint; billing record; period_usage record;
begin
  if caller is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if request_key is null or generation_prompt is null or char_length(normalized_prompt) not between 10 and 2000 then
    raise exception 'Invalid generation request' using errcode='22023';
  end if;
  if not exists (
    select 1 from public.project_members m join public.projects p on p.id=m.project_id
      join public.organization_members om on om.organization_id=p.organization_id and om.user_id=m.user_id
    where m.project_id=target_project and m.user_id=caller and m.role in ('owner','editor')
  ) then raise exception 'Project generation forbidden' using errcode='42501'; end if;
  select * into existing from public.generation_jobs j where j.requested_by=caller and j.client_request_id=request_key for update;
  if found then
    if existing.project_id<>target_project or existing.input->>'prompt'<>normalized_prompt
      or existing.model is distinct from create_generation_job_internal.model_key then raise exception 'Idempotency key conflict' using errcode='23505'; end if;
    return query select existing.id,existing.status,true; return;
  end if;
  select * into model_row from private.generation_models gm where gm.model_key=create_generation_job_internal.model_key for share;
  if not found or not model_row.enabled or model_row.cost_micro_usd is null then
    raise exception 'Generation model unavailable' using errcode='22023';
  end if;
  reserve_micro_usd := model_row.cost_micro_usd;
  select * into policy from private.generation_budget_settings where singleton;
  insert into private.generation_budget_daily(usage_day,bucket_user) values(day_key,global_bucket),(day_key,caller) on conflict do nothing;
  perform 1 from private.generation_budget_daily b where b.usage_day=day_key and b.bucket_user in (global_bucket,caller) order by b.bucket_user for update;
  select * into billing from private.billing_current_plan(caller);
  select * into period_usage from private.billing_period_usage(caller, billing.period_start);
  if billing.generation_limit is not null and period_usage.generations>=billing.generation_limit then
    raise exception 'Plan generation limit reached' using errcode='P0001';
  end if;
  if period_usage.used_micro_usd+reserve_micro_usd>billing.budget_micro_usd then
    raise exception 'Plan monthly budget used up' using errcode='P0001';
  end if;
  select reserved_micro_usd+spent_micro_usd into used_global from private.generation_budget_daily where usage_day=day_key and bucket_user=global_bucket;
  select reserved_micro_usd+spent_micro_usd into used_user from private.generation_budget_daily where usage_day=day_key and bucket_user=caller;
  if used_global+reserve_micro_usd>policy.daily_global_micro_usd then raise exception 'Daily generation budget exhausted' using errcode='P0001'; end if;
  if used_user+reserve_micro_usd>policy.daily_user_micro_usd then raise exception 'Personal daily generation limit reached' using errcode='P0001'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('media-quota:'||target_project::text,0));
  quota_bytes := coalesce((select q.quota_bytes from private.media_project_quotas q where q.project_id=target_project),1073741824);
  media_used := private.project_media_usage(target_project);
  if media_used+52428800>quota_bytes then raise exception 'Project media quota cannot reserve generation output' using errcode='P0001'; end if;
  insert into public.generation_jobs(project_id,requested_by,input,client_request_id,reservation_day,reservation_micro_usd,provider,model)
    values(target_project,caller,jsonb_build_object('prompt',normalized_prompt),request_key,day_key,reserve_micro_usd,model_row.provider,model_row.model_key) returning * into created_job;
  insert into private.generation_output_reservations(job_id,project_id) values(created_job.id,target_project);
  update private.generation_budget_daily set reserved_micro_usd=reserved_micro_usd+reserve_micro_usd,updated_at=clock_timestamp()
    where usage_day=day_key and bucket_user in (global_bucket,caller);
  return query select created_job.id,created_job.status,false;
end $$;

-- Operator page: pending Kaspi requests, oldest first.
create function public.billing_list_pending_requests()
returns table(id uuid, reference text, user_email text, plan text, amount_kzt integer, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select r.id, r.reference, r.user_email, r.plan, r.amount_kzt, r.created_at
  from private.billing_manual_requests r where r.status = 'pending' order by r.created_at limit 100;
$$;
revoke all on function public.billing_list_pending_requests() from public, anon, authenticated;
grant execute on function public.billing_list_pending_requests() to service_role;

-- Server-side cancel/resume needs the provider ids of the caller's subscription.
create function public.billing_get_subscription(target_user uuid)
returns table(plan text, provider text, status text, provider_customer_id text, provider_subscription_id text,
  current_period_end timestamptz, cancel_at_period_end boolean)
language sql stable security definer set search_path = '' as $$
  select s.plan, s.provider, s.status, s.provider_customer_id, s.provider_subscription_id, s.current_period_end, s.cancel_at_period_end
  from private.billing_subscriptions s where s.user_id = target_user;
$$;
revoke all on function public.billing_get_subscription(uuid) from public, anon, authenticated;
grant execute on function public.billing_get_subscription(uuid) to service_role;
