-- Agency contracts (20261212190000).
begin;

do $$ begin
  if has_function_privilege('anon','public.admin_agency_overview()','EXECUTE')
    or has_function_privilege('authenticated','public.admin_agency_overview()','EXECUTE')
    or has_function_privilege('authenticated','public.admin_agency_deal(uuid)','EXECUTE')
    or has_function_privilege('authenticated','public.admin_agency_save_deal(uuid,text,text,text,bigint,integer,text,date,date,uuid,text,text)','EXECUTE')
    or has_function_privilege('anon','public.admin_agency_add_payment(uuid,bigint,date,text,text)','EXECUTE')
    or has_function_privilege('authenticated','public.admin_agency_add_deliverable(uuid,text,date,text)','EXECUTE')
    or has_function_privilege('authenticated','public.admin_agency_set_deliverable_status(uuid,text)','EXECUTE')
    or has_function_privilege('anon','public.admin_agency_delete(text,uuid)','EXECUTE')
    or not has_function_privilege('service_role','public.admin_agency_overview()','EXECUTE')
    or not has_function_privilege('service_role','public.admin_agency_save_deal(uuid,text,text,text,bigint,integer,text,date,date,uuid,text,text)','EXECUTE')
    or has_table_privilege('authenticated','private.agency_deals','SELECT')
    or has_table_privilege('anon','private.agency_payments','SELECT')
    or has_table_privilege('authenticated','private.agency_deliverables','SELECT')
    then raise exception 'Agency grants wrong'; end if;
end $$;

-- One video of the seed organization, charged 0.04 USD, made after the deal starts.
insert into public.generation_jobs(project_id,requested_by,input,client_request_id,reservation_day,charged_micro_usd)
values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','11111111-1111-4111-8111-111111111111','{}','a7000000-0000-4000-8000-000000000001',(now() at time zone 'UTC')::date,40000);

set local role service_role;

