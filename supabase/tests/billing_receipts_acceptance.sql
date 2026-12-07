-- Kaspi receipts (20261208100000): private bucket, message table, billing_add_receipt limits, list and viewer RPCs.
begin;

insert into auth.users(id,email,email_confirmed_at) values
  ('0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a01','receipt-a@example.invalid',now()),
  ('0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a02','receipt-b@example.invalid',now());
insert into private.billing_manual_requests(id,reference,user_id,plan,amount_kzt) values
  ('0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b01','VS-0000C1','0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a01','pro',5000),
  ('0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b02','VS-0000C2','0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a02','pro',5000);

-- Bucket, columns and privileges.
do $$ begin
  if not exists (select 1 from storage.buckets where id='billing-receipts' and not public and file_size_limit=4194304
      and allowed_mime_types = array['image/jpeg','image/png','image/webp','application/pdf']) then raise exception 'Receipt bucket wrong'; end if;
  if not (select relrowsecurity from pg_class where oid='private.billing_request_messages'::regclass) then raise exception 'RLS off'; end if;
  if exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and qual like '%billing-receipts%') then raise exception 'Receipt bucket has a policy'; end if;
  if has_table_privilege('anon','private.billing_request_messages','SELECT') or has_table_privilege('authenticated','private.billing_request_messages','SELECT')
    or has_table_privilege('authenticated','private.billing_request_messages','INSERT') or not has_table_privilege('service_role','private.billing_request_messages','SELECT')
    then raise exception 'Message table grants wrong'; end if;
  if has_function_privilege('anon','public.billing_add_receipt(uuid,uuid,text,text,text,integer)','EXECUTE')
    or has_function_privilege('authenticated','public.billing_add_receipt(uuid,uuid,text,text,text,integer)','EXECUTE')
    or has_function_privilege('anon','public.billing_get_receipt(uuid)','EXECUTE') or has_function_privilege('authenticated','public.billing_get_receipt(uuid)','EXECUTE')
    or has_function_privilege('authenticated','public.billing_list_pending_requests()','EXECUTE')
    or not has_function_privilege('service_role','public.billing_add_receipt(uuid,uuid,text,text,text,integer)','EXECUTE')
    or not has_function_privilege('service_role','public.billing_get_receipt(uuid)','EXECUTE')
    or not has_function_privilege('service_role','public.billing_list_pending_requests()','EXECUTE')
    or not has_function_privilege('authenticated','public.get_my_billing_status()','EXECUTE')
    or has_function_privilege('anon','public.create_manual_payment_request(text)','EXECUTE')
    or not has_function_privilege('authenticated','public.create_manual_payment_request(text)','EXECUTE')
    then raise exception 'Receipt function grants wrong'; end if;
end $$;

-- Table checks: operator needs an email, attachment columns go together, a message needs content.
do $$ begin
  begin insert into private.billing_request_messages(request_id,author,body) values ('0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b01','operator','hi'); raise exception 'Operator without email';
  exception when check_violation then null; end;
  begin insert into private.billing_request_messages(request_id,author,body,operator) values ('0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b01','user','hi','x@example.invalid'); raise exception 'User with operator';
  exception when check_violation then null; end;
  begin insert into private.billing_request_messages(request_id,author,body) values ('0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b01','user','   '); raise exception 'Blank message';
  exception when check_violation then null; end;
  begin insert into private.billing_request_messages(request_id,author,attachment_path) values ('0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b01','user','p'); raise exception 'Partial attachment';
  exception when check_violation then null; end;
  begin insert into private.billing_request_messages(request_id,author,attachment_path,attachment_mime,attachment_size) values ('0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b01','user','p','image/gif',10); raise exception 'Bad mime';
  exception when check_violation then null; end;
  begin insert into private.billing_request_messages(request_id,author,attachment_path,attachment_mime,attachment_size) values ('0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b01','user','p','image/png',4194305); raise exception 'Too large';
  exception when check_violation then null; end;
  begin insert into private.billing_request_messages(request_id,author,body) values ('0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b01','user',repeat('x',2001)); raise exception 'Long body';
  exception when check_violation then null; end;
end $$;

set local role service_role;

