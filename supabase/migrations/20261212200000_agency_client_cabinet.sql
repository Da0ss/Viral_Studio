-- Client cabinet for agency deals.
-- A deal belongs to a client through deals.organization_id: every member of that organization sees it.
-- Clients reach the private tables only through the functions below, which check auth.uid() against
-- public.organization_members. The tables stay closed to anon and authenticated.
-- The cabinet shows a deal only after the team confirms it in the admin panel (status «active» or «done»):
-- confirmed_at is set the first time that happens and stays, so a deal closed later is still visible.
-- Before that the client sees only their open request on /pricing.

alter table private.agency_deals
  add column source text not null default 'admin' check (source in ('admin', 'site')),
  add column requested_by uuid references auth.users(id) on delete set null,
  add column withdrawn_at timestamptz,
  add column confirmed_at timestamptz;
create index agency_deals_requested_by_idx on private.agency_deals (requested_by) where requested_by is not null;
create index agency_deals_confirmed_org_idx on private.agency_deals (organization_id) where confirmed_at is not null;

update private.agency_deals set confirmed_at = updated_at where status in ('active', 'done') and confirmed_at is null;

create function private.agency_deals_mark_confirmed() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status in ('active', 'done') and new.confirmed_at is null then new.confirmed_at := now(); end if;
  if tg_op = 'UPDATE' and old.confirmed_at is not null then new.confirmed_at := old.confirmed_at; end if;
  return new;
end $$;
revoke all on function private.agency_deals_mark_confirmed() from public, anon, authenticated;
create trigger agency_deals_mark_confirmed before insert or update of status, confirmed_at on private.agency_deals
  for each row execute function private.agency_deals_mark_confirmed();

alter table private.agency_deliverables
  add column video_url text check (video_url is null or (video_url ~ '^https://[^[:space:]]+$' and char_length(video_url) <= 500));

-- Comments on a video: revision requests from the client and replies from the team.
create table private.agency_video_notes (
  id uuid primary key default gen_random_uuid(),
  deliverable_id uuid not null references private.agency_deliverables(id) on delete cascade,
  author_kind text not null check (author_kind in ('client', 'operator')),
  author_user uuid references auth.users(id) on delete set null,
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index agency_video_notes_deliverable_idx on private.agency_video_notes (deliverable_id, created_at);
create index agency_video_notes_author_idx on private.agency_video_notes (author_user, created_at) where author_user is not null;
alter table private.agency_video_notes enable row level security;
revoke all on private.agency_video_notes from public, anon, authenticated;

-- Admin view of one deal: same as 20261212190000 plus where it came from and whether the client withdrew it.
create or replace function private.agency_deal_json(d private.agency_deals) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', d.id, 'client_name', d.client_name, 'contact', d.contact, 'package_name', d.package_name,
    'budget_kzt', d.budget_kzt, 'videos_agreed', d.videos_agreed, 'status', d.status,
    'starts_on', d.starts_on, 'deadline', d.deadline, 'organization_id', d.organization_id,
    'organization_name', (select o.name from public.organizations o where o.id = d.organization_id),
    'notes', d.notes, 'created_at', d.created_at, 'updated_at', d.updated_at,
    'source', d.source, 'withdrawn_at', d.withdrawn_at, 'confirmed_at', d.confirmed_at,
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

-- Comments of one video, oldest first. The author's identity is not exposed, only who wrote it: the client or the team.
create function private.agency_video_notes_json(target uuid) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'author_kind', n.author_kind, 'body', n.body, 'created_at', n.created_at)
    order by n.created_at, n.id), '[]'::jsonb)
  from private.agency_video_notes n where n.deliverable_id = target
$$;
revoke all on function private.agency_video_notes_json(uuid) from public, anon, authenticated;

