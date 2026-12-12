-- Admin metrics functions (20261212180000).
begin;

do $$ begin
  if has_function_privilege('authenticated','public.admin_metrics_summary()','EXECUTE')
    or has_function_privilege('anon','public.admin_metrics_summary()','EXECUTE')
    or has_function_privilege('authenticated','public.admin_metrics_daily(integer)','EXECUTE')
    or has_function_privilege('anon','public.admin_metrics_daily(integer)','EXECUTE')
    or not has_function_privilege('service_role','public.admin_metrics_summary()','EXECUTE')
    or not has_function_privilege('service_role','public.admin_metrics_daily(integer)','EXECUTE')
    then raise exception 'Admin metrics grants wrong'; end if;
end $$;

set local role service_role;

do $$ declare before jsonb; after jsonb; r1 uuid; begin
  before := public.admin_metrics_summary();
  if before->'users'->>'total' is null or before->'jobs'->>'total' is null or before->'kaspi'->>'revenue_total' is null
    or before->'subscriptions'->>'mrr_kzt' is null or before->'funnel'->>'registered' is null or jsonb_typeof(before->'models') <> 'array'
    then raise exception 'Summary shape wrong: %', before; end if;

  insert into private.billing_manual_requests(reference,user_id,plan,amount_kzt)
    values ('VS-0000E7','33333333-3333-4333-8333-333333333333','pro',5000) returning id into r1;
  after := public.admin_metrics_summary();
  if (after->'kaspi'->>'pending')::int <> (before->'kaspi'->>'pending')::int + 1 then raise exception 'Pending not counted: %', after->'kaspi'; end if;

  perform public.billing_approve_manual_request(r1,'operator@example.invalid');
  after := public.admin_metrics_summary();
  if (after->'kaspi'->>'revenue_today')::bigint <> (before->'kaspi'->>'revenue_today')::bigint + 5000
    or (after->'kaspi'->>'revenue_month')::bigint <> (before->'kaspi'->>'revenue_month')::bigint + 5000
    or (after->'subscriptions'->>'active')::int < 1
    then raise exception 'Approval not counted: %', after; end if;

  if (select revenue_kzt from public.admin_metrics_daily(1)) < 5000 then raise exception 'Daily revenue missing'; end if;
end $$;

do $$ begin
  if (select count(*) from public.admin_metrics_daily()) <> 30
    or (select count(*) from public.admin_metrics_daily(0)) <> 1
    or (select count(*) from public.admin_metrics_daily(500)) <> 90
    or (select max(day) from public.admin_metrics_daily(7)) <> (clock_timestamp() at time zone 'Asia/Almaty')::date
    then raise exception 'Daily range wrong'; end if;
end $$;

rollback;
