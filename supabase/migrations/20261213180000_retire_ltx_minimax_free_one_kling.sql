-- Owner decision 2026-12-13: keep only Kling and Seedance; Free gives 1 video a month on Kling.
-- 1. LTX (both catalog rows, including the legacy one behind the 3-argument create_generation_job)
--    and MiniMax are disabled: new jobs on them are refused with 'Generation model unavailable'.
--    Their rows and prices stay, so the history of past jobs keeps its model and cost.
-- 2. Free: 1 video a month, the $1 budget is unchanged. The price cap of one Free video becomes $1,
--    so Kling ($0.70) fits and Seedance ($1.60) stays on Pro and Studio.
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

update private.billing_plans
set monthly_generation_limit = 1, max_model_cost_micro_usd = 1000000, updated_at = clock_timestamp()
where plan = 'free';
