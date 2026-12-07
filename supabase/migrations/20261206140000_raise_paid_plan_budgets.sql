-- Owner decision 2026-12-06: monthly generation budget per paid plan.
--   Pro    ($10/month) — $7 of provider cost per paid period (was $5).
--   Studio ($20/month) — $14 of provider cost per paid period (was $10).
-- Prices and the Free plan are unchanged.
set local lock_timeout = '5s';

update private.billing_plans set monthly_budget_micro_usd = 7000000, updated_at = clock_timestamp() where plan = 'pro';
update private.billing_plans set monthly_budget_micro_usd = 14000000, updated_at = clock_timestamp() where plan = 'studio';
