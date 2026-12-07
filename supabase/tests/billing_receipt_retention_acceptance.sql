-- Kaspi receipt retention (20261208130000): claim only decided 90-day-old receipts, lease, finish, failure backoff,
-- orphan listing, outbox pruning, purged views, privileges.
begin;

insert into auth.users(id,email,email_confirmed_at) values
  ('0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01','ret-a@example.invalid',now()),
  ('0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d02','ret-b@example.invalid',now()),
  ('0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d03','ret-c@example.invalid',now()),
  ('0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d04','ret-d@example.invalid',now());
insert into private.billing_manual_requests(id,reference,user_id,user_email,plan,amount_kzt,status,created_at,decided_at) values
  ('0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01','VS-0000F1','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01','ret-a@example.invalid','pro',5000,'approved', now() - interval '120 days', now() - interval '100 days'),
  ('0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02','VS-0000F2','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d02','ret-b@example.invalid','pro',5000,'rejected', now() - interval '120 days', now() - interval '91 days'),
  ('0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c03','VS-0000F3','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d03','ret-c@example.invalid','pro',5000,'approved', now() - interval '120 days', now() - interval '30 days'),
  ('0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c04','VS-0000F4','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d04','ret-d@example.invalid','pro',5000,'pending', now() - interval '120 days', null);
-- m1/m2/m3: receipts with an empty body (m1 old approved, m2 old rejected, m3 recent). m4: pending request. m5: old approved with a text body.
insert into private.billing_request_messages(id,request_id,author,body,attachment_path,attachment_mime,attachment_size) values
  ('0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a01','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01','user','','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01/0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01/m1.png','image/png',10),
  ('0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a02','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02','user','','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d02/0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c02/m2.pdf','application/pdf',10),
  ('0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a03','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c03','user','','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d03/0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c03/m3.png','image/png',10),
  ('0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a04','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c04','user','','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d04/0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c04/m4.png','image/png',10),
  ('0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a05','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01','user','paid today','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01/0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01/m5.png','image/png',10);

-- Privileges.
do $$ declare f text; begin
  foreach f in array array['public.billing_receipt_claim(integer,integer)', 'public.billing_receipt_finish(uuid,uuid,text)',
    'public.billing_receipt_orphans(integer)', 'public.billing_email_prune(integer)'] loop
    if has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE') or not has_function_privilege('service_role', f, 'EXECUTE') then
      raise exception 'Grants wrong for %', f; end if;
  end loop;
end $$;

do $$ declare
  m1 constant uuid := '0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a01'; m2 constant uuid := '0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a02';
  m3 constant uuid := '0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a03'; m4 constant uuid := '0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a04';
  m5 constant uuid := '0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a05';
  ids uuid[]; tok1 uuid; tok2 uuid; tok5 uuid; n integer; ok boolean; row private.billing_request_messages; t timestamptz;
