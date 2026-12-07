-- A pending Kaspi request could be switched to another plan after the user had paid and sent a
-- receipt, so the operator saw a different amount and plan than the transfer. The plan can now
-- change only while the request has no receipt and no chat message; otherwise P0001 is raised
-- with the message 'Pending payment request already has a receipt or messages' (the app maps it
-- to a user-facing text). Same signature, return type and grants as 20261208100000.
create or replace function private.create_manual_payment_request(requested_plan text)
returns table(reference text, plan text, amount_kzt integer, id uuid)
language plpgsql volatile security definer set search_path = '' as $$
declare caller uuid := (select auth.uid()); price integer; existing private.billing_manual_requests; created private.billing_manual_requests;
  caller_email text; code text;
begin
  if caller is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if requested_plan is null or requested_plan not in ('pro','studio') then raise exception 'Invalid billing plan' using errcode = '22023'; end if;
  select p.price_kzt into price from private.billing_plans p where p.plan = requested_plan;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('billing-manual:' || caller::text, 0));
  select * into existing from private.billing_manual_requests r where r.user_id = caller and r.status = 'pending' for update;
  if found then
    if existing.plan <> requested_plan then
      if exists (select 1 from private.billing_request_messages m where m.request_id = existing.id) then
        raise exception 'Pending payment request already has a receipt or messages' using errcode = 'P0001';
      end if;
      update private.billing_manual_requests r set plan = requested_plan, amount_kzt = price where r.id = existing.id returning * into existing;
    end if;
    return query select existing.reference, existing.plan, existing.amount_kzt, existing.id; return;
  end if;
  select u.email into caller_email from auth.users u where u.id = caller;
  for attempt in 1..5 loop
    code := 'VS-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(gen_random_uuid()::text, '-', ''), 1, 6));
    begin
      insert into private.billing_manual_requests(reference, user_id, user_email, plan, amount_kzt)
        values (code, caller, pg_catalog.left(caller_email, 320), requested_plan, price) returning * into created;
      return query select created.reference, created.plan, created.amount_kzt, created.id; return;
    exception when unique_violation then
      if exists (select 1 from private.billing_manual_requests r where r.user_id = caller and r.status = 'pending') then raise; end if;
    end;
  end loop;
  raise exception 'Could not allocate payment reference' using errcode = 'P0001';
end $$;
revoke all on function private.create_manual_payment_request(text) from public, anon;
grant execute on function private.create_manual_payment_request(text) to authenticated;
