-- A pending Kaspi request may switch plan only until the payer has sent a receipt or a message.
-- Afterwards the amount the operator sees must stay the amount the user paid.
begin;
insert into auth.users(id,email,email_confirmed_at) values
  ('0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01','switch-a@example.invalid',now()),
  ('0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02','switch-b@example.invalid',now());

-- No receipt or message: switching still works and keeps the same reference.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01"}',true);
do $$ declare first_row record; second_row record; begin
  select * into first_row from public.create_manual_payment_request('pro');
  select * into second_row from public.create_manual_payment_request('studio');
  if second_row.id <> first_row.id or second_row.reference <> first_row.reference or second_row.plan <> 'studio' or second_row.amount_kzt <= first_row.amount_kzt then
    raise exception 'SW plan switch without receipt broke'; end if;
  select * into second_row from public.create_manual_payment_request('studio');
  if second_row.plan <> 'studio' then raise exception 'SW same-plan reuse broke'; end if;
end $$;

-- Receipt attached: the plan is locked, the same plan is still returned.
select set_config('request.jwt.claims','{"sub":"0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02"}',true);
select * from public.create_manual_payment_request('pro');
set local role service_role;
do $$ declare rid uuid; begin
  select id into rid from private.billing_manual_requests where user_id='0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02' and status='pending';
  perform public.billing_add_receipt('0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02',rid,'paid','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02/'||rid||'/sw.png','image/png',100);
end $$;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02"}',true);
do $$ declare r record; begin
  begin
    perform * from public.create_manual_payment_request('studio');
    raise exception 'SW plan switch after receipt was allowed';
  exception when sqlstate 'P0001' then
    if sqlstate = 'P0001' and sqlerrm not like 'Pending payment request already has a receipt or messages%' then raise; end if;
  end;
  select * into r from public.create_manual_payment_request('pro');
  if r.plan <> 'pro' or r.amount_kzt <> 5000 then raise exception 'SW locked request changed or not reusable'; end if;
end $$;

-- A chat message alone (no receipt) locks the plan too.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01"}',true);
set local role service_role;
do $$ declare rid uuid; begin
  select id into rid from private.billing_manual_requests where user_id='0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01' and status='pending';
  perform public.billing_add_user_message('0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01',rid,'I paid');
end $$;
set local role authenticated;
do $$ begin
  begin
    perform * from public.create_manual_payment_request('pro');
    raise exception 'SW plan switch after message was allowed';
  exception when sqlstate 'P0001' then
    if sqlerrm not like 'Pending payment request already has a receipt or messages%' then raise; end if;
  end;
end $$;
rollback;
