-- Agency contracts: a client, the agreed package and budget, its payments and its videos.
-- Tables live in the private schema; the admin pages reach them only through the service-role functions below.

create table private.agency_deals (
  id uuid primary key default gen_random_uuid(),
  client_name text not null check (char_length(btrim(client_name)) between 1 and 120),
  contact text check (contact is null or char_length(contact) <= 200),
  package_name text not null default 'Старт' check (char_length(btrim(package_name)) between 1 and 60),
  budget_kzt bigint not null default 0 check (budget_kzt between 0 and 10000000000),
  videos_agreed integer not null default 0 check (videos_agreed between 0 and 1000),
  status text not null default 'negotiation' check (status in ('negotiation', 'active', 'done', 'cancelled')),
  starts_on date,
  deadline date,
  organization_id uuid references public.organizations(id) on delete set null,
  notes text check (notes is null or char_length(notes) <= 2000),
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (deadline is null or starts_on is null or deadline >= starts_on)
);
create index agency_deals_status_idx on private.agency_deals (status, created_at desc);
create index agency_deals_organization_idx on private.agency_deals (organization_id) where organization_id is not null;

create table private.agency_payments (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references private.agency_deals(id) on delete cascade,
  amount_kzt bigint not null check (amount_kzt between 1 and 10000000000),
  paid_on date not null,
  note text check (note is null or char_length(note) <= 200),
  created_by text not null,
  created_at timestamptz not null default now()
);
create index agency_payments_deal_idx on private.agency_payments (deal_id, paid_on desc);

create table private.agency_deliverables (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references private.agency_deals(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  status text not null default 'in_progress' check (status in ('in_progress', 'revisions', 'delivered')),
  revisions integer not null default 0 check (revisions between 0 and 1000),
  deadline date,
  delivered_at timestamptz,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index agency_deliverables_deal_idx on private.agency_deliverables (deal_id, created_at);

alter table private.agency_deals enable row level security;
alter table private.agency_payments enable row level security;
alter table private.agency_deliverables enable row level security;
revoke all on private.agency_deals, private.agency_payments, private.agency_deliverables from public, anon, authenticated;

-- Today in the operators' time zone.
create function private.agency_today() returns date language sql stable set search_path = '' as $$
  select (clock_timestamp() at time zone 'Asia/Almaty')::date
$$;
revoke all on function private.agency_today() from public, anon, authenticated;

-- One deal with its computed totals. Spend is the fal.ai cost of the linked organization's videos since the deal started.
create function private.agency_deal_json(d private.agency_deals) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', d.id, 'client_name', d.client_name, 'contact', d.contact, 'package_name', d.package_name,
    'budget_kzt', d.budget_kzt, 'videos_agreed', d.videos_agreed, 'status', d.status,
    'starts_on', d.starts_on, 'deadline', d.deadline, 'organization_id', d.organization_id,
    'organization_name', (select o.name from public.organizations o where o.id = d.organization_id),
    'notes', d.notes, 'created_at', d.created_at, 'updated_at', d.updated_at,
    'paid_kzt', coalesce((select sum(p.amount_kzt) from private.agency_payments p where p.deal_id = d.id), 0),
    'videos_total', (select count(*) from private.agency_deliverables v where v.deal_id = d.id),
    'videos_delivered', (select count(*) from private.agency_deliverables v where v.deal_id = d.id and v.status = 'delivered'),
    'videos_revisions', (select count(*) from private.agency_deliverables v where v.deal_id = d.id and v.status = 'revisions'),
    'spend_micro_usd', case when d.organization_id is null then 0 else coalesce((
      select sum(j.charged_micro_usd) from public.generation_jobs j join public.projects pr on pr.id = j.project_id
      where pr.organization_id = d.organization_id
        and j.created_at >= coalesce((d.starts_on::timestamp at time zone 'Asia/Almaty'), d.created_at)), 0) end,
    'overdue', d.status = 'active' and d.deadline is not null and d.deadline < private.agency_today()
      and (select count(*) from private.agency_deliverables v where v.deal_id = d.id and v.status = 'delivered') < d.videos_agreed
  )
$$;
revoke all on function private.agency_deal_json(private.agency_deals) from public, anon, authenticated;

-- All deals, the agency totals and the organizations a deal can link to.
create function public.admin_agency_overview() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  deals jsonb;
  month_start date := date_trunc('month', private.agency_today())::date;
begin
  select coalesce(jsonb_agg(private.agency_deal_json(d) order by
    case d.status when 'active' then 0 when 'negotiation' then 1 when 'done' then 2 else 3 end, d.deadline nulls last, d.created_at desc), '[]'::jsonb)
    into deals from private.agency_deals d;

  return jsonb_build_object(
    'deals', deals,
    'summary', (select jsonb_build_object(
      'negotiation', count(*) filter (where x->>'status' = 'negotiation'),
      'active', count(*) filter (where x->>'status' = 'active'),
      'done', count(*) filter (where x->>'status' = 'done'),
      'cancelled', count(*) filter (where x->>'status' = 'cancelled'),
      'budget_active', coalesce(sum((x->>'budget_kzt')::bigint) filter (where x->>'status' = 'active'), 0),
      'budget_won', coalesce(sum((x->>'budget_kzt')::bigint) filter (where x->>'status' in ('active', 'done')), 0),
      'budget_pipeline', coalesce(sum((x->>'budget_kzt')::bigint) filter (where x->>'status' = 'negotiation'), 0),
      'debt_kzt', coalesce(sum(greatest((x->>'budget_kzt')::bigint - (x->>'paid_kzt')::bigint, 0)) filter (where x->>'status' in ('active', 'done')), 0),
      'videos_agreed_active', coalesce(sum((x->>'videos_agreed')::int) filter (where x->>'status' = 'active'), 0),
      'videos_delivered_active', coalesce(sum((x->>'videos_delivered')::int) filter (where x->>'status' = 'active'), 0),
      'overdue', count(*) filter (where (x->>'overdue')::boolean),
      'spend_won_micro_usd', coalesce(sum((x->>'spend_micro_usd')::bigint) filter (where x->>'status' in ('active', 'done')), 0)
    ) from jsonb_array_elements(deals) x)
      || jsonb_build_object(
        'paid_total', coalesce((select sum(amount_kzt) from private.agency_payments), 0),
        'paid_month', coalesce((select sum(amount_kzt) from private.agency_payments where paid_on >= month_start), 0),
        'avg_revisions', (select round(avg(revisions)::numeric, 1) from private.agency_deliverables where status = 'delivered'),
        'repeat_clients', (select count(*) from (
          select lower(btrim(client_name)) from private.agency_deals where status in ('active', 'done')
          group by 1 having count(*) > 1) r),
        'clients_won', (select count(distinct lower(btrim(client_name))) from private.agency_deals where status in ('active', 'done'))
      ),
    'organizations', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name) order by o.name), '[]'::jsonb)
      from (select id, name from public.organizations order by name limit 500) o),
    'generated_at', now()
  );
