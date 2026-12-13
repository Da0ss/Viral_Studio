-- Owner decision 2026-12-13: paid plans include a fixed number of videos per paid period.
--   Pro    — up to 5 videos per period.
--   Studio — up to 10 videos per period.
-- private.create_generation_job_internal already stops a job when monthly_generation_limit is reached.
-- The monthly budget stays as a second limit. Prices and the Free plan are unchanged.
set local lock_timeout = '5s';

update private.billing_plans set monthly_generation_limit = 5, updated_at = clock_timestamp() where plan = 'pro';
update private.billing_plans set monthly_generation_limit = 10, updated_at = clock_timestamp() where plan = 'studio';