begin
  -- Only decided requests older than 90 days: m1, m2, m5 (not m3: 30 days, not m4: pending).
  select array_agg(id order by id), (array_agg(lease_token) filter (where id = m1))[1], (array_agg(lease_token) filter (where id = m5))[1]
    into ids, tok1, tok5 from public.billing_receipt_claim(20, 300);
  if ids is distinct from array[m1, m2, m5] then raise exception 'Claim returned wrong set: %', ids; end if;
  -- A second claim finds nothing while the leases are valid.
  if exists (select 1 from public.billing_receipt_claim(20, 300)) then raise exception 'Lease did not prevent a double claim'; end if;
  select purge_attempts into n from private.billing_request_messages where id = m1;
  if n <> 1 then raise exception 'Attempts not counted'; end if;
  -- Batch size is honoured: expire the leases, claim one.
  update private.billing_request_messages set purge_lease_until = clock_timestamp() - interval '1 second' where id in (m1, m2, m5);
  if (select count(*) from public.billing_receipt_claim(1, 300)) <> 1 then raise exception 'Batch size ignored'; end if;
  update private.billing_request_messages set purge_lease_until = clock_timestamp() - interval '1 second' where id in (m1, m2, m5);
  select lease_token into tok1 from public.billing_receipt_claim(20, 300) where id = m1;
  select purge_lease_token into tok2 from private.billing_request_messages where id = m2;

  -- Finish with a wrong token: nothing changes.
  if public.billing_receipt_finish(m1, gen_random_uuid(), null) then raise exception 'Wrong token accepted'; end if;
  if (select attachment_path from private.billing_request_messages where id = m1) is null then raise exception 'Attachment cleared by wrong token'; end if;
  -- Invalid failure code.
  begin perform public.billing_receipt_finish(m1, tok1, 'secret text'); raise exception 'Bad failure code accepted';
  exception when sqlstate '22023' then null; end;

  -- Success: attachment columns are null, the message stays valid even with an empty body, purge time set, lease cleared.
  if not public.billing_receipt_finish(m1, tok1, null) then raise exception 'Finish refused'; end if;
  select * into row from private.billing_request_messages where id = m1;
  if row.attachment_path is not null or row.attachment_mime is not null or row.attachment_size is not null or row.attachment_purged_at is null
    or row.body <> '' or row.purge_lease_token is not null or row.request_id is null then raise exception 'Finish state wrong: %', row; end if;
  if public.billing_receipt_finish(m1, tok1, null) then raise exception 'Second finish accepted'; end if;

  -- Failure on m2: lease released, next attempt in the future (5 minutes after the first attempt, doubling), not claimable now.
  if not public.billing_receipt_finish(m2, tok2, 'storage_failed') then raise exception 'Failure refused'; end if;
  select * into row from private.billing_request_messages where id = m2;
  if row.attachment_path is null or row.purge_lease_token is not null or row.purge_last_error <> 'storage_failed'
    or row.purge_next_at <= clock_timestamp() + interval '1 minute' or row.purge_next_at > clock_timestamp() + interval '25 hours' then raise exception 'Failure state wrong: %', row; end if;
  t := row.purge_next_at;
  if exists (select 1 from public.billing_receipt_claim(20, 300) where id = m2) then raise exception 'Claimed during backoff'; end if;
  -- Backoff grows with attempts and is capped at 24 hours.
  update private.billing_request_messages set purge_next_at = null, purge_lease_until = null where id = m2;
  update private.billing_request_messages set purge_attempts = 30 where id = m2;
  select lease_token into tok2 from public.billing_receipt_claim(20, 300) where id = m2;
  update private.billing_request_messages set purge_attempts = 30 where id = m2;
  perform public.billing_receipt_finish(m2, tok2, 'invalid_row');
  if (select purge_next_at from private.billing_request_messages where id = m2) > clock_timestamp() + interval '24 hours 1 minute' then raise exception 'Backoff not capped'; end if;
  -- Once the backoff passes the row is claimable again.
  update private.billing_request_messages set purge_next_at = clock_timestamp() - interval '1 second' where id = m2;
  if not exists (select 1 from public.billing_receipt_claim(20, 300) where id = m2) then raise exception 'Not reclaimed after backoff'; end if;
  -- A finish after the lease expired is refused.
  update private.billing_request_messages set purge_lease_until = clock_timestamp() - interval '1 second' where id = m2;
  if public.billing_receipt_finish(m2, (select purge_lease_token from private.billing_request_messages where id = m2), null) then raise exception 'Expired lease accepted'; end if;

  -- The pending and recent receipts were never touched.
  if (select purge_attempts from private.billing_request_messages where id = m3) <> 0 or (select purge_attempts from private.billing_request_messages where id = m4) <> 0 then
    raise exception 'Recent or pending receipt was claimed'; end if;
end $$;

