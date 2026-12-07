-- Kaspi request chat, stage 3: every operator decision tells the user. In the same transaction as the
-- decision the database writes a chat message and an in-app notification (both in the user's language,
-- see private.billing_decision_text) and, for approve and reject, queues one email in
-- private.billing_email_outbox. The app renders and sends the email (Resend); the database only
-- hands out due rows with a lease and records the result, like the media cleanup queue.
-- Language choice: the short chat and notification texts live here as a `case locale` lookup so they
-- are written atomically with the decision and need no app round trip. The richer email is rendered in the app.
-- Notification kind: the enum has no billing value and a new enum value cannot be used inside the same
-- migration transaction, so the rows use the existing 'system' kind.
set local lock_timeout = '5s';

create table private.billing_email_outbox (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references private.billing_manual_requests(id) on delete cascade,
  user_id uuid not null,
  to_email text not null check (char_length(to_email) between 3 and 320),
  kind text not null check (kind in ('approved', 'rejected')),
  locale text not null check (locale in ('ru', 'en', 'kk')),
  -- reference, plan, amount_kzt, period_end (approved), reason (rejected, optional)
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  status text not null default 'pending' check (status in ('pending', 'sent', 'cancelled', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default clock_timestamp(),
  lease_until timestamptz,
  -- A short code only (never a provider message, address or key).
  last_error text check (last_error is null or char_length(last_error) <= 200),
  created_at timestamptz not null default clock_timestamp(),
  sent_at timestamptz
);
create index billing_email_outbox_due_idx on private.billing_email_outbox(next_attempt_at) where status = 'pending';
create index billing_email_outbox_request_idx on private.billing_email_outbox(request_id);
alter table private.billing_email_outbox enable row level security;
revoke all on private.billing_email_outbox from public, anon, authenticated, service_role;

-- Title and body of a decision notice. kind: approved | rejected | undone. Unknown locales fall back to ru.
create function private.billing_decision_text(kind text, locale text, plan text, until_date text, reason text)
returns table(title text, body text)
language sql immutable set search_path = '' as $$
  select
    case billing_decision_text.kind
      when 'approved' then case billing_decision_text.locale when 'en' then 'Payment confirmed' when 'kk' then 'Төлем расталды' else 'Оплата подтверждена' end
      when 'rejected' then case billing_decision_text.locale when 'en' then 'Payment rejected' when 'kk' then 'Төлем қабылданбады' else 'Платёж отклонён' end
      else case billing_decision_text.locale when 'en' then 'Decision cancelled' when 'kk' then 'Шешім күшін жойды' else 'Решение отменено' end
    end,
    case billing_decision_text.kind
      when 'approved' then case billing_decision_text.locale
        when 'en' then 'Your ' || pg_catalog.initcap(billing_decision_text.plan) || ' plan is active until ' || billing_decision_text.until_date || '.'
        when 'kk' then pg_catalog.initcap(billing_decision_text.plan) || ' тарифі ' || billing_decision_text.until_date || ' дейін белсенді.'
        else 'Тариф «' || pg_catalog.initcap(billing_decision_text.plan) || '» активен до ' || billing_decision_text.until_date || '.' end
      when 'rejected' then case billing_decision_text.locale
        when 'en' then 'We could not confirm your payment.' || coalesce(' Reason: ' || billing_decision_text.reason, '')
        when 'kk' then 'Төлемді растай алмадық.' || coalesce(' Себебі: ' || billing_decision_text.reason, '')
        else 'Мы не смогли подтвердить ваш платёж.' || coalesce(' Причина: ' || billing_decision_text.reason, '') end
      else case billing_decision_text.locale
        when 'en' then 'The decision was cancelled and the request is under review again.'
        when 'kk' then 'Шешім жойылды, өтінім қайта қаралуда.'
        else 'Решение отменено, заявка снова на рассмотрении.' end
    end;
$$;
revoke all on function private.billing_decision_text(text, text, text, text, text) from public, anon, authenticated;

-- One decision notice: chat message from the operator, in-app notification, optional email.
-- email_kind null: no email (undo). Runs inside the caller's transaction.
create function private.billing_notify_decision(req private.billing_manual_requests, operator text, kind text,
  until_ts timestamptz, reason text, email_kind text)
returns void
language plpgsql volatile set search_path = '' as $$
declare loc text; mail text; txt record;
begin
  select p.language into loc from public.profiles p where p.id = req.user_id;
  loc := coalesce(loc, 'ru');
  if loc not in ('ru', 'en', 'kk') then loc := 'ru'; end if;
  select * into txt from private.billing_decision_text(kind, loc, req.plan,
    pg_catalog.to_char(until_ts at time zone 'UTC', 'DD.MM.YYYY'), reason);
  insert into private.billing_request_messages(request_id, author, operator, body) values (req.id, 'operator', operator, txt.body);
  insert into public.notifications(user_id, kind, title, body)
    values (req.user_id, 'system', txt.title, pg_catalog.left(txt.body || ' (' || req.reference || ')', 2000));
  if email_kind is not null then
    select u.email into mail from auth.users u where u.id = req.user_id and u.email_confirmed_at is not null;
    if mail is not null and pg_catalog.char_length(mail) between 3 and 320 then
      insert into private.billing_email_outbox(request_id, user_id, to_email, kind, locale, payload)
        values (req.id, req.user_id, mail, email_kind, loc, pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
          'reference', req.reference, 'plan', req.plan, 'amount_kzt', req.amount_kzt, 'period_end', until_ts, 'reason', reason)));
    end if;
  end if;
