-- Kaspi operator decisions can be undone (a confirm or reject pressed by mistake).
-- Approval now keeps the subscription row it replaced, so an undo restores it exactly.
-- An undo puts the request back to pending. It is refused when the subscription changed
-- after the approval, when the user already has another pending request, or after 7 days.
set local lock_timeout = '5s';

-- JSON null: the user had no subscription row. SQL NULL: decided before this migration (no undo).
alter table private.billing_manual_requests add column previous_subscription jsonb;

-- Same as 20261205120000 plus the snapshot of the replaced subscription row.
create or replace function public.billing_approve_manual_request(target_request uuid, operator text)
returns table(user_id uuid, plan text, period_end timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
declare req private.billing_manual_requests; sub private.billing_subscriptions; had_sub boolean;
  starts timestamptz := clock_timestamp(); ends timestamptz;
begin
  if operator is null or char_length(operator) not between 1 and 320 then raise exception 'Operator required' using errcode = '22023'; end if;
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

-- Undo an approval or a rejection: the request is pending again, the subscription is as before.
create function public.billing_undo_manual_decision(target_request uuid, operator text)
returns table(reference text, previous_status text)
language plpgsql volatile security definer set search_path = '' as $$
declare req private.billing_manual_requests; sub private.billing_subscriptions; prev private.billing_subscriptions;
begin
  if operator is null or char_length(operator) not between 1 and 320 then raise exception 'Operator required' using errcode = '22023'; end if;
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

-- Operator page: decisions of the last 30 days, newest first, with whether an undo is possible now.
create function public.billing_list_recent_decisions()
returns table(id uuid, reference text, user_email text, plan text, amount_kzt integer, status text,
  decided_at timestamptz, decided_by text, period_end timestamptz, can_undo boolean)
language sql stable security definer set search_path = '' as $$
  select r.id, r.reference, r.user_email, r.plan, r.amount_kzt, r.status, r.decided_at, r.decided_by,
    case when s.provider_subscription_id = 'kaspi-' || r.reference then s.current_period_end end,
    r.decided_at > clock_timestamp() - interval '7 days'
      and not exists (select 1 from private.billing_manual_requests p where p.user_id = r.user_id and p.status = 'pending')
      and (r.status = 'rejected' or (r.previous_subscription is not null and s.provider = 'kaspi'
        and s.provider_subscription_id = 'kaspi-' || r.reference))
  from private.billing_manual_requests r
  left join private.billing_subscriptions s on s.user_id = r.user_id
  where r.status in ('approved','rejected') and r.decided_at > clock_timestamp() - interval '30 days'
  order by r.decided_at desc
  limit 20;
$$;
revoke all on function public.billing_list_recent_decisions() from public, anon, authenticated;
grant execute on function public.billing_list_recent_decisions() to service_role;
