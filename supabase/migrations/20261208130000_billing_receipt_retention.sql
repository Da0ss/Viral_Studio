-- Kaspi receipts, stage 4: retention. A receipt holds personal data (payer name, part of a phone number), so the
-- file is deleted 90 days after the request was decided. The message row stays: the chat history is kept and shows
-- "receipt deleted after 90 days". The scheduled worker (queue billing_receipt_cleanup) does three things:
--   1. claims decided receipts older than 90 days with a lease, removes the Storage object, records the result;
--   2. removes orphan objects (uploaded, but no message references them, see the note in billing-receipts.ts);
--   3. deletes finished rows of private.billing_email_outbox older than 90 days.
-- Design: the lease lives in columns on the message table (not a job table). A job table would only duplicate
-- the message id and the due condition, and the due set is fully derived from existing state (attachment set,
-- request decided long ago), so there is nothing to enqueue and nothing to drift out of sync.
-- Every function is security definer, has an empty search_path, is revoked from public/anon/authenticated and
-- executable by service_role only.
set local lock_timeout = '5s';

alter table private.billing_request_messages
  add column attachment_purged_at timestamptz,
  add column purge_lease_token uuid,
  add column purge_lease_until timestamptz,
  add column purge_attempts integer not null default 0 check (purge_attempts >= 0),
  add column purge_next_at timestamptz,
  -- A short code only (never a path, a user id or a storage message).
  add column purge_last_error text check (purge_last_error is null or purge_last_error in ('storage_failed', 'invalid_row'));

-- A purged message may have an empty body: "non-blank body, a live attachment or a purged attachment".
-- (Chosen over a body marker such as "[receipt deleted]": a marker would be user-visible text in one language
-- and would have to be filtered out again; the purged flag lets every view localize its own text.)
alter table private.billing_request_messages drop constraint billing_request_messages_content_check;
alter table private.billing_request_messages add constraint billing_request_messages_content_check check (
  char_length(pg_catalog.btrim(body)) > 0 or attachment_path is not null or attachment_purged_at is not null);
alter table private.billing_request_messages add constraint billing_request_messages_purged_check check (
  attachment_purged_at is null or attachment_path is null);

-- Orphan check looks up messages by path.
create index billing_request_messages_attachment_idx on private.billing_request_messages(attachment_path) where attachment_path is not null;

-- Up to batch_size receipts to purge: attachment set, request approved/rejected and decided over 90 days ago, not
-- leased and not in a failure backoff. attempts counts claims (a worker that dies mid-way still uses one).
create function public.billing_receipt_claim(batch_size integer default 20, lease_seconds integer default 300)
returns table(id uuid, lease_token uuid, attachment_path text, attempts integer)
language sql volatile security definer set search_path = '' as $$
  with due as (
    select m.id from private.billing_request_messages m
    join private.billing_manual_requests r on r.id = m.request_id
    where m.attachment_path is not null and r.status in ('approved', 'rejected')
      and r.decided_at < pg_catalog.clock_timestamp() - interval '90 days'
      and (m.purge_next_at is null or m.purge_next_at <= pg_catalog.clock_timestamp())
      and (m.purge_lease_until is null or m.purge_lease_until <= pg_catalog.clock_timestamp())
    order by r.decided_at, m.id
    limit least(greatest(coalesce(billing_receipt_claim.batch_size, 20), 1), 100)
    for update of m skip locked
  )
  update private.billing_request_messages m
  set purge_lease_token = gen_random_uuid(),
      purge_lease_until = pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => least(greatest(coalesce(billing_receipt_claim.lease_seconds, 300), 10), 3600)),
      purge_attempts = m.purge_attempts + 1
  from due where m.id = due.id
  returning m.id, m.purge_lease_token, m.attachment_path, m.purge_attempts;
$$;
revoke all on function public.billing_receipt_claim(integer, integer) from public, anon, authenticated;
grant execute on function public.billing_receipt_claim(integer, integer) to service_role;

-- Result of one claimed receipt. failure null: the object is gone, so the attachment columns are cleared and the
-- purge time is recorded (the message row and its body stay). failure code: the lease is released and the row is
-- retried after 5 minutes doubling per attempt, at most 24 hours. Returns false when the lease is no longer ours.
create function public.billing_receipt_finish(message_id uuid, token uuid, failure text default null)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  if failure is not null and failure not in ('storage_failed', 'invalid_row') then
    raise exception 'Invalid purge failure code' using errcode = '22023';
  end if;
  if failure is null then
    update private.billing_request_messages m
    set attachment_path = null, attachment_mime = null, attachment_size = null, attachment_purged_at = pg_catalog.clock_timestamp(),
        purge_lease_token = null, purge_lease_until = null, purge_next_at = null, purge_last_error = null
    where m.id = message_id and m.purge_lease_token = token and m.purge_lease_until > pg_catalog.clock_timestamp()
      and m.attachment_path is not null;
  else
    update private.billing_request_messages m
    set purge_lease_token = null, purge_lease_until = null, purge_last_error = failure,
        purge_next_at = pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => least(86400, 300 * pg_catalog.power(2, least(m.purge_attempts, 10) - 1)::integer))
    where m.id = message_id and m.purge_lease_token = token and m.purge_lease_until > pg_catalog.clock_timestamp()
      and m.attachment_path is not null;
  end if;
  return found;
