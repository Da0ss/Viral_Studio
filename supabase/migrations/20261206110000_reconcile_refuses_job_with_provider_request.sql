-- A job parked as `uncertain` from `cancelling` (cancel_retry_exhausted) already has a provider
-- request, so the provider may have produced the video. Failing it with `false` would skip the
-- charge and orphan the output (owner rule: provider made the video -> charge). Refuse `false`
-- when provider_request_path is set; submit-uncertain jobs never have a path and are unaffected.
-- Everything else is identical to the definition in 20261118090000_multimodel_generation_jobs.sql.
create or replace function public.reconcile_generation_submission(target_job uuid,provider_accepted boolean,request_path text default null)
returns boolean language plpgsql volatile security invoker set search_path = '' as $$
declare job public.generation_jobs; model_row private.generation_models; extracted_id text;
begin
  select * into job from public.generation_jobs j where j.id=target_job and j.status='running' and j.dispatch_state='uncertain' for update;
  if not found then return false; end if;
  if provider_accepted then
    if request_path is null or request_path !~ '^(/[A-Za-z0-9][A-Za-z0-9._-]*){2,4}/requests/[A-Za-z0-9_-]{1,100}$' then raise exception 'Invalid provider request path' using errcode='22023'; end if;
    select * into model_row from private.generation_models m where m.provider=job.provider and m.model_key=job.model;
    if not found or not starts_with(request_path, model_row.request_path_prefix||'/requests/') then raise exception 'Invalid provider request path' using errcode='22023'; end if;
    extracted_id := pg_catalog.substring(request_path, '/requests/([A-Za-z0-9_-]{1,100})$');
    update public.generation_jobs set provider_request_path=request_path,provider_request_id=extracted_id,
      dispatch_state=case when cancel_requested_at is null then 'submitted' else 'cancelling' end,
      uncertain_at=null,last_error_code=null,next_attempt_at=clock_timestamp(),updated_at=clock_timestamp() where id=target_job;
  else
    if job.provider_request_path is not null then return false; end if;
    perform private.settle_generation_budget(target_job,0);
    delete from private.generation_output_reservations where job_id=target_job;
    update public.generation_jobs set status='failed',dispatch_state='finalized',error_message='Provider reconciliation confirmed the request was not accepted.',
      last_error_code='reconciled_not_accepted',completed_at=clock_timestamp(),updated_at=clock_timestamp() where id=target_job;
  end if;
  return true;
end $$;
revoke all on function public.reconcile_generation_submission(uuid,boolean,text) from public, anon, authenticated;
grant execute on function public.reconcile_generation_submission(uuid,boolean,text) to service_role;
