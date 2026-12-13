-- Clients who turned on sign-in with an authenticator-app code (a verified TOTP factor) must finish
-- the code step (JWT aal = 'aal2') before the database serves their data. Without this, a password-only
-- session (aal1) could still read and change that client's data straight through the Supabase API.
--
-- Unaffected: users without a verified TOTP factor, anon, service_role (admin pages, workers, webhooks).
-- Covered: every application table and storage.objects (Data API, Storage, Realtime) through one
-- restrictive policy each, and every Data API request, RPC functions included, through a PostgREST
-- pre-request check.
--
-- Rollback:
--   alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';
--   then drop the "mfa: authenticator code required" policies and the two functions below.

create or replace function private.mfa_satisfied()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), 'aal1') = 'aal2'
    or not exists (
      select 1
      from auth.mfa_factors f
      where f.user_id = (select auth.uid())
        and f.factor_type = 'totp'
        and f.status = 'verified'
    );
$$;

comment on function private.mfa_satisfied() is
  'True when the caller has no verified TOTP factor, or the session passed the code step (aal2). Same rule as the app proxy.';

revoke all on function private.mfa_satisfied() from public, anon;
grant execute on function private.mfa_satisfied() to authenticated, service_role;

do $$
declare
  target text;
begin
  foreach target in array array[
    'asset_versions', 'assets', 'audit_log', 'generation_jobs', 'messages', 'notifications',
    'organization_members', 'organizations', 'profiles', 'project_members', 'projects', 'team_invitations'
  ] loop
    execute format(
      'create policy %I on public.%I as restrictive for all to authenticated '
      'using ((select private.mfa_satisfied())) with check ((select private.mfa_satisfied()))',
      'mfa: authenticator code required', target
    );
  end loop;
end $$;

create policy "mfa: authenticator code required" on storage.objects
  as restrictive for all to authenticated
  using ((select private.mfa_satisfied()))
  with check ((select private.mfa_satisfied()));

-- RPC functions run as security definer and skip table policies, so the Data API also checks every
-- request before it runs. The schema is not exposed by the Data API; anon only needs to call the check.
create schema if not exists api_guard;
revoke all on schema api_guard from public;
grant usage on schema api_guard to anon, authenticated, service_role;

create or replace function api_guard.check_request()
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if not private.mfa_satisfied() then
      raise insufficient_privilege
        using message = 'mfa_required',
              hint = 'Finish sign-in with the code from the authenticator app.';
    end if;
  end if;
end;
$$;

comment on function api_guard.check_request() is
  'PostgREST db_pre_request: refuses authenticated requests that still need the authenticator-app code.';

revoke all on function api_guard.check_request() from public;
grant execute on function api_guard.check_request() to anon, authenticated, service_role;

-- Only Supabase has the authenticator role; plain PostgreSQL test databases skip this step.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticator') then
    alter role authenticator set pgrst.db_pre_request = 'api_guard.check_request';
    notify pgrst, 'reload config';
  end if;
end $$;