-- Admin: one deal with its payments, its videos (with the link and the comments).
create or replace function public.admin_agency_deal(target uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare d private.agency_deals;
begin
  select * into d from private.agency_deals where id = target;
  if not found then return null; end if;
  return private.agency_deal_json(d) || jsonb_build_object(
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'amount_kzt', p.amount_kzt, 'paid_on', p.paid_on, 'note', p.note,
      'created_by', p.created_by) order by p.paid_on desc, p.created_at desc), '[]'::jsonb) from private.agency_payments p where p.deal_id = target),
    'deliverables', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'title', v.title, 'status', v.status, 'revisions', v.revisions,
      'deadline', v.deadline, 'delivered_at', v.delivered_at, 'video_url', v.video_url, 'notes', private.agency_video_notes_json(v.id))
      order by v.created_at), '[]'::jsonb) from private.agency_deliverables v where v.deal_id = target)
  );
end $$;
revoke all on function public.admin_agency_deal(uuid) from public, anon, authenticated;
grant execute on function public.admin_agency_deal(uuid) to service_role;

-- Admin: sets or clears the link to a video. Returns false when the video does not exist.
create function public.admin_agency_set_video_url(target uuid, url text)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare deal uuid;
begin
  update private.agency_deliverables set video_url = nullif(btrim(url), ''), updated_at = now() where id = target returning deal_id into deal;
  if not found then return false; end if;
  update private.agency_deals set updated_at = now() where id = deal;
  return true;
end $$;
revoke all on function public.admin_agency_set_video_url(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_agency_set_video_url(uuid, text) to service_role;

-- Admin: the team's reply under a video. Returns the comment id, or null when the video does not exist.
create function public.admin_agency_add_video_note(target uuid, body text, operator text)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare saved uuid;
begin
  if operator is null or btrim(operator) = '' then raise exception 'Operator required' using errcode = '22023'; end if;
  if not exists (select 1 from private.agency_deliverables where id = target) then return null; end if;
  insert into private.agency_video_notes(deliverable_id, author_kind, body) values (target, 'operator', btrim(body)) returning id into saved;
  return saved;
end $$;
revoke all on function public.admin_agency_add_video_note(uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_agency_add_video_note(uuid, text, text) to service_role;

-- True when the signed-in user is a member of the organization.
create function private.agency_is_member(target_organization uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select target_organization is not null and (select auth.uid()) is not null and exists (
    select 1 from public.organization_members m where m.organization_id = target_organization and m.user_id = (select auth.uid()))
$$;
revoke all on function private.agency_is_member(uuid) from public, anon, authenticated;

-- What a client may see of a deal: no internal notes, no costs, no operator emails.
create function private.agency_client_deal_json(d private.agency_deals) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', d.id, 'package_name', d.package_name, 'status', d.status, 'source', d.source,
    'budget_kzt', d.budget_kzt, 'videos_agreed', d.videos_agreed, 'starts_on', d.starts_on, 'deadline', d.deadline,
    'organization_name', (select o.name from public.organizations o where o.id = d.organization_id),
    'created_at', d.created_at, 'confirmed_at', d.confirmed_at, 'withdrawn_at', d.withdrawn_at,
    'paid_kzt', coalesce((select sum(p.amount_kzt) from private.agency_payments p where p.deal_id = d.id), 0),
    'videos_total', (select count(*) from private.agency_deliverables v where v.deal_id = d.id),
    'videos_delivered', (select count(*) from private.agency_deliverables v where v.deal_id = d.id and v.status = 'delivered'),
    'videos_revisions', (select count(*) from private.agency_deliverables v where v.deal_id = d.id and v.status = 'revisions')
  )
$$;
revoke all on function private.agency_client_deal_json(private.agency_deals) from public, anon, authenticated;

-- Client: the confirmed deals of every organization the signed-in user belongs to.
create function private.agency_my_deals() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(private.agency_client_deal_json(d) order by
      case d.status when 'active' then 0 when 'negotiation' then 1 when 'done' then 2 else 3 end, d.created_at desc), '[]'::jsonb)
    from private.agency_deals d where d.confirmed_at is not null and private.agency_is_member(d.organization_id));
end $$;
revoke all on function private.agency_my_deals() from public, anon;
grant execute on function private.agency_my_deals() to authenticated;

