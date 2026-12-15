-- OAuth support for Jawlat NWA.
-- Run this once in the Jawlat NWA Supabase SQL Editor.

create table if not exists public.nwa_kick_oauth_states (
  state text primary key,
  code_verifier text not null,
  created_at timestamptz not null default now()
);

create index if not exists nwa_kick_oauth_states_created_idx
  on public.nwa_kick_oauth_states(created_at);

create table if not exists public.nwa_kick_tokens (
  kick_user_id text primary key,
  kick_username text not null,
  access_token text not null,
  refresh_token text,
  token_type text,
  scope text,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

alter table public.nwa_kick_oauth_states enable row level security;
alter table public.nwa_kick_tokens enable row level security;

-- These tables are accessed only by Edge Functions using the server-side service role.
revoke all on public.nwa_kick_oauth_states from public, anon, authenticated;
revoke all on public.nwa_kick_tokens from public, anon, authenticated;
grant all on public.nwa_kick_oauth_states to service_role;
grant all on public.nwa_kick_tokens to service_role;

-- Expired OAuth state rows are deleted by the callback during the login flow.
