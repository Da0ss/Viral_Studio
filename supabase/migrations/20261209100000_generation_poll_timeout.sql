-- A provider that stays pending forever (or keeps answering with temporary errors)
-- must not hold the user's budget reservation indefinitely. A job older than 2 hours
-- is parked as `uncertain` (reservation kept for operator reconciliation) instead of
-- being rescheduled for another poll.
create or replace function public.retry_generation_poll(target_job uuid,token uuid,delay_seconds integer,error_code text default null)
returns boolean language plpgsql volatile security invoker set search_path = '' as $$
begin
  if delay_seconds is null or delay_seconds not between 5 and 3600 then raise exception 'Invalid generation retry delay' using errcode='22023'; end if;
  update public.generation_jobs set
    dispatch_state=case when created_at<=clock_timestamp()-interval '2 hours' then 'uncertain'
                        when cancel_requested_at is null then 'submitted' else 'cancelling' end,
    uncertain_at=case when created_at<=clock_timestamp()-interval '2 hours' then clock_timestamp() else uncertain_at end,
    next_attempt_at=case when created_at<=clock_timestamp()-interval '2 hours' then next_attempt_at else clock_timestamp()+make_interval(secs=>delay_seconds) end,
    last_error_code=case when created_at<=clock_timestamp()-interval '2 hours' then 'poll_timeout' else error_code end,
    lease_token=null,lease_until=null,updated_at=clock_timestamp()
  where id=target_job and status='running' and provider_request_path is not null and lease_token=token and lease_until>clock_timestamp();
  return found;
end $$;
revoke all on function public.retry_generation_poll(uuid,uuid,integer,text) from public, anon, authenticated;
grant execute on function public.retry_generation_poll(uuid,uuid,integer,text) to service_role;
