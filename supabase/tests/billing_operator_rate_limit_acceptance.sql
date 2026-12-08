-- Operator decision rate limit (20261207100000): 20 actions per operator per 60 seconds.
begin;

do $$ begin
  if has_table_privilege('anon','private.billing_operator_actions','SELECT')
    or has_table_privilege('authenticated','private.billing_operator_actions','SELECT')
    or has_function_privilege('anon','public.billing_reject_manual_request(uuid,text,text)','EXECUTE')
    or has_function_privilege('authenticated','public.billing_approve_manual_request(uuid,text)','EXECUTE')
    or has_function_privilege('authenticated','public.billing_undo_manual_decision(uuid,text)','EXECUTE')
    or has_function_privilege('authenticated','private.billing_operator_rate_limit(text,text)','EXECUTE')
    or not has_function_privilege('service_role','public.billing_reject_manual_request(uuid,text,text)','EXECUTE')
    or not (select relrowsecurity from pg_class where oid = 'private.billing_operator_actions'::regclass)
    then raise exception 'Rate limit grants wrong'; end if;
end $$;

set local role service_role;

do $$ declare r1 uuid; msg text; n integer; begin
  insert into private.billing_manual_requests(reference,user_id,plan,amount_kzt)
    values ('VS-0000B1','33333333-3333-4333-8333-333333333333','pro',5000) returning id into r1;

  -- 20 actions pass (rejects of an unknown request still count as actions).
  for i in 1..20 loop
    perform public.billing_reject_manual_request(gen_random_uuid(),'ops-a@example.invalid');
  end loop;
  -- The 21st fails with the dedicated error, for every action, and changes nothing.
  msg := null;
  begin perform public.billing_approve_manual_request(r1,'ops-a@example.invalid'); exception when sqlstate 'P0429' then msg := sqlerrm; end;
  if msg is distinct from 'Operator rate limit exceeded' then raise exception 'Approve not limited: %', msg; end if;
  msg := null;
  begin perform public.billing_reject_manual_request(r1,'ops-a@example.invalid'); exception when sqlstate 'P0429' then msg := sqlerrm; end;
  if msg is null then raise exception 'Reject not limited'; end if;
  msg := null;
  begin perform public.billing_undo_manual_decision(r1,'ops-a@example.invalid'); exception when sqlstate 'P0429' then msg := sqlerrm; end;
  if msg is null then raise exception 'Undo not limited'; end if;
  if (select status from private.billing_manual_requests where id = r1) <> 'pending'
    or exists (select 1 from private.billing_subscriptions where user_id = '33333333-3333-4333-8333-333333333333') then
    raise exception 'Limited call changed data'; end if;
  select count(*) into n from private.billing_operator_actions where operator = 'ops-a@example.invalid';
  if n <> 20 then raise exception 'Limited calls were recorded: %', n; end if;

  -- Another operator is not affected.
  if not public.billing_reject_manual_request(r1,'ops-b@example.invalid') then raise exception 'Other operator blocked'; end if;
  perform public.billing_undo_manual_decision(r1,'ops-b@example.invalid');

  -- Actions older than 60 seconds do not count.
  reset role; -- service_role may not update the log; backdate as owner
  update private.billing_operator_actions set created_at = clock_timestamp() - interval '61 seconds'
    where operator = 'ops-a@example.invalid' and id in (
      select id from private.billing_operator_actions where operator = 'ops-a@example.invalid' order by id limit 5);
  set local role service_role;
  if not public.billing_reject_manual_request(r1,'ops-a@example.invalid') then raise exception 'Old actions still counted'; end if;
  select count(*) into n from private.billing_operator_actions where operator = 'ops-a@example.invalid' and action = 'reject';
  if n <> 21 then raise exception 'Action not recorded: %', n; end if;

  -- Invalid operator is refused before anything is recorded.
  msg := null;
  begin perform public.billing_reject_manual_request(r1, ''); exception when sqlstate '22023' then msg := sqlerrm; end;
  if msg is null then raise exception 'Empty operator accepted'; end if;
end $$;

reset role;

-- anon and authenticated can neither read the table nor call the functions.
do $$ declare denied integer := 0; r text; begin
  foreach r in array array['anon','authenticated'] loop
    execute format('set local role %I', r);
    begin perform count(*) from private.billing_operator_actions; exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_reject_manual_request(gen_random_uuid(),'x@example.invalid'); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_approve_manual_request(gen_random_uuid(),'x@example.invalid'); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_undo_manual_decision(gen_random_uuid(),'x@example.invalid'); exception when insufficient_privilege then denied := denied + 1; end;
    reset role;
  end loop;
  if denied <> 8 then raise exception 'Expected 8 denials, got %', denied; end if;
end $$;

rollback;
