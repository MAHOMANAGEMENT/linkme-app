-- Every OnlyFans tracking link of a creator, once a day.
--
-- infloww_link_snapshots only follows links that are connected to one of our
-- Instagram accounts. A creator has more links than that — old ones still in
-- use, X, TikTok, Facebook — and their subs showed up only as "not tracked".
-- This table keeps the cumulative counters of ALL of a creator's tracking
-- links per day, so a day's subs can be shown per link by name, connected or
-- not. A day is the difference between two consecutive rows.
--
-- Additive only. Safe to run more than once.
create table if not exists public.infloww_link_totals (
  creator_id uuid not null references public.creators(id) on delete cascade,
  infloww_link_id text not null,
  date date not null,
  name text,
  code text,
  click_count bigint not null default 0,
  sub_count integer not null default 0,
  link_created_at timestamptz,
  captured_at timestamptz not null default now(),
  primary key (creator_id, infloww_link_id, date)
);

create index if not exists idx_infloww_link_totals_date
  on public.infloww_link_totals (date desc);

alter table public.infloww_link_totals enable row level security;
revoke all on table public.infloww_link_totals from public, anon, authenticated;
grant select, insert, update on table public.infloww_link_totals to service_role;
drop policy if exists infloww_link_totals_server_only on public.infloww_link_totals;
create policy infloww_link_totals_server_only on public.infloww_link_totals
  for all to service_role using (true) with check (true);

comment on table public.infloww_link_totals is
  'Cumulative clicks and subs of every Infloww tracking link per creator per day. Written by lib/infloww-sync.ts.';