-- The receipt RPC: ownership, state, path prefix, and the stored row.
do $$ declare a constant uuid := '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a01'; b constant uuid := '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a02';
  ra constant uuid := '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b01'; rb constant uuid := '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b02';
  pa text := a::text || '/' || ra::text || '/'; msg uuid; unknown_id uuid; code text; row record; begin
  -- Not found and not yours are the same error.
  unknown_id := gen_random_uuid();
  begin perform public.billing_add_receipt(a, unknown_id, null, a::text || '/' || unknown_id::text || '/x.png', 'image/png', 10); raise exception 'Unknown request accepted';
  exception when sqlstate 'P0002' then null; end;
  begin perform public.billing_add_receipt(a, rb, null, a::text || '/' || rb::text || '/x.png', 'image/png', 10); raise exception 'Foreign request accepted';
  exception when sqlstate 'P0002' then null; end;
  -- The path must start with user/request.
  foreach code in array array[b::text || '/' || ra::text || '/x.png', a::text || '/' || rb::text || '/x.png', 'x.png', pa || '../x.png', pa || 'a/b.png', pa] loop
    begin perform public.billing_add_receipt(a, ra, null, code, 'image/png', 10); raise exception 'Bad path accepted: %', code;
    exception when sqlstate '22023' then null; end;
  end loop;
  begin perform public.billing_add_receipt(a, ra, null, pa || 'x.gif', 'image/gif', 10); raise exception 'Bad mime accepted'; exception when sqlstate '22023' then null; end;
  begin perform public.billing_add_receipt(a, ra, null, pa || 'x.png', 'image/png', 0); raise exception 'Empty file accepted'; exception when sqlstate '22023' then null; end;
  begin perform public.billing_add_receipt(a, ra, null, pa || 'x.png', 'image/png', 4194305); raise exception 'Large file accepted'; exception when sqlstate '22023' then null; end;
  if exists (select 1 from private.billing_request_messages where request_id in (ra, rb)) then raise exception 'Refused call stored a message'; end if;

  msg := public.billing_add_receipt(a, ra, '  paid at 10:00  ', pa || 'one.png', 'image/png', 1234);
  select * into row from private.billing_request_messages where id = msg;
  if row.author <> 'user' or row.operator is not null or row.body <> 'paid at 10:00' or row.attachment_path <> pa || 'one.png'
    or row.attachment_mime <> 'image/png' or row.attachment_size <> 1234 or row.read_by_operator_at is not null then raise exception 'Stored message wrong: %', row; end if;
  if (select last_user_message_at from private.billing_manual_requests where id = ra) is null then raise exception 'last_user_message_at not set'; end if;
  if (select last_user_message_at from private.billing_manual_requests where id = rb) is not null then raise exception 'Other request touched'; end if;

  -- Viewer lookup.
  select * into row from public.billing_get_receipt(msg);
  if row.path <> pa || 'one.png' or row.mime <> 'image/png' then raise exception 'Receipt lookup wrong: %', row; end if;
  if exists (select 1 from public.billing_get_receipt(gen_random_uuid())) then raise exception 'Unknown message found'; end if;

  -- Five attachments per request; the sixth has its own error and stores nothing.
  for i in 2..5 loop perform public.billing_add_receipt(a, ra, null, pa || i || '.pdf', 'application/pdf', 100); end loop;
  begin perform public.billing_add_receipt(a, ra, null, pa || '6.pdf', 'application/pdf', 100); raise exception 'Sixth receipt accepted';
  exception when sqlstate 'P0430' then null; end;
  if (select count(*) from private.billing_request_messages where request_id = ra) <> 5 then raise exception 'Sixth receipt stored'; end if;
  -- Another request is unaffected.
  perform public.billing_add_receipt(b, rb, null, b::text || '/' || rb::text || '/one.webp', 'image/webp', 100);
end $$;

