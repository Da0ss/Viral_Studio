-- Undo of Kaspi operator decisions (20261206090000).
begin;

do $$ begin
  if has_function_privilege('authenticated','public.billing_undo_manual_decision(uuid,text)','EXECUTE')
    or has_function_privilege('anon','public.billing_undo_manual_decision(uuid,text)','EXECUTE')
    or has_function_privilege('authenticated','public.billing_list_recent_decisions()','EXECUTE')
    or not has_function_privilege('service_role','public.billing_undo_manual_decision(uuid,text)','EXECUTE')
    or not has_function_privilege('service_role','public.billing_list_recent_decisions()','EXECUTE')
    then raise exception 'Undo function grants wrong'; end if;
end $$;

set local role service_role;

-- No subscription before: undo removes the one the approval created and the request is pending again.
do $$ declare r1 uuid; undone record; listed record; begin
  insert into private.billing_manual_requests(reference,user_id,plan,amount_kzt)
    values ('VS-0000A1','33333333-3333-4333-8333-333333333333','pro',5000) returning id into r1;
  perform public.billing_approve_manual_request(r1,'operator@example.invalid');
  if (select jsonb_typeof(previous_subscription) from private.billing_manual_requests where id=r1) <> 'null' then
    raise exception 'Empty snapshot not stored as JSON null'; end if;
  select * into listed from public.billing_list_recent_decisions() d where d.id = r1;
  if listed.status <> 'approved' or not listed.can_undo or listed.period_end is null then raise exception 'Recent decision wrong: %', listed; end if;
  select * into undone from public.billing_undo_manual_decision(r1,'operator@example.invalid');
  if undone.reference <> 'VS-0000A1' or undone.previous_status <> 'approved' then raise exception 'Undo result wrong: %', undone; end if;
  if exists (select 1 from private.billing_subscriptions where user_id='33333333-3333-4333-8333-333333333333') then
    raise exception 'Subscription left after undo'; end if;
  if (select status from private.billing_manual_requests where id=r1) <> 'pending'
    or (select decided_at from private.billing_manual_requests where id=r1) is not null then raise exception 'Request not pending after undo'; end if;
  if exists (select 1 from public.billing_list_recent_decisions() d where d.id = r1) then raise exception 'Undone request still listed'; end if;
  begin perform public.billing_undo_manual_decision(r1,'operator@example.invalid'); raise exception 'Pending request undone';
  exception when no_data_found then null; end;
end $$;

-- Extension: undoing the second approval restores the first one exactly; the first cannot be undone while the second stands.
do $$ declare r1 uuid; r2 uuid; first_end timestamptz; msg text; begin
  select id into r1 from private.billing_manual_requests where reference='VS-0000A1';
  perform public.billing_approve_manual_request(r1,'operator@example.invalid');
  select current_period_end into first_end from private.billing_subscriptions where user_id='33333333-3333-4333-8333-333333333333';
  insert into private.billing_manual_requests(reference,user_id,plan,amount_kzt)
    values ('VS-0000A2','33333333-3333-4333-8333-333333333333','pro',5000) returning id into r2;
  perform public.billing_approve_manual_request(r2,'operator@example.invalid');
  if (select current_period_end from private.billing_subscriptions where user_id='33333333-3333-4333-8333-333333333333') <> first_end + interval '1 month' then
    raise exception 'Second approval did not extend'; end if;
  begin perform public.billing_undo_manual_decision(r1,'operator@example.invalid'); exception when others then msg := sqlerrm; end;
  if msg is distinct from 'Subscription changed after this approval' then raise exception 'Superseded approval undone: %', msg; end if;
  if (select can_undo from public.billing_list_recent_decisions() d where d.id = r1) then raise exception 'Superseded approval offered for undo'; end if;
  perform public.billing_undo_manual_decision(r2,'operator@example.invalid');
  if (select provider_subscription_id from private.billing_subscriptions where user_id='33333333-3333-4333-8333-333333333333') <> 'kaspi-VS-0000A1'
    or (select current_period_end from private.billing_subscriptions where user_id='33333333-3333-4333-8333-333333333333') <> first_end then
    raise exception 'First approval not restored'; end if;
  -- r2 is pending again, so r1 cannot be undone now.
  msg := null;
  begin perform public.billing_undo_manual_decision(r1,'operator@example.invalid'); exception when others then msg := sqlerrm; end;
  if msg is distinct from 'User has another pending request' then raise exception 'Undo with another pending request: %', msg; end if;
  if (select can_undo from public.billing_list_recent_decisions() d where d.id = r1) then raise exception 'Undo offered with another pending request'; end if;
end $$;

-- Rejection undo, legacy approvals and the 7 day limit.
do $$ declare r2 uuid; r3 uuid; msg text; begin
  select id into r2 from private.billing_manual_requests where reference='VS-0000A2';
  if not public.billing_reject_manual_request(r2,'operator@example.invalid') then raise exception 'Reject failed'; end if;
  if not (select can_undo from public.billing_list_recent_decisions() d where d.id = r2) then raise exception 'Rejection not offered for undo'; end if;
  perform public.billing_undo_manual_decision(r2,'operator@example.invalid');
  if (select status from private.billing_manual_requests where id=r2) <> 'pending' then raise exception 'Rejection not undone'; end if;
  perform public.billing_reject_manual_request(r2,'operator@example.invalid');
  update private.billing_manual_requests set decided_at = clock_timestamp() - interval '8 days' where id = r2;
  begin perform public.billing_undo_manual_decision(r2,'operator@example.invalid'); exception when others then msg := sqlerrm; end;
  if msg is distinct from 'Decision is too old to undo' then raise exception 'Old decision undone: %', msg; end if;

  insert into private.billing_manual_requests(reference,user_id,plan,amount_kzt)
    values ('VS-0000A3','22222222-2222-4222-8222-222222222222','studio',10000) returning id into r3;
  perform public.billing_approve_manual_request(r3,'operator@example.invalid');
  update private.billing_manual_requests set previous_subscription = null where id = r3;
  msg := null;
  begin perform public.billing_undo_manual_decision(r3,'operator@example.invalid'); exception when others then msg := sqlerrm; end;
  if msg is distinct from 'Approval cannot be undone' then raise exception 'Legacy approval undone: %', msg; end if;
  if (select can_undo from public.billing_list_recent_decisions() d where d.id = r3) then raise exception 'Legacy approval offered for undo'; end if;
end $$;

rollback;
