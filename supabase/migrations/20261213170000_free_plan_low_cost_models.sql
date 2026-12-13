-- Free plan: «3 видео бесплатно» must hold.
-- Before: Free had 3 videos and a $1 provider budget a month, but any model could be picked. One Seedance video
-- ($1.60) or two MiniMax videos ($0.50 each) used up the budget, and the client saw «лимит исчерпан» while the
-- counter still promised videos.
-- Now: a plan can cap the price of one video (max_model_cost_micro_usd). Free allows only models whose three videos
-- fit the $1 budget: at most $0.33 a video, which today is LTX ($0.05). Pro and Studio have no cap, as before.
-- Prices, budgets and video counts are unchanged.
set local lock_timeout = '5s';

alter table private.billing_plans add column max_model_cost_micro_usd bigint
  check (max_model_cost_micro_usd is null or max_model_cost_micro_usd between 1 and 1000000000);
update private.billing_plans set max_model_cost_micro_usd = 333333, updated_at = clock_timestamp() where plan = 'free';

create or replace function private.create_generation_job_internal(target_project uuid, request_key uuid, generation_prompt text, model_key text)
returns table(job_id uuid, job_status public.generation_status, was_reused boolean)
language plpgsql volatile security definer set search_path = '' as $$
declare caller uuid := (select auth.uid()); existing public.generation_jobs; policy private.generation_budget_settings;
  model_row private.generation_models;
  day_key date := (clock_timestamp() at time zone 'UTC')::date; global_bucket constant uuid := '00000000-0000-0000-0000-000000000000';
  used_global bigint; used_user bigint; created_job public.generation_jobs; quota_bytes bigint; media_used bigint; normalized_prompt text := trim(generation_prompt);
  reserve_micro_usd bigint; billing record; period_usage record; model_cap bigint;
begin
  if caller is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if request_key is null or generation_prompt is null or char_length(normalized_prompt) not between 10 and 2000 then
    raise exception 'Invalid generation request' using errcode='22023';
  end if;
  if not exists (
    select 1 from public.project_members m join public.projects p on p.id=m.project_id
      join public.organization_members om on om.organization_id=p.organization_id and om.user_id=m.user_id
    where m.project_id=target_project and m.user_id=caller and m.role in ('owner','editor')
  ) then raise exception 'Project generation forbidden' using errcode='42501'; end if;
  select * into existing from public.generation_jobs j where j.requested_by=caller and j.client_request_id=request_key for update;
  if found then
    if existing.project_id<>target_project or existing.input->>'prompt'<>normalized_prompt
      or existing.model is distinct from create_generation_job_internal.model_key then raise exception 'Idempotency key conflict' using errcode='23505'; end if;
    return query select existing.id,existing.status,true; return;
  end if;
  select * into model_row from private.generation_models gm where gm.model_key=create_generation_job_internal.model_key for share;
  if not found or not model_row.enabled or model_row.cost_micro_usd is null then
    raise exception 'Generation model unavailable' using errcode='22023';
  end if;
  reserve_micro_usd := model_row.cost_micro_usd;
  select * into policy from private.generation_budget_settings where singleton;
  insert into private.generation_budget_daily(usage_day,bucket_user) values(day_key,global_bucket),(day_key,caller) on conflict do nothing;
  perform 1 from private.generation_budget_daily b where b.usage_day=day_key and b.bucket_user in (global_bucket,caller) order by b.bucket_user for update;
  select * into billing from private.billing_current_plan(caller);
  select * into period_usage from private.billing_period_usage(caller, billing.period_start);
  if billing.generation_limit is not null and period_usage.generations>=billing.generation_limit then
    raise exception 'Plan generation limit reached' using errcode='P0001';
  end if;
  -- A plan may cap the price of one video, so that its video count fits its budget (Free: the cheapest models only).
  select p.max_model_cost_micro_usd into model_cap from private.billing_plans p where p.plan = billing.plan;
  if model_cap is not null and reserve_micro_usd > model_cap then
    raise exception 'Plan model unavailable' using errcode='P0001';
  end if;
  if period_usage.used_micro_usd+reserve_micro_usd>billing.budget_micro_usd then
    raise exception 'Plan monthly budget used up' using errcode='P0001';
  end if;
  select reserved_micro_usd+spent_micro_usd into used_global from private.generation_budget_daily where usage_day=day_key and bucket_user=global_bucket;
  select reserved_micro_usd+spent_micro_usd into used_user from private.generation_budget_daily where usage_day=day_key and bucket_user=caller;
  if used_global+reserve_micro_usd>policy.daily_global_micro_usd then raise exception 'Daily generation budget exhausted' using errcode='P0001'; end if;
  if used_user+reserve_micro_usd>policy.daily_user_micro_usd then raise exception 'Personal daily generation limit reached' using errcode='P0001'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('media-quota:'||target_project::text,0));
  quota_bytes := coalesce((select q.quota_bytes from private.media_project_quotas q where q.project_id=target_project),1073741824);
  media_used := private.project_media_usage(target_project);
  if media_used+52428800>quota_bytes then raise exception 'Project media quota cannot reserve generation output' using errcode='P0001'; end if;
  insert into public.generation_jobs(project_id,requested_by,input,client_request_id,reservation_day,reservation_micro_usd,provider,model)
    values(target_project,caller,jsonb_build_object('prompt',normalized_prompt),request_key,day_key,reserve_micro_usd,model_row.provider,model_row.model_key) returning * into created_job;
  insert into private.generation_output_reservations(job_id,project_id) values(created_job.id,target_project);
  update private.generation_budget_daily set reserved_micro_usd=reserved_micro_usd+reserve_micro_usd,updated_at=clock_timestamp()
    where usage_day=day_key and bucket_user in (global_bucket,caller);
  return query select created_job.id,created_job.status,false;
end $$;

