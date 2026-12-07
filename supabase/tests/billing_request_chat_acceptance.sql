-- Kaspi request chat (20261208110000): ownership, hidden operator email, needs_info, unread counts, limits, grants.
begin;

insert into auth.users(id,email,email_confirmed_at) values
  ('0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01','chat-a@example.invalid',now()),
  ('0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02','chat-b@example.invalid',now());
insert into private.billing_manual_requests(id,reference,user_id,user_email,plan,amount_kzt) values
  ('0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01','VS-0000D1','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01','chat-a@example.invalid','pro',5000),
  ('0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d02','VS-0000D2','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02','chat-b@example.invalid','pro',5000);

-- Privileges: service_role only, nothing for anon/authenticated.
do $$ declare f text; begin
  foreach f in array array[
    'public.billing_add_user_message(uuid,uuid,text)', 'public.billing_add_operator_message(uuid,text,text,boolean)',
    'public.billing_get_thread(uuid)', 'public.billing_list_thread_messages(uuid)', 'public.billing_mark_thread_read_by_operator(uuid)',
    'public.billing_list_inbox()', 'public.billing_unread_count()', 'public.billing_list_my_requests(uuid)',
    'public.billing_get_my_request(uuid,uuid)', 'public.billing_list_my_thread(uuid,uuid)', 'public.billing_mark_thread_read_by_user(uuid,uuid)'] loop
    if has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE') or not has_function_privilege('service_role', f, 'EXECUTE') then
      raise exception 'Grants wrong for %', f; end if;
  end loop;
end $$;

set local role service_role;

