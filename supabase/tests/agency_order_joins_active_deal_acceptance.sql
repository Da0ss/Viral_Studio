-- «Заказать видео» joins the client's contract in work (20261213080000).
begin;

do $$ begin
  if has_function_privilege('anon','public.agency_request_package(text,text,text,uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.agency_request_package(text,text,text,uuid)','EXECUTE')
    or has_function_privilege('anon','private.agency_request_package(text,text,text,uuid)','EXECUTE')
    or has_function_privilege('authenticated','private.agency_order_studio()','EXECUTE')
    or has_function_privilege('anon','public.agency_request_package(text,text,text)','EXECUTE')
    or not has_function_privilege('authenticated','public.agency_request_package(text,text,text)','EXECUTE')
    then raise exception 'Order grants wrong'; end if;
end $$;

-- The team's contract for the seed studio (owner 1111): 3 videos agreed, 1 already in the list.
set local role service_role;
do $$ declare deal uuid; begin
  deal := public.admin_agency_save_deal(null,'Дамир','@damir','Старт',79990,3,'active',null,null,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',null,'operator@example.invalid');
  perform public.admin_agency_add_payment(deal,79990,null,null,'operator@example.invalid');
  perform public.admin_agency_add_deliverable(deal,'Ролик 1',null,'operator@example.invalid');
  perform set_config('order.deal',deal::text,true);
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111"}',true);
do $$ declare deal uuid := current_setting('order.deal')::uuid; k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid();
  st jsonb; r jsonb; again jsonb; plain uuid;
begin
  st := public.agency_my_status();
  if st->'order_deal'->>'id' <> deal::text or (st->'order_deal'->>'videos_left')::int <> 2 then raise exception 'Status wrong: %', st; end if;

  -- An order joins the contract as a video; the same form sent twice adds one video.
  r := public.agency_request_package('Старт','+7 700 111 22 33','Ролик к Новому году'||E'\n'||'Нужна зима и снег',k1);
  again := public.agency_request_package('Старт','+7 700 111 22 33','Ролик к Новому году',k1);
  if r->>'id' <> deal::text or r->>'kind' <> 'video' or again <> r then raise exception 'Order did not join the contract: % %', r, again; end if;

  -- An order without a contact still joins the contract; the old 3-argument call does too.
  r := public.agency_request_package('Старт',null,null,k2);
  if r->>'id' <> deal::text or r->>'kind' <> 'video' then raise exception 'Order without contact refused: %', r; end if;
  if (public.agency_my_status()->'order_deal') <> 'null'::jsonb then raise exception 'Full contract still takes orders'; end if;

  -- Every agreed video ordered: the next order is a request in negotiation, which needs a contact.
  begin perform public.agency_request_package('Старт',null,'Ещё ролик',gen_random_uuid()); raise exception 'Request without contact accepted';
  exception when invalid_parameter_value then null; end;
  r := public.agency_request_package('Старт','@damir','Ещё ролик',gen_random_uuid());
  if r->>'kind' <> 'request' or r->>'id' = deal::text then raise exception 'Full contract took the order: %', r; end if;
  plain := public.agency_request_package('Старт','@damir',null);
  if plain::text <> r->>'id' then raise exception 'Old call did not return the open request'; end if;
  perform set_config('order.request',r->>'id',true);

  -- The client sees the new videos in the contract, with the comment.
  if jsonb_array_length(public.agency_my_deal(deal)->'deliverables') <> 3 then raise exception 'Client does not see the ordered videos'; end if;
end $$;

-- Someone with no studio cannot order.
select set_config('request.jwt.claims','{"sub":"33333333-3333-4333-8333-333333333333"}',true);
do $$ begin
  begin perform public.agency_request_package('Старт','@x','x',gen_random_uuid()); raise exception 'Outsider ordered';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

do $$ declare deal uuid := current_setting('order.deal')::uuid; v private.agency_deliverables; n int; begin
  select count(*) into n from private.agency_deliverables where deal_id = deal;
  if n <> 3 then raise exception 'Expected 3 videos in the contract, got %', n; end if;
  select * into v from private.agency_deliverables where deal_id = deal and title = 'Ролик к Новому году';
  if not found or v.status <> 'in_progress' or v.created_by not like 'client:%' then raise exception 'Ordered video stored wrong'; end if;
  if (select body from private.agency_video_notes where deliverable_id = v.id and author_kind = 'client')
    <> 'Ролик к Новому году'||E'\n'||'Нужна зима и снег'||E'\n'||'Контакт: +7 700 111 22 33' then raise exception 'Order comment not saved'; end if;
  if not exists (select 1 from private.agency_deliverables where deal_id = deal and title = 'Заказ из кабинета') then
    raise exception 'Order without comment has no title'; end if;
  if (select count(*) from private.agency_deals where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and source = 'site') <> 1
    then raise exception 'Expected one site request'; end if;
end $$;

rollback;