-- Client: one confirmed deal with its payments and videos, or null when it does not exist, is not confirmed yet
-- or belongs to another client.
create function private.agency_my_deal(target uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare d private.agency_deals;
begin
  if (select auth.uid()) is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into d from private.agency_deals where id = target;
  if not found or d.confirmed_at is null or not private.agency_is_member(d.organization_id) then return null; end if;
  return private.agency_client_deal_json(d) || jsonb_build_object(
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'amount_kzt', p.amount_kzt, 'paid_on', p.paid_on)
      order by p.paid_on desc, p.created_at desc), '[]'::jsonb) from private.agency_payments p where p.deal_id = target),
    'deliverables', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'title', v.title, 'status', v.status, 'revisions', v.revisions,
      'deadline', v.deadline, 'delivered_at', v.delivered_at, 'video_url', v.video_url, 'notes', private.agency_video_notes_json(v.id))
      order by v.created_at), '[]'::jsonb) from private.agency_deliverables v where v.deal_id = target)
  );
end $$;
revoke all on function private.agency_my_deal(uuid) from public, anon;
grant execute on function private.agency_my_deal(uuid) to authenticated;

-- Client: what the site shows the signed-in user. has_cabinet is true when one of their organizations has a
-- confirmed deal; request is their newest open site request (still in negotiation and never confirmed), or null.
create function private.agency_my_status() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  return jsonb_build_object(
    'has_cabinet', exists (select 1 from private.agency_deals d
      where d.confirmed_at is not null and private.agency_is_member(d.organization_id)),
    'request', (select jsonb_build_object('id', d.id, 'package_name', d.package_name, 'created_at', d.created_at)
      from private.agency_deals d
      where d.source = 'site' and d.status = 'negotiation' and d.confirmed_at is null and private.agency_is_member(d.organization_id)
      order by d.created_at desc limit 1));
end $$;
revoke all on function private.agency_my_status() from public, anon;
grant execute on function private.agency_my_status() to authenticated;

-- Client: a request for a package from the site. It becomes a deal in negotiation, linked to the caller's studio
-- (an organization where the caller is owner or admin). While one site request of that studio is open,
-- the same request is returned instead of a new one.
create function private.agency_request_package(package_name text, contact text, comment text)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare caller uuid := (select auth.uid()); studio uuid; studio_name text; existing uuid; saved uuid; caller_email text;
  clean_contact text := btrim(coalesce(contact, '')); clean_comment text := nullif(btrim(coalesce(comment, '')), '');
begin
  if caller is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if package_name is null or package_name not in ('Старт') then raise exception 'Unknown package' using errcode = '22023'; end if;
  if char_length(clean_contact) not between 3 and 200 then raise exception 'Contact required' using errcode = '22023'; end if;
  if clean_comment is not null and char_length(clean_comment) > 1000 then raise exception 'Comment too long' using errcode = '22023'; end if;

  select m.organization_id, o.name into studio, studio_name
  from public.organization_members m join public.organizations o on o.id = m.organization_id
  where m.user_id = caller and m.role in ('owner', 'admin')
  order by case m.role when 'owner' then 0 else 1 end, m.created_at, m.organization_id
  limit 1;
  if studio is null then raise exception 'No studio' using errcode = '42501'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('agency-request:' || studio::text, 0));
  select d.id into existing from private.agency_deals d
  where d.organization_id = studio and d.source = 'site' and d.status = 'negotiation' and d.confirmed_at is null
  order by d.created_at desc limit 1;
  if existing is not null then return existing; end if;

  select u.email into caller_email from auth.users u where u.id = caller;
  insert into private.agency_deals(client_name, contact, package_name, status, organization_id, notes, created_by, source, requested_by)
  values (pg_catalog.left(btrim(studio_name), 120), clean_contact, package_name, 'negotiation', studio, clean_comment,
    pg_catalog.left('site:' || coalesce(caller_email, caller::text), 200), 'site', caller)
  returning id into saved;
  return saved;
end $$;
revoke all on function private.agency_request_package(text, text, text) from public, anon;
grant execute on function private.agency_request_package(text, text, text) to authenticated;

