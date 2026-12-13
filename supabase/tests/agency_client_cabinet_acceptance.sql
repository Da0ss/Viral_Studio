-- Client cabinet for agency deals (20261212200000).
begin;

do $$ begin
  if has_function_privilege('anon','public.agency_my_deals()','EXECUTE')
    or has_function_privilege('anon','public.agency_my_deal(uuid)','EXECUTE')
    or has_function_privilege('anon','public.agency_request_package(text,text,text)','EXECUTE')
    or has_function_privilege('anon','public.agency_withdraw_request(uuid)','EXECUTE')
    or has_function_privilege('anon','public.agency_request_revision(uuid,text)','EXECUTE')
    or has_function_privilege('anon','private.agency_my_deals()','EXECUTE')
    or has_function_privilege('anon','private.agency_request_package(text,text,text)','EXECUTE')
    or has_function_privilege('anon','public.agency_my_status()','EXECUTE')
    or not has_function_privilege('authenticated','public.agency_my_status()','EXECUTE')
    or has_function_privilege('authenticated','private.agency_deals_mark_confirmed()','EXECUTE')
    or has_function_privilege('authenticated','private.agency_is_member(uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.agency_my_deals()','EXECUTE')
    or not has_function_privilege('authenticated','public.agency_request_revision(uuid,text)','EXECUTE')
    or has_function_privilege('authenticated','public.admin_agency_set_video_url(uuid,text)','EXECUTE')
    or has_function_privilege('authenticated','public.admin_agency_add_video_note(uuid,text,text)','EXECUTE')
    or has_function_privilege('authenticated','public.admin_agency_deal(uuid)','EXECUTE')
    or not has_function_privilege('service_role','public.admin_agency_set_video_url(uuid,text)','EXECUTE')
    or has_table_privilege('authenticated','private.agency_video_notes','SELECT')
    or has_table_privilege('authenticated','private.agency_deals','SELECT')
    or (select prosecdef from pg_proc where oid = 'public.agency_my_deals()'::regprocedure)
    then raise exception 'Client cabinet grants wrong'; end if;
end $$;

