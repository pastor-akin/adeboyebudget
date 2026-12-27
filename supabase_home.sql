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
