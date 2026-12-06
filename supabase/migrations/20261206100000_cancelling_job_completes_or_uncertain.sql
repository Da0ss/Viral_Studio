-- A job in `cancelling` whose provider request already finished must be saved and charged
-- (owner decision 2026-12-06), and a cancel that cannot be settled must be parked as `uncertain`
-- instead of retrying forever. Both transitions were impossible from `cancelling` before.

create or replace function public.prepare_generation_output(target_job uuid,token uuid)
returns text language plpgsql volatile security invoker set search_path = '' as $$
declare path text;
begin
  update public.generation_jobs set output_storage_path='projects/'||project_id::text||'/'||id::text||'/generation.mp4',updated_at=clock_timestamp()
  where id=target_job and status='running'
    and ((dispatch_state='submitted' and cancel_requested_at is null) or dispatch_state='cancelling')
    and lease_token=token and lease_until>clock_timestamp()
  returning output_storage_path into path;
  return path;
end $$;

create or replace function public.finish_generation_success(target_job uuid,token uuid,output_size_bytes bigint)
returns uuid language plpgsql volatile security invoker set search_path = '' as $$
declare job public.generation_jobs; stored_asset_id uuid;
begin
  if output_size_bytes is null or output_size_bytes not between 1 and 52428800 then raise exception 'Invalid generated output size' using errcode='22023'; end if;
  select * into job from public.generation_jobs j where j.id=target_job and j.status='running'
    and ((j.dispatch_state='submitted' and j.cancel_requested_at is null) or j.dispatch_state='cancelling')
    and j.lease_token=token and j.lease_until>clock_timestamp() for update;
  if not found then return null; end if;
  if job.output_storage_path is distinct from 'projects/'||job.project_id::text||'/'||job.id::text||'/generation.mp4' then raise exception 'Generated output path is not prepared' using errcode='23514'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('media-quota:'||job.project_id::text,0));
  delete from private.generation_output_reservations where job_id=target_job;
  insert into public.assets(id,project_id,kind,name,storage_path,mime_type,size_bytes,created_by)
    values(target_job,job.project_id,'video'::public.asset_kind,'Generated video',job.output_storage_path,'video/mp4',output_size_bytes,job.requested_by)
    returning id into stored_asset_id;
  perform private.settle_generation_budget(target_job,job.reservation_micro_usd);
  update public.generation_jobs set status='completed',dispatch_state='finalized',output=jsonb_build_object('asset_id',stored_asset_id,'name','Generated video'),output_asset_id=stored_asset_id,
    completed_at=clock_timestamp(),last_error_code=null,lease_token=null,lease_until=null,updated_at=clock_timestamp() where id=target_job;
  insert into public.notifications(user_id,kind,title,body,project_id)
    values(job.requested_by,'generation','Видео готово','Сгенерированный файл сохранён в медиатеке.',job.project_id);
  return stored_asset_id;
end $$;

create or replace function public.mark_generation_uncertain(target_job uuid,token uuid,error_code text)
returns boolean language plpgsql volatile security invoker set search_path = '' as $$
begin
  update public.generation_jobs set dispatch_state='uncertain',uncertain_at=clock_timestamp(),last_error_code=error_code,lease_token=null,lease_until=null,updated_at=clock_timestamp()
  where id=target_job and status='running' and lease_token=token and lease_until>clock_timestamp()
    and ((dispatch_state='submitting' and provider_request_path is null)
      or (dispatch_state='cancelling' and provider_request_path is not null));
  return found;
end $$;
