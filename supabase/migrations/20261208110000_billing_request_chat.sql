-- Kaspi request chat, stage 2: two-way messages per request, operator inbox, user request pages.
-- Builds on 20261208100000 (message table, receipts). Every function below is security definer, has an
-- empty search_path, is revoked from public/anon/authenticated and executable by service_role only; the
-- server calls them with the service role after checking the signed-in user or the TOTP-verified admin.
set local lock_timeout = '5s';

-- The operator asked the user a question and waits for the answer. Cleared when the user replies and,
-- by the trigger below, whenever the request changes status (decision or undo).
alter table private.billing_manual_requests add column needs_info boolean not null default false;

create function private.billing_clear_needs_info()
returns trigger
language plpgsql volatile set search_path = '' as $$
begin
  new.needs_info := false;
  return new;
end $$;
revoke all on function private.billing_clear_needs_info() from public, anon, authenticated;
create trigger billing_manual_requests_clear_needs_info
  before update of status on private.billing_manual_requests
  for each row when (old.status is distinct from new.status)
  execute function private.billing_clear_needs_info();

-- Operator messages count towards the operator rate limit as their own action.
alter table private.billing_operator_actions drop constraint billing_operator_actions_action_check;
alter table private.billing_operator_actions add constraint billing_operator_actions_action_check
  check (action in ('approve','reject','undo','message'));

-- Operator inbox and unread badge read the unread user messages and the latest messages per request.
create index billing_request_messages_unread_idx on private.billing_request_messages(request_id) where author = 'user' and read_by_operator_at is null;

-- User: a text message on their own request. Distinct errors:
--   P0002 request not found or not this user's   P0001 decided more than 30 days ago
--   P0429 too many messages (10 per request per hour, shared with billing_add_receipt)   22023 invalid arguments
create function public.billing_add_user_message(target_user uuid, target_request uuid, body text)
returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare req private.billing_manual_requests; note text := pg_catalog.btrim(coalesce(billing_add_user_message.body, '')); new_id uuid;
begin
  if target_user is null or target_request is null or pg_catalog.char_length(note) not between 1 and 2000 then
    raise exception 'Invalid message' using errcode = '22023';
  end if;
  -- Same lock as billing_add_receipt: the hourly limit counts rows, so concurrent calls must queue.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('billing-receipt:' || target_request::text, 0));
  select * into req from private.billing_manual_requests r where r.id = target_request and r.user_id = target_user for update;
  if not found then raise exception 'Payment request not found' using errcode = 'P0002'; end if;
  if req.status <> 'pending' and req.decided_at < clock_timestamp() - interval '30 days' then
    raise exception 'Payment request is closed' using errcode = 'P0001';
  end if;
  if (select pg_catalog.count(*) from private.billing_request_messages m
      where m.request_id = req.id and m.author = 'user' and m.created_at > clock_timestamp() - interval '1 hour') >= 10 then
    raise exception 'Too many messages for this request' using errcode = 'P0429';
  end if;
  insert into private.billing_request_messages(request_id, author, body) values (req.id, 'user', note) returning id into new_id;
  update private.billing_manual_requests r set last_user_message_at = clock_timestamp(), needs_info = false where r.id = req.id;
  return new_id;
