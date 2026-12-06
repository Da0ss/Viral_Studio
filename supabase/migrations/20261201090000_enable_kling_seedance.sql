-- Enable Kling and Seedance. Reservations use the upper bound of the published
-- Fal prices for one 5 s clip, so a job never costs more than it reserves:
--   kling    fal-ai/kling-video/v3/standard/text-to-video, 5 s, 16:9   ($0.42-0.70)
--   seedance bytedance/seedance-2.0/text-to-video, 5 s, 720p, audio    (~$1.52)
-- Daily limits rise so that one Seedance job fits the personal limit:
--   per user $2.00, global $10.00.
-- Fail closed: the rows must still match the verified endpoints.
set local lock_timeout = '5s';

do $$
begin
  if (select count(*) from private.generation_models
      where (model_key = 'kling' and provider = 'fal'
             and endpoint = 'fal-ai/kling-video/v3/standard/text-to-video'
             and request_path_prefix = '/fal-ai/kling-video')
         or (model_key = 'seedance' and provider = 'fal'
             and endpoint = 'bytedance/seedance-2.0/text-to-video'
             and request_path_prefix = '/bytedance/seedance-2.0')) <> 2 then
    raise exception 'Kling/Seedance catalog rows differ from the verified endpoints';
  end if;
end $$;

update private.generation_models
set cost_micro_usd = 700000, enabled = true, updated_at = clock_timestamp()
where model_key = 'kling';

update private.generation_models
set cost_micro_usd = 1600000, enabled = true, updated_at = clock_timestamp()
where model_key = 'seedance';

update private.generation_budget_settings
set daily_global_micro_usd = 10000000, daily_user_micro_usd = 2000000, updated_at = clock_timestamp()
where singleton;