end $$;
revoke all on function private.billing_notify_decision(private.billing_manual_requests, text, text, timestamptz, text, text) from public, anon, authenticated;

-- Same as 20261207100000 plus the notices.
create or replace function public.billing_approve_manual_request(target_request uuid, operator text)
returns table(user_id uuid, plan text, period_end timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
declare req private.billing_manual_requests; sub private.billing_subscriptions; had_sub boolean;
  starts timestamptz := clock_timestamp(); ends timestamptz;
begin
  if operator is null or char_length(operator) not between 1 and 320 then raise exception 'Operator required' using errcode = '22023'; end if;
  perform private.billing_operator_rate_limit(operator, 'approve');
  select * into req from private.billing_manual_requests r where r.id = target_request for update;
  if not found or req.status <> 'pending' then raise exception 'Payment request is not pending' using errcode = 'P0002'; end if;
  select * into sub from private.billing_subscriptions s where s.user_id = req.user_id for update;
  had_sub := found;
  if had_sub and sub.provider = 'stripe' and sub.status in ('active','trialing','past_due') and sub.current_period_end > clock_timestamp() then
    raise exception 'User has an active card subscription' using errcode = 'P0001';
  end if;
  if had_sub and sub.provider = 'kaspi' and sub.status = 'active' and sub.plan = req.plan and sub.current_period_end > clock_timestamp() then
    starts := sub.current_period_start; ends := sub.current_period_end + interval '1 month';
  else
    ends := starts + interval '1 month';
  end if;
  insert into private.billing_subscriptions as s(user_id, plan, provider, status, provider_customer_id, provider_subscription_id,
      current_period_start, current_period_end, cancel_at_period_end, provider_event_at)
    values (req.user_id, req.plan, 'kaspi', 'active', null, 'kaspi-' || req.reference, starts, ends, true, clock_timestamp())
    on conflict on constraint billing_subscriptions_pkey do update set plan = excluded.plan, provider = 'kaspi', status = 'active',
      provider_customer_id = null, provider_subscription_id = excluded.provider_subscription_id,
      current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
      cancel_at_period_end = true, provider_event_at = excluded.provider_event_at, updated_at = clock_timestamp();
  update private.billing_manual_requests r set status = 'approved', decided_at = clock_timestamp(), decided_by = operator,
      previous_subscription = case when had_sub then pg_catalog.to_jsonb(sub) else 'null'::jsonb end
    where r.id = req.id;
  perform private.billing_notify_decision(req, operator, 'approved', ends, null, 'approved');
  return query select req.user_id, req.plan, ends;
end $$;
revoke all on function public.billing_approve_manual_request(uuid, text) from public, anon, authenticated;
grant execute on function public.billing_approve_manual_request(uuid, text) to service_role;

-- New signature (reason): the 2-argument function is dropped so a 2-argument call has one candidate.
-- Returns false when the request was no longer pending. 22023: invalid operator or reason over 500 characters.
drop function public.billing_reject_manual_request(uuid, text);
create function public.billing_reject_manual_request(target_request uuid, operator text, reason text default null)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare req private.billing_manual_requests; note text := pg_catalog.btrim(billing_reject_manual_request.reason);
begin
  if operator is null or char_length(operator) not between 1 and 320 then raise exception 'Operator required' using errcode = '22023'; end if;
  if pg_catalog.char_length(note) > 500 then raise exception 'Reason is too long' using errcode = '22023'; end if;
  if note = '' then note := null; end if;
  perform private.billing_operator_rate_limit(operator, 'reject');
  update private.billing_manual_requests r set status = 'rejected', decided_at = clock_timestamp(), decided_by = operator
    where r.id = target_request and r.status = 'pending' returning * into req;
  if not found then return false; end if;
  perform private.billing_notify_decision(req, operator, 'rejected', null, note, 'rejected');
  return true;
end $$;
revoke all on function public.billing_reject_manual_request(uuid, text, text) from public, anon, authenticated;
grant execute on function public.billing_reject_manual_request(uuid, text, text) to service_role;

-- Same as 20261207100000 plus the notices; pending emails of the request are cancelled (one already
-- being sent may still go out: a sent email cannot be recalled).
create or replace function public.billing_undo_manual_decision(target_request uuid, operator text)
returns table(reference text, previous_status text)
language plpgsql volatile security definer set search_path = '' as $$
declare req private.billing_manual_requests; sub private.billing_subscriptions; prev private.billing_subscriptions;
begin
  if operator is null or char_length(operator) not between 1 and 320 then raise exception 'Operator required' using errcode = '22023'; end if;
  perform private.billing_operator_rate_limit(operator, 'undo');
  select * into req from private.billing_manual_requests r where r.id = target_request;
  if not found then raise exception 'Payment request not found' using errcode = 'P0002'; end if;
  -- Same lock as create_manual_payment_request, so no new pending request appears meanwhile.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('billing-manual:' || req.user_id::text, 0));
  select * into req from private.billing_manual_requests r where r.id = target_request for update;
  if req.status = 'pending' then raise exception 'Payment request has no decision to undo' using errcode = 'P0002'; end if;
  if req.decided_at < clock_timestamp() - interval '7 days' then raise exception 'Decision is too old to undo' using errcode = 'P0001'; end if;
  if exists (select 1 from private.billing_manual_requests r where r.user_id = req.user_id and r.status = 'pending') then
    raise exception 'User has another pending request' using errcode = 'P0001';
  end if;
  if req.status = 'approved' then
    if req.previous_subscription is null then raise exception 'Approval cannot be undone' using errcode = 'P0001'; end if;
    select * into sub from private.billing_subscriptions s where s.user_id = req.user_id for update;
    if not found or sub.provider <> 'kaspi' or sub.provider_subscription_id <> 'kaspi-' || req.reference then
      raise exception 'Subscription changed after this approval' using errcode = 'P0001';
    end if;
    if pg_catalog.jsonb_typeof(req.previous_subscription) = 'null' then
      delete from private.billing_subscriptions s where s.user_id = req.user_id;
    else
      prev := pg_catalog.jsonb_populate_record(null::private.billing_subscriptions, req.previous_subscription);
      update private.billing_subscriptions s set plan = prev.plan, provider = prev.provider, status = prev.status,
        provider_customer_id = prev.provider_customer_id, provider_subscription_id = prev.provider_subscription_id,
        current_period_start = prev.current_period_start, current_period_end = prev.current_period_end,
        cancel_at_period_end = prev.cancel_at_period_end, provider_event_at = prev.provider_event_at, updated_at = clock_timestamp()
      where s.user_id = req.user_id;
    end if;
  end if;
  update private.billing_manual_requests r set status = 'pending', decided_at = null, decided_by = null, previous_subscription = null
    where r.id = req.id;
  update private.billing_email_outbox o set status = 'cancelled', lease_until = null where o.request_id = req.id and o.status = 'pending';
  perform private.billing_notify_decision(req, operator, 'undone', null, null, null);
  return query select req.reference, req.status;