end $$;

-- One deal with its payments and videos, or null when it does not exist.
create function public.admin_agency_deal(target uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare d private.agency_deals;
begin
  select * into d from private.agency_deals where id = target;
  if not found then return null; end if;
  return private.agency_deal_json(d) || jsonb_build_object(
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'amount_kzt', p.amount_kzt, 'paid_on', p.paid_on, 'note', p.note,
      'created_by', p.created_by) order by p.paid_on desc, p.created_at desc), '[]'::jsonb) from private.agency_payments p where p.deal_id = target),
    'deliverables', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'title', v.title, 'status', v.status, 'revisions', v.revisions,
      'deadline', v.deadline, 'delivered_at', v.delivered_at) order by v.created_at), '[]'::jsonb) from private.agency_deliverables v where v.deal_id = target)
  );
end $$;

-- Creates a deal (target null) or updates one. Returns its id, or null when the deal to update does not exist.
create function public.admin_agency_save_deal(
  target uuid, client_name text, contact text, package_name text, budget_kzt bigint, videos_agreed integer,
  status text, starts_on date, deadline date, organization uuid, notes text, operator text
) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare saved uuid;
begin
  if operator is null or btrim(operator) = '' then raise exception 'Operator required' using errcode = '22023'; end if;
  if organization is not null and not exists (select 1 from public.organizations o where o.id = organization) then
    raise exception 'Unknown organization' using errcode = '22023';
  end if;
  if target is null then
    insert into private.agency_deals(client_name, contact, package_name, budget_kzt, videos_agreed, status, starts_on, deadline, organization_id, notes, created_by)
    values (btrim(client_name), nullif(btrim(contact), ''), btrim(package_name), budget_kzt, videos_agreed, status, starts_on, deadline, organization,
      nullif(btrim(notes), ''), operator)
    returning id into saved;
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

