-- CravePing initial schema: profiles + user pins, with Row Level Security.
--
-- Guests browse the curated places from data bundled in the app, so
-- nothing here is readable by the anon role. A signed-in user can only
-- ever see and change their own profile and pins.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- -------------------------------------------------------------------- pins
-- One row per place a user has pinned for their trip, whether picked
-- from the curated list or matched from a reel they shared in.
create table if not exists public.pins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Curated place id from data/places.json in the app (not a FK: the
  -- curated list ships with the app, it is not a database table).
  place_id integer,
  google_place_id text,
  name text not null check (char_length(name) between 1 and 200),
  address text,
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  -- Link only. Reel video is never copied or stored.
  reel_url text check (
    reel_url is null or reel_url ~ '^https://(www\.)?instagram\.com/'
  ),
  source text not null default 'curated'
    check (source in ('curated', 'shared_reel', 'manual')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Pinning the same curated place / same reel twice is a no-op conflict,
-- not a duplicate row.
create unique index if not exists pins_user_place_unique
  on public.pins (user_id, place_id)
  where place_id is not null;

create unique index if not exists pins_user_reel_unique
  on public.pins (user_id, reel_url)
  where reel_url is not null;

create index if not exists pins_user_created_idx
  on public.pins (user_id, created_at desc);

-- ------------------------------------------------------------- updated_at
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists pins_set_updated_at on public.pins;
create trigger pins_set_updated_at
  before update on public.pins
  for each row execute function public.set_updated_at();

-- ------------------------------------------- profile row on first sign-in
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    coalesce(
      new.raw_user_meta_data ->> 'full_name',
      new.raw_user_meta_data ->> 'name'
    ),
    coalesce(
      new.raw_user_meta_data ->> 'avatar_url',
      new.raw_user_meta_data ->> 'picture'
    )
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- --------------------------------------------------------------------- RLS
alter table public.profiles enable row level security;
alter table public.pins enable row level security;

drop policy if exists "profiles: read own" on public.profiles;
create policy "profiles: read own"
  on public.profiles for select
  to authenticated
  using (auth.uid() = id);

drop policy if exists "profiles: insert own" on public.profiles;
create policy "profiles: insert own"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

drop policy if exists "profiles: update own" on public.profiles;
create policy "profiles: update own"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

drop policy if exists "pins: read own" on public.pins;
create policy "pins: read own"
  on public.pins for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "pins: insert own" on public.pins;
create policy "pins: insert own"
  on public.pins for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "pins: update own" on public.pins;
create policy "pins: update own"
  on public.pins for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "pins: delete own" on public.pins;
create policy "pins: delete own"
  on public.pins for delete
  to authenticated
  using (auth.uid() = user_id);

-- Guests (anon) get nothing: curated browsing is bundled in the app,
-- and pins/profiles are private to their owner.
revoke all on public.profiles from anon;
revoke all on public.pins from anon;
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update, delete on public.pins to authenticated;
