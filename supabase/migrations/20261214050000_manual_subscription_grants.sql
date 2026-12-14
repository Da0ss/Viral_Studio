-- Subscriptions granted by hand (paid outside the Kaspi request flow, e.g. arranged in Instagram).
-- Such a grant is a row in private.billing_subscriptions with provider 'kaspi' and a provider_subscription_id
-- that does not come from a Kaspi request ('kaspi-' || reference). Until now the admin pages saw only Kaspi requests,
-- so these grants were missing from «Недавние решения» and from revenue.
--
-- private.billing_manual_grants keeps one row per grant, filled by a trigger, so the payment stays in the history
-- even after the subscription row is later replaced (one subscription row per user). Revenue counts each grant once,
-- at the plan price on the grant day. A Kaspi approval always writes a 'kaspi-' id, so it never becomes a grant and is
-- never counted twice.

create table private.billing_manual_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider_subscription_id text not null unique,
  plan text not null check (plan in ('pro','studio')),
  amount_kzt integer not null check (amount_kzt >= 0),
  granted_at timestamptz not null,
  period_end timestamptz not null,
  created_at timestamptz not null default now()
);
create index billing_manual_grants_user_id_idx on private.billing_manual_grants(user_id);
create index billing_manual_grants_granted_at_idx on private.billing_manual_grants(granted_at desc);
alter table private.billing_manual_grants enable row level security;
revoke all on private.billing_manual_grants from public, anon, authenticated;

create function private.billing_record_manual_grant()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.provider = 'kaspi' and new.status = 'active' and new.provider_subscription_id not like 'kaspi-%' then
    insert into private.billing_manual_grants(user_id, provider_subscription_id, plan, amount_kzt, granted_at, period_end)
    values (new.user_id, new.provider_subscription_id, new.plan,
      coalesce((select p.price_kzt from private.billing_plans p where p.plan = new.plan), 0),
      coalesce(new.current_period_start, clock_timestamp()), new.current_period_end)
    on conflict (provider_subscription_id) do update
      set plan = excluded.plan, amount_kzt = excluded.amount_kzt, period_end = excluded.period_end;
  end if;
  return new;
end $$;
revoke all on function private.billing_record_manual_grant() from public, anon, authenticated;

create trigger billing_subscriptions_record_manual_grant
  after insert or update of provider, provider_subscription_id, plan, status, current_period_end on private.billing_subscriptions
  for each row execute function private.billing_record_manual_grant();

-- Grants made before this migration.
insert into private.billing_manual_grants(user_id, provider_subscription_id, plan, amount_kzt, granted_at, period_end)
select s.user_id, s.provider_subscription_id, s.plan, coalesce(p.price_kzt, 0), coalesce(s.current_period_start, s.updated_at), s.current_period_end
from private.billing_subscriptions s left join private.billing_plans p on p.plan = s.plan
where s.provider = 'kaspi' and s.status = 'active' and s.provider_subscription_id not like 'kaspi-%'
on conflict (provider_subscription_id) do nothing;

-- «Недавние решения»: Kaspi decisions plus manual grants. A grant row has no reference and cannot be undone here.
create or replace function public.billing_list_recent_decisions()
returns table(id uuid, reference text, user_email text, plan text, amount_kzt integer, status text, decided_at timestamp with time zone, decided_by text, period_end timestamp with time zone, can_undo boolean)
language sql stable security definer set search_path = '' as $$
  select * from (
    select r.id, r.reference, r.user_email, r.plan, r.amount_kzt, r.status, r.decided_at, r.decided_by,
      case when s.provider_subscription_id = 'kaspi-' || r.reference then s.current_period_end end as period_end,
      r.decided_at > clock_timestamp() - interval '7 days'
        and not exists (select 1 from private.billing_manual_requests p where p.user_id = r.user_id and p.status = 'pending')
        and (r.status = 'rejected' or (r.previous_subscription is not null and s.provider = 'kaspi'
          and s.provider_subscription_id = 'kaspi-' || r.reference)) as can_undo
    from private.billing_manual_requests r
    left join private.billing_subscriptions s on s.user_id = r.user_id
    where r.status in ('approved','rejected') and r.decided_at > clock_timestamp() - interval '30 days'
    union all
    select g.id, null::text, u.email::text, g.plan, g.amount_kzt, 'approved'::text, g.granted_at, null::text,
      case when s.provider_subscription_id = g.provider_subscription_id then s.current_period_end end,
      false
    from private.billing_manual_grants g
    left join auth.users u on u.id = g.user_id
    left join private.billing_subscriptions s on s.user_id = g.user_id
    where g.granted_at > clock_timestamp() - interval '30 days'
  ) d
  order by d.decided_at desc
  limit 20;