end $$;
revoke all on function public.billing_receipt_finish(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.billing_receipt_finish(uuid, uuid, text) to service_role;

-- Orphans: objects of the bucket older than 1 day that no message references (the upload succeeded but the
-- billing_add_receipt call failed or threw). Only names are returned.
create function public.billing_receipt_orphans(batch_size integer default 100)
returns table(name text)
language sql stable security definer set search_path = '' as $$
  select o.name from storage.objects o
  where o.bucket_id = 'billing-receipts' and o.created_at < pg_catalog.clock_timestamp() - interval '1 day'
    and not exists (select 1 from private.billing_request_messages m where m.attachment_path = o.name)
  order by o.created_at, o.name
  limit least(greatest(coalesce(billing_receipt_orphans.batch_size, 100), 1), 200);
$$;
revoke all on function public.billing_receipt_orphans(integer) from public, anon, authenticated;
grant execute on function public.billing_receipt_orphans(integer) to service_role;

-- Outbox retention: sent, cancelled and failed rows older than 90 days (rows hold the user's email address).
-- Returns how many were deleted (at most batch_size per call).
create function public.billing_email_prune(batch_size integer default 500)
returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare removed integer;
begin
  delete from private.billing_email_outbox o where o.id in (
    select p.id from private.billing_email_outbox p
    where p.status in ('sent', 'cancelled', 'failed') and p.created_at < pg_catalog.clock_timestamp() - interval '90 days'
    order by p.created_at limit least(greatest(coalesce(billing_email_prune.batch_size, 500), 1), 1000));
  get diagnostics removed = row_count;
  return removed;
end $$;
revoke all on function public.billing_email_prune(integer) from public, anon, authenticated;
grant execute on function public.billing_email_prune(integer) to service_role;

-- Views: the thread lists gain attachment_purged (the file was deleted after 90 days), so pages show text
-- instead of a link. has_attachment is false after a purge, so the receipt route (billing_get_receipt) answers
-- 404 and counts (receipt_count) no longer include purged files.
drop function public.billing_list_thread_messages(uuid);
create function public.billing_list_thread_messages(target_request uuid)
returns table(id uuid, author text, operator text, body text, has_attachment boolean, attachment_mime text, created_at timestamptz,
  attachment_purged boolean)
language sql stable security definer set search_path = '' as $$
  select m.id, m.author, m.operator, m.body, m.attachment_path is not null, m.attachment_mime, m.created_at, m.attachment_purged_at is not null
  from private.billing_request_messages m where m.request_id = target_request
  order by m.created_at, m.id limit 500;
$$;
revoke all on function public.billing_list_thread_messages(uuid) from public, anon, authenticated;
grant execute on function public.billing_list_thread_messages(uuid) to service_role;

drop function public.billing_list_my_thread(uuid, uuid);
create function public.billing_list_my_thread(target_user uuid, target_request uuid)
returns table(id uuid, author text, body text, has_attachment boolean, attachment_mime text, created_at timestamptz, attachment_purged boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.billing_manual_requests r where r.id = target_request and r.user_id = target_user) then
    raise exception 'Payment request not found' using errcode = 'P0002';
  end if;
  return query select m.id, m.author, m.body, m.attachment_path is not null, m.attachment_mime, m.created_at, m.attachment_purged_at is not null
    from private.billing_request_messages m where m.request_id = target_request order by m.created_at, m.id limit 500;
end $$;
revoke all on function public.billing_list_my_thread(uuid, uuid) from public, anon, authenticated;
grant execute on function public.billing_list_my_thread(uuid, uuid) to service_role;

-- Operator list of pending requests: same as 20261208100000 plus the number of purged receipts. Purging only
-- touches decided requests (an undo is limited to 7 days), so this is 0 in practice; the column keeps the list
-- honest if that ever changes.
drop function public.billing_list_pending_requests();
create function public.billing_list_pending_requests()
returns table(id uuid, reference text, user_email text, plan text, amount_kzt integer, created_at timestamptz,
  receipt_count integer, last_receipt_id uuid, last_comment text, purged_count integer)
language sql stable security definer set search_path = '' as $$
  select r.id, r.reference, r.user_email, r.plan, r.amount_kzt, r.created_at,
    (select pg_catalog.count(*) from private.billing_request_messages c
      where c.request_id = r.id and c.author = 'user' and c.attachment_path is not null)::integer,
    l.id, nullif(pg_catalog.btrim(l.body), ''),
    (select pg_catalog.count(*) from private.billing_request_messages c
      where c.request_id = r.id and c.author = 'user' and c.attachment_purged_at is not null)::integer
  from private.billing_manual_requests r
  left join lateral (
    select m.id, m.body from private.billing_request_messages m
    where m.request_id = r.id and m.author = 'user' and m.attachment_path is not null
    order by m.created_at desc, m.id desc limit 1
  ) l on true
  where r.status = 'pending' order by r.created_at limit 100;
$$;
revoke all on function public.billing_list_pending_requests() from public, anon, authenticated;
grant execute on function public.billing_list_pending_requests() to service_role;
