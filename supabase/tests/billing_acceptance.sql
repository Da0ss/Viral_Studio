-- Billing plans (20261205120000): Free limits, Kaspi manual requests, Stripe webhook state.
begin;

-- Privileges: tables are private, operator/webhook functions are service_role only.
do $$ begin
  if has_table_privilege('authenticated','private.billing_subscriptions','SELECT') or has_table_privilege('anon','private.billing_subscriptions','SELECT')
    or has_table_privilege('authenticated','private.billing_manual_requests','SELECT') or has_table_privilege('authenticated','private.billing_plans','SELECT')
    or not has_table_privilege('service_role','private.billing_subscriptions','SELECT') then raise exception 'Billing table privileges wrong'; end if;
  if has_function_privilege('authenticated','public.billing_apply_stripe_subscription(uuid,text,text,text,text,timestamptz,timestamptz,boolean,timestamptz)','EXECUTE')
    or has_function_privilege('authenticated','public.billing_approve_manual_request(uuid,text)','EXECUTE')
    or has_function_privilege('authenticated','public.billing_reject_manual_request(uuid,text,text)','EXECUTE')
    or has_function_privilege('authenticated','public.billing_list_pending_requests()','EXECUTE')
    or has_function_privilege('authenticated','public.billing_get_subscription(uuid)','EXECUTE')
    or not has_function_privilege('service_role','public.billing_approve_manual_request(uuid,text)','EXECUTE')
    or not has_function_privilege('service_role','public.billing_apply_stripe_subscription(uuid,text,text,text,text,timestamptz,timestamptz,boolean,timestamptz)','EXECUTE')
    then raise exception 'Billing operator function grants wrong'; end if;
  if has_function_privilege('anon','public.get_my_billing_status()','EXECUTE') or has_function_privilege('anon','public.create_manual_payment_request(text)','EXECUTE')
    or not has_function_privilege('authenticated','public.get_my_billing_status()','EXECUTE')
    or not has_function_privilege('authenticated','public.create_manual_payment_request(text)','EXECUTE') then raise exception 'Billing user function grants wrong'; end if;
  if (select count(*) from private.billing_plans) <> 3
    or not exists(select 1 from private.billing_plans where plan='free' and monthly_budget_micro_usd=1000000 and monthly_generation_limit=1 and price_usd_cents=0)
    or not exists(select 1 from private.billing_plans where plan='pro' and monthly_budget_micro_usd=7000000 and monthly_generation_limit=5 and price_usd_cents=1000)
    or not exists(select 1 from private.billing_plans where plan='studio' and monthly_budget_micro_usd=14000000 and monthly_generation_limit=10 and price_usd_cents=2000)
    then raise exception 'Plan seeds wrong'; end if;
  -- 20261213180000: Free caps the price of one video at $1 (Kling fits, Seedance does not); paid plans have no cap.
  if not exists(select 1 from private.billing_plans where plan='free' and max_model_cost_micro_usd=1000000)
    or exists(select 1 from private.billing_plans where plan in ('pro','studio') and max_model_cost_micro_usd is not null)
    then raise exception 'Plan model caps wrong'; end if;
  -- 20261213180000: LTX and MiniMax are retired, only Kling and Seedance stay enabled.
  if exists(select 1 from private.generation_models where enabled and model_key not in ('kling','seedance'))
    then raise exception 'Retired models still enabled'; end if;
end $$;

-- Clients cannot touch the tables or operator functions directly.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111"}',true);
do $$ begin
  begin perform 1 from private.billing_subscriptions; raise exception 'Authenticated read subscriptions';
  exception when insufficient_privilege then null; end;
  begin perform public.billing_apply_stripe_subscription('11111111-1111-4111-8111-111111111111','studio','active','cus_x','sub_x',now(),now()+interval '1 month',false,now());
    raise exception 'Authenticated applied a subscription';
  exception when insufficient_privilege then null; end;
end $$;

