-- R5: a second live subscription never replaces the first; the conflict is recorded (20261206130000).
begin;

do $$ begin
  if has_table_privilege('authenticated','private.billing_subscription_conflicts','SELECT')
    or has_table_privilege('anon','private.billing_subscription_conflicts','SELECT')
    or has_function_privilege('authenticated','public.billing_list_subscription_conflicts()','EXECUTE')
    or has_function_privilege('anon','public.billing_list_subscription_conflicts()','EXECUTE')
    or not has_function_privilege('service_role','public.billing_list_subscription_conflicts()','EXECUTE')
    or not has_table_privilege('service_role','private.billing_subscription_conflicts','SELECT')
    or not (select relrowsecurity from pg_class where oid = 'private.billing_subscription_conflicts'::regclass)
    then raise exception 'Conflict table or function grants wrong'; end if;
end $$;

set local role service_role;

do $$ declare t timestamptz := now(); u constant uuid := '33333333-3333-4333-8333-333333333333'; r record; begin
  select * into r from public.billing_apply_stripe_subscription(u,'pro','active','cus_R5','sub_A',t,t+interval '1 month',false,t);
  if r.result <> 'applied' then raise exception 'First subscription not applied: %', r.result; end if;

  -- A second live subscription must not replace A and must be recorded.
  select * into r from public.billing_apply_stripe_subscription(u,'studio','active','cus_R5','sub_B',t,t+interval '1 month',false,t+interval '1 minute');
  if r.result <> 'conflict' or r.existing_subscription_id <> 'sub_A' or r.existing_provider <> 'stripe' then raise exception 'Conflict not signalled: %', r; end if;
  if (select provider_subscription_id from private.billing_subscriptions where user_id=u) <> 'sub_A'
    or (select plan from private.billing_subscriptions where user_id=u) <> 'pro' then raise exception 'Live subscription was replaced'; end if;
  if (select count(*) from private.billing_subscription_conflicts where user_id=u and existing_subscription_id='sub_A'
      and incoming_subscription_id='sub_B' and created_at is not null) <> 1 then raise exception 'Conflict row missing'; end if;

  -- A retry of the same pair does not create another row.
  perform public.billing_apply_stripe_subscription(u,'studio','trialing','cus_R5','sub_B',t,t+interval '1 month',false,t+interval '2 minutes');
  if (select count(*) from private.billing_subscription_conflicts where user_id=u) <> 1 then raise exception 'Conflict duplicated'; end if;
  if (select count(*) from public.billing_list_subscription_conflicts() c where c.user_id=u and c.resolved_at is null) <> 1 then raise exception 'Conflict not listed'; end if;

  -- A resolved conflict reopens when the same live subscription shows up again; still one row.
  update private.billing_subscription_conflicts set resolved_at = now() where user_id=u;
  if (select count(*) from public.billing_list_subscription_conflicts() c where c.user_id=u and c.resolved_at is null) <> 0 then raise exception 'Resolved conflict still open'; end if;
  select * into r from public.billing_apply_stripe_subscription(u,'studio','active','cus_R5','sub_B',t,t+interval '1 month',false,t+interval '2 minutes');
  if r.result <> 'conflict' or (select count(*) from private.billing_subscription_conflicts where user_id=u) <> 1
    or (select count(*) from private.billing_subscription_conflicts where user_id=u and resolved_at is null) <> 1 then raise exception 'Conflict not reopened'; end if;

  -- Non-live events for another subscription are ignored and not recorded.
  select * into r from public.billing_apply_stripe_subscription(u,'pro','incomplete','cus_R5','sub_C',t,t+interval '1 month',false,t+interval '3 minutes');
  if r.result <> 'ignored' or (select count(*) from private.billing_subscription_conflicts where user_id=u) <> 1 then raise exception 'Non-live event mishandled'; end if;

  -- Updates for A itself still work.
  select * into r from public.billing_apply_stripe_subscription(u,'pro','active','cus_R5','sub_A',t,t+interval '1 month',true,t+interval '4 minutes');
  if r.result <> 'applied' or not (select cancel_at_period_end from private.billing_subscriptions where user_id=u) then raise exception 'Update of existing subscription failed'; end if;

  -- After A is cancelled, B is accepted.
  select * into r from public.billing_apply_stripe_subscription(u,'pro','canceled','cus_R5','sub_A',t,t+interval '1 month',true,t+interval '5 minutes');
  if r.result <> 'applied' then raise exception 'Cancellation of A not applied'; end if;
  select * into r from public.billing_apply_stripe_subscription(u,'studio','active','cus_R5','sub_B',t,t+interval '1 month',false,t+interval '6 minutes');
  if r.result <> 'applied' or (select provider_subscription_id from private.billing_subscriptions where user_id=u) <> 'sub_B' then
    raise exception 'New subscription not applied after the old one ended: %', r; end if;
end $$;

-- An expired live-looking subscription does not block a new one.
do $$ declare t timestamptz := now(); u constant uuid := '22222222-2222-4222-8222-222222222222'; r record; begin
  perform public.billing_apply_stripe_subscription(u,'pro','active','cus_R5b','sub_X',t-interval '2 months',t-interval '1 month',false,t-interval '2 months');
  select * into r from public.billing_apply_stripe_subscription(u,'pro','active','cus_R5b','sub_Y',t,t+interval '1 month',false,t);
  if r.result <> 'applied' then raise exception 'Expired subscription blocked a new one: %', r; end if;
end $$;

rollback;
