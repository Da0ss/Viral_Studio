-- Operator decisions are rate limited: at most 20 per operator per 60 seconds, so a stolen admin
-- session cannot mass-approve, reject or undo Kaspi requests quickly. The limit lives in Postgres
-- because the app is serverless. Existing decision rows cannot be counted: an undo clears
-- decided_at/decided_by, and a rejected call leaves no trace there.
set local lock_timeout = '5s';

create table private.billing_operator_actions (
  id bigint generated always as identity primary key,
  operator text not null check (char_length(operator) between 1 and 320),
  action text not null check (action in ('approve','reject','undo')),
  created_at timestamptz not null default clock_timestamp()
);
create index billing_operator_actions_operator_idx on private.billing_operator_actions(operator, created_at);
alter table private.billing_operator_actions enable row level security;
revoke all on private.billing_operator_actions from public, anon, authenticated;
grant select, insert, delete on private.billing_operator_actions to service_role;

-- Counts this operator's actions of the last 60 seconds under a per-operator lock (held until the
-- transaction ends, so concurrent calls count each other). At 20 it raises P0429 and records nothing.
create function private.billing_operator_rate_limit(operator text, action text)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('billing-operator:' || operator, 0));
  if (select pg_catalog.count(*) from private.billing_operator_actions a
      where a.operator = billing_operator_rate_limit.operator and a.created_at > clock_timestamp() - interval '60 seconds') >= 20 then
    raise exception 'Operator rate limit exceeded' using errcode = 'P0429';
  end if;
  -- Old rows only matter for the window; keep the table small.
  delete from private.billing_operator_actions a
    where a.operator = billing_operator_rate_limit.operator and a.created_at < clock_timestamp() - interval '1 day';
  insert into private.billing_operator_actions(operator, action)
    values (billing_operator_rate_limit.operator, billing_operator_rate_limit.action);
end $$;
revoke all on function private.billing_operator_rate_limit(text, text) from public, anon, authenticated;

-- Same as 20261206090000 plus the rate limit before any work.
create or replace function public.billing_approve_manual_request(target_request uuid, operator text)
returns table(user_id uuid, plan text, period_end timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
declare req private.billing_manual_requests; sub private.billing_subscriptions; had_sub boolean;
  starts timestamptz := clock_timestamp(); ends timestamptz;
begin
  if operator is null or char_length(operator) not between 1 and 320 then raise exception 'Operator required' using errcode = '22023'; end if;
  perform private.billing_operator_rate_limit(operator, 'approve');
  select * into req from private.billing_manual_requests r where r.id = target_request for update;
  if not found or req.status <> 'pending' then raise exception 'Payment request is not pending' using errcode = 'P0002'; end if;
  select * into sub from private.billing_subscriptions s where s.user_id = req.user_id for update;
  had_sub := found;
  if had_sub and sub.provider = 'stripe' and sub.status in ('active','trialing','past_due') and sub.current_period_end > clock_timestamp() then
    raise exception 'User has an active card subscription' using errcode = 'P0001';
  end if;
  if had_sub and sub.provider = 'kaspi' and sub.status = 'active' and sub.plan = req.plan and sub.current_period_end > clock_timestamp() then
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
  update private.billing_manual_requests r set status = 'approved', decided_at = clock_timestamp(), decided_by = operator,
      previous_subscription = case when had_sub then pg_catalog.to_jsonb(sub) else 'null'::jsonb end
    where r.id = req.id;
  return query select req.user_id, req.plan, ends;
end $$;
revoke all on function public.billing_approve_manual_request(uuid, text) from public, anon, authenticated;
grant execute on function public.billing_approve_manual_request(uuid, text) to service_role;

-- Same as 20261205120000 plus the rate limit before any work.
create or replace function public.billing_reject_manual_request(target_request uuid, operator text)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  if operator is null or char_length(operator) not between 1 and 320 then raise exception 'Operator required' using errcode = '22023'; end if;
  perform private.billing_operator_rate_limit(operator, 'reject');
  update private.billing_manual_requests r set status = 'rejected', decided_at = clock_timestamp(), decided_by = operator
    where r.id = target_request and r.status = 'pending';
  return found;
end $$;
revoke all on function public.billing_reject_manual_request(uuid, text) from public, anon, authenticated;
grant execute on function public.billing_reject_manual_request(uuid, text) to service_role;

-- Same as 20261206090000 plus the rate limit before any work.
create or replace function public.billing_undo_manual_decision(target_request uuid, operator text)
returns table(reference text, previous_status text)
language plpgsql volatile security definer set search_path = '' as $$
declare req private.billing_manual_requests; sub private.billing_subscriptions; prev private.billing_subscriptions;
begin
  if operator is null or char_length(operator) not between 1 and 320 then raise exception 'Operator required' using errcode = '22023'; end if;
  perform private.billing_operator_rate_limit(operator, 'undo');
  select * into req from private.billing_manual_requests r where r.id = target_request;
  if not found then raise exception 'Payment request not found' using errcode = 'P0002'; end if;
  -- Same lock as create_manual_payment_request, so no new pending request appears meanwhile.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('billing-manual:' || req.user_id::text, 0));
  select * into req from private.billing_manual_requests r where r.id = target_request for update;
  if req.status = 'pending' then raise exception 'Payment request has no decision to undo' using errcode = 'P0002'; end if;
  if req.decided_at < clock_timestamp() - interval '7 days' then raise exception 'Decision is too old to undo' using errcode = 'P0001'; end if;
  if exists (select 1 from private.billing_manual_requests r where r.user_id = req.user_id and r.status = 'pending') then
    raise exception 'User has another pending request' using errcode = 'P0001';
  end if;
  if req.status = 'approved' then
    if req.previous_subscription is null then raise exception 'Approval cannot be undone' using errcode = 'P0001'; end if;
    select * into sub from private.billing_subscriptions s where s.user_id = req.user_id for update;
    if not found or sub.provider <> 'kaspi' or sub.provider_subscription_id <> 'kaspi-' || req.reference then
      raise exception 'Subscription changed after this approval' using errcode = 'P0001';
    end if;
    if pg_catalog.jsonb_typeof(req.previous_subscription) = 'null' then
      delete from private.billing_subscriptions s where s.user_id = req.user_id;
    else
      prev := pg_catalog.jsonb_populate_record(null::private.billing_subscriptions, req.previous_subscription);
      update private.billing_subscriptions s set plan = prev.plan, provider = prev.provider, status = prev.status,
        provider_customer_id = prev.provider_customer_id, provider_subscription_id = prev.provider_subscription_id,
        current_period_start = prev.current_period_start, current_period_end = prev.current_period_end,
        cancel_at_period_end = prev.cancel_at_period_end, provider_event_at = prev.provider_event_at, updated_at = clock_timestamp()
      where s.user_id = req.user_id;
    end if;
  end if;
  update private.billing_manual_requests r set status = 'pending', decided_at = null, decided_by = null, previous_subscription = null
    where r.id = req.id;
  return query select req.reference, req.status;
end $$;
revoke all on function public.billing_undo_manual_decision(uuid, text) from public, anon, authenticated;
grant execute on function public.billing_undo_manual_decision(uuid, text) to service_role;