-- Ids pass between roles in transaction settings (cabinet.*).
-- The team's deal for the seed organization (owner 1111, member 2222; 3333 is outside), with a payment and two videos.
-- Both agreed videos are already ordered, so a new order from the cabinet is a request, not a video in this deal
-- (orders that join a deal in work are covered in agency_order_joins_active_deal_acceptance.sql).
set local role service_role;
do $$ declare deal uuid; v1 uuid; v2 uuid; begin
  deal := public.admin_agency_save_deal(null,'Салон','@salon','Старт',150000,2,'active',null,null,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Внутренняя заметка','operator@example.invalid');
  perform public.admin_agency_add_payment(deal,50000,null,'Предоплата','operator@example.invalid');
  v1 := public.admin_agency_add_deliverable(deal,'Ролик 1',null,'operator@example.invalid');
  v2 := public.admin_agency_add_deliverable(deal,'Ролик 2',null,'operator@example.invalid');
  if not public.admin_agency_set_video_url(v1,'https://example.invalid/video-1') then raise exception 'Link not saved'; end if;
  if public.admin_agency_set_video_url(gen_random_uuid(),'https://example.invalid/x') then raise exception 'Link saved on a missing video'; end if;
  begin perform public.admin_agency_set_video_url(v2,'javascript:alert(1)'); raise exception 'Non-https link accepted';
  exception when check_violation then null; end;
  perform public.admin_agency_set_deliverable_status(v1,'delivered');
  perform set_config('cabinet.deal',deal::text,true); perform set_config('cabinet.v1',v1::text,true); perform set_config('cabinet.v2',v2::text,true);
end $$;
reset role;

-- The owner sees the deal without internal notes, costs or operator emails.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111"}',true);
do $$ declare list jsonb; d jsonb; deal uuid := current_setting('cabinet.deal')::uuid; begin
  list := public.agency_my_deals();
  if jsonb_array_length(list) <> 1 or list->0->>'id' <> deal::text or (list->0->>'paid_kzt')::bigint <> 50000
    or list->0 ? 'notes' or list->0 ? 'contact' or list->0 ? 'spend_micro_usd' then raise exception 'Owner list wrong: %', list; end if;
  d := public.agency_my_deal(deal);
  if d is null or jsonb_array_length(d->'payments') <> 1 or d->'payments'->0 ? 'note' or d->'payments'->0 ? 'created_by'
    or jsonb_array_length(d->'deliverables') <> 2 or d::text like '%operator@example.invalid%' or d::text like '%Внутренняя%'
    or (select x->>'video_url' from jsonb_array_elements(d->'deliverables') x where x->>'title' = 'Ролик 1') <> 'https://example.invalid/video-1'
    then raise exception 'Owner detail wrong: %', d; end if;
end $$;

-- A revision request moves a delivered video to revisions, counts one round and keeps the comment.
do $$ declare v1 uuid := current_setting('cabinet.v1')::uuid; v2 uuid := current_setting('cabinet.v2')::uuid; begin
  if not public.agency_request_revision(v1,'  Сделайте музыку тише  ') then raise exception 'Revision refused'; end if;
  if not public.agency_request_revision(v1,'И логотип крупнее') then raise exception 'Second comment refused'; end if;
  begin perform public.agency_request_revision(v2,'Где ролик?'); raise exception 'Revision on a video without a link accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.agency_request_revision(v1,'   '); raise exception 'Empty comment accepted';
  exception when invalid_parameter_value then null; end;
  if public.agency_request_revision(gen_random_uuid(),'x') then raise exception 'Missing video accepted'; end if;
end $$;
reset role;

do $$ declare v private.agency_deliverables; begin
  select * into v from private.agency_deliverables where id = current_setting('cabinet.v1')::uuid;
  if v.status <> 'revisions' or v.revisions <> 1 or v.delivered_at is not null then raise exception 'Revision not applied: %', row_to_json(v); end if;
  if (select count(*) from private.agency_video_notes where deliverable_id = v.id and author_kind = 'client') <> 2
    or not exists (select 1 from private.agency_video_notes where deliverable_id = v.id and body = 'Сделайте музыку тише')
    then raise exception 'Comments not saved'; end if;
end $$;

-- The team answers; the admin card shows the link and both sides of the conversation.
set local role service_role;
do $$ declare v1 uuid := current_setting('cabinet.v1')::uuid; d jsonb; begin
  if public.admin_agency_add_video_note(v1,'Исправим до завтра','operator@example.invalid') is null then raise exception 'Reply not saved'; end if;
  if public.admin_agency_add_video_note(gen_random_uuid(),'x','operator@example.invalid') is not null then raise exception 'Reply on a missing video'; end if;
  d := public.admin_agency_deal(current_setting('cabinet.deal')::uuid);
  if (select jsonb_array_length(x->'notes') from jsonb_array_elements(d->'deliverables') x where x->>'id' = v1::text) <> 3
    or d->>'source' <> 'admin' then raise exception 'Admin detail wrong: %', d; end if;
end $$;
reset role;

-- A plain member of the studio sees the deal too.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"22222222-2222-4222-8222-222222222222"}',true);
do $$ begin
  if jsonb_array_length(public.agency_my_deals()) <> 1 or public.agency_my_deal(current_setting('cabinet.deal')::uuid) is null
    then raise exception 'Member cannot see the studio deal'; end if;
  begin perform public.agency_request_package('Старт','+7 700 000 00 00',null); raise exception 'Member without a studio created a request';
  exception when insufficient_privilege then null; end;
end $$;

-- Someone outside the studio sees nothing and changes nothing.
select set_config('request.jwt.claims','{"sub":"33333333-3333-4333-8333-333333333333"}',true);
do $$ declare deal uuid := current_setting('cabinet.deal')::uuid; begin
  if jsonb_array_length(public.agency_my_deals()) <> 0 or public.agency_my_deal(deal) is not null then raise exception 'Outsider sees the deal'; end if;
  if public.agency_request_revision(current_setting('cabinet.v1')::uuid,'Чужой комментарий') then raise exception 'Outsider left a comment'; end if;
  if public.agency_withdraw_request(deal) then raise exception 'Outsider withdrew a deal'; end if;
  begin perform private.agency_is_member('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'); raise exception 'Membership helper callable';
  exception when insufficient_privilege then null; end;
  begin perform 1 from private.agency_deals; raise exception 'Private table readable';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  if exists (select 1 from private.agency_video_notes where body = 'Чужой комментарий') then raise exception 'Outsider comment saved'; end if;
end $$;

-- The owner requests «Старт» from the site. The request is not in the cabinet until the team confirms it;
-- the site shows it through agency_my_status, and the owner may withdraw it. One open request per studio.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111"}',true);
do $$ declare first uuid; again uuid; fresh uuid; st jsonb; begin
  first := public.agency_request_package('Старт','  @salon_insta ','Хотим ролик к Новому году');
  again := public.agency_request_package('Старт','+7 700 111 22 33',null);
  if first is null or again <> first then raise exception 'Second open request created'; end if;
  if public.agency_my_deal(first) is not null or jsonb_array_length(public.agency_my_deals()) <> 1
    then raise exception 'Unconfirmed request is in the cabinet'; end if;
  st := public.agency_my_status();
  if st->'request'->>'id' <> first::text or st->'request'->>'package_name' <> 'Старт' or (st->>'has_cabinet')::boolean is not true
    then raise exception 'Status wrong: %', st; end if;
  begin perform public.agency_request_package('Премиум','@salon',null); raise exception 'Unknown package accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.agency_request_package('Старт',' a ',null); raise exception 'Empty contact accepted';
  exception when invalid_parameter_value then null; end;

  if not public.agency_withdraw_request(first) then raise exception 'Withdraw refused'; end if;
  if public.agency_withdraw_request(first) then raise exception 'Withdrew twice'; end if;
  if public.agency_withdraw_request(current_setting('cabinet.deal')::uuid) then raise exception 'Active deal withdrawn'; end if;
  if public.agency_my_status()->'request' <> 'null'::jsonb then raise exception 'Withdrawn request still open'; end if;

  fresh := public.agency_request_package('Старт','@salon_insta',null);
  if fresh = first then raise exception 'New request after withdraw reused the closed one'; end if;
  perform set_config('cabinet.request',fresh::text,true);
  perform set_config('cabinet.withdrawn',first::text,true);
