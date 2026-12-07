-- Kaspi receipts, stage 1 of the request chat. A Kaspi transfer cannot carry a comment, so the
-- user uploads a receipt (image or PDF) for their pending request and the operator opens it from
-- /admin/billing. The table is a message log per request, so later stages (two-way chat, inbox,
-- decision notices, retention cleanup) reuse it. Only the service role touches the table and bucket.
set local lock_timeout = '5s';

-- Private bucket: no storage policies for anon/authenticated, the server uses the service role.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('billing-receipts', 'billing-receipts', false, 4194304, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update set public = false, file_size_limit = 4194304, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

create table private.billing_request_messages (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references private.billing_manual_requests(id) on delete cascade,
  author text not null check (author in ('user', 'operator')),
  operator text check (operator is null or char_length(operator) between 1 and 320),
  body text not null default '' check (char_length(body) <= 2000),
  attachment_path text check (attachment_path is null or char_length(attachment_path) between 1 and 400),
  attachment_mime text check (attachment_mime is null or attachment_mime in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  attachment_size integer check (attachment_size is null or attachment_size between 1 and 4194304),
  created_at timestamptz not null default clock_timestamp(),
  read_by_operator_at timestamptz,
  read_by_user_at timestamptz,
  constraint billing_request_messages_author_operator_check check ((author = 'operator') = (operator is not null)),
  constraint billing_request_messages_attachment_check check (
    (attachment_path is null) = (attachment_mime is null) and (attachment_path is null) = (attachment_size is null)),
  constraint billing_request_messages_content_check check (char_length(pg_catalog.btrim(body)) > 0 or attachment_path is not null)
);
create index billing_request_messages_request_idx on private.billing_request_messages(request_id, created_at);
alter table private.billing_request_messages enable row level security;
revoke all on private.billing_request_messages from public, anon, authenticated;
grant select, insert, update, delete on private.billing_request_messages to service_role;

-- For sorting the operator inbox by the latest user activity (later stages).
alter table private.billing_manual_requests add column last_user_message_at timestamptz;

-- The user attaches a receipt to their own pending request. The object is already in Storage
-- (the server uploads first and deletes it if this call fails). Distinct errors:
--   P0002 request not found or not this user's   P0001 request not pending
--   P0430 too many attachments (5 per request)   P0429 too many messages (10 per request per hour)
--   22023 invalid arguments
create function public.billing_add_receipt(target_user uuid, target_request uuid, comment text, path text, mime text, size integer)
returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare req private.billing_manual_requests; prefix text; note text := pg_catalog.btrim(coalesce(comment, '')); new_id uuid;
begin
  if target_user is null or target_request is null then raise exception 'Invalid receipt' using errcode = '22023'; end if;
  prefix := target_user::text || '/' || target_request::text || '/';
  if path is null or pg_catalog.left(path, pg_catalog.char_length(prefix)) <> prefix
    or pg_catalog.substr(path, pg_catalog.char_length(prefix) + 1) !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$'
    or mime is null or mime not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
    or size is null or size not between 1 and 4194304
    or pg_catalog.char_length(note) > 2000 then
    raise exception 'Invalid receipt' using errcode = '22023';
  end if;
  -- One lock per request: the limits below count rows, so concurrent calls must queue.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('billing-receipt:' || target_request::text, 0));
  select * into req from private.billing_manual_requests r where r.id = target_request and r.user_id = target_user for share;
  if not found then raise exception 'Payment request not found' using errcode = 'P0002'; end if;
  if req.status <> 'pending' then raise exception 'Payment request is not pending' using errcode = 'P0001'; end if;
  if (select pg_catalog.count(*) from private.billing_request_messages m where m.request_id = req.id and m.attachment_path is not null) >= 5 then
    raise exception 'Too many receipts for this request' using errcode = 'P0430';
  end if;
  if (select pg_catalog.count(*) from private.billing_request_messages m
      where m.request_id = req.id and m.author = 'user' and m.created_at > clock_timestamp() - interval '1 hour') >= 10 then
    raise exception 'Too many messages for this request' using errcode = 'P0429';
  end if;
  insert into private.billing_request_messages(request_id, author, body, attachment_path, attachment_mime, attachment_size)
    values (req.id, 'user', note, path, mime, size) returning id into new_id;
  update private.billing_manual_requests r set last_user_message_at = clock_timestamp() where r.id = req.id;
  return new_id;
end $$;
revoke all on function public.billing_add_receipt(uuid, uuid, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.billing_add_receipt(uuid, uuid, text, text, text, integer) to service_role;

-- Operator page: same rows as 20261205120000 plus the receipt summary of each pending request.
drop function public.billing_list_pending_requests();
create function public.billing_list_pending_requests()
returns table(id uuid, reference text, user_email text, plan text, amount_kzt integer, created_at timestamptz,
  receipt_count integer, last_receipt_id uuid, last_comment text)
language sql stable security definer set search_path = '' as $$
  select r.id, r.reference, r.user_email, r.plan, r.amount_kzt, r.created_at,
    (select pg_catalog.count(*) from private.billing_request_messages c
      where c.request_id = r.id and c.author = 'user' and c.attachment_path is not null)::integer,
    l.id, nullif(pg_catalog.btrim(l.body), '')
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

-- Admin viewer: where the receipt of one message lives in Storage.
create function public.billing_get_receipt(target_message uuid)
returns table(path text, mime text)
language sql stable security definer set search_path = '' as $$
  select m.attachment_path, m.attachment_mime from private.billing_request_messages m
  where m.id = target_message and m.attachment_path is not null;
$$;
revoke all on function public.billing_get_receipt(uuid) from public, anon, authenticated;
grant execute on function public.billing_get_receipt(uuid) to service_role;

-- The pricing page and the Kaspi action need the pending request id to attach a receipt.
-- Same bodies as 20261205120000 with one extra trailing column.
drop function public.get_my_billing_status();
drop function private.get_my_billing_status();

create function private.get_my_billing_status()
returns table(plan text, source text, period_start timestamptz, period_end timestamptz,
  budget_micro_usd bigint, generation_limit integer, generations_used integer, used_micro_usd bigint,
  subscription_status text, cancel_at_period_end boolean, pending_reference text, pending_plan text, pending_amount_kzt integer, pending_id uuid)
language plpgsql stable security definer set search_path = '' as $$
declare caller uuid := (select auth.uid()); current_plan record; usage record; sub private.billing_subscriptions; pending private.billing_manual_requests;
begin
  if caller is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into current_plan from private.billing_current_plan(caller);
  select * into usage from private.billing_period_usage(caller, current_plan.period_start);
  select * into sub from private.billing_subscriptions s where s.user_id = caller;
  select * into pending from private.billing_manual_requests r where r.user_id = caller and r.status = 'pending';
  return query select current_plan.plan, current_plan.source, current_plan.period_start, current_plan.period_end,
    current_plan.budget_micro_usd, current_plan.generation_limit, usage.generations, usage.used_micro_usd,
    sub.status, coalesce(sub.cancel_at_period_end, false), pending.reference, pending.plan, pending.amount_kzt, pending.id;
end $$;
revoke all on function private.get_my_billing_status() from public, anon;
grant execute on function private.get_my_billing_status() to authenticated;

create function public.get_my_billing_status()
returns table(plan text, source text, period_start timestamptz, period_end timestamptz,
  budget_micro_usd bigint, generation_limit integer, generations_used integer, used_micro_usd bigint,
  subscription_status text, cancel_at_period_end boolean, pending_reference text, pending_plan text, pending_amount_kzt integer, pending_id uuid)
language sql stable security invoker set search_path = '' as $$
  select * from private.get_my_billing_status();
$$;
revoke all on function public.get_my_billing_status() from public, anon;
grant execute on function public.get_my_billing_status() to authenticated;

-- Same as 20261205120000 plus the request id as the last column.
drop function public.create_manual_payment_request(text);
drop function private.create_manual_payment_request(text);

create function private.create_manual_payment_request(requested_plan text)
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

create function public.create_manual_payment_request(requested_plan text)
returns table(reference text, plan text, amount_kzt integer, id uuid)
language sql volatile security invoker set search_path = '' as $$
  select * from private.create_manual_payment_request(requested_plan);
$$;
revoke all on function public.create_manual_payment_request(text) from public, anon;
grant execute on function public.create_manual_payment_request(text) to authenticated;