-- Records a payment. Returns its id, or null when the deal does not exist.
create function public.admin_agency_add_payment(target_deal uuid, amount_kzt bigint, paid_on date, note text, operator text)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare saved uuid;
begin
  if operator is null or btrim(operator) = '' then raise exception 'Operator required' using errcode = '22023'; end if;
  if not exists (select 1 from private.agency_deals where id = target_deal) then return null; end if;
  insert into private.agency_payments(deal_id, amount_kzt, paid_on, note, created_by)
  values (target_deal, amount_kzt, coalesce(paid_on, private.agency_today()), nullif(btrim(note), ''), operator)
  returning id into saved;
  update private.agency_deals set updated_at = now() where id = target_deal;
  return saved;
end $$;

-- Adds a video to a deal. Returns its id, or null when the deal does not exist.
create function public.admin_agency_add_deliverable(target_deal uuid, title text, deadline date, operator text)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare saved uuid;
begin
  if operator is null or btrim(operator) = '' then raise exception 'Operator required' using errcode = '22023'; end if;
  if not exists (select 1 from private.agency_deals where id = target_deal) then return null; end if;
  insert into private.agency_deliverables(deal_id, title, deadline, created_by)
  values (target_deal, btrim(title), deadline, operator)
  returning id into saved;
  update private.agency_deals set updated_at = now() where id = target_deal;
  return saved;
end $$;

-- Moves a video to another status. Going to revisions counts one more round; delivered stamps the time.
create function public.admin_agency_set_deliverable_status(target uuid, new_status text)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare old_status text; deal uuid;
begin
  if new_status is null or new_status not in ('in_progress', 'revisions', 'delivered') then
    raise exception 'Unknown status' using errcode = '22023';
  end if;
  select status, deal_id into old_status, deal from private.agency_deliverables where id = target for update;
  if not found then return false; end if;
  if old_status = new_status then return true; end if;
  update private.agency_deliverables set
    status = new_status,
    revisions = revisions + case when new_status = 'revisions' then 1 else 0 end,
    delivered_at = case when new_status = 'delivered' then now() else null end,
    updated_at = now()
  where id = target;
  update private.agency_deals set updated_at = now() where id = deal;
  return true;
end $$;

-- Deletes a deal (with its payments and videos), a payment or a video. Returns false when nothing matched.
create function public.admin_agency_delete(kind text, target uuid)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare deleted integer;
begin
  if kind = 'deal' then delete from private.agency_deals where id = target;
  elsif kind = 'payment' then delete from private.agency_payments where id = target;
  elsif kind = 'deliverable' then delete from private.agency_deliverables where id = target;
  else raise exception 'Unknown kind' using errcode = '22023';
  end if;
  get diagnostics deleted = row_count;
  return deleted > 0;
end $$;

revoke all on function public.admin_agency_overview() from public, anon, authenticated;
revoke all on function public.admin_agency_deal(uuid) from public, anon, authenticated;
revoke all on function public.admin_agency_save_deal(uuid, text, text, text, bigint, integer, text, date, date, uuid, text, text) from public, anon, authenticated;
revoke all on function public.admin_agency_add_payment(uuid, bigint, date, text, text) from public, anon, authenticated;
revoke all on function public.admin_agency_add_deliverable(uuid, text, date, text) from public, anon, authenticated;
revoke all on function public.admin_agency_set_deliverable_status(uuid, text) from public, anon, authenticated;
revoke all on function public.admin_agency_delete(text, uuid) from public, anon, authenticated;
grant execute on function public.admin_agency_overview() to service_role;
grant execute on function public.admin_agency_deal(uuid) to service_role;
grant execute on function public.admin_agency_save_deal(uuid, text, text, text, bigint, integer, text, date, date, uuid, text, text) to service_role;
grant execute on function public.admin_agency_add_payment(uuid, bigint, date, text, text) to service_role;
grant execute on function public.admin_agency_add_deliverable(uuid, text, date, text) to service_role;
grant execute on function public.admin_agency_set_deliverable_status(uuid, text) to service_role;
grant execute on function public.admin_agency_delete(text, uuid) to service_role;
