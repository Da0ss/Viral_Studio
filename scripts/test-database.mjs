import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

// In-memory PostgreSQL only. These fixtures model Supabase-owned schemas, not
// the HTTP Auth/Storage services. Never accepts a remote database connection.
const db = new PGlite({ extensions: { pgcrypto } });
const root = new URL('../', import.meta.url);
let stage = 'Supabase schema fixtures';
try {
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb default '{}', created_at timestamptz default now(), last_sign_in_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select (current_setting('request.jwt.claims', true)::jsonb ->> 'sub')::uuid;
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select nullif(current_setting('request.jwt.claims', true), '')::jsonb;
    $$;
    create table auth.mfa_factors(id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade, friendly_name text, factor_type text not null, status text not null, created_at timestamptz not null, updated_at timestamptz not null);
    grant usage on schema auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    grant execute on function auth.jwt() to anon, authenticated;
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text not null, created_at timestamptz not null default now());
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql immutable as $$
      select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1)-1];
    $$;
    grant usage on schema storage to authenticated;
    grant all on storage.objects to authenticated;
    -- Supabase installs default Data API privileges before user migrations.
    alter default privileges in schema public grant all on tables to authenticated;
    grant usage on schema public to authenticated;
    create publication supabase_realtime;
  `);
  const directory = new URL('supabase/migrations/', root);
  const files = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort();
  for (const file of files) {
    stage = file;
    await db.exec(await readFile(new URL(file, directory), 'utf8'));
    console.log(`Applied ${file}`);
  }
  stage = 'Acceptance identity fixtures';
  await db.exec(`insert into auth.users(id,email,email_confirmed_at) values
    ('11111111-1111-4111-8111-111111111111','owner@example.invalid',now()),
    ('22222222-2222-4222-8222-222222222222','viewer@example.invalid',now()),
    ('33333333-3333-4333-8333-333333333333','outsider@example.invalid',now());`);
  await db.exec(await readFile(new URL('supabase/seed.sql', root), 'utf8'));
  const testDirectory = new URL('supabase/tests/', root);
  const tests = (await readdir(testDirectory)).filter(file => file.endsWith('_acceptance.sql')).sort();
  if (!tests.length) throw new Error('No SQL acceptance files discovered');
  for (const file of tests) {
    stage = file;
    await db.exec(await readFile(new URL(file, testDirectory), 'utf8'));
    console.log(`Passed ${file}`);
  }
  console.log(`PASS: ${files.length} unmodified migrations; ${tests.length} SQL acceptance files on fresh PGlite (Supabase services are not exercised).`);
} catch (error) {
  console.error(`FAIL at ${stage}: ${error.message} (${error.code ?? 'no SQLSTATE'})`);
  process.exitCode = 1;
} finally {
  await db.close();
}
