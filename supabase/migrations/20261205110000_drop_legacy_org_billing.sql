-- Removes an earlier per-organization Stripe billing draft that was applied to the
-- hosted project (migration "stripe_billing", 20261117143851) but never merged into
-- this repository. It held no data and its allowance was never enforced. Its
-- private.billing_plans table blocks 20261205120000, which replaces it with
-- per-user plans. Every statement is a no-op where the draft was never applied.
set local lock_timeout = '5s';

drop function if exists public.get_organization_billing(uuid);
drop function if exists public.set_org_allowance_enforced(boolean);
drop function if exists public.apply_stripe_subscription(uuid, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz);
drop function if exists public.finish_stripe_webhook_event(text);
drop function if exists public.begin_stripe_webhook_event(text, text);
drop function if exists public.set_billing_customer(uuid, text);
drop function if exists private.organization_billing_period(uuid, timestamptz);

drop table if exists private.generation_budget_org_period;
drop table if exists private.stripe_webhook_events;
drop table if exists public.organization_billing;
drop table if exists private.billing_plans;

alter table public.generation_jobs drop constraint if exists generation_jobs_billing_bucket_pair;
alter table public.generation_jobs drop column if exists billing_organization_id, drop column if exists billing_period_start;
alter table private.generation_budget_settings drop column if exists org_allowance_enforced;

-- Settlement as defined in 20261005201745 (the draft had added the org bucket to it).
create or replace function private.settle_generation_budget(target_job uuid, charge_micro_usd bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare job public.generation_jobs; changed_rows integer;
begin
  select * into job from public.generation_jobs where id = target_job for update;
  if not found then raise exception 'Generation job missing' using errcode = 'P0002'; end if;
  if charge_micro_usd < 0 or charge_micro_usd > job.reservation_micro_usd then raise exception 'Invalid generation charge' using errcode = '22023'; end if;
  if job.reservation_micro_usd = 0 then return; end if;
  update private.generation_budget_daily set reserved_micro_usd = reserved_micro_usd-job.reservation_micro_usd,
    spent_micro_usd = spent_micro_usd+charge_micro_usd, updated_at=clock_timestamp()
  where usage_day=job.reservation_day and bucket_user in ('00000000-0000-0000-0000-000000000000'::uuid,job.requested_by)
    and reserved_micro_usd>=job.reservation_micro_usd;
  get diagnostics changed_rows = row_count;
  if changed_rows <> 2 then raise exception 'Generation reservation is inconsistent' using errcode='23514'; end if;
  update public.generation_jobs set reservation_micro_usd=0,charged_micro_usd=charge_micro_usd where id=target_job;
end $$;
revoke all on function private.settle_generation_budget(uuid,bigint) from public, anon, authenticated;
grant execute on function private.settle_generation_budget(uuid,bigint) to service_role;