end $$;

-- The plain member sees the open request of the studio; the outsider sees nothing.
select set_config('request.jwt.claims','{"sub":"22222222-2222-4222-8222-222222222222"}',true);
do $$ begin
  if public.agency_my_status()->'request'->>'id' <> current_setting('cabinet.request') then raise exception 'Member does not see the request'; end if;
end $$;
select set_config('request.jwt.claims','{"sub":"33333333-3333-4333-8333-333333333333"}',true);
do $$ declare st jsonb := public.agency_my_status(); begin
  if (st->>'has_cabinet')::boolean or st->'request' <> 'null'::jsonb then raise exception 'Outsider status wrong: %', st; end if;
  if public.agency_withdraw_request(current_setting('cabinet.request')::uuid) then raise exception 'Outsider withdrew a request'; end if;
end $$;
reset role;

do $$ declare d private.agency_deals; begin
  select * into d from private.agency_deals where id = current_setting('cabinet.withdrawn')::uuid;
  if d.status <> 'cancelled' or d.withdrawn_at is null or d.confirmed_at is not null then raise exception 'Withdraw not saved: %', row_to_json(d); end if;
  if (select confirmed_at from private.agency_deals where id = current_setting('cabinet.deal')::uuid) is null
    then raise exception 'Active deal not confirmed'; end if;
end $$;

-- The team confirms the request in the admin panel: it enters the cabinet and can no longer be withdrawn,
-- even when the team moves it back to negotiation or closes it later.
set local role service_role;
do $$ declare r uuid := current_setting('cabinet.request')::uuid; begin
  perform public.admin_agency_save_deal(r,'Viral Studio Test','@salon_insta','Старт',49990,3,'active',null,null,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',null,'operator@example.invalid');
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111"}',true);
do $$ declare r uuid := current_setting('cabinet.request')::uuid; begin
  if jsonb_array_length(public.agency_my_deals()) <> 2 or public.agency_my_deal(r) is null
    or public.agency_my_status()->'request' <> 'null'::jsonb then raise exception 'Confirmed request not in the cabinet'; end if;
end $$;
reset role;
set local role service_role;
do $$ declare r uuid := current_setting('cabinet.request')::uuid; begin
  perform public.admin_agency_save_deal(r,'Viral Studio Test','@salon_insta','Старт',49990,3,'negotiation',null,null,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',null,'operator@example.invalid');
end $$;
reset role;
set local role authenticated;
do $$ declare r uuid := current_setting('cabinet.request')::uuid; begin
  if public.agency_withdraw_request(r) then raise exception 'Confirmed deal withdrawn by the client'; end if;
  if public.agency_my_deal(r) is null or public.agency_my_status()->'request' <> 'null'::jsonb
    then raise exception 'Confirmed deal left the cabinet after going back to negotiation'; end if;
  if public.agency_request_package('Старт','@salon_insta',null) = r then raise exception 'Confirmed deal reused as a request'; end if;
end $$;
reset role;

do $$ declare d private.agency_deals; begin
  select * into d from private.agency_deals where id = current_setting('cabinet.request')::uuid;
  if d.organization_id <> 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' or d.requested_by <> '11111111-1111-4111-8111-111111111111'
    or d.client_name <> 'Viral Studio Test' or d.created_by not like 'site:%' or d.source <> 'site'
    then raise exception 'Site request stored wrong: %', row_to_json(d); end if;
  if not exists (select 1 from private.agency_deals where contact = '@salon_insta' and notes = 'Хотим ролик к Новому году')
    then raise exception 'Request contact or comment not trimmed and saved'; end if;
end $$;

-- A guest has no way in.
set local role anon;
do $$ begin
  begin perform public.agency_my_deals(); raise exception 'Guest listed deals'; exception when insufficient_privilege then null; end;
  begin perform public.agency_request_package('Старт','@guest',null); raise exception 'Guest created a request'; exception when insufficient_privilege then null; end;
end $$;
reset role;

rollback;