-- Free: one generation per month on Kling; retired and expensive models are refused; status reflects usage.
do $$ declare msg text; status record; begin
  select * into status from public.get_my_billing_status();
  if status.plan <> 'free' or status.source <> 'free' or status.generations_used <> 0 or status.generation_limit <> 1 or status.budget_micro_usd <> 1000000 then
    raise exception 'Fresh Free status wrong: %', status; end if;
  -- A retired model is refused.
  begin perform * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b111ab00-0000-4000-8000-0000000000f2','Billing free retired model','ltx');
  exception when invalid_parameter_value then msg := sqlerrm; end;
  if msg is distinct from 'Generation model unavailable' then raise exception 'Retired model accepted: %', msg; end if;
  msg := null;
  begin perform * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b111ab00-0000-4000-8000-0000000000f3','Billing free retired legacy model');
  exception when invalid_parameter_value then msg := sqlerrm; end;
  if msg is distinct from 'Generation model unavailable' then raise exception 'Retired legacy model accepted: %', msg; end if;
  msg := null;
  -- A model above the Free price per video is refused and does not use the Free video.
  begin perform * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b111ab00-0000-4000-8000-0000000000f1','Billing free expensive model','seedance');
  exception when raise_exception then msg := sqlerrm; end;
  if msg is distinct from 'Plan model unavailable' then raise exception 'Free accepted an expensive model: %', msg; end if;
  msg := null;
  select * into status from public.get_my_billing_status();
  if status.generations_used <> 0 or status.used_micro_usd <> 0 then raise exception 'Refused model counted on Free: %', status; end if;
  perform * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b111ab00-0000-4000-8000-000000000001','Billing free prompt one','kling');
  -- A replay of an existing request is not a new generation.
  perform * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b111ab00-0000-4000-8000-000000000001','Billing free prompt one','kling');
  begin perform * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b111ab00-0000-4000-8000-000000000002','Billing free prompt two','kling');
  exception when raise_exception then msg := sqlerrm; end;
  if msg is distinct from 'Plan generation limit reached' then raise exception 'Second Free generation was not refused: %', msg; end if;
  select * into status from public.get_my_billing_status();
  if status.generations_used <> 1 or status.used_micro_usd <> 700000 then raise exception 'Free usage wrong: %', status; end if;
end $$;

-- A failed generation (settled with no charge) gives the slot back.
reset role;
select private.settle_generation_budget(id, 0) from public.generation_jobs where client_request_id='b111ab00-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111"}',true);
do $$ begin
  perform * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b111ab00-0000-4000-8000-000000000005','Billing free after refund','kling');
end $$;

-- Kaspi request: idempotent per user, plan switch updates the pending request.
do $$ declare a record; b record; c record; begin
  begin perform * from public.create_manual_payment_request('enterprise'); raise exception 'Unknown plan accepted';
  exception when invalid_parameter_value then null; end;
  select * into a from public.create_manual_payment_request('pro');
  if a.reference !~ '^VS-[0-9A-F]{6}$' or a.plan <> 'pro' or a.amount_kzt <> 5000 then raise exception 'Kaspi request wrong: %', a; end if;
  select * into b from public.create_manual_payment_request('pro');
  if b.reference <> a.reference then raise exception 'Kaspi request not reused'; end if;
  select * into c from public.create_manual_payment_request('studio');
  if c.reference <> a.reference or c.plan <> 'studio' or c.amount_kzt <> 10000 then raise exception 'Kaspi plan switch wrong: %', c; end if;
  if (select pending_reference from public.get_my_billing_status()) <> a.reference then raise exception 'Pending reference not shown'; end if;
end $$;