do $$ declare a constant uuid := '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01'; b constant uuid := '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02';
  ra constant uuid := '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01'; rb constant uuid := '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d02';
  m1 uuid; m2 uuid; row record; n integer; begin
  -- Validation and ownership of user messages.
  begin perform public.billing_add_user_message(a, rb, 'hello'); raise exception 'Foreign request accepted'; exception when sqlstate 'P0002' then null; end;
  begin perform public.billing_add_user_message(a, gen_random_uuid(), 'hello'); raise exception 'Unknown request accepted'; exception when sqlstate 'P0002' then null; end;
  begin perform public.billing_add_user_message(a, ra, '   '); raise exception 'Blank accepted'; exception when sqlstate '22023' then null; end;
  begin perform public.billing_add_user_message(a, ra, null); raise exception 'Null accepted'; exception when sqlstate '22023' then null; end;
  begin perform public.billing_add_user_message(a, ra, repeat('x', 2001)); raise exception 'Long accepted'; exception when sqlstate '22023' then null; end;
  begin perform public.billing_add_user_message(null, ra, 'x'); raise exception 'Null user accepted'; exception when sqlstate '22023' then null; end;
  if exists (select 1 from private.billing_request_messages where request_id in (ra, rb)) then raise exception 'Refused call stored a message'; end if;

  m1 := public.billing_add_user_message(a, ra, '  Paid, please check  ');
  select * into row from private.billing_request_messages where id = m1;
  if row.author <> 'user' or row.body <> 'Paid, please check' or row.operator is not null or row.read_by_operator_at is not null then raise exception 'User message wrong: %', row; end if;
  if (select last_user_message_at from private.billing_manual_requests where id = ra) is null then raise exception 'last_user_message_at not set'; end if;

  -- Operator messages: validation, rate limit action, needs_info.
  begin perform public.billing_add_operator_message(ra, '', 'x', false); raise exception 'Empty operator accepted'; exception when sqlstate '22023' then null; end;
  begin perform public.billing_add_operator_message(ra, repeat('o', 321), 'x', false); raise exception 'Long operator accepted'; exception when sqlstate '22023' then null; end;
  begin perform public.billing_add_operator_message(ra, 'op@example.invalid', ' ', false); raise exception 'Blank accepted'; exception when sqlstate '22023' then null; end;
  begin perform public.billing_add_operator_message(ra, 'op@example.invalid', repeat('x', 2001), false); raise exception 'Long accepted'; exception when sqlstate '22023' then null; end;
  begin perform public.billing_add_operator_message(gen_random_uuid(), 'op@example.invalid', 'x', false); raise exception 'Unknown accepted'; exception when sqlstate 'P0002' then null; end;
  if (select needs_info from private.billing_manual_requests where id = ra) then raise exception 'needs_info set early'; end if;
  m2 := public.billing_add_operator_message(ra, 'op@example.invalid', 'Which bank?', false);
  if (select needs_info from private.billing_manual_requests where id = ra) then raise exception 'needs_info set without ask_info'; end if;
  perform public.billing_add_operator_message(ra, 'op@example.invalid', 'What is the time of the transfer?', true);
  if not (select needs_info from private.billing_manual_requests where id = ra) then raise exception 'needs_info not set'; end if;
  if (select count(*) from private.billing_operator_actions where operator = 'op@example.invalid' and action = 'message') <> 2 then raise exception 'Operator limit did not count messages'; end if;

  -- Operator thread and inbox.
  select * into row from public.billing_get_thread(ra);
  if row.reference <> 'VS-0000D1' or row.user_email <> 'chat-a@example.invalid' or row.status <> 'pending' or not row.needs_info then raise exception 'Thread wrong: %', row; end if;
  if exists (select 1 from public.billing_get_thread(gen_random_uuid())) then raise exception 'Unknown thread found'; end if;
  if (select count(*) from public.billing_list_thread_messages(ra)) <> 3 or (select author from public.billing_list_thread_messages(ra) limit 1) <> 'user' then raise exception 'Thread messages wrong'; end if;
  select * into row from public.billing_list_inbox() i where i.id = ra;
  if row.unread_count <> 1 or not row.needs_info or row.status <> 'pending' then raise exception 'Inbox row wrong: %', row; end if;
  if exists (select 1 from public.billing_list_inbox() i where i.id = rb) then raise exception 'Request without messages in inbox'; end if;
  if public.billing_unread_count() <> 1 then raise exception 'Unread count wrong'; end if;

  -- User view: own requests only, operator email never returned, unread operator messages counted.
  select * into row from public.billing_list_my_requests(a);
  if row.id <> ra or row.unread_count <> 2 or not row.needs_info or row.receipt_count <> 0 then raise exception 'My request wrong: %', row; end if;
  if (select count(*) from public.billing_list_my_requests(a)) <> 1 then raise exception 'My requests leak'; end if;
  if (select count(*) from public.billing_get_my_request(a, rb)) <> 0 or (select count(*) from public.billing_get_my_request(a, ra)) <> 1 then raise exception 'get_my_request ownership wrong'; end if;
  if exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public'
      and p.proname in ('billing_list_my_thread','billing_list_my_requests','billing_get_my_request') and 'operator' = any(p.proargnames)) then raise exception 'User RPC exposes operator'; end if;
  if (select count(*) from public.billing_list_my_thread(a, ra)) <> 3 then raise exception 'My thread wrong'; end if;
  begin perform public.billing_list_my_thread(a, rb); raise exception 'Foreign thread readable'; exception when sqlstate 'P0002' then null; end;
  begin perform public.billing_mark_thread_read_by_user(a, rb); raise exception 'Foreign mark accepted'; exception when sqlstate 'P0002' then null; end;
  if public.billing_mark_thread_read_by_user(b, rb) <> 0 then raise exception 'Mark touched nothing expected'; end if;
  if public.billing_mark_thread_read_by_user(a, ra) <> 2 or public.billing_mark_thread_read_by_user(a, ra) <> 0 then raise exception 'Mark by user wrong'; end if;
  if (select unread_count from public.billing_list_my_requests(a)) <> 0 then raise exception 'User unread not cleared'; end if;
  if (select count(*) from private.billing_request_messages where request_id = ra and author = 'user' and read_by_operator_at is not null) <> 0 then raise exception 'User mark touched user messages'; end if;

  -- The user's reply clears needs_info; operator mark-read clears the unread counters.
  perform public.billing_add_user_message(a, ra, 'At 10:00');
  if (select needs_info from private.billing_manual_requests where id = ra) then raise exception 'needs_info not cleared by user'; end if;
  if public.billing_unread_count() <> 2 then raise exception 'Unread count after reply wrong'; end if;
  if public.billing_mark_thread_read_by_operator(ra) <> 2 or public.billing_mark_thread_read_by_operator(ra) <> 0 then raise exception 'Mark by operator wrong'; end if;
  if public.billing_unread_count() <> 0 then raise exception 'Unread not cleared'; end if;

  -- ask_info on a decided request does not set needs_info; a decision clears an open question.
  perform public.billing_add_operator_message(ra, 'op@example.invalid', 'One more thing', true);
  if not (select needs_info from private.billing_manual_requests where id = ra) then raise exception 'needs_info not set again'; end if;
  if not public.billing_reject_manual_request(ra, 'op@example.invalid') then raise exception 'Reject failed'; end if;
  if (select needs_info from private.billing_manual_requests where id = ra) then raise exception 'Decision did not clear needs_info'; end if;
  perform public.billing_add_operator_message(ra, 'op@example.invalid', 'Rejected: wrong amount', true);
  if (select needs_info from private.billing_manual_requests where id = ra) then raise exception 'needs_info set on decided request'; end if;
  if (select status from public.billing_list_my_requests(a)) <> 'rejected' then raise exception 'Status wrong'; end if;

  -- A rejected request still takes user messages.
  perform public.billing_add_user_message(a, ra, 'Why was it rejected?');
