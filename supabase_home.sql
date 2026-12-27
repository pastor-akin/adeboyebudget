-- Adeboye Home — what's in the fridge and freezer.
-- Shares the budget project's logins. Safe to re-run.

-- Who belongs to the household. Other logins in this project (kids' school
-- portal, Pages) can't see or change anything here.
create table if not exists public.home_members (
  user_id  uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);

create table if not exists public.home_audits (
  id          uuid primary key default gen_random_uuid(),
  place       text not null check (place in ('fridge', 'freezer')),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  started_by  uuid default auth.uid() references auth.users(id) on delete set null
);
-- One audit in progress per place, so two people counting share the same one.
create unique index if not exists home_audits_one_open on public.home_audits (place) where finished_at is null;
create index if not exists home_audits_started_by_idx on public.home_audits (started_by);

create table if not exists public.home_items (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (length(trim(name)) between 1 and 80),
  place         text not null check (place in ('fridge', 'freezer')),
  category      text not null default 'Other',
  emoji         text not null default '📦',
  -- 'level' = poured or scooped (milk, juice): say roughly how much is left.
  -- 'count' = counted (eggs, packs of chicken).
  track         text not null default 'count' check (track in ('level', 'count')),
  unit          text not null default '',
  qty           numeric(8, 2) not null default 1 check (qty >= 0),  -- includes the open one
  level         smallint check (level between 0 and 100),           -- % left in the open one
  low_at        numeric(8, 2) default 0,   -- goes on the shopping list at or below this; null = never
  best_by       date,
  note          text not null default '',
  last_audit_id uuid references public.home_audits(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  updated_by    uuid default auth.uid() references auth.users(id) on delete set null
);
create index if not exists home_items_place_idx on public.home_items (place);
create index if not exists home_items_last_audit_idx on public.home_items (last_audit_id);
create index if not exists home_items_updated_by_idx on public.home_items (updated_by);

create schema if not exists home_private;
grant usage on schema home_private to authenticated;

create or replace function home_private.is_member() returns boolean
language sql stable security definer set search_path = '' as
$$ select exists (select 1 from public.home_members where user_id = (select auth.uid())) $$;
revoke all on function home_private.is_member() from public;
grant execute on function home_private.is_member() to authenticated;

create or replace function home_private.touch() returns trigger
language plpgsql set search_path = '' as
$$ begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end $$;
drop trigger if exists home_items_touch on public.home_items;
create trigger home_items_touch before update on public.home_items
  for each row execute function home_private.touch();

alter table public.home_members enable row level security;
alter table public.home_audits  enable row level security;
alter table public.home_items   enable row level security;

revoke all on public.home_members, public.home_audits, public.home_items from anon, authenticated;
grant select on public.home_members to authenticated;
grant select, insert, update, delete on public.home_audits, public.home_items to authenticated;

drop policy if exists "home: see own membership" on public.home_members;
create policy "home: see own membership" on public.home_members
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "home: household audits" on public.home_audits;
create policy "home: household audits" on public.home_audits
  for all to authenticated using ((select home_private.is_member())) with check ((select home_private.is_member()));
drop policy if exists "home: household items" on public.home_items;
create policy "home: household items" on public.home_items
  for all to authenticated using ((select home_private.is_member())) with check ((select home_private.is_member()));

-- Then add each household login once (emails kept out of this file on purpose):
--   insert into public.home_members (user_id)
--   select id from auth.users where email in ('...') on conflict do nothing;

-- ── Places: two homes, each with its own fridges, freezers and pantry ────────
create table if not exists public.home_places (
  id   text primary key check (id ~ '^[a-z0-9-]{1,40}$'),  -- printed in the QR labels, so never change it
  site text not null check (length(trim(site)) between 1 and 40),
  name text not null check (length(trim(name)) between 1 and 40),
  kind text not null check (kind in ('fridge', 'freezer', 'pantry')),
  sort int  not null default 0
);
insert into public.home_places (id, site, name, kind, sort) values
  ('v-fridge-1',  'V', 'Fridge 1',  'fridge',  1),
  ('v-fridge-2',  'V', 'Fridge 2',  'fridge',  2),
  ('v-freezer-1', 'V', 'Freezer 1', 'freezer', 3),
  ('v-freezer-2', 'V', 'Freezer 2', 'freezer', 4),
  ('v-pantry',    'V', 'Pantry',    'pantry',  5),
  ('ww-fridge',   'West Warren', 'Fridge',  'fridge',  6),
  ('ww-freezer',  'West Warren', 'Freezer', 'freezer', 7),
  ('ww-pantry',   'West Warren', 'Pantry',  'pantry',  8)
on conflict (id) do nothing;

alter table public.home_places enable row level security;
revoke all on public.home_places from anon, authenticated;
grant select, insert, update on public.home_places to authenticated;
drop policy if exists "home: household places read" on public.home_places;
create policy "home: household places read" on public.home_places
  for select to authenticated using ((select home_private.is_member()));
drop policy if exists "home: household places add" on public.home_places;
create policy "home: household places add" on public.home_places
  for insert to authenticated with check ((select home_private.is_member()));
drop policy if exists "home: household places rename" on public.home_places;
create policy "home: household places rename" on public.home_places
  for update to authenticated using ((select home_private.is_member())) with check ((select home_private.is_member()));

alter table public.home_items  drop constraint if exists home_items_place_check;
alter table public.home_audits drop constraint if exists home_audits_place_check;
alter table public.home_items  drop constraint if exists home_items_place_fkey;
alter table public.home_audits drop constraint if exists home_audits_place_fkey;
alter table public.home_items  add constraint home_items_place_fkey  foreign key (place) references public.home_places(id) on update cascade;
alter table public.home_audits add constraint home_audits_place_fkey foreign key (place) references public.home_places(id) on update cascade;

-- Add or take away by an amount, so two people using one fridge don't overwrite each other.
create or replace function public.home_adjust(p_item uuid, p_by numeric, p_audit uuid default null)
returns setof public.home_items language sql set search_path = '' as $$
  update public.home_items
     set qty = greatest(0, qty + p_by),
         last_audit_id = coalesce(p_audit, last_audit_id)
   where id = p_item
  returning *;
$$;
revoke all on function public.home_adjust(uuid, numeric, uuid) from public, anon;
grant execute on function public.home_adjust(uuid, numeric, uuid) to authenticated;

-- ── Fridges with their own freezer compartment, and Milton ──────────────────
-- A part points at its fridge; the app shows it as "<fridge name> freezer".
alter table public.home_places add column if not exists parent text references public.home_places(id) on update cascade;
create index if not exists home_places_parent_idx on public.home_places (parent);
update public.home_places set sort = sort * 10 where sort < 10;
insert into public.home_places (id, site, name, kind, sort, parent) values
  ('milton-fridge',         'Milton',      'Fridge',       'fridge',  90, null),
  ('v-fridge-1-freezer',    'V',           'Freezer part', 'freezer', 11, 'v-fridge-1'),
  ('v-fridge-2-freezer',    'V',           'Freezer part', 'freezer', 21, 'v-fridge-2'),
  ('ww-fridge-freezer',     'West Warren', 'Freezer part', 'freezer', 61, 'ww-fridge'),
  ('milton-fridge-freezer', 'Milton',      'Freezer part', 'freezer', 91, 'milton-fridge')
on conflict (id) do nothing;

-- ── "Feeds how many people": qty is roughly how many people it's enough for ──
alter table public.home_items drop constraint if exists home_items_track_check;
alter table public.home_items add constraint home_items_track_check check (track in ('level', 'count', 'serves'));

-- ── Milton pantry, and meal ideas as notifications (supabase/functions/home-ideas) ──
insert into public.home_places (id, site, name, kind, sort) values ('milton-pantry', 'Milton', 'Pantry', 'pantry', 100) on conflict (id) do nothing;

-- When the current batch went in, so old leftovers are never suggested as dinner.
alter table public.home_items add column if not exists stocked_at timestamptz not null default now();
create or replace function home_private.touch() returns trigger
language plpgsql set search_path = '' as
$$ begin
  new.updated_at := now(); new.updated_by := auth.uid();
  if old.qty = 0 and new.qty > 0 then new.stocked_at := now(); end if;
  return new;
end $$;

-- One row per phone that turned meal ideas on.
create table if not exists public.home_push_subs (
  endpoint   text primary key check (endpoint like 'https://%' and length(endpoint) < 1000),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  p256dh     text not null check (length(p256dh) < 200),
  auth       text not null check (length(auth) < 100),
  created_at timestamptz not null default now()
);
create index if not exists home_push_subs_user_idx on public.home_push_subs (user_id);
alter table public.home_push_subs enable row level security;
revoke all on public.home_push_subs from anon, authenticated;
grant select, insert, update, delete on public.home_push_subs to authenticated;
drop policy if exists "home: own phones" on public.home_push_subs;
create policy "home: own phones" on public.home_push_subs for all to authenticated
  using (user_id = (select auth.uid()) and (select home_private.is_member()))
  with check (user_id = (select auth.uid()) and (select home_private.is_member()));

-- Keys and schedule. Only the server can read this.
create table if not exists public.home_push_state (
  id            int primary key default 1 check (id = 1),
  vapid_public  text,
  vapid_private text,
  cron_secret   text not null default encode(extensions.gen_random_bytes(32), 'hex'),
  next_at       timestamptz not null,
  recent        text[] not null default '{}'
);
alter table public.home_push_state enable row level security;
revoke all on public.home_push_state from anon, authenticated;
grant select, update on public.home_push_state to service_role;
grant select, delete on public.home_push_subs to service_role;
grant select on public.home_items, public.home_places, public.home_members to service_role;

-- A random afternoon 2 to 5 days out, between 3:30 and 6:00 New York time.
create or replace function home_private.next_idea_at() returns timestamptz
language sql volatile set search_path = '' as $$
  select (((now() at time zone 'America/New_York')::date + 2 + floor(random() * 4)::int)
          + time '15:30' + make_interval(mins => floor(random() * 150)::int)) at time zone 'America/New_York'
$$;
insert into public.home_push_state (id, next_at) values (1, home_private.next_idea_at()) on conflict (id) do nothing;

-- Checks every 20 minutes whether an idea is due. Moving next_at first means it can't send twice.
create or replace function home_private.push_tick() returns void
language plpgsql security definer set search_path = '' as $$
declare s text;
begin
  if not exists (select 1 from public.home_push_subs) then return; end if;
  update public.home_push_state set next_at = home_private.next_idea_at() where id = 1 and next_at <= now() returning cron_secret into s;
  if s is null then return; end if;
  perform net.http_post(
    url := 'https://djncsbgmqmmjhblwvhto.supabase.co/functions/v1/home-ideas',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-home-cron', s),
    body := '{"action":"send"}'::jsonb, timeout_milliseconds := 20000);
end $$;
revoke all on function home_private.push_tick(), home_private.next_idea_at() from public, anon, authenticated;
select cron.schedule('home-meal-ideas', '*/20 * * * *', 'select home_private.push_tick()');