-- Client: withdraws a request while it is still in negotiation and was never confirmed. Returns false otherwise,
-- and when the deal is not the caller's.
create function private.agency_withdraw_request(target uuid)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare d private.agency_deals;
begin
  if (select auth.uid()) is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into d from private.agency_deals where id = target for update;
  if not found or not private.agency_is_member(d.organization_id) or d.status <> 'negotiation' or d.confirmed_at is not null then
    return false;
  end if;
  update private.agency_deals set status = 'cancelled', withdrawn_at = now(), updated_at = now() where id = target;
  return true;
end $$;
revoke all on function private.agency_withdraw_request(uuid) from public, anon;
grant execute on function private.agency_withdraw_request(uuid) to authenticated;

-- Client: a revision request on a video. The comment is saved and the video moves to «revisions»
-- (one more round when it was not there yet). Returns false when the video is not the caller's.
-- A video in progress without a link has nothing to review yet; a deal in negotiation or cancelled takes no revisions.
create function private.agency_request_revision(target uuid, comment text)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare caller uuid := (select auth.uid()); v private.agency_deliverables; d private.agency_deals; clean text := btrim(coalesce(comment, ''));
begin
  if caller is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if char_length(clean) not between 1 and 2000 then raise exception 'Comment required' using errcode = '22023'; end if;
  select * into v from private.agency_deliverables where id = target for update;
  if not found then return false; end if;
  select * into d from private.agency_deals where id = v.deal_id;
  if d.confirmed_at is null or not private.agency_is_member(d.organization_id) then return false; end if;
  if d.status not in ('active', 'done') or (v.status = 'in_progress' and v.video_url is null) then
    raise exception 'Video not ready for revisions' using errcode = '22023';
  end if;
  if (select count(*) from private.agency_video_notes n where n.author_user = caller and n.created_at > now() - interval '1 hour') >= 20 then
    raise exception 'Too many comments' using errcode = '54000';
  end if;
  insert into private.agency_video_notes(deliverable_id, author_kind, author_user, body) values (target, 'client', caller, clean);
  update private.agency_deliverables set
    status = 'revisions',
    revisions = revisions + case when v.status = 'revisions' then 0 else 1 end,
    delivered_at = null,
    updated_at = now()
  where id = target;
  update private.agency_deals set updated_at = now() where id = d.id;
  return true;
end $$;
revoke all on function private.agency_request_revision(uuid, text) from public, anon;
grant execute on function private.agency_request_revision(uuid, text) to authenticated;

-- Data API entry points. They run as the caller, so only signed-in users reach the private functions above.
create function public.agency_my_deals() returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.agency_my_deals()
$$;
create function public.agency_my_deal(target uuid) returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.agency_my_deal(target)
$$;
create function public.agency_my_status() returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.agency_my_status()
$$;
create function public.agency_request_package(package_name text, contact text, comment text) returns uuid language sql volatile security invoker set search_path = '' as $$
  select private.agency_request_package(package_name, contact, comment)
$$;
create function public.agency_withdraw_request(target uuid) returns boolean language sql volatile security invoker set search_path = '' as $$
  select private.agency_withdraw_request(target)
$$;
create function public.agency_request_revision(target uuid, comment text) returns boolean language sql volatile security invoker set search_path = '' as $$
  select private.agency_request_revision(target, comment)
$$;
revoke all on function public.agency_my_deals() from public, anon;
revoke all on function public.agency_my_deal(uuid) from public, anon;
revoke all on function public.agency_my_status() from public, anon;
revoke all on function public.agency_request_package(text, text, text) from public, anon;
revoke all on function public.agency_withdraw_request(uuid) from public, anon;
revoke all on function public.agency_request_revision(uuid, text) from public, anon;
grant execute on function public.agency_my_deals() to authenticated;
grant execute on function public.agency_my_deal(uuid) to authenticated;
grant execute on function public.agency_my_status() to authenticated;
grant execute on function public.agency_request_package(text, text, text) to authenticated;
grant execute on function public.agency_withdraw_request(uuid) to authenticated;
grant execute on function public.agency_request_revision(uuid, text) to authenticated;
