-- Clients with a verified authenticator-app (TOTP) factor need the code step (aal2) before the database
-- serves their data. Everyone else keeps the same access as before.
do $$
declare missing text;
begin
  select string_agg(c.relname, ', ' order by c.relname) into missing
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p')
    and not exists (
      select 1 from pg_catalog.pg_policies p
      where p.schemaname = 'public' and p.tablename = c.relname
        and p.policyname = 'mfa: authenticator code required' and p.permissive = 'RESTRICTIVE' and p.cmd = 'ALL'
        and p.roles = array['authenticated']::name[]
        and p.qual like '%mfa_satisfied%' and p.with_check like '%mfa_satisfied%');
  if missing is not null then raise exception 'Tables without the authenticator-code guard: %', missing; end if;

  if not exists (
    select 1 from pg_catalog.pg_policies p
    where p.schemaname = 'storage' and p.tablename = 'objects'
      and p.policyname = 'mfa: authenticator code required' and p.permissive = 'RESTRICTIVE' and p.cmd = 'ALL'
      and p.roles = array['authenticated']::name[]
      and p.qual like '%mfa_satisfied%' and p.with_check like '%mfa_satisfied%')
  then raise exception 'Storage objects lack the authenticator-code guard'; end if;

  if has_function_privilege('anon', 'private.mfa_satisfied()', 'EXECUTE')
    or not has_function_privilege('authenticated', 'private.mfa_satisfied()', 'EXECUTE')
  then raise exception 'mfa_satisfied grants wrong'; end if;

  if not has_function_privilege('anon', 'api_guard.check_request()', 'EXECUTE')
    or not has_function_privilege('authenticated', 'api_guard.check_request()', 'EXECUTE')
    or not has_function_privilege('service_role', 'api_guard.check_request()', 'EXECUTE')
    or not has_schema_privilege('anon', 'api_guard', 'USAGE')
  then raise exception 'Every Data API role must be able to run the pre-request check'; end if;

  if exists (select 1 from pg_roles where rolname = 'authenticator')
    and not exists (
      select 1 from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
      where r.rolname = 'authenticator' and s.setdatabase = 0
        and 'pgrst.db_pre_request=api_guard.check_request' = any(s.setconfig))
  then raise exception 'Data API pre-request check is not registered'; end if;
end $$;

begin;
insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('44444444-4444-4444-8444-444444444444', '11111111-1111-4111-8111-111111111111', 'Acceptance app', 'totp', 'verified', now(), now()),
  ('55555555-5555-4555-8555-555555555555', '22222222-2222-4222-8222-222222222222', 'Acceptance app', 'totp', 'unverified', now(), now());
insert into public.notifications(id, user_id, kind, title, body) values
  ('46464646-4646-4646-8646-464646464646', '11111111-1111-4111-8111-111111111111', 'message', 'Guard fixture', 'Fixture');

set local role authenticated;

-- Verified factor, password-only session: no data, no writes, Data API refused.
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal1"}', true);
do $$
declare affected integer;
begin
  if private.mfa_satisfied() then raise exception 'aal1 session with a verified factor passes the guard'; end if;
  if exists (select 1 from public.profiles) or exists (select 1 from public.organization_members)
    or exists (select 1 from public.projects) or exists (select 1 from public.notifications)
  then raise exception 'aal1 session with a verified factor reads data'; end if;
  update public.notifications set read_at = now() where id = '46464646-4646-4646-8646-464646464646';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'aal1 session with a verified factor changes data'; end if;
  begin
    perform api_guard.check_request();
    raise exception 'Pre-request check passes an aal1 session with a verified factor';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Same user after the code step: normal access.
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
do $$
declare affected integer;
begin
  if not private.mfa_satisfied() then raise exception 'aal2 session fails the guard'; end if;
  if not exists (select 1 from public.profiles where id = '11111111-1111-4111-8111-111111111111')
  then raise exception 'aal2 session cannot read its profile'; end if;
  update public.notifications set read_at = now() where id = '46464646-4646-4646-8646-464646464646';
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'aal2 session cannot change its data'; end if;
  perform api_guard.check_request();
end $$;

-- Unverified factor (setup not finished) and no factor at all: unchanged access with a password-only session.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated","aal":"aal1"}', true);
do $$
begin
  if not private.mfa_satisfied() then raise exception 'Unverified factor blocks the user'; end if;
  if not exists (select 1 from public.profiles where id = '22222222-2222-4222-8222-222222222222')
  then raise exception 'User with an unverified factor cannot read the profile'; end if;
  perform api_guard.check_request();
end $$;

select set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}', true);
do $$
begin
  if not private.mfa_satisfied() then raise exception 'User without a factor is blocked'; end if;
  if not exists (select 1 from public.profiles where id = '33333333-3333-4333-8333-333333333333')
  then raise exception 'User without a factor cannot read the profile'; end if;
  perform api_guard.check_request();
end $$;

-- Guests and server-side service calls pass the pre-request check.
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin perform api_guard.check_request(); end $$;

reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$ begin perform api_guard.check_request(); end $$;
rollback;
