-- Subscriptions granted by hand (20261214050000): listed in recent decisions and counted as paid in metrics, once.
begin;

do $$ begin
  if has_table_privilege('authenticated','private.billing_manual_grants','SELECT')
    or has_table_privilege('anon','private.billing_manual_grants','SELECT')
    or has_function_privilege('authenticated','public.billing_list_recent_decisions()','EXECUTE')
    or not has_function_privilege('service_role','public.billing_list_recent_decisions()','EXECUTE')
    then raise exception 'Manual grant privileges wrong'; end if;
end $$;

do $$ declare before jsonb; after jsonb; grants_before int; row record; r1 uuid; begin
  before := public.admin_metrics_summary();
  select count(*) into grants_before from private.billing_manual_grants;

  -- An operator grants Pro by hand, as done on 14 Dec.
  insert into private.billing_subscriptions(user_id, plan, provider, status, provider_subscription_id, current_period_start, current_period_end)
    values ('22222222-2222-4222-8222-222222222222','pro','kaspi','active','manual-test-grant', clock_timestamp(), clock_timestamp() + interval '30 days');
  if (select count(*) from private.billing_manual_grants) <> grants_before + 1
    or (select amount_kzt from private.billing_manual_grants where provider_subscription_id = 'manual-test-grant') <> 5000
    then raise exception 'Grant not recorded'; end if;

  -- Extending the same grant does not add a second payment.
  update private.billing_subscriptions set current_period_end = current_period_end + interval '5 days' where user_id = '22222222-2222-4222-8222-222222222222';
  if (select count(*) from private.billing_manual_grants) <> grants_before + 1 then raise exception 'Grant counted twice'; end if;

  after := public.admin_metrics_summary();
  if (after->'revenue'->>'today')::bigint <> (before->'revenue'->>'today')::bigint + 5000
    or (after->'revenue'->>'month')::bigint <> (before->'revenue'->>'month')::bigint + 5000
    or (after->'manual'->>'grants')::int <> (before->'manual'->>'grants')::int + 1
    or (after->'kaspi'->>'revenue_today')::bigint <> (before->'kaspi'->>'revenue_today')::bigint
    or (after->'funnel'->>'paid')::int <> (before->'funnel'->>'paid')::int + 1
    then raise exception 'Grant not counted in metrics: %', after; end if;
  if (select revenue_kzt from public.admin_metrics_daily(1)) < 5000 then raise exception 'Daily revenue misses the grant'; end if;

  select * into row from public.billing_list_recent_decisions() d where d.reference is null and d.user_email = 'viewer@example.invalid';
  if row is null or row.plan <> 'pro' or row.amount_kzt <> 5000 or row.status <> 'approved' or row.can_undo or row.period_end is null
    then raise exception 'Grant missing from recent decisions: %', row; end if;

  -- A Kaspi approval is never recorded as a grant, so it is not counted twice.
  insert into private.billing_manual_requests(reference,user_id,plan,amount_kzt)
    values ('VS-0000F1','33333333-3333-4333-8333-333333333333','studio',10000) returning id into r1;
  perform public.billing_approve_manual_request(r1,'operator@example.invalid');
  if (select count(*) from private.billing_manual_grants) <> grants_before + 1 then raise exception 'Kaspi approval recorded as a grant'; end if;
  after := public.admin_metrics_summary();
  if (after->'revenue'->>'today')::bigint <> (before->'revenue'->>'today')::bigint + 15000 then raise exception 'Revenue total wrong: %', after->'revenue'; end if;
end $$;

rollback;