end $$;
revoke all on function public.billing_add_user_message(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.billing_add_user_message(uuid, uuid, text) to service_role;

-- Operator: a reply on any request. P0429 operator rate limit, P0002 request not found, 22023 invalid arguments.
-- ask_info marks a pending request as waiting for the user's answer.
create function public.billing_add_operator_message(target_request uuid, operator text, body text, ask_info boolean)
returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare req private.billing_manual_requests; note text := pg_catalog.btrim(coalesce(billing_add_operator_message.body, '')); new_id uuid;
begin
  if target_request is null or operator is null or pg_catalog.char_length(operator) not between 1 and 320
    or pg_catalog.char_length(note) not between 1 and 2000 then
    raise exception 'Invalid message' using errcode = '22023';
  end if;
  perform private.billing_operator_rate_limit(operator, 'message');
  select * into req from private.billing_manual_requests r where r.id = target_request for update;
  if not found then raise exception 'Payment request not found' using errcode = 'P0002'; end if;
  insert into private.billing_request_messages(request_id, author, operator, body)
    values (req.id, 'operator', billing_add_operator_message.operator, note) returning id into new_id;
  if coalesce(ask_info, false) and req.status = 'pending' then
    update private.billing_manual_requests r set needs_info = true where r.id = req.id;
  end if;
  return new_id;
end $$;
revoke all on function public.billing_add_operator_message(uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.billing_add_operator_message(uuid, text, text, boolean) to service_role;

-- Operator: one request (empty result when unknown) and its messages in order.
create function public.billing_get_thread(target_request uuid)
returns table(id uuid, reference text, user_email text, plan text, amount_kzt integer, status text,
  created_at timestamptz, decided_at timestamptz, decided_by text, needs_info boolean)
language sql stable security definer set search_path = '' as $$
  select r.id, r.reference, r.user_email, r.plan, r.amount_kzt, r.status, r.created_at, r.decided_at, r.decided_by,
    r.needs_info and r.status = 'pending'
  from private.billing_manual_requests r where r.id = target_request;
$$;
revoke all on function public.billing_get_thread(uuid) from public, anon, authenticated;
grant execute on function public.billing_get_thread(uuid) to service_role;

create function public.billing_list_thread_messages(target_request uuid)
returns table(id uuid, author text, operator text, body text, has_attachment boolean, attachment_mime text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.id, m.author, m.operator, m.body, m.attachment_path is not null, m.attachment_mime, m.created_at
  from private.billing_request_messages m where m.request_id = target_request
  order by m.created_at, m.id limit 500;
$$;
revoke all on function public.billing_list_thread_messages(uuid) from public, anon, authenticated;
grant execute on function public.billing_list_thread_messages(uuid) to service_role;

-- Operator: user messages of the request become read. Returns how many changed.
create function public.billing_mark_thread_read_by_operator(target_request uuid)
returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare changed integer;
begin
  update private.billing_request_messages m set read_by_operator_at = clock_timestamp()
    where m.request_id = target_request and m.author = 'user' and m.read_by_operator_at is null;
  get diagnostics changed = row_count;
  return changed;
end $$;
revoke all on function public.billing_mark_thread_read_by_operator(uuid) from public, anon, authenticated;
grant execute on function public.billing_mark_thread_read_by_operator(uuid) to service_role;

-- Operator inbox: requests with at least one message, latest user activity first (threads with only
-- operator messages come last), 50 rows.
create function public.billing_list_inbox()
returns table(id uuid, reference text, user_email text, plan text, amount_kzt integer, status text, needs_info boolean,
  unread_count integer, last_user_message_at timestamptz, last_message_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select r.id, r.reference, r.user_email, r.plan, r.amount_kzt, r.status, r.needs_info and r.status = 'pending',
    (select pg_catalog.count(*) from private.billing_request_messages u
      where u.request_id = r.id and u.author = 'user' and u.read_by_operator_at is null)::integer,
    r.last_user_message_at,
    (select pg_catalog.max(a.created_at) from private.billing_request_messages a where a.request_id = r.id)
  from private.billing_manual_requests r
  where exists (select 1 from private.billing_request_messages m where m.request_id = r.id)
  order by r.last_user_message_at desc nulls last, r.created_at desc limit 50;
$$;
revoke all on function public.billing_list_inbox() from public, anon, authenticated;
grant execute on function public.billing_list_inbox() to service_role;

-- Operator header badge: user messages nobody has read yet.
create function public.billing_unread_count()
returns integer
language sql stable security definer set search_path = '' as $$
  select pg_catalog.count(*)::integer from private.billing_request_messages m where m.author = 'user' and m.read_by_operator_at is null;
$$;
revoke all on function public.billing_unread_count() from public, anon, authenticated;
grant execute on function public.billing_unread_count() to service_role;

-- User side. None of these returns operator emails, receipt paths or other users' data.
create function public.billing_list_my_requests(target_user uuid)
returns table(id uuid, reference text, plan text, amount_kzt integer, status text, needs_info boolean,
  created_at timestamptz, decided_at timestamptz, receipt_count integer, unread_count integer)
language sql stable security definer set search_path = '' as $$
  select r.id, r.reference, r.plan, r.amount_kzt, r.status, r.needs_info and r.status = 'pending', r.created_at, r.decided_at,
    (select pg_catalog.count(*) from private.billing_request_messages c
      where c.request_id = r.id and c.author = 'user' and c.attachment_path is not null)::integer,
    (select pg_catalog.count(*) from private.billing_request_messages u
      where u.request_id = r.id and u.author = 'operator' and u.read_by_user_at is null)::integer
  from private.billing_manual_requests r where r.user_id = target_user
  order by r.created_at desc, r.id limit 20;
$$;
revoke all on function public.billing_list_my_requests(uuid) from public, anon, authenticated;
grant execute on function public.billing_list_my_requests(uuid) to service_role;

-- One of the user's requests (empty result when it is not theirs), same columns as the list.
create function public.billing_get_my_request(target_user uuid, target_request uuid)
returns table(id uuid, reference text, plan text, amount_kzt integer, status text, needs_info boolean,
  created_at timestamptz, decided_at timestamptz, receipt_count integer, unread_count integer)
language sql stable security definer set search_path = '' as $$
  select r.id, r.reference, r.plan, r.amount_kzt, r.status, r.needs_info and r.status = 'pending', r.created_at, r.decided_at,
    (select pg_catalog.count(*) from private.billing_request_messages c
      where c.request_id = r.id and c.author = 'user' and c.attachment_path is not null)::integer,
    (select pg_catalog.count(*) from private.billing_request_messages u
      where u.request_id = r.id and u.author = 'operator' and u.read_by_user_at is null)::integer
  from private.billing_manual_requests r where r.user_id = target_user and r.id = target_request;
$$;
revoke all on function public.billing_get_my_request(uuid, uuid) from public, anon, authenticated;
grant execute on function public.billing_get_my_request(uuid, uuid) to service_role;

create function public.billing_list_my_thread(target_user uuid, target_request uuid)
returns table(id uuid, author text, body text, has_attachment boolean, attachment_mime text, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.billing_manual_requests r where r.id = target_request and r.user_id = target_user) then
    raise exception 'Payment request not found' using errcode = 'P0002';
  end if;
  return query select m.id, m.author, m.body, m.attachment_path is not null, m.attachment_mime, m.created_at
    from private.billing_request_messages m where m.request_id = target_request order by m.created_at, m.id limit 500;
end $$;
revoke all on function public.billing_list_my_thread(uuid, uuid) from public, anon, authenticated;
grant execute on function public.billing_list_my_thread(uuid, uuid) to service_role;

create function public.billing_mark_thread_read_by_user(target_user uuid, target_request uuid)
returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare changed integer;
begin
  if not exists (select 1 from private.billing_manual_requests r where r.id = target_request and r.user_id = target_user) then
    raise exception 'Payment request not found' using errcode = 'P0002';
  end if;
  update private.billing_request_messages m set read_by_user_at = clock_timestamp()
    where m.request_id = target_request and m.author = 'operator' and m.read_by_user_at is null;
  get diagnostics changed = row_count;
  return changed;
end $$;
revoke all on function public.billing_mark_thread_read_by_user(uuid, uuid) from public, anon, authenticated;
grant execute on function public.billing_mark_thread_read_by_user(uuid, uuid) to service_role;