-- Operator approves: Studio for a month; more generations are allowed within its budget.
set local role service_role;
do $$ declare req uuid; result record; begin
  if (select count(*) from public.billing_list_pending_requests()) <> 1 then raise exception 'Pending list wrong'; end if;
  select id into req from private.billing_manual_requests where user_id='11111111-1111-4111-8111-111111111111' and status='pending';
  select * into result from public.billing_approve_manual_request(req, 'operator@example.invalid');
  if result.plan <> 'studio' or result.period_end < now() + interval '27 days' then raise exception 'Approval result wrong: %', result; end if;
  begin perform public.billing_approve_manual_request(req, 'operator@example.invalid'); raise exception 'Approved twice';
  exception when no_data_found then null; end;
  if public.billing_reject_manual_request(req, 'operator@example.invalid') then raise exception 'Rejected an approved request'; end if;
end $$;
-- Count this transaction's jobs inside the new period (created_at is the transaction start).
reset role;
update private.billing_subscriptions set current_period_start = now() - interval '1 minute' where user_id='11111111-1111-4111-8111-111111111111';
update private.billing_plans set monthly_budget_micro_usd = 1400000 where plan = 'studio';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111"}',true);
do $$ declare msg text; status record; begin
  select * into status from public.get_my_billing_status();
  if status.plan <> 'studio' or status.source <> 'kaspi' or status.generation_limit is distinct from 10 or status.pending_reference is not null then
    raise exception 'Studio status wrong: %', status; end if;
  -- 1 active Kling job (700000) already counts; one more fits in 1400000, the next does not.
  perform * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b111ab00-0000-4000-8000-000000000006','Billing studio prompt one','kling');
  begin perform * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b111ab00-0000-4000-8000-000000000007','Billing studio prompt two','kling');
  exception when raise_exception then msg := sqlerrm; end;
  if msg is distinct from 'Plan monthly budget used up' then raise exception 'Studio budget not enforced: %', msg; end if;
end $$;

-- Stripe webhook state: stale and foreign inactive events are ignored; Kaspi blocks while card is active.
set local role service_role;
do $$ declare t timestamptz := now(); req uuid; begin
  if (select r.result from public.billing_apply_stripe_subscription('22222222-2222-4222-8222-222222222222','pro','active','cus_A1','sub_A1',t,t+interval '1 month',false,t) r) <> 'applied' then
    raise exception 'First Stripe event not applied'; end if;
  if (select r.result from public.billing_apply_stripe_subscription('22222222-2222-4222-8222-222222222222','pro','canceled','cus_A1','sub_A1',t,t+interval '1 month',false,t-interval '1 hour') r) = 'applied' then
    raise exception 'Stale Stripe event applied'; end if;
  if (select r.result from public.billing_apply_stripe_subscription('22222222-2222-4222-8222-222222222222','studio','canceled','cus_A1','sub_OLD',t,t+interval '1 month',false,t+interval '1 hour') r) = 'applied' then
    raise exception 'Inactive event for another subscription applied'; end if;
  if (select r.result from public.billing_apply_stripe_subscription('22222222-2222-4222-8222-222222222222','pro','active','cus_A1','sub_A1',t,t+interval '1 month',true,t+interval '2 hours') r) <> 'applied' then
    raise exception 'Newer Stripe event not applied'; end if;
  if not (select cancel_at_period_end from private.billing_subscriptions where user_id='22222222-2222-4222-8222-222222222222') then
    raise exception 'cancel_at_period_end not stored'; end if;
  begin perform public.billing_apply_stripe_subscription('44444444-4444-4444-8444-444444444444','pro','active','cus_A1','sub_A2',t,t+interval '1 month',false,t);
    raise exception 'Unknown user accepted';
  exception when no_data_found then null; end;
  insert into private.billing_manual_requests(reference,user_id,plan,amount_kzt) values ('VS-ABC123','22222222-2222-4222-8222-222222222222','pro',5000) returning id into req;
  begin perform public.billing_approve_manual_request(req,'operator@example.invalid'); raise exception 'Kaspi approved over an active card subscription';
  exception when raise_exception then null; end;
  if not public.billing_reject_manual_request(req,'operator@example.invalid') then raise exception 'Reject failed'; end if;
end $$;

rollback;
