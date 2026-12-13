-- A provider that never completes must not hold the budget reservation forever:
-- retry_generation_poll parks jobs older than 2 hours as uncertain/poll_timeout.
begin;

-- Fixtures (20261213180000): LTX is retired and Free has 1 video a month. This suite tests the job
-- lifecycle, so inside its own transaction the legacy LTX model is enabled again and the owner fixture is
-- on Studio. Plan limits and retired models are covered in billing_acceptance.sql.
update private.generation_models set enabled = true where model_key = 'Lightricks/LTX-Video-0.9.7-distilled';
insert into private.billing_subscriptions(user_id,plan,provider,status,provider_subscription_id,current_period_start,current_period_end)
  values ('11111111-1111-4111-8111-111111111111','studio','kaspi','active','kaspi-VS-FIXTUR',now()-interval '1 day',now()+interval '30 days');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111"}',true);
select * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','c1c1c1c1-0000-4000-8000-000000000001','PT young job');
set local role service_role;
do $$ declare jid uuid; lease uuid; begin
  select j.job_id,j.lease_token into jid,lease from public.claim_generation_jobs(1) j;
  if not public.authorize_generation_dispatch(jid,lease) then raise exception 'PT young dispatch rejected'; end if;
  if not public.record_generation_submission(jid,lease,'/fal-ai/ltx-video-13b-distilled/requests/ptyoung123') then raise exception 'PT young submission not recorded'; end if;
  update public.generation_jobs set lease_token=null,lease_until=null,next_attempt_at=clock_timestamp() where id=jid;
  select j.lease_token into lease from public.claim_generation_jobs(1) j where j.job_id=jid;
  if not public.retry_generation_poll(jid,lease,10,'temporary') then raise exception 'PT young retry returned false'; end if;
  if not exists(select 1 from public.generation_jobs where id=jid and status='running' and dispatch_state='submitted'
      and last_error_code='temporary' and uncertain_at is null and lease_token is null and lease_until is null and next_attempt_at>clock_timestamp()) then
    raise exception 'PT young job was not rescheduled'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111"}',true);
select * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','c1c1c1c1-0000-4000-8000-000000000002','PT old job');
set local role service_role;
do $$ declare jid uuid; lease uuid; begin
  select j.job_id,j.lease_token into jid,lease from public.claim_generation_jobs(1) j;
  if not public.authorize_generation_dispatch(jid,lease) then raise exception 'PT old dispatch rejected'; end if;
  if not public.record_generation_submission(jid,lease,'/fal-ai/ltx-video-13b-distilled/requests/ptold1234') then raise exception 'PT old submission not recorded'; end if;
  update public.generation_jobs set created_at=clock_timestamp()-interval '2 hours 1 minute',lease_token=null,lease_until=null,next_attempt_at=clock_timestamp() where id=jid;
  select j.lease_token into lease from public.claim_generation_jobs(1) j where j.job_id=jid;
  if not public.retry_generation_poll(jid,lease,10,null) then raise exception 'PT old retry returned false'; end if;
  if not exists(select 1 from public.generation_jobs where id=jid and status='running' and dispatch_state='uncertain'
      and last_error_code='poll_timeout' and uncertain_at is not null and lease_token is null and lease_until is null
      and reservation_micro_usd>0 and provider_request_path is not null) then
    raise exception 'PT old job was not parked as uncertain/poll_timeout'; end if;
end $$;
rollback;
