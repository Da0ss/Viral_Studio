-- One row per form send in the admin panel (20261213060000).
begin;

do $$ begin
  if has_function_privilege('anon','public.admin_agency_save_deal(uuid,text,text,text,bigint,integer,text,date,date,uuid,text,text,uuid)','EXECUTE')
    or has_function_privilege('authenticated','public.admin_agency_save_deal(uuid,text,text,text,bigint,integer,text,date,date,uuid,text,text,uuid)','EXECUTE')
    or has_function_privilege('authenticated','public.admin_agency_add_payment(uuid,bigint,date,text,text,uuid)','EXECUTE')
    or has_function_privilege('anon','public.admin_agency_add_deliverable(uuid,text,date,text,uuid)','EXECUTE')
    or not has_function_privilege('service_role','public.admin_agency_save_deal(uuid,text,text,text,bigint,integer,text,date,date,uuid,text,text,uuid)','EXECUTE')
    or not has_function_privilege('service_role','public.admin_agency_add_payment(uuid,bigint,date,text,text,uuid)','EXECUTE')
    or not has_function_privilege('service_role','public.admin_agency_add_deliverable(uuid,text,date,text,uuid)','EXECUTE')
    or has_function_privilege('authenticated','public.admin_agency_save_deal(uuid,text,text,text,bigint,integer,text,date,date,uuid,text,text)','EXECUTE')
    or not has_function_privilege('service_role','public.admin_agency_save_deal(uuid,text,text,text,bigint,integer,text,date,date,uuid,text,text)','EXECUTE')
    then raise exception 'Request key grants wrong'; end if;
end $$;

create temp table rk(name text primary key, id uuid);
grant all on rk to service_role;

set local role service_role;

do $$ declare k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid();
  deal uuid; again uuid; other uuid; pay uuid; pay2 uuid; v uuid; v2 uuid;
begin
  -- The same create form sent three times makes one deal and keeps the first values.
  deal := public.admin_agency_save_deal(null,'Дубль','@dubl','Старт',49990,5,'active',null,null,null,null,'operator@example.invalid',k1);
  again := public.admin_agency_save_deal(null,'Дубль','@dubl','Старт',49990,5,'active',null,null,null,null,'operator@example.invalid',k1);
  if again is distinct from deal then raise exception 'Repeated create made another deal'; end if;
  again := public.admin_agency_save_deal(null,'Дубль','@dubl','Старт',79990,5,'active',null,null,null,null,'operator@example.invalid',k1);
  if again is distinct from deal then raise exception 'Third create made another deal'; end if;
  insert into rk values ('deal', deal);

  -- A new form (new key) makes a new deal; no key keeps the old behaviour.
  other := public.admin_agency_save_deal(null,'Дубль','@dubl','Старт',49990,5,'active',null,null,null,null,'operator@example.invalid',k2);
  if other = deal then raise exception 'New key reused a deal'; end if;
  insert into rk values ('other', other);
  perform public.admin_agency_save_deal(null,'Без ключа',null,'Старт',1,1,'negotiation',null,null,null,null,'operator@example.invalid');
  perform public.admin_agency_save_deal(null,'Без ключа',null,'Старт',1,1,'negotiation',null,null,null,null,'operator@example.invalid');

  -- Editing a deal still updates it.
  again := public.admin_agency_save_deal(deal,'Дубль','@dubl','Старт',79990,5,'active',null,null,null,null,'operator@example.invalid',null);
  if again <> deal then raise exception 'Edit failed'; end if;

  -- Payments: the same form twice is one payment; a key of another deal is refused.
  pay := public.admin_agency_add_payment(deal,99990,null,null,'operator@example.invalid',k3);
  pay2 := public.admin_agency_add_payment(deal,99990,null,null,'operator@example.invalid',k3);
  if pay2 is distinct from pay then raise exception 'Repeated payment returned another id'; end if;
  begin perform public.admin_agency_add_payment(other,1000,null,null,'operator@example.invalid',k3);
    raise exception 'Key of another deal accepted'; exception when invalid_parameter_value then null; end;

  -- Videos: the same form twice is one video.
  v := public.admin_agency_add_deliverable(deal,'Ролик 1',null,'operator@example.invalid',k2);
  v2 := public.admin_agency_add_deliverable(deal,'Ролик 1',null,'operator@example.invalid',k2);
  if v2 is distinct from v then raise exception 'Repeated video returned another id'; end if;
end $$;

reset role;

do $$ declare deal uuid := (select id from rk where name = 'deal'); n int;
begin
  select count(*) into n from private.agency_deals where client_name = 'Дубль';
  if n <> 2 then raise exception 'Expected two deals (one per form), got %', n; end if;
  if (select budget_kzt from private.agency_deals where id = deal) <> 79990 then raise exception 'Edit did not save'; end if;
  if (select count(*) from private.agency_deals where client_name = 'Без ключа') <> 2 then raise exception 'Old signature broke'; end if;
  if (select count(*) from private.agency_payments where deal_id = deal) <> 1 then raise exception 'Repeated payment saved twice'; end if;
  if (select count(*) from private.agency_deliverables where deal_id = deal) <> 1 then raise exception 'Repeated video saved twice'; end if;
end $$;

rollback;
