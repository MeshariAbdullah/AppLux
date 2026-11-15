-- Local test shim ONLY — the minimum of a Supabase project that the
-- migration chain expects: API roles, the `extensions` schema holding
-- pgcrypto (hosted-faithful: never in public), auth.uid() honouring
-- both JWT claim GUC styles, auth.users / auth.identities, storage
-- tables. It is never applied to a hosted database.
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists citext with schema extensions;
-- database-level search_path is set by build_replica.sh (mirrors the Supabase default)
set search_path = "$user", public, extensions;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable
  as $$ select coalesce(
      nullif(current_setting('request.jwt.claim.sub', true), '')::uuid,
      nullif(coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb->>'sub', '')::uuid) $$;
create table if not exists auth.users (
  instance_id uuid, id uuid primary key, aud text, role text, email text unique,
  encrypted_password text, email_confirmed_at timestamptz, phone text,
  raw_app_meta_data jsonb, raw_user_meta_data jsonb,
  created_at timestamptz, updated_at timestamptz,
  confirmation_token text, recovery_token text,
  email_change_token_new text, email_change text
);
create table if not exists auth.identities (
  id uuid primary key default extensions.gen_random_uuid(), provider_id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  identity_data jsonb not null, provider text not null,
  last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz,
  email text generated always as (lower(identity_data ->> 'email')) stored,
  unique (provider_id, provider)
);
create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key, name text not null, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[],
  created_at timestamptz default now(), updated_at timestamptz default now()
);
create table if not exists storage.objects (
  id uuid primary key default extensions.gen_random_uuid(),
  bucket_id text references storage.buckets(id), name text, owner uuid,
  metadata jsonb, created_at timestamptz default now()
);
alter table storage.objects enable row level security;
do $$ begin create publication supabase_realtime; exception when duplicate_object then null; end $$;
grant usage on schema auth, storage, extensions to anon, authenticated, service_role;
