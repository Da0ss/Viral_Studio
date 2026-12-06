set local lock_timeout = '5s';

-- R5: a second live subscription must never replace the first one. The guard runs inside
-- billing_apply_stripe_subscription under a row lock on the user's subscription row, so two
-- concurrent webhooks cannot both pass it. A rejected subscription is recorded for the operator,
-- who cancels it by hand in Stripe (the code never cancels or refunds).

create table private.billing_subscription_conflicts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  existing_provider text not null check (existing_provider in ('stripe','kaspi')),
  existing_subscription_id text not null check (char_length(existing_subscription_id) between 1 and 120),
  incoming_subscription_id text not null check (incoming_subscription_id ~ '^[A-Za-z0-9_-]{1,120}$'),
  incoming_plan text not null check (incoming_plan in ('pro','studio')),
  incoming_status text not null check (incoming_status in ('active','trialing')),
  created_at timestamptz not null default clock_timestamp(),
  resolved_at timestamptz,
  -- Stripe retries and later events for the same pair must not create more rows.
  constraint billing_subscription_conflicts_pair_key unique (user_id, existing_subscription_id, incoming_subscription_id)
);
create index billing_subscription_conflicts_open_idx on private.billing_subscription_conflicts(created_at desc) where resolved_at is null;
alter table private.billing_subscription_conflicts enable row level security;
revoke all on private.billing_subscription_conflicts from public, anon, authenticated;
grant select, insert, update, delete on private.billing_subscription_conflicts to service_role;

-- Operator page (R6) reads open conflicts through this function.
create function public.billing_list_subscription_conflicts()
returns table(id uuid, user_id uuid, user_email text, existing_provider text, existing_subscription_id text,
  incoming_subscription_id text, incoming_plan text, incoming_status text, created_at timestamptz, resolved_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select c.id, c.user_id, u.email::text, c.existing_provider, c.existing_subscription_id, c.incoming_subscription_id,
    c.incoming_plan, c.incoming_status, c.created_at, c.resolved_at
  from private.billing_subscription_conflicts c left join auth.users u on u.id = c.user_id
  order by (c.resolved_at is null) desc, c.created_at desc limit 100;
$$;
revoke all on function public.billing_list_subscription_conflicts() from public, anon, authenticated;
grant execute on function public.billing_list_subscription_conflicts() to service_role;

-- The return type changes (boolean -> table), so the function is recreated.
-- result: 'applied' | 'ignored' (stale or irrelevant event) | 'conflict' (second live subscription, not applied).
drop function public.billing_apply_stripe_subscription(uuid, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz);
create function public.billing_apply_stripe_subscription(target_user uuid, plan text, status text,
  customer_id text, subscription_id text, period_start timestamptz, period_end timestamptz,
  cancel_at_period_end boolean, event_at timestamptz)
returns table(result text, existing_provider text, existing_subscription_id text)
language plpgsql volatile security definer set search_path = '' as $$
declare cur private.billing_subscriptions; changed integer; attempt integer;
  incoming_live constant boolean := billing_apply_stripe_subscription.status in ('active','trialing');
begin
  if target_user is null or event_at is null then raise exception 'Invalid subscription event' using errcode = '22023'; end if;
  if not exists (select 1 from auth.users u where u.id = target_user) then raise exception 'Unknown user' using errcode = 'P0002'; end if;
  for attempt in 1..2 loop
    -- FOR UPDATE: a concurrent event for the same user waits here until this transaction ends, then sees our write.
    select * into cur from private.billing_subscriptions s where s.user_id = target_user for update;
    exit when found;
    insert into private.billing_subscriptions as s(user_id, plan, provider, status, provider_customer_id, provider_subscription_id,
        current_period_start, current_period_end, cancel_at_period_end, provider_event_at)
      values (target_user, billing_apply_stripe_subscription.plan, 'stripe', billing_apply_stripe_subscription.status, customer_id, subscription_id,
        period_start, period_end, coalesce(billing_apply_stripe_subscription.cancel_at_period_end, false), event_at)
      on conflict on constraint billing_subscriptions_pkey do nothing;
    get diagnostics changed = row_count;
    if changed = 1 then return query select 'applied'::text, null::text, null::text; return; end if;
    -- Lost the insert race: loop once more and lock the row the other transaction created.
  end loop;
  if cur.user_id is null then raise exception 'Subscription row lock failed' using errcode = '40001'; end if;

  if cur.provider_subscription_id = subscription_id then
    if cur.provider_event_at > event_at then return query select 'ignored'::text, null::text, null::text; return; end if;
  elsif not incoming_live then
    return query select 'ignored'::text, null::text, null::text; return;
  elsif cur.status in ('active','trialing') and cur.current_period_end > clock_timestamp() then
    insert into private.billing_subscription_conflicts(user_id, existing_provider, existing_subscription_id, incoming_subscription_id, incoming_plan, incoming_status)
      values (target_user, cur.provider, cur.provider_subscription_id, subscription_id, billing_apply_stripe_subscription.plan, billing_apply_stripe_subscription.status)
      on conflict on constraint billing_subscription_conflicts_pair_key do update set resolved_at = null;
    return query select 'conflict'::text, cur.provider, cur.provider_subscription_id; return;
  end if;
  update private.billing_subscriptions s set plan = billing_apply_stripe_subscription.plan, provider = 'stripe',
    status = billing_apply_stripe_subscription.status, provider_customer_id = customer_id, provider_subscription_id = subscription_id,
    current_period_start = period_start, current_period_end = period_end,
    cancel_at_period_end = coalesce(billing_apply_stripe_subscription.cancel_at_period_end, false),
    provider_event_at = event_at, updated_at = clock_timestamp()
    where s.user_id = target_user;
  return query select 'applied'::text, null::text, null::text;
end $$;
revoke all on function public.billing_apply_stripe_subscription(uuid, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.billing_apply_stripe_subscription(uuid, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz) to service_role;
