-- Kaspi decision notices (20261208120000): chat message + notification for approve/reject/undo, email outbox,
-- reason validation, worker claim/complete/backoff, privileges.
begin;

insert into auth.users(id,email,email_confirmed_at) values
  ('0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e01','notice-ru@example.invalid',now()),
  ('0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e02','notice-en@example.invalid',now()),
  ('0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e03','notice-kk@example.invalid',now()),
  ('0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e04','notice-gone@example.invalid',now()),
  ('0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e05','notice-unconfirmed@example.invalid',null);
-- Phone-only style account: the email is gone (profile sync trigger skipped).
set local session_replication_role = replica;
update auth.users set email = null where id = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e04';
set local session_replication_role = origin;
update public.profiles set language = 'en' where id = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e02';
update public.profiles set language = 'kk' where id = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e03';
insert into private.billing_manual_requests(id,reference,user_id,user_email,plan,amount_kzt) values
  ('0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f01','VS-0000E1','0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e01','notice-ru@example.invalid','pro',5000),
  ('0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f02','VS-0000E2','0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e02','notice-en@example.invalid','pro',5000),
  ('0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f03','VS-0000E3','0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e03','notice-kk@example.invalid','studio',10000),
  ('0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f04','VS-0000E4','0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e04',null,'pro',5000),
  ('0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f05','VS-0000E5','0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e05','notice-unconfirmed@example.invalid','pro',5000);

-- Privileges: the three RPCs and the worker RPCs are service_role only; the outbox table is closed.
do $$ declare f text; begin
  foreach f in array array[
    'public.billing_approve_manual_request(uuid,text)', 'public.billing_reject_manual_request(uuid,text,text)',
    'public.billing_undo_manual_decision(uuid,text)', 'public.billing_email_claim(integer)',
    'public.billing_email_claim_by_request(uuid,integer)', 'public.billing_email_complete(uuid,boolean,text)'] loop
    if has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE') or not has_function_privilege('service_role', f, 'EXECUTE') then
      raise exception 'Grants wrong for %', f; end if;
  end loop;
  if to_regprocedure('public.billing_reject_manual_request(uuid,text)') is not null then raise exception 'Old reject signature still exists'; end if;
  foreach f in array array['private.billing_email_claim_core(uuid,integer)', 'private.billing_notify_decision(private.billing_manual_requests,text,text,timestamptz,text,text)',
    'private.billing_decision_text(text,text,text,text,text)'] loop
    if has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE') or has_function_privilege('service_role', f, 'EXECUTE') then
      raise exception 'Internal function % is callable', f; end if;
  end loop;
  if has_table_privilege('anon', 'private.billing_email_outbox', 'SELECT') or has_table_privilege('authenticated', 'private.billing_email_outbox', 'SELECT')
    or has_table_privilege('authenticated', 'private.billing_email_outbox', 'INSERT') or has_table_privilege('service_role', 'private.billing_email_outbox', 'SELECT') then
    raise exception 'Outbox table is reachable'; end if;
  if not (select relrowsecurity from pg_class where oid = 'private.billing_email_outbox'::regclass) then raise exception 'Outbox RLS off'; end if;
end $$;

do $$ declare
  r1 constant uuid := '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f01'; r2 constant uuid := '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f02';
  r3 constant uuid := '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f03'; r4 constant uuid := '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f04';
  r5 constant uuid := '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f05';
  u1 constant uuid := '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e01'; u2 constant uuid := '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e02';
  u3 constant uuid := '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e03'; u4 constant uuid := '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e04';
  msg record; note record; mail record; n integer; id1 uuid; id2 uuid; res text; claimed record;
