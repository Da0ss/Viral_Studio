-- One row per form send for new deals, payments and videos in the admin panel.
-- A second tap on «Создать», or the same form sent again after «Назад», used to add a second deal, payment or video.
-- Each admin form now carries a one-time key. The first send saves the row with the key; a repeat with the same key
-- returns that row instead of adding a new one. Rows saved before this migration have no key and stay as they are.
-- The old signatures stay and call the new ones without a key, so earlier callers and tests keep working.

alter table private.agency_deals add column request_key uuid;
alter table private.agency_payments add column request_key uuid;
alter table private.agency_deliverables add column request_key uuid;
create unique index agency_deals_request_key_idx on private.agency_deals (request_key) where request_key is not null;
create unique index agency_payments_request_key_idx on private.agency_payments (request_key) where request_key is not null;
create unique index agency_deliverables_request_key_idx on private.agency_deliverables (request_key) where request_key is not null;

-- Admin: creates or updates a deal. With a key, a repeated create returns the deal the first send made.
create function public.admin_agency_save_deal(
  target uuid, client_name text, contact text, package_name text, budget_kzt bigint, videos_agreed integer,
  status text, starts_on date, deadline date, organization uuid, notes text, operator text, idempotency_key uuid
) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare saved uuid;
begin
  if operator is null or btrim(operator) = '' then raise exception 'Operator required' using errcode = '22023'; end if;
  if organization is not null and not exists (select 1 from public.organizations o where o.id = organization) then
    raise exception 'Unknown organization' using errcode = '22023';
  end if;
  if target is null then
    insert into private.agency_deals(client_name, contact, package_name, budget_kzt, videos_agreed, status, starts_on, deadline, organization_id, notes,
      created_by, request_key)
    values (btrim(client_name), nullif(btrim(contact), ''), btrim(package_name), budget_kzt, videos_agreed, status, starts_on, deadline, organization,
      nullif(btrim(notes), ''), operator, idempotency_key)
    on conflict (request_key) where request_key is not null do nothing
    returning id into saved;
    if saved is null then
      select d.id into saved from private.agency_deals d where d.request_key = idempotency_key;
    end if;
  else
    update private.agency_deals d set
      client_name = btrim(admin_agency_save_deal.client_name), contact = nullif(btrim(admin_agency_save_deal.contact), ''),
      package_name = btrim(admin_agency_save_deal.package_name), budget_kzt = admin_agency_save_deal.budget_kzt,
      videos_agreed = admin_agency_save_deal.videos_agreed, status = admin_agency_save_deal.status,
      starts_on = admin_agency_save_deal.starts_on, deadline = admin_agency_save_deal.deadline,
      organization_id = organization, notes = nullif(btrim(admin_agency_save_deal.notes), ''), updated_at = now()
    where d.id = target
    returning d.id into saved;
  end if;
  return saved;
end $$;

create or replace function public.admin_agency_save_deal(
  target uuid, client_name text, contact text, package_name text, budget_kzt bigint, videos_agreed integer,
  status text, starts_on date, deadline date, organization uuid, notes text, operator text
) returns uuid language sql volatile security invoker set search_path = '' as $$
  select public.admin_agency_save_deal(target, client_name, contact, package_name, budget_kzt, videos_agreed,
    status, starts_on, deadline, organization, notes, operator, null::uuid)
$$;

-- Admin: records a payment. With a key, a repeat returns the payment the first send made.
-- Returns null when the deal does not exist.
create function public.admin_agency_add_payment(target_deal uuid, amount_kzt bigint, paid_on date, note text, operator text, idempotency_key uuid)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare saved uuid;
begin
  if operator is null or btrim(operator) = '' then raise exception 'Operator required' using errcode = '22023'; end if;
  if not exists (select 1 from private.agency_deals where id = target_deal) then return null; end if;
  insert into private.agency_payments(deal_id, amount_kzt, paid_on, note, created_by, request_key)
  values (target_deal, amount_kzt, coalesce(paid_on, private.agency_today()), nullif(btrim(note), ''), operator, idempotency_key)
  on conflict (request_key) where request_key is not null do nothing
  returning id into saved;
  if saved is null then
    select p.id into saved from private.agency_payments p where p.request_key = idempotency_key and p.deal_id = target_deal;
    if saved is null then raise exception 'Key used for another deal' using errcode = '22023'; end if;
    return saved;
  end if;
  update private.agency_deals set updated_at = now() where id = target_deal;
  return saved;
end $$;

create or replace function public.admin_agency_add_payment(target_deal uuid, amount_kzt bigint, paid_on date, note text, operator text)
returns uuid language sql volatile security invoker set search_path = '' as $$
  select public.admin_agency_add_payment(target_deal, amount_kzt, paid_on, note, operator, null::uuid)
$$;

-- Admin: adds a video to a deal. With a key, a repeat returns the video the first send made.
-- Returns null when the deal does not exist.
create function public.admin_agency_add_deliverable(target_deal uuid, title text, deadline date, operator text, idempotency_key uuid)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare saved uuid;
begin
  if operator is null or btrim(operator) = '' then raise exception 'Operator required' using errcode = '22023'; end if;
  if not exists (select 1 from private.agency_deals where id = target_deal) then return null; end if;
  insert into private.agency_deliverables(deal_id, title, deadline, created_by, request_key)
  values (target_deal, btrim(title), deadline, operator, idempotency_key)
  on conflict (request_key) where request_key is not null do nothing
  returning id into saved;
  if saved is null then
    select v.id into saved from private.agency_deliverables v where v.request_key = idempotency_key and v.deal_id = target_deal;
    if saved is null then raise exception 'Key used for another deal' using errcode = '22023'; end if;
    return saved;
  end if;
  update private.agency_deals set updated_at = now() where id = target_deal;
  return saved;
end $$;

create or replace function public.admin_agency_add_deliverable(target_deal uuid, title text, deadline date, operator text)
returns uuid language sql volatile security invoker set search_path = '' as $$
  select public.admin_agency_add_deliverable(target_deal, title, deadline, operator, null::uuid)
$$;

revoke all on function public.admin_agency_save_deal(uuid, text, text, text, bigint, integer, text, date, date, uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.admin_agency_add_payment(uuid, bigint, date, text, text, uuid) from public, anon, authenticated;
revoke all on function public.admin_agency_add_deliverable(uuid, text, date, text, uuid) from public, anon, authenticated;
grant execute on function public.admin_agency_save_deal(uuid, text, text, text, bigint, integer, text, date, date, uuid, text, text, uuid) to service_role;
grant execute on function public.admin_agency_add_payment(uuid, bigint, date, text, text, uuid) to service_role;
grant execute on function public.admin_agency_add_deliverable(uuid, text, date, text, uuid) to service_role;