-- The list shows count, latest receipt id and its comment.
do $$ declare ra constant uuid := '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b01'; row record; last_id uuid; begin
  select m.id into last_id from private.billing_request_messages m where m.request_id = ra order by m.created_at desc, m.id desc limit 1;
  select * into row from public.billing_list_pending_requests() l where l.id = ra;
  if row.reference <> 'VS-0000C1' or row.receipt_count <> 5 or row.last_receipt_id <> last_id or row.last_comment is not null then
    raise exception 'List row wrong: %', row; end if;
  select * into row from public.billing_list_pending_requests() l where l.id = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b02';
  if row.receipt_count <> 1 then raise exception 'List count wrong: %', row; end if;
  -- A comment on the latest receipt is shown; blank comments are null.
  reset role;
  insert into private.billing_request_messages(request_id,author,body,attachment_path,attachment_mime,attachment_size,created_at)
    values (ra,'user','last note','p/q.png','image/png',5, clock_timestamp() + interval '1 minute');
  set local role service_role;
  select * into row from public.billing_list_pending_requests() l where l.id = ra;
  if row.receipt_count <> 6 or row.last_comment <> 'last note' then raise exception 'List comment wrong: %', row; end if;
end $$;

-- 10 user messages per request per hour (text-only messages count too).
reset role;
insert into auth.users(id,email,email_confirmed_at) values ('0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a03','receipt-c@example.invalid',now());
insert into private.billing_manual_requests(id,reference,user_id,plan,amount_kzt) values
  ('0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b03','VS-0000C3','0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a03','pro',5000);
insert into private.billing_request_messages(request_id,author,body) select '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b03','user','m' || g from generate_series(1,9) g;
insert into private.billing_request_messages(request_id,author,body,operator) values ('0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b03','operator','reply','op@example.invalid');
set local role service_role;
do $$ declare c constant uuid := '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a03'; rc constant uuid := '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b03'; begin
  -- 9 user messages and an operator reply: the tenth user message still fits, the eleventh does not.
  perform public.billing_add_receipt(c, rc, null, c::text || '/' || rc::text || '/a.jpg', 'image/jpeg', 100);
  begin perform public.billing_add_receipt(c, rc, null, c::text || '/' || rc::text || '/b.jpg', 'image/jpeg', 100); raise exception 'Eleventh message accepted';
  exception when sqlstate 'P0429' then null; end;
end $$;
-- Messages older than an hour do not count.
reset role;
update private.billing_request_messages set created_at = clock_timestamp() - interval '2 hours' where request_id = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b03' and body <> 'm1';
set local role service_role;
do $$ declare c constant uuid := '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a03'; rc constant uuid := '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b03'; begin
  perform public.billing_add_receipt(c, rc, null, c::text || '/' || rc::text || '/c.jpg', 'image/jpeg', 100);
end $$;

-- Only pending requests take receipts; a decided request is refused with its own error.
do $$ declare b constant uuid := '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a02'; rb constant uuid := '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b02'; begin
  if not public.billing_reject_manual_request(rb, 'operator@example.invalid') then raise exception 'Reject failed'; end if;
  begin perform public.billing_add_receipt(b, rb, null, b::text || '/' || rb::text || '/two.png', 'image/png', 100); raise exception 'Receipt on rejected request accepted';
  exception when sqlstate 'P0001' then null; end;
  if exists (select 1 from public.billing_list_pending_requests() l where l.id = rb) then raise exception 'Rejected request still listed'; end if;
end $$;

-- A signed-in user sees the pending request id and gets it from the create RPC; messages disappear with the request.
reset role;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a01"}',true);
do $$ declare r record; begin
  select * into r from public.create_manual_payment_request('pro');
  if r.id <> '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b01' or r.reference <> 'VS-0000C1' then raise exception 'Create RPC id wrong: %', r; end if;
  if (select pending_id from public.get_my_billing_status()) <> r.id then raise exception 'pending_id wrong'; end if;
end $$;

-- anon and authenticated can neither read the table nor call the functions.
reset role;
do $$ declare denied integer := 0; r text; begin
  foreach r in array array['anon','authenticated'] loop
    execute format('set local role %I', r);
    begin perform count(*) from private.billing_request_messages; exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_add_receipt(gen_random_uuid(),gen_random_uuid(),null,'p','image/png',1); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_get_receipt(gen_random_uuid()); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_list_pending_requests(); exception when insufficient_privilege then denied := denied + 1; end;
    reset role;
  end loop;
  if denied <> 8 then raise exception 'Expected 8 denials, got %', denied; end if;
end $$;

-- Deleting a request deletes its messages.
delete from private.billing_manual_requests where id = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b03';
do $$ begin
  if exists (select 1 from private.billing_request_messages where request_id = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b03') then raise exception 'Messages survived request delete'; end if;
end $$;

rollback;
