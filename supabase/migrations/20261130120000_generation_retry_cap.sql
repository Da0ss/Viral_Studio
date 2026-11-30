-- REV-4: return attempt_count from the claim RPCs (based on the multi-model definitions from
-- 20261118090000) and never claim rows at the attempt_count check-constraint cap (10000),
-- so one stuck row cannot make the claim raise and halt the whole generation queue.
drop function public.claim_generation_jobs(integer);
drop function public.claim_generation_job_for_view(uuid, uuid);

create function public.claim_generation_jobs(batch_size integer default 4)
returns table(job_id uuid,dispatch_state text,lease_token uuid,project_id uuid,requested_by uuid,
  prompt text,provider_request_path text,cancel_requested boolean,output_storage_path text,provider text,model text,attempt_count integer)
language plpgsql volatile security invoker set search_path = '' as $$
declare revoked_job record;
begin
  if batch_size is null or batch_size not between 1 and 8 then raise exception 'Invalid generation batch size' using errcode='22023'; end if;
  -- A queued request is still unpaid. If its owner/editor access was revoked,
  -- close it without dispatch and release both financial and byte reservations.
  for revoked_job in
    select j.id from public.generation_jobs j
    where j.status='queued' and j.dispatch_state='queued'
      and not exists (
        select 1 from public.project_members m
          join public.projects p on p.id=m.project_id
          join public.organization_members om on om.organization_id=p.organization_id and om.user_id=m.user_id
        where m.project_id=j.project_id and m.user_id=j.requested_by and m.role in ('owner','editor')
      )
    order by j.created_at,j.id limit 50 for update of j skip locked
  loop
    perform private.settle_generation_budget(revoked_job.id,0);
    delete from private.generation_output_reservations as r where r.job_id=revoked_job.id;
    update public.generation_jobs as revoked set status='cancelled',dispatch_state='finalized',completed_at=clock_timestamp(),
      last_error_code='requester_access_revoked',updated_at=clock_timestamp()
      where revoked.id=revoked_job.id and revoked.status='queued' and revoked.dispatch_state='queued';
  end loop;
  update public.generation_jobs as expired set dispatch_state='uncertain',uncertain_at=clock_timestamp(),last_error_code='submission_ack_lost',lease_token=null,lease_until=null,updated_at=clock_timestamp()
    where expired.status='running' and expired.dispatch_state='submitting' and expired.provider_request_path is null and expired.lease_until<=clock_timestamp();
  return query with candidates as (
    select j.id from public.generation_jobs j
    where j.attempt_count<10000 and (
      (j.status='queued' and j.dispatch_state='queued' and j.next_attempt_at<=clock_timestamp() and j.lease_token is null)
      or (j.status='running' and j.dispatch_state in ('submitted','polling','cancelling') and j.next_attempt_at<=clock_timestamp() and (j.lease_until is null or j.lease_until<=clock_timestamp())))
    order by j.next_attempt_at,j.created_at,j.id limit batch_size for update skip locked
  ), claimed as (
    update public.generation_jobs j set status='running',dispatch_state=case when j.dispatch_state='queued' then 'submitting' else j.dispatch_state end,
      attempt_count=j.attempt_count+1,lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '90 seconds',updated_at=clock_timestamp()
    from candidates c where j.id=c.id returning j.*
  ) select c.id,c.dispatch_state,c.lease_token,c.project_id,c.requested_by,c.input->>'prompt',c.provider_request_path,
      c.cancel_requested_at is not null,c.output_storage_path,c.provider,c.model,c.attempt_count from claimed c;
end $$;
revoke all on function public.claim_generation_jobs(integer) from public, anon, authenticated;
grant execute on function public.claim_generation_jobs(integer) to service_role;

create function public.claim_generation_job_for_view(target_job uuid, viewer_id uuid)
returns table(job_id uuid,dispatch_state text,lease_token uuid,project_id uuid,requested_by uuid,
  prompt text,provider_request_path text,cancel_requested boolean,output_storage_path text,provider text,model text,attempt_count integer)
language plpgsql volatile security invoker set search_path = '' as $$
begin
  if viewer_id is null then return; end if;
  return query with picked as (
    select j.id from public.generation_jobs j
      join public.project_members m on m.project_id=j.project_id and m.user_id=viewer_id and m.role in ('owner','editor')
      join public.projects p on p.id=j.project_id
      join public.organization_members om on om.organization_id=p.organization_id and om.user_id=viewer_id
    where j.id=target_job and j.attempt_count<10000 and (
      (j.status='queued' and j.dispatch_state='queued') or
      (j.status='running' and j.dispatch_state in ('submitted','polling','cancelling'))
    ) and j.next_attempt_at<=clock_timestamp()
      and (j.lease_until is null or j.lease_until<=clock_timestamp()) for update of j skip locked
  ), claimed as (
    update public.generation_jobs j set status='running',dispatch_state=case when j.dispatch_state='queued' then 'submitting' else j.dispatch_state end,
      attempt_count=j.attempt_count+1,lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '90 seconds',updated_at=clock_timestamp()
    from picked p where j.id=p.id returning j.*
  ) select c.id,c.dispatch_state,c.lease_token,c.project_id,c.requested_by,c.input->>'prompt',c.provider_request_path,
      c.cancel_requested_at is not null,c.output_storage_path,c.provider,c.model,c.attempt_count from claimed c;
end $$;
revoke all on function public.claim_generation_job_for_view(uuid,uuid) from public, anon, authenticated;
grant execute on function public.claim_generation_job_for_view(uuid,uuid) to service_role;
