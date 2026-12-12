-- MiniMax Video-01 on fal costs $0.50 per clip (fal-ai/minimax/video-01 pricing page).
-- The seed reserved $0.05, so budgets under-counted MiniMax spend tenfold.
-- Fail closed: the row must still match the verified endpoint.
set local lock_timeout = '5s';

do $$
begin
  if not exists (select 1 from private.generation_models
      where model_key = 'minimax' and provider = 'fal'
        and endpoint = 'fal-ai/minimax/video-01'
        and request_path_prefix = '/fal-ai/minimax') then
    raise exception 'MiniMax catalog row differs from the verified endpoint';
  end if;
end $$;

update private.generation_models
set cost_micro_usd = 500000, updated_at = clock_timestamp()
where model_key = 'minimax';