end $$;

-- Requests decided more than 30 days ago refuse user messages (own error) but stay readable.
reset role;
update private.billing_manual_requests set decided_at = clock_timestamp() - interval '31 days' where id = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01';
set local role service_role;
do $$ declare a constant uuid := '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01'; ra constant uuid := '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01'; n integer; begin
  select count(*) into n from private.billing_request_messages where request_id = ra;
  begin perform public.billing_add_user_message(a, ra, 'late'); raise exception 'Old request accepted'; exception when sqlstate 'P0001' then null; end;
  if (select count(*) from private.billing_request_messages where request_id = ra) <> n then raise exception 'Old request stored a message'; end if;
  if (select count(*) from public.billing_list_my_thread(a, ra)) <> n then raise exception 'Old thread not readable'; end if;
end $$;

-- 10 user messages per request per hour, shared with receipts; operator messages do not count.
do $$ declare b constant uuid := '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02'; rb constant uuid := '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d02'; begin
  perform public.billing_add_receipt(b, rb, null, b::text || '/' || rb::text || '/a.png', 'image/png', 100);
  for i in 1..8 loop perform public.billing_add_user_message(b, rb, 'm' || i); perform public.billing_add_operator_message(rb, 'op2@example.invalid', 'r' || i, false); end loop;
  perform public.billing_add_user_message(b, rb, 'tenth');
  begin perform public.billing_add_user_message(b, rb, 'eleventh'); raise exception 'Eleventh accepted'; exception when sqlstate 'P0429' then null; end;
  begin perform public.billing_add_receipt(b, rb, null, b::text || '/' || rb::text || '/b.png', 'image/png', 100); raise exception 'Receipt over limit accepted'; exception when sqlstate 'P0429' then null; end;
  if (select receipt_count from public.billing_get_my_request(b, rb)) <> 1 then raise exception 'Receipt count wrong'; end if;
end $$;

-- Operator rate limit: 20 actions of any kind per minute, messages included.
do $$ declare rb constant uuid := '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d02'; begin
  -- op2 already sent 8 messages above.
  for i in 1..12 loop perform public.billing_add_operator_message(rb, 'op2@example.invalid', 'x' || i, false); end loop;
  begin perform public.billing_add_operator_message(rb, 'op2@example.invalid', 'over', false); raise exception 'Message not limited'; exception when sqlstate 'P0429' then null; end;
  begin perform public.billing_reject_manual_request(rb, 'op2@example.invalid'); raise exception 'Decision not limited by messages'; exception when sqlstate 'P0429' then null; end;
end $$;

-- Inbox order: latest user activity first.
reset role;
update private.billing_manual_requests set last_user_message_at = clock_timestamp() + interval '1 day' where id = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d02';
set local role service_role;
do $$ begin
  if (select id from public.billing_list_inbox() limit 1) <> '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d02' then raise exception 'Inbox order wrong'; end if;
end $$;

-- anon and authenticated are denied.
reset role;
do $$ declare denied integer := 0; r text; begin
  foreach r in array array['anon','authenticated'] loop
    execute format('set local role %I', r);
    begin perform public.billing_add_user_message(gen_random_uuid(), gen_random_uuid(), 'x'); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_add_operator_message(gen_random_uuid(), 'x', 'x', false); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_list_inbox(); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_unread_count(); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_list_my_requests(gen_random_uuid()); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_list_my_thread(gen_random_uuid(), gen_random_uuid()); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_mark_thread_read_by_user(gen_random_uuid(), gen_random_uuid()); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_get_thread(gen_random_uuid()); exception when insufficient_privilege then denied := denied + 1; end;
    reset role;
  end loop;
  if denied <> 16 then raise exception 'Expected 16 denials, got %', denied; end if;
end $$;

rollback;