end $$;
revoke all on function public.billing_undo_manual_decision(uuid, text) from public, anon, authenticated;
grant execute on function public.billing_undo_manual_decision(uuid, text) to service_role;

-- Email worker. Claiming sets a lease and counts the attempt (so a worker that dies mid-send still
-- uses up an attempt); completing records the result. Rows past 8 attempts become failed.
create function private.billing_email_claim_core(target_request uuid, lease_seconds integer)
returns table(id uuid, request_id uuid, to_email text, kind text, locale text, payload jsonb, attempts integer)
language plpgsql volatile set search_path = '' as $$
declare lease integer := least(greatest(coalesce(lease_seconds, 300), 10), 3600);
begin
  -- A lease that expired on the last allowed attempt means the send never reported back: close it.
  update private.billing_email_outbox o set status = 'failed', lease_until = null, last_error = 'lease_expired'
    where o.status = 'pending' and o.attempts >= 8 and o.lease_until <= clock_timestamp();
  return query
  with due as (
    select o.id from private.billing_email_outbox o
    where o.status = 'pending' and o.next_attempt_at <= clock_timestamp()
      and (o.lease_until is null or o.lease_until <= clock_timestamp())
      and (target_request is null or o.request_id = target_request)
    order by o.next_attempt_at, o.id limit 1 for update skip locked
  )
  update private.billing_email_outbox o set lease_until = clock_timestamp() + pg_catalog.make_interval(secs => lease), attempts = o.attempts + 1
  from due where o.id = due.id
  returning o.id, o.request_id, o.to_email, o.kind, o.locale, o.payload, o.attempts;
