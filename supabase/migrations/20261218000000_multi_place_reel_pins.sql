-- Round-up reels ("8 places in Rome") pin many places from ONE reel.
-- The old unique index allowed only one pin per (user, reel_url), so
-- pinning the second place from the same reel failed. Uniqueness is
-- now per place+reel: same place from same reel twice is still a no-op.
drop index if exists public.pins_user_reel_unique;

create unique index if not exists pins_user_place_reel_unique
  on public.pins (user_id, google_place_id, reel_url)
  where google_place_id is not null and reel_url is not null;

create unique index if not exists pins_user_name_reel_unique
  on public.pins (user_id, name, reel_url)
  where google_place_id is null and reel_url is not null;