do $$ declare deal uuid; other uuid; lost uuid; pay uuid; v1 uuid; v2 uuid; o jsonb; d jsonb; s jsonb; today date := (clock_timestamp() at time zone 'Asia/Almaty')::date;
begin
  o := public.admin_agency_overview();
  if jsonb_typeof(o->'deals') <> 'array' or (o->'summary'->>'active')::int <> 0 or jsonb_typeof(o->'organizations') <> 'array'
    then raise exception 'Empty overview wrong: %', o; end if;

  deal := public.admin_agency_save_deal(null,'  Салон Лаванда ','@lavanda','Старт',150000,5,'active',today - 3,today - 1,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','','operator@example.invalid');
  other := public.admin_agency_save_deal(null,'Салон Лаванда ',null,'Месяц',100000,4,'done',null,null,null,null,'operator@example.invalid');
  lost := public.admin_agency_save_deal(null,'Клиника',null,'Про',300000,10,'negotiation',null,null,null,null,'operator@example.invalid');

  pay := public.admin_agency_add_payment(deal,75000,today,'Предоплата','operator@example.invalid');
  perform public.admin_agency_add_payment(other,100000,null,null,'operator@example.invalid');
  if public.admin_agency_add_payment(gen_random_uuid(),1000,null,null,'operator@example.invalid') is not null then raise exception 'Payment to a missing deal'; end if;

  v1 := public.admin_agency_add_deliverable(deal,'Ролик 1',null,'operator@example.invalid');
  v2 := public.admin_agency_add_deliverable(deal,'Ролик 2',today + 2,'operator@example.invalid');
  if not public.admin_agency_set_deliverable_status(v1,'revisions') or not public.admin_agency_set_deliverable_status(v1,'in_progress')
    or not public.admin_agency_set_deliverable_status(v1,'revisions') or not public.admin_agency_set_deliverable_status(v1,'delivered')
    then raise exception 'Status change failed'; end if;
  if public.admin_agency_set_deliverable_status(gen_random_uuid(),'delivered') then raise exception 'Missing video changed'; end if;

  d := public.admin_agency_deal(deal);
  if d->>'client_name' <> 'Салон Лаванда' or d->>'contact' <> '@lavanda' or (d->>'paid_kzt')::bigint <> 75000
    or (d->>'videos_total')::int <> 2 or (d->>'videos_delivered')::int <> 1 or (d->>'spend_micro_usd')::bigint < 40000
    or not (d->>'overdue')::boolean or d->>'notes' is not null or d->>'organization_name' is null
    or jsonb_array_length(d->'payments') <> 1 or jsonb_array_length(d->'deliverables') <> 2
    or (select (x->>'revisions')::int from jsonb_array_elements(d->'deliverables') x where x->>'id' = v1::text) <> 2
    or (select x->>'delivered_at' from jsonb_array_elements(d->'deliverables') x where x->>'id' = v1::text) is null
    then raise exception 'Deal detail wrong: %', d; end if;
  if public.admin_agency_deal(gen_random_uuid()) is not null then raise exception 'Missing deal returned'; end if;

  s := public.admin_agency_overview()->'summary';
  if (s->>'active')::int <> 1 or (s->>'done')::int <> 1 or (s->>'negotiation')::int <> 1
    or (s->>'budget_active')::bigint <> 150000 or (s->>'budget_won')::bigint <> 250000 or (s->>'budget_pipeline')::bigint <> 300000
    or (s->>'debt_kzt')::bigint <> 75000 or (s->>'paid_total')::bigint <> 175000 or (s->>'paid_month')::bigint <> 175000
    or (s->>'videos_agreed_active')::int <> 5 or (s->>'videos_delivered_active')::int <> 1 or (s->>'overdue')::int <> 1
    or (s->>'repeat_clients')::int <> 1 or (s->>'clients_won')::int <> 1 or (s->>'avg_revisions')::numeric <> 2
    or (s->>'spend_won_micro_usd')::bigint < 40000
    then raise exception 'Summary wrong: %', s; end if;

  if public.admin_agency_save_deal(deal,'Салон Лаванда','@lavanda','Старт',150000,5,'done',today - 3,today - 1,null,'Закрыт','operator@example.invalid') <> deal
    then raise exception 'Update failed'; end if;
  d := public.admin_agency_deal(deal);
  if d->>'status' <> 'done' or d->>'organization_id' is not null or (d->>'spend_micro_usd')::bigint <> 0 or (d->>'overdue')::boolean
    then raise exception 'Update not saved: %', d; end if;
  if public.admin_agency_save_deal(gen_random_uuid(),'X',null,'Старт',0,0,'active',null,null,null,null,'operator@example.invalid') is not null
    then raise exception 'Missing deal updated'; end if;

  if not public.admin_agency_delete('payment',pay) or public.admin_agency_delete('payment',pay) then raise exception 'Payment delete wrong'; end if;
  if not public.admin_agency_delete('deal',deal) then raise exception 'Deal delete failed'; end if;
  if public.admin_agency_deal(deal) is not null or public.admin_agency_delete('deliverable',v1) then raise exception 'Videos not deleted with the deal'; end if;
end $$;

do $$ begin
  begin perform public.admin_agency_save_deal(null,'X',null,'Старт',-1,0,'active',null,null,null,null,'operator@example.invalid');
    raise exception 'Negative budget accepted'; exception when check_violation then null; end;
  begin perform public.admin_agency_save_deal(null,'X',null,'Старт',0,0,'paused',null,null,null,null,'operator@example.invalid');
    raise exception 'Unknown status accepted'; exception when check_violation then null; end;
  begin perform public.admin_agency_save_deal(null,'   ',null,'Старт',0,0,'active',null,null,null,null,'operator@example.invalid');
    raise exception 'Empty client accepted'; exception when check_violation then null; end;
  begin perform public.admin_agency_save_deal(null,'X',null,'Старт',0,0,'active',current_date,current_date - 1,null,null,'operator@example.invalid');
    raise exception 'Deadline before start accepted'; exception when check_violation then null; end;
  begin perform public.admin_agency_save_deal(null,'X',null,'Старт',0,0,'active',null,null,gen_random_uuid(),null,'operator@example.invalid');
    raise exception 'Unknown organization accepted'; exception when invalid_parameter_value then null; end;
  begin perform public.admin_agency_save_deal(null,'X',null,'Старт',0,0,'active',null,null,null,null,'');
    raise exception 'Missing operator accepted'; exception when invalid_parameter_value then null; end;
  begin perform public.admin_agency_set_deliverable_status(gen_random_uuid(),'lost');
    raise exception 'Unknown video status accepted'; exception when invalid_parameter_value then null; end;
  begin perform public.admin_agency_delete('user',gen_random_uuid());
    raise exception 'Unknown delete kind accepted'; exception when invalid_parameter_value then null; end;
end $$;

rollback;
