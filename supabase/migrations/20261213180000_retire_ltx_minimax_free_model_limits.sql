-- Owner decision 2026-12-13: keep only Kling and Seedance; Free gives 1 Seedance video and 2 Kling videos a month.
-- 1. LTX (both catalog rows, including the legacy one behind the 3-argument create_generation_job)
--    and MiniMax are disabled: new jobs on them are refused with 'Generation model unavailable'.
--    Their rows and prices stay, so the history of past jobs keeps its model and cost.
-- 2. A plan can now limit the videos of one model in a period (private.billing_plan_model_limits).
--    Free: 3 videos a month, at most 1 on Seedance ($1.60) and 2 on Kling ($0.70 each). Its budget grows
--    from $1 to $3, which is exactly 1 Seedance + 2 Kling. The per-video price cap from 20261213170000 is lifted.
--    Pro and Studio have no model limits, as before.
-- Fail closed if a retired model still has a job in flight: a disabled model cannot be claimed by the worker.
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.generation_jobs
      where model in ('ltx', 'minimax', 'Lightricks/LTX-Video-0.9.7-distilled')
        and status not in ('completed', 'failed', 'cancelled')) then
    raise exception 'A retired model still has a job in flight';
  end if;
end $$;

update private.generation_models set enabled = false, updated_at = clock_timestamp()
where model_key in ('ltx', 'minimax', 'Lightricks/LTX-Video-0.9.7-distilled');

create table private.billing_plan_model_limits (
  plan text not null references private.billing_plans(plan) on delete cascade,
  model_key text not null references private.generation_models(model_key) on delete cascade,
  monthly_limit integer not null check (monthly_limit between 0 and 100000),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (plan, model_key)
);
alter table private.billing_plan_model_limits enable row level security;
revoke all on private.billing_plan_model_limits from public, anon, authenticated;
grant select, insert, update, delete on private.billing_plan_model_limits to service_role;

update private.billing_plans
set monthly_generation_limit = 3, monthly_budget_micro_usd = 3000000, max_model_cost_micro_usd = null,
  updated_at = clock_timestamp()
where plan = 'free';
insert into private.billing_plan_model_limits(plan, model_key, monthly_limit) values
  ('free', 'seedance', 1),
  ('free', 'kling', 2);

create or replace function private.create_generation_job_internal(target_project uuid, request_key uuid, generation_prompt text, model_key text)
returns table(job_id uuid, job_status public.generation_status, was_reused boolean)
language plpgsql volatile security definer set search_path = '' as $$
declare caller uuid := (select auth.uid()); existing public.generation_jobs; policy private.generation_budget_settings;
  model_row private.generation_models;
  day_key date := (clock_timestamp() at time zone 'UTC')::date; global_bucket constant uuid := '00000000-0000-0000-0000-000000000000';
  used_global bigint; used_user bigint; created_job public.generation_jobs; quota_bytes bigint; media_used bigint; normalized_prompt text := trim(generation_prompt);
  reserve_micro_usd bigint; billing record; period_usage record; model_cap bigint; model_limit integer; model_used integer;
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
  -- A plan may limit how many videos of one model fit in a period (Free: 1 Seedance and 2 Kling).
  -- Jobs count as in billing_period_usage: a failed or cancelled job is refunded and does not count.
  select l.monthly_limit into model_limit from private.billing_plan_model_limits l
    where l.plan = billing.plan and l.model_key = model_row.model_key;
  if model_limit is not null then
    select count(*)::integer into model_used from public.generation_jobs j
      where j.requested_by = caller and j.created_at >= billing.period_start and j.model = model_row.model_key
        and (j.reservation_micro_usd > 0 or j.charged_micro_usd > 0);
    if model_used >= model_limit then
      raise exception 'Plan model limit reached' using errcode='P0001';
    end if;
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

