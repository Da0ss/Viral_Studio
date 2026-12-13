-- «Заказать видео» from a client who already has a contract in work.
-- Before: every send of the cabinet form made a new deal in negotiation, so a client with a paid «Старт» contract
-- showed up twice in the admin panel: once with the contract and once as a separate «Заявка с сайта».
-- Now, when the client's studio has a contract in work («В работе») with videos left, the order joins that contract:
-- it becomes a new video «В работе», and the client's comment is saved as the first comment on that video.
-- Only a studio with no such contract (or with every agreed video already ordered) gets a new request in negotiation.
-- The form carries a one-time key, so a second tap adds one video, not two.
-- The old 3-argument function stays and calls the new one without a key.

-- The studio an order goes to: the first one where the signed-in user is owner, else admin. The same rule as above.
create function private.agency_order_studio() returns uuid language sql stable security definer set search_path = '' as $$
  select m.organization_id from public.organization_members m
  where m.user_id = (select auth.uid()) and m.role in ('owner', 'admin')
  order by case m.role when 'owner' then 0 else 1 end, m.created_at, m.organization_id
  limit 1
$$;
revoke all on function private.agency_order_studio() from public, anon, authenticated;

-- Client: an order from the cabinet. Returns {"id": <deal>, "kind": "video" | "request"}.
create function private.agency_request_package(package_name text, contact text, comment text, idempotency_key uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare caller uuid := (select auth.uid()); studio uuid; studio_name text; existing uuid; saved uuid; caller_email text;
  deal private.agency_deals; video uuid; known private.agency_deliverables; note_body text; title text;
  clean_contact text := nullif(btrim(coalesce(contact, '')), ''); clean_comment text := nullif(btrim(coalesce(comment, '')), '');
begin
  if caller is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if package_name is null or package_name not in ('Старт') then raise exception 'Unknown package' using errcode = '22023'; end if;
  if clean_contact is not null and char_length(clean_contact) > 200 then raise exception 'Contact too long' using errcode = '22023'; end if;
  if clean_comment is not null and char_length(clean_comment) > 1000 then raise exception 'Comment too long' using errcode = '22023'; end if;

  studio := private.agency_order_studio();
  select o.name into studio_name from public.organizations o where o.id = studio;
  if studio is null then raise exception 'No studio' using errcode = '42501'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('agency-request:' || studio::text, 0));

  -- The same form sent again: return what the first send made.
  if idempotency_key is not null then
    select v.* into known from private.agency_deliverables v where v.request_key = idempotency_key;
    if found then
      if not exists (select 1 from private.agency_deals d where d.id = known.deal_id and d.organization_id = studio) then
        raise exception 'Key belongs to another client' using errcode = '22023';
      end if;
      return jsonb_build_object('id', known.deal_id, 'kind', 'video');
    end if;
    select d.id into existing from private.agency_deals d where d.request_key = idempotency_key;
    if existing is not null then
      if not exists (select 1 from private.agency_deals d where d.id = existing and d.organization_id = studio) then
        raise exception 'Key belongs to another client' using errcode = '22023';
      end if;
      return jsonb_build_object('id', existing, 'kind', 'request');
    end if;
  end if;

  select u.email into caller_email from auth.users u where u.id = caller;

  -- A contract in work with videos left: the order joins it as a new video.
  select d.* into deal from private.agency_deals d
  where d.organization_id = studio and d.status = 'active' and d.confirmed_at is not null
    and (select count(*) from private.agency_deliverables v where v.deal_id = d.id) < d.videos_agreed
  order by d.created_at desc, d.id limit 1;
  if found then
    title := pg_catalog.left(btrim(split_part(coalesce(clean_comment, ''), E'\n', 1)), 120);
    if title = '' then title := 'Заказ из кабинета'; end if;
    insert into private.agency_deliverables(deal_id, title, created_by, request_key)
    values (deal.id, title, pg_catalog.left('client:' || coalesce(caller_email, caller::text), 200), idempotency_key)
    returning id into video;
    note_body := concat_ws(E'\n', clean_comment,
      case when clean_contact is not null and clean_contact is distinct from deal.contact then 'Контакт: ' || clean_contact end);
    if note_body <> '' then
      insert into private.agency_video_notes(deliverable_id, author_kind, author_user, body) values (video, 'client', caller, note_body);
    end if;
    update private.agency_deals set updated_at = now() where id = deal.id;
    return jsonb_build_object('id', deal.id, 'kind', 'video');
  end if;

  -- No contract in work: a request in negotiation, as before. One open request per studio.
  if clean_contact is null or char_length(clean_contact) < 3 then raise exception 'Contact required' using errcode = '22023'; end if;
  select d.id into existing from private.agency_deals d
  where d.organization_id = studio and d.source = 'site' and d.status = 'negotiation' and d.confirmed_at is null
  order by d.created_at desc limit 1;
  if existing is not null then return jsonb_build_object('id', existing, 'kind', 'request'); end if;

  insert into private.agency_deals(client_name, contact, package_name, status, organization_id, notes, created_by, source, requested_by, request_key)
  values (pg_catalog.left(btrim(studio_name), 120), clean_contact, package_name, 'negotiation', studio, clean_comment,
    pg_catalog.left('site:' || coalesce(caller_email, caller::text), 200), 'site', caller, idempotency_key)
  returning id into saved;
  return jsonb_build_object('id', saved, 'kind', 'request');
end $$;
revoke all on function private.agency_request_package(text, text, text, uuid) from public, anon;
grant execute on function private.agency_request_package(text, text, text, uuid) to authenticated;

create or replace function private.agency_request_package(package_name text, contact text, comment text)
returns uuid language sql volatile security invoker set search_path = '' as $$
  select (private.agency_request_package(package_name, contact, comment, null::uuid) ->> 'id')::uuid
$$;

create function public.agency_request_package(package_name text, contact text, comment text, idempotency_key uuid)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.agency_request_package(package_name, contact, comment, idempotency_key)
$$;
revoke all on function public.agency_request_package(text, text, text, uuid) from public, anon;
grant execute on function public.agency_request_package(text, text, text, uuid) to authenticated;

-- Client status: adds order_deal, the contract in work that a new order joins (with how many videos are left), or null.
create or replace function private.agency_my_status() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare studio uuid;
begin
  if (select auth.uid()) is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  studio := private.agency_order_studio();
  return jsonb_build_object(
    'has_cabinet', exists (select 1 from private.agency_deals d
      where d.confirmed_at is not null and private.agency_is_member(d.organization_id)),
    'request', (select jsonb_build_object('id', d.id, 'package_name', d.package_name, 'created_at', d.created_at)
      from private.agency_deals d
      where d.source = 'site' and d.status = 'negotiation' and d.confirmed_at is null and private.agency_is_member(d.organization_id)
      order by d.created_at desc limit 1),
    'order_deal', (select jsonb_build_object('id', d.id, 'package_name', d.package_name,
        'videos_left', d.videos_agreed - (select count(*) from private.agency_deliverables v where v.deal_id = d.id))
      from private.agency_deals d
      where studio is not null and d.organization_id = studio and d.status = 'active' and d.confirmed_at is not null
        and (select count(*) from private.agency_deliverables v where v.deal_id = d.id) < d.videos_agreed
      order by d.created_at desc, d.id limit 1));
end $$;