begin
  -- Approve (ru): message, notification, one email with locale and payload.
  perform public.billing_approve_manual_request(r1, 'ntc-a@example.invalid');
  select * into msg from private.billing_request_messages where request_id = r1;
  if msg.author <> 'operator' or msg.operator <> 'ntc-a@example.invalid' or msg.body not like 'Тариф «Pro» активен до %' then raise exception 'Approve message wrong: %', msg; end if;
  select * into note from public.notifications where user_id = u1;
  if note.kind <> 'system' or note.title <> 'Оплата подтверждена' or note.body not like '%(VS-0000E1)' or note.read_at is not null then raise exception 'Approve notification wrong: %', note; end if;
  if (select count(*) from private.billing_email_outbox where request_id = r1) <> 1 then raise exception 'Approve email count wrong'; end if;
  select * into mail from private.billing_email_outbox where request_id = r1;
  if mail.kind <> 'approved' or mail.locale <> 'ru' or mail.to_email <> 'notice-ru@example.invalid' or mail.status <> 'pending' or mail.attempts <> 0
    or mail.user_id <> u1 or mail.payload->>'reference' <> 'VS-0000E1' or mail.payload->>'plan' <> 'pro' or (mail.payload->>'amount_kzt')::int <> 5000
    or (mail.payload->>'period_end') is null or mail.payload ? 'reason' then raise exception 'Approve email wrong: %', mail; end if;

  -- Reject (en) with a trimmed reason; message, notification and email carry it.
  if not public.billing_reject_manual_request(r2, 'ntc-a@example.invalid', '  Amount does not match  ') then raise exception 'Reject failed'; end if;
  select * into msg from private.billing_request_messages where request_id = r2;
  if msg.body <> 'We could not confirm your payment. Reason: Amount does not match' then raise exception 'Reject message wrong: %', msg.body; end if;
  select * into note from public.notifications where user_id = u2;
  if note.title <> 'Payment rejected' or note.body not like '%Reason: Amount does not match (VS-0000E2)' then raise exception 'Reject notification wrong: %', note; end if;
  select * into mail from private.billing_email_outbox where request_id = r2;
  if mail.kind <> 'rejected' or mail.locale <> 'en' or mail.payload->>'reason' <> 'Amount does not match' then raise exception 'Reject email wrong: %', mail; end if;

  -- Reject (kk) without a reason; blank reason counts as none.
  if not public.billing_reject_manual_request(r3, 'ntc-a@example.invalid', '   ') then raise exception 'Reject failed'; end if;
  select * into msg from private.billing_request_messages where request_id = r3;
  if msg.body <> 'Төлемді растай алмадық.' then raise exception 'kk reject message wrong: %', msg.body; end if;
  select * into mail from private.billing_email_outbox where request_id = r3;
  if mail.locale <> 'kk' or mail.payload ? 'reason' then raise exception 'kk reject email wrong: %', mail; end if;

  -- No confirmed email: message and notification, no email.
  perform public.billing_approve_manual_request(r4, 'ntc-a@example.invalid');
  if not exists (select 1 from private.billing_request_messages where request_id = r4) or not exists (select 1 from public.notifications where user_id = u4)
    then raise exception 'No message or notification without email'; end if;
  if exists (select 1 from private.billing_email_outbox where request_id = r4) then raise exception 'Email queued for a user without email'; end if;
  perform public.billing_reject_manual_request(r5, 'ntc-a@example.invalid');
  if exists (select 1 from private.billing_email_outbox where request_id = r5) then raise exception 'Email queued for an unconfirmed address'; end if;

  -- Reason validation: 500 allowed, 501 refused with nothing changed (the request stays pending).
  begin perform public.billing_reject_manual_request(gen_random_uuid(), 'ntc-b@example.invalid', repeat('x', 501)); raise exception 'Long reason accepted';
  exception when sqlstate '22023' then null; end;
  begin perform public.billing_reject_manual_request(gen_random_uuid(), 'ntc-b@example.invalid', repeat(' ', 10) || repeat('x', 501)); raise exception 'Long reason accepted';
  exception when sqlstate '22023' then null; end;
  -- A request that is no longer pending: false and no new notices.
  select count(*) into n from private.billing_request_messages;
  if public.billing_reject_manual_request(r1, 'ntc-b@example.invalid', 'late') then raise exception 'Rejected an approved request'; end if;
  if (select count(*) from private.billing_request_messages) <> n then raise exception 'Notice written for a no-op reject'; end if;

  -- Undo of an approval: message + notification, pending email cancelled, no new email.
  perform public.billing_undo_manual_decision(r1, 'ntc-c@example.invalid');
  if (select status from private.billing_email_outbox where request_id = r1) <> 'cancelled' then raise exception 'Pending email not cancelled'; end if;
  if (select count(*) from private.billing_email_outbox where request_id = r1) <> 1 then raise exception 'Undo queued an email'; end if;
  select * into msg from private.billing_request_messages where request_id = r1 order by created_at desc, id desc limit 1;
  if msg.body <> 'Решение отменено, заявка снова на рассмотрении.' or msg.operator <> 'ntc-c@example.invalid' then raise exception 'Undo message wrong: %', msg; end if;
  if (select count(*) from public.notifications where user_id = u1 and title = 'Решение отменено') <> 1 then raise exception 'Undo notification missing'; end if;
  -- Undo of a rejection in en.
  perform public.billing_undo_manual_decision(r2, 'ntc-c@example.invalid');
  select * into msg from private.billing_request_messages where request_id = r2 order by created_at desc, id desc limit 1;
  if msg.body <> 'The decision was cancelled and the request is under review again.' then raise exception 'en undo message wrong: %', msg.body; end if;
  if (select status from private.billing_email_outbox where request_id = r2) <> 'cancelled' then raise exception 'Reject email not cancelled'; end if;
  -- A sent email stays sent after undo.
  perform public.billing_approve_manual_request(r1, 'ntc-c@example.invalid');
  select id into id1 from private.billing_email_outbox where request_id = r1 and status = 'pending';
  if public.billing_email_complete(id1, true) <> 'sent' then raise exception 'Complete ok failed'; end if;
  perform public.billing_undo_manual_decision(r1, 'ntc-c@example.invalid');
  if (select status from private.billing_email_outbox where id = id1) <> 'sent' then raise exception 'Sent email changed by undo'; end if;
  if public.billing_email_complete(id1, false, 'x') is not null then raise exception 'Complete touched a sent row'; end if;

  -- Worker: clear the board, queue two emails for r2/r3 style rows through the real RPCs.
  delete from private.billing_email_outbox;
  perform public.billing_approve_manual_request(r1, 'ntc-d@example.invalid');
  select id into id1 from private.billing_email_outbox where request_id = r1;
  -- Claim by request: leases the row, counts the attempt; a second claim (either kind) sees nothing.
  select * into claimed from public.billing_email_claim_by_request(r2, 60);
  if claimed.id is not null then raise exception 'Claimed another request''s email'; end if;
  select * into claimed from public.billing_email_claim_by_request(r1, 60);
  if claimed.id <> id1 or claimed.attempts <> 1 or claimed.to_email <> 'notice-ru@example.invalid' or claimed.locale <> 'ru' then raise exception 'Claim by request wrong: %', claimed; end if;
  if exists (select 1 from public.billing_email_claim(300)) or exists (select 1 from public.billing_email_claim_by_request(r1, 60)) then raise exception 'Leased row claimed twice'; end if;
  -- Failure: backoff 1 minute, lease released, error code stored; invalid error text is replaced.
  if public.billing_email_complete(id1, false, 'resend_500') <> 'pending' then raise exception 'Failure should stay pending'; end if;
  select * into mail from private.billing_email_outbox where id = id1;
  if mail.last_error <> 'resend_500' or mail.lease_until is not null or mail.next_attempt_at < clock_timestamp() + interval '50 seconds'
    or mail.next_attempt_at > clock_timestamp() + interval '70 seconds' then raise exception 'Backoff 1 wrong: %', mail; end if;
  if exists (select 1 from public.billing_email_claim(300)) then raise exception 'Claimed before next_attempt_at'; end if;
  -- Walk the rest: attempts 2..8 with backoff 5, 15, 60, 240, 240, 240, then failed.
  declare expected interval[] := array['5 minutes','15 minutes','60 minutes','240 minutes','240 minutes','240 minutes']; i integer; begin
    for i in 2..7 loop
      update private.billing_email_outbox set next_attempt_at = clock_timestamp() - interval '1 second' where id = id1;
      select * into claimed from public.billing_email_claim(300);
      if claimed.id <> id1 or claimed.attempts <> i then raise exception 'Claim % wrong: %', i, claimed; end if;
      res := public.billing_email_complete(id1, false, 'email: bad address with spaces');
      if res <> 'pending' then raise exception 'Attempt % should stay pending', i; end if;
      select * into mail from private.billing_email_outbox where id = id1;
      if mail.last_error <> 'unknown' then raise exception 'Free text stored as error: %', mail.last_error; end if;
      if abs(extract(epoch from (mail.next_attempt_at - clock_timestamp())) - extract(epoch from expected[i - 1])) > 20 then
        raise exception 'Backoff after attempt % wrong: %', i, mail.next_attempt_at - clock_timestamp(); end if;
    end loop;
  end;
  update private.billing_email_outbox set next_attempt_at = clock_timestamp() - interval '1 second' where id = id1;
  select * into claimed from public.billing_email_claim(300);
  if claimed.attempts <> 8 then raise exception 'Claim 8 wrong: %', claimed; end if;
  if public.billing_email_complete(id1, false, 'resend_500') <> 'failed' then raise exception 'Not failed after 8 attempts'; end if;
  if exists (select 1 from public.billing_email_claim(300)) then raise exception 'Failed row claimed'; end if;

  -- A lease that expired on the 8th attempt closes the row instead of a 9th send.
  insert into private.billing_email_outbox(request_id, user_id, to_email, kind, locale, attempts, lease_until)
    values (r3, u3, 'notice-kk@example.invalid', 'rejected', 'kk', 8, clock_timestamp() - interval '1 second') returning id into id2;
  if exists (select 1 from public.billing_email_claim(300)) then raise exception 'Ninth attempt claimed'; end if;
  if (select status from private.billing_email_outbox where id = id2) <> 'failed' then raise exception 'Expired 8th lease not failed'; end if;

  -- An expired lease on an earlier attempt is reclaimed.
  insert into private.billing_email_outbox(request_id, user_id, to_email, kind, locale, attempts, lease_until)
    values (r3, u3, 'notice-kk@example.invalid', 'rejected', 'kk', 1, clock_timestamp() - interval '1 second') returning id into id2;
  select * into claimed from public.billing_email_claim(300);
  if claimed.id <> id2 or claimed.attempts <> 2 then raise exception 'Expired lease not reclaimed: %', claimed; end if;
  -- Success after a retry.
  if public.billing_email_complete(id2, true) <> 'sent' then raise exception 'Success failed'; end if;
  if (select sent_at from private.billing_email_outbox where id = id2) is null then raise exception 'sent_at missing'; end if;
  if public.billing_email_complete(gen_random_uuid(), true) is not null then raise exception 'Unknown id completed'; end if;
end $$;

-- Cascade: deleting the request removes its outbox rows.
do $$ begin
  delete from private.billing_manual_requests where id = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f03';
  if exists (select 1 from private.billing_email_outbox where request_id = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f03') then raise exception 'Outbox rows survived request delete'; end if;
end $$;

-- anon and authenticated are denied every function.
do $$ declare r text; denied integer := 0; begin
  foreach r in array array['anon', 'authenticated'] loop
    execute format('set local role %I', r);
    begin perform public.billing_approve_manual_request(gen_random_uuid(), 'x@example.invalid'); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_reject_manual_request(gen_random_uuid(), 'x@example.invalid', 'why'); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_undo_manual_decision(gen_random_uuid(), 'x@example.invalid'); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_email_claim(60); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_email_claim_by_request(gen_random_uuid(), 60); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_email_complete(gen_random_uuid(), true, null); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform 1 from private.billing_email_outbox; exception when insufficient_privilege then denied := denied + 1; end;
    reset role;
  end loop;
  if denied <> 14 then raise exception 'Expected 14 denials, got %', denied; end if;
end $$;

rollback;
