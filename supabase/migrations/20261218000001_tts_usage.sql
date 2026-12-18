-- CravePing cloud voice monthly character counter (hard cap, bill = 0).
-- Run once in Supabase SQL Editor, before deploying tts-proxy.
-- RLS on with NO public policies: only the service-role key (used by the
-- tts-proxy Edge Function) can read/write. App users cannot touch it.

create table if not exists public.tts_usage (
  month text primary key,
  chars bigint not null default 0
);

alter table public.tts_usage enable row level security;
