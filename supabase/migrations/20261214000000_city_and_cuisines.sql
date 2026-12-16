-- City tabs + automatic food classification.
-- Kolkata is the default tab in the app; any other city a user adds a
-- place in appears as its own tab (even with a single place), because
-- tabs are derived from distinct pins.city values for that user.

alter table public.pins add column if not exists city text;
alter table public.pins add column if not exists country text;
alter table public.pins add column if not exists cuisines text[] not null default '{}';

-- Only the canonical food types (the app chips) may be stored.
alter table public.pins drop constraint if exists pins_cuisines_canonical;
alter table public.pins add constraint pins_cuisines_canonical check (
  cuisines <@ array[
    'Bakery/Desserts','Bars/Cocktails','Bengali','Cafe/Coffee',
    'Chinese','Continental','Greek/Mediterranean','Indo-Chinese',
    'Italian','Japanese','Korean','Mughlai','North Indian',
    'South Indian','Street Food','Thai'
  ]::text[]
);

-- Existing curated pins are all Kolkata.
update public.pins set city = 'Kolkata', country = 'India'
where city is null and source = 'curated';

create index if not exists pins_user_city_idx on public.pins (user_id, city);
create index if not exists pins_cuisines_idx on public.pins using gin (cuisines);

-- The user's city tabs: Kolkata always present (default), then every
-- city they have added a place in, with its place count.
create or replace view public.user_city_tabs
with (security_invoker = true) as
select user_id, city, count(*)::int as place_count
from public.pins
where city is not null
group by user_id, city;