$$;
revoke all on function public.billing_list_recent_decisions() from public, anon, authenticated;
grant execute on function public.billing_list_recent_decisions() to service_role;

-- Metrics: grants count as paid. 'kaspi' stays Kaspi-only; 'manual' is the grants; 'revenue' is both together.
create or replace function public.admin_metrics_summary()
returns jsonb
language sql stable security definer set search_path = '' as $$
  with bounds as (
    select (date_trunc('day', clock_timestamp() at time zone 'Asia/Almaty') at time zone 'Asia/Almaty') as day_start,
           (date_trunc('month', clock_timestamp() at time zone 'Asia/Almaty') at time zone 'Asia/Almaty') as month_start
  ), u as (
    select count(*) total,
      count(*) filter (where created_at >= (select day_start from bounds)) new_today,
      count(*) filter (where created_at > clock_timestamp() - interval '7 days') new_7d,
      count(*) filter (where created_at > clock_timestamp() - interval '30 days') new_30d,
      count(*) filter (where last_sign_in_at > clock_timestamp() - interval '7 days') active_7d,
      count(*) filter (where last_sign_in_at > clock_timestamp() - interval '30 days') active_30d,
      count(*) filter (where email_confirmed_at is not null) confirmed
    from auth.users
  ), j as (
    select count(*) total,
      count(*) filter (where created_at >= (select day_start from bounds)) today,
      count(*) filter (where created_at >= (select month_start from bounds)) this_month,
      count(*) filter (where status = 'queued') queued,
      count(*) filter (where status = 'running') running,
      count(*) filter (where status = 'completed') completed,
      count(*) filter (where status = 'failed') failed,
      count(*) filter (where status = 'cancelled') cancelled,
      round(avg(extract(epoch from completed_at - created_at)) filter (where status = 'completed' and completed_at is not null))::bigint avg_seconds,
      coalesce(sum(charged_micro_usd), 0)::bigint spend_total,
      coalesce(sum(charged_micro_usd) filter (where coalesce(completed_at, updated_at) >= (select day_start from bounds)), 0)::bigint spend_today,
      coalesce(sum(charged_micro_usd) filter (where coalesce(completed_at, updated_at) >= (select month_start from bounds)), 0)::bigint spend_month
    from public.generation_jobs
  ), m as (
    select coalesce(jsonb_agg(jsonb_build_object('model', model, 'total', total, 'completed', completed, 'failed', failed, 'spend_micro_usd', spend) order by total desc), '[]'::jsonb) models
    from (select coalesce(model, '—') model, count(*) total, count(*) filter (where status = 'completed') completed,
            count(*) filter (where status = 'failed') failed, coalesce(sum(charged_micro_usd), 0)::bigint spend
          from public.generation_jobs group by 1) x
  ), k as (
    select count(*) filter (where status = 'pending') pending,
      count(*) filter (where status = 'approved') approved,
      count(*) filter (where status = 'rejected') rejected,
      count(*) filter (where created_at >= (select day_start from bounds)) created_today,
      coalesce(sum(amount_kzt) filter (where status = 'approved'), 0)::bigint revenue_total,
      coalesce(sum(amount_kzt) filter (where status = 'approved' and decided_at >= (select day_start from bounds)), 0)::bigint revenue_today,
      coalesce(sum(amount_kzt) filter (where status = 'approved' and decided_at >= (select month_start from bounds)), 0)::bigint revenue_month,
      round(avg(extract(epoch from decided_at - created_at)) filter (where status = 'approved' and decided_at is not null))::bigint avg_decision_seconds
    from private.billing_manual_requests
  ), g as (
    select count(*) grants,
      coalesce(sum(amount_kzt), 0)::bigint revenue_total,
      coalesce(sum(amount_kzt) filter (where granted_at >= (select day_start from bounds)), 0)::bigint revenue_today,
      coalesce(sum(amount_kzt) filter (where granted_at >= (select month_start from bounds)), 0)::bigint revenue_month
    from private.billing_manual_grants
  ), s as (
    select count(*) filter (where s.status = 'active' and s.plan <> 'free') active,
      count(*) filter (where s.status = 'active' and s.plan <> 'free' and s.current_period_end < clock_timestamp() + interval '7 days') expiring_7d,
      coalesce(sum(p.price_kzt) filter (where s.status = 'active' and s.plan <> 'free'), 0)::bigint mrr_kzt
    from private.billing_subscriptions s left join private.billing_plans p on p.plan = s.plan
  ), sp as (
    select coalesce(jsonb_agg(jsonb_build_object('plan', plan, 'provider', provider, 'count', c) order by plan, provider), '[]'::jsonb) by_plan
    from (select plan, provider, count(*) c from private.billing_subscriptions where status = 'active' and plan <> 'free' group by 1, 2) x
  ), f as (
    select (select count(distinct pm.user_id) from public.project_members pm) with_project,
      (select count(distinct g.requested_by) from public.generation_jobs g where g.status = 'completed') with_video,
      (select count(distinct x.user_id) from (
        select r.user_id from private.billing_manual_requests r where r.status = 'approved'
        union select mg.user_id from private.billing_manual_grants mg) x) paid
  ), e as (
    select count(*) filter (where status = 'sent') sent,
      count(*) filter (where status = 'pending') queued,
      count(*) filter (where status = 'failed') failed
    from private.billing_email_outbox
  )
  select jsonb_build_object(
    'users', to_jsonb(u), 'jobs', to_jsonb(j), 'models', m.models, 'kaspi', to_jsonb(k), 'manual', to_jsonb(g),
    'revenue', jsonb_build_object('total', k.revenue_total + g.revenue_total, 'today', k.revenue_today + g.revenue_today, 'month', k.revenue_month + g.revenue_month),
    'subscriptions', jsonb_build_object('active', s.active, 'expiring_7d', s.expiring_7d, 'mrr_kzt', s.mrr_kzt, 'by_plan', sp.by_plan),
    'funnel', jsonb_build_object('registered', u.total, 'confirmed', u.confirmed, 'with_project', f.with_project, 'with_video', f.with_video, 'paid', f.paid),
    'emails', to_jsonb(e), 'generated_at', clock_timestamp())
  from u, j, m, k, g, s, sp, f, e;
