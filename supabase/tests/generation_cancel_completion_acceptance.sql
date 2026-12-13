-- B1: a cancelling job whose provider request already completed is saved and charged;
-- a cancel that cannot be settled is parked as uncertain with the reservation kept.
begin;

-- Fixtures (20261213180000): LTX is retired and Free has 1 video a month. This suite tests the job
-- lifecycle, so inside its own transaction the legacy LTX model is enabled again and the owner fixture is
-- on Studio. Plan limits and retired models are covered in billing_acceptance.sql.
update private.generation_models set enabled = true where model_key = 'Lightricks/LTX-Video-0.9.7-distilled';
insert into private.billing_subscriptions(user_id,plan,provider,status,provider_subscription_id,current_period_start,current_period_end)
  values ('11111111-1111-4111-8111-111111111111','studio','kaspi','active','kaspi-VS-FIXTUR',now()-interval '1 day',now()+interval '30 days');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111"}',true);
select * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b1b1b1b1-0000-4000-8000-000000000001','B1 cancelled but completed');
set local role service_role;
do $$ declare jid uuid; lease uuid; out_path text; asset uuid; begin
  select j.job_id,j.lease_token into jid,lease from public.claim_generation_jobs(1) j;
  if not public.authorize_generation_dispatch(jid,lease) then raise exception 'B1 dispatch rejected'; end if;
  if not public.record_generation_submission(jid,lease,'/fal-ai/ltx-video-13b-distilled/requests/b1done123') then raise exception 'B1 submission not recorded'; end if;
  update public.generation_jobs set lease_token=null,lease_until=null where id=jid;
  set local role authenticated;
  perform * from public.cancel_generation_job(jid);
  set local role service_role;
  update public.generation_jobs set next_attempt_at=clock_timestamp() where id=jid;
  select j.lease_token into lease from public.claim_generation_jobs(1) j where j.job_id=jid;
  if not exists(select 1 from public.generation_jobs where id=jid and dispatch_state='cancelling') then raise exception 'B1 job not cancelling'; end if;
  out_path := public.prepare_generation_output(jid,lease);
  if out_path is null then raise exception 'B1 cancelling job could not prepare output'; end if;
  asset := public.finish_generation_success(jid,lease,1024);
  if asset is null then raise exception 'B1 cancelling job could not finish as success'; end if;
  if not exists(select 1 from public.generation_jobs where id=jid and status='completed' and reservation_micro_usd=0 and charged_micro_usd>0) then
    raise exception 'B1 completed-after-cancel job was not charged'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111"}',true);
select * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b1b1b1b1-0000-4000-8000-000000000002','B1 cancel never settles');
set local role service_role;
do $$ declare jid uuid; lease uuid; begin
  select j.job_id,j.lease_token into jid,lease from public.claim_generation_jobs(1) j;
  if not public.authorize_generation_dispatch(jid,lease) then raise exception 'B1b dispatch rejected'; end if;
  if not public.record_generation_submission(jid,lease,'/fal-ai/ltx-video-13b-distilled/requests/b1stuck123') then raise exception 'B1b submission not recorded'; end if;
  update public.generation_jobs set lease_token=null,lease_until=null where id=jid;
  set local role authenticated;
  perform * from public.cancel_generation_job(jid);
  set local role service_role;
  update public.generation_jobs set next_attempt_at=clock_timestamp() where id=jid;
  select j.lease_token into lease from public.claim_generation_jobs(1) j where j.job_id=jid;
  if not public.mark_generation_uncertain(jid,lease,'cancel_retry_exhausted') then raise exception 'B1b cancelling job could not become uncertain'; end if;
  if not exists(select 1 from public.generation_jobs where id=jid and status='running' and dispatch_state='uncertain' and reservation_micro_usd>0) then
    raise exception 'B1b uncertain job lost its reservation'; end if;
end $$;
-- R1: reconcile(false) must not fail a job whose provider request already exists.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111"}',true);
select * from public.create_generation_job('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b1b1b1b1-0000-4000-8000-000000000003','R1 cancel exhausted with path');
set local role service_role;
do $$ declare jid uuid; lease uuid; begin
  select j.job_id,j.lease_token into jid,lease from public.claim_generation_jobs(1) j;
  if not public.authorize_generation_dispatch(jid,lease) then raise exception 'R1 dispatch rejected'; end if;
  if not public.record_generation_submission(jid,lease,'/fal-ai/ltx-video-13b-distilled/requests/r1stuck123') then raise exception 'R1 submission not recorded'; end if;
  update public.generation_jobs set lease_token=null,lease_until=null where id=jid;
  set local role authenticated;
  perform * from public.cancel_generation_job(jid);
  set local role service_role;
  update public.generation_jobs set next_attempt_at=clock_timestamp() where id=jid;
  select j.lease_token into lease from public.claim_generation_jobs(1) j where j.job_id=jid;
  if not public.mark_generation_uncertain(jid,lease,'cancel_retry_exhausted') then raise exception 'R1 job could not become uncertain'; end if;
  if public.reconcile_generation_submission(jid,false) then raise exception 'R1 reconcile(false) accepted a job with a provider request'; end if;
  if not exists(select 1 from public.generation_jobs where id=jid and status='running' and dispatch_state='uncertain'
      and last_error_code='cancel_retry_exhausted' and reservation_micro_usd>0 and provider_request_path is not null) then
    raise exception 'R1 refused reconcile(false) changed the job'; end if;
end $$;
-- Submit-uncertain jobs (no provider path) still reconcile(false): see generation_job_permissions_acceptance.sql.
rollback;
