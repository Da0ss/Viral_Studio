-- Owner decision 2026-12-13: Pro and Studio keep their budgets ($7 and $14) and their video counts (5 and 10).
-- So that every promised video fits the budget, Seedance ($1.60, «Премиум со звуком») is limited per period:
--   Pro:    at most 2 of 5 videos on Seedance (2 x $1.60 + 3 x $0.70 = $5.30 at most, budget $7).
--   Studio: at most 4 of 10 videos on Seedance (4 x $1.60 + 6 x $0.70 = $10.60 at most, budget $14).
-- Kling ($0.70) stays unlimited within the video count. Free is unchanged (1 Seedance, 2 Kling).
-- private.create_generation_job_internal already checks private.billing_plan_model_limits for every plan
-- (migration 20261213180000), so no function changes.
set local lock_timeout = '5s';

insert into private.billing_plan_model_limits(plan, model_key, monthly_limit) values
  ('pro', 'seedance', 2),
  ('studio', 'seedance', 4)
on conflict (plan, model_key) do update set monthly_limit = excluded.monthly_limit, updated_at = clock_timestamp();