$$;

revoke all on function public.admin_metrics_summary() from public, anon, authenticated;
grant execute on function public.admin_metrics_summary() to service_role;

-- Daily revenue includes grants on the grant day.
create or replace function public.admin_metrics_daily(days integer default 30)
returns table(day date, new_users integer, videos integer, kaspi_requests integer, revenue_kzt bigint, spend_micro_usd bigint)
language sql stable security definer set search_path = '' as $$
    with win as (
      select (clock_timestamp() at time zone 'Asia/Almaty')::date as today, least(greatest(coalesce(days, 30), 1), 90) as n
    ), series as (
      select d::date as day from win, generate_series(win.today - (win.n - 1), win.today, interval '1 day') d
    ), users_by_day as (
      select (u.created_at at time zone 'Asia/Almaty')::date as day, count(*)::integer as c from auth.users u group by 1
    ), jobs_by_day as (
      select (g.created_at at time zone 'Asia/Almaty')::date as day, count(*)::integer as c from public.generation_jobs g group by 1
    ), spend_by_day as (
      select (coalesce(g.completed_at, g.updated_at) at time zone 'Asia/Almaty')::date as day, coalesce(sum(g.charged_micro_usd), 0)::bigint as s
      from public.generation_jobs g group by 1
    ), requests_by_day as (
      select (r.created_at at time zone 'Asia/Almaty')::date as day, count(*)::integer as c from private.billing_manual_requests r group by 1
    ), revenue_by_day as (
      select (r.at at time zone 'Asia/Almaty')::date as day, coalesce(sum(r.amount_kzt), 0)::bigint as s
      from (select r.decided_at as at, r.amount_kzt from private.billing_manual_requests r where r.status = 'approved' and r.decided_at is not null
            union all select mg.granted_at, mg.amount_kzt from private.billing_manual_grants mg) r group by 1
    )
    select s.day, coalesce(u.c, 0), coalesce(j.c, 0), coalesce(q.c, 0), coalesce(v.s, 0), coalesce(p.s, 0)
    from series s
    left join users_by_day u on u.day = s.day
    left join jobs_by_day j on j.day = s.day
    left join requests_by_day q on q.day = s.day
    left join revenue_by_day v on v.day = s.day
    left join spend_by_day p on p.day = s.day
    order by s.day;
$$;

revoke all on function public.admin_metrics_daily(integer) from public, anon, authenticated;
grant execute on function public.admin_metrics_daily(integer) to service_role;
