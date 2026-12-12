-- Admin metrics page (/admin/metrics): read-only aggregates for the operator.
-- private.* is not exposed through the API, so the page reads two SECURITY DEFINER functions that only service_role may call.
-- Days and months are counted in Asia/Almaty. Nothing here writes data.

create function public.admin_metrics_summary()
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
      (select count(distinct r.user_id) from private.billing_manual_requests r where r.status = 'approved') paid
  ), e as (
    select count(*) filter (where status = 'sent') sent,
      count(*) filter (where status = 'pending') queued,
      count(*) filter (where status = 'failed') failed
    from private.billing_email_outbox
  )
  select jsonb_build_object(
    'users', to_jsonb(u), 'jobs', to_jsonb(j), 'models', m.models, 'kaspi', to_jsonb(k),
    'subscriptions', jsonb_build_object('active', s.active, 'expiring_7d', s.expiring_7d, 'mrr_kzt', s.mrr_kzt, 'by_plan', sp.by_plan),
    'funnel', jsonb_build_object('registered', u.total, 'confirmed', u.confirmed, 'with_project', f.with_project, 'with_video', f.with_video, 'paid', f.paid),
    'emails', to_jsonb(e), 'generated_at', clock_timestamp())
  from u, j, m, k, s, sp, f, e;
$$;
revoke all on function public.admin_metrics_summary() from public, anon, authenticated;
grant execute on function public.admin_metrics_summary() to service_role;

-- One row per day for the last `days` days (1..90), today included.
create function public.admin_metrics_daily(days integer default 30)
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
      select (r.decided_at at time zone 'Asia/Almaty')::date as day, coalesce(sum(r.amount_kzt), 0)::bigint as s
      from private.billing_manual_requests r where r.status = 'approved' and r.decided_at is not null group by 1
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