-- Views after a purge: has_attachment false, attachment_purged true; counts exclude the purged file.
do $$ declare v record; begin
  select * into v from public.billing_list_thread_messages('0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01') where id = '0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a01';
  if v.has_attachment or not v.attachment_purged or v.attachment_mime is not null then raise exception 'Operator thread wrong: %', v; end if;
  select * into v from public.billing_list_my_thread('0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01') where id = '0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a01';
  if v.has_attachment or not v.attachment_purged then raise exception 'User thread wrong: %', v; end if;
  select * into v from public.billing_list_my_requests('0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01');
  if v.receipt_count <> 1 then raise exception 'Receipt count after purge wrong: %', v; end if;
  if exists (select 1 from public.billing_get_receipt('0b0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a01')) then raise exception 'Purged receipt still resolvable'; end if;
  select * into v from public.billing_list_pending_requests() where id = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c04';
  if v.receipt_count <> 1 or v.purged_count <> 0 then raise exception 'Pending list wrong: %', v; end if;
end $$;

-- Orphans: old unreferenced objects of this bucket only.
insert into storage.objects(bucket_id, name, created_at) values
  ('billing-receipts', 'orphan/old-1.png', now() - interval '3 days'),
  ('billing-receipts', 'orphan/new.png', now() - interval '1 hour'),
  ('billing-receipts', '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d03/0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c03/m3.png', now() - interval '3 days'),
  ('billing-receipts', '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d04/0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c04/m4.png', now() - interval '3 days'),
  ('project-media', 'orphan/other-bucket.png', now() - interval '3 days');
do $$ declare names text[]; begin
  select array_agg(name order by name) into names from public.billing_receipt_orphans(100);
  if names is distinct from array['orphan/old-1.png'] then raise exception 'Orphans wrong: %', names; end if;
  insert into storage.objects(bucket_id, name, created_at) values ('billing-receipts', 'orphan/old-2.png', now() - interval '2 days');
  if (select count(*) from public.billing_receipt_orphans(1)) <> 1 then raise exception 'Orphan batch size ignored'; end if;
end $$;

-- Outbox retention: only finished rows older than 90 days.
insert into private.billing_email_outbox(id,request_id,user_id,to_email,kind,locale,status,created_at) values
  ('0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a01','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01','a@example.invalid','approved','ru','sent', now() - interval '100 days'),
  ('0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a02','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01','a@example.invalid','approved','ru','cancelled', now() - interval '100 days'),
  ('0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a03','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01','a@example.invalid','approved','ru','failed', now() - interval '100 days'),
  ('0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a04','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01','a@example.invalid','approved','ru','pending', now() - interval '100 days'),
  ('0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a05','0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01','0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d01','a@example.invalid','approved','ru','sent', now() - interval '10 days');
do $$ declare n integer; begin
  n := public.billing_email_prune(500);
  if n <> 3 then raise exception 'Prune count wrong: %', n; end if;
  if (select array_agg(id order by id) from private.billing_email_outbox where request_id = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c01'
    and id::text like '0a0a0a0a-%') is distinct from array['0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a04'::uuid, '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a05'::uuid] then
    raise exception 'Prune deleted the wrong rows'; end if;
  if public.billing_email_prune(500) <> 0 then raise exception 'Prune not idempotent'; end if;
end $$;

-- anon and authenticated are denied.
do $$ declare denied integer := 0; r text; begin
  foreach r in array array['anon','authenticated'] loop
    execute format('set local role %I', r);
    begin perform * from public.billing_receipt_claim(1, 60); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_receipt_finish(gen_random_uuid(), gen_random_uuid(), null); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform * from public.billing_receipt_orphans(1); exception when insufficient_privilege then denied := denied + 1; end;
    begin perform public.billing_email_prune(1); exception when insufficient_privilege then denied := denied + 1; end;
    reset role;
  end loop;
  if denied <> 8 then raise exception 'Expected 8 denials, got %', denied; end if;
end $$;

rollback;