end $$;
revoke all on function private.billing_email_claim_core(uuid, integer) from public, anon, authenticated;

-- One due email for the scheduled worker (empty result when none).
create function public.billing_email_claim(lease_seconds integer default 300)
returns table(id uuid, request_id uuid, to_email text, kind text, locale text, payload jsonb, attempts integer)
language sql volatile security definer set search_path = '' as $$
  select * from private.billing_email_claim_core(null, billing_email_claim.lease_seconds);
$$;
revoke all on function public.billing_email_claim(integer) from public, anon, authenticated;
grant execute on function public.billing_email_claim(integer) to service_role;

-- Same lease rules for the server action that tries to send a fresh decision's email at once.
create function public.billing_email_claim_by_request(target_request uuid, lease_seconds integer default 60)
returns table(id uuid, request_id uuid, to_email text, kind text, locale text, payload jsonb, attempts integer)
language sql volatile security definer set search_path = '' as $$
  select * from private.billing_email_claim_core(billing_email_claim_by_request.target_request, billing_email_claim_by_request.lease_seconds);
$$;
revoke all on function public.billing_email_claim_by_request(uuid, integer) from public, anon, authenticated;
grant execute on function public.billing_email_claim_by_request(uuid, integer) to service_role;

-- Records one send result for a pending row: ok -> sent; failure -> attempt backoff 1, 5, 15, 60, 240 minutes
-- (240 from then on) and failed after 8 attempts. Returns the new status, or null when the row is not pending
-- (cancelled by an undo, already sent). `error` is stored only when it looks like a short code.
create function public.billing_email_complete(email_id uuid, ok boolean, error text default null)
returns text
language plpgsql volatile security definer set search_path = '' as $$
declare row private.billing_email_outbox; code text; new_status text;
begin
  select * into row from private.billing_email_outbox o where o.id = email_id and o.status = 'pending' for update;
  if not found then return null; end if;
  if coalesce(ok, false) then
    update private.billing_email_outbox o set status = 'sent', sent_at = clock_timestamp(), lease_until = null, last_error = null where o.id = row.id;
    return 'sent';
  end if;
  code := case when error ~ '^[A-Za-z0-9_.:-]{1,200}$' then error else 'unknown' end;
  new_status := case when row.attempts >= 8 then 'failed' else 'pending' end;
  update private.billing_email_outbox o set status = new_status, lease_until = null, last_error = code,
    next_attempt_at = clock_timestamp() + case row.attempts when 1 then interval '1 minute' when 2 then interval '5 minutes'
      when 3 then interval '15 minutes' when 4 then interval '60 minutes' else interval '240 minutes' end
  where o.id = row.id;
  return new_status;
end $$;
revoke all on function public.billing_email_complete(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.billing_email_complete(uuid, boolean, text) to service_role;
