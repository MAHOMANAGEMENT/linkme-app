-- Daily history of reel view counts.
--
-- social_posts keeps only the latest totals per post. To know how many views an
-- account GAINED on a given day (the top of the funnel: views -> link page
-- visitors -> link clicks -> subs) the count has to be recorded per day.
-- lib/reels.ts writes one row per reel per day; the same day is overwritten by
-- a later run, so a row always holds the last reading of that day.
--
-- Additive only: no existing table or column is changed. Safe to run more than
-- once. Until it has been run, the reel job still saves current totals to
-- social_posts and reports `dailySaved: false`.
create table if not exists public.social_post_daily (
  social_account_id uuid not null references public.social_accounts(id) on delete cascade,
  post_short_code text not null,
  snap_date date not null,
  views bigint not null default 0 check (views >= 0),
  likes bigint not null default 0 check (likes >= 0),
  comments bigint not null default 0 check (comments >= 0),
  recorded_at timestamptz not null default now(),
  primary key (social_account_id, post_short_code, snap_date)
);

create index if not exists idx_social_post_daily_account_date
  on public.social_post_daily (social_account_id, snap_date desc);

-- Server-owned, like the other tracking tables: no client role reads or writes
-- it directly.
alter table public.social_post_daily enable row level security;
revoke all on table public.social_post_daily from public, anon, authenticated;
grant select, insert, update on table public.social_post_daily to service_role;
drop policy if exists social_post_daily_server_only on public.social_post_daily;
create policy social_post_daily_server_only on public.social_post_daily
  for all to service_role using (true) with check (true);

comment on table public.social_post_daily is
  'One row per reel per day with the view/like/comment totals read that day. Written by lib/reels.ts.';

-- Views gained per account per day: today''s total of each reel minus its
-- previous reading. A reel seen for the first time contributes its full count,
-- because those views were gained since it was posted inside the fetch window.
create or replace view public.social_account_daily_views
with (security_invoker = true) as
select
  d.social_account_id,
  d.snap_date,
  sum(d.views - coalesce(d.prev_views, 0))::bigint as views_gained,
  sum(d.views)::bigint as views_total,
  count(*)::int as reels
from (
  select
    social_account_id,
    post_short_code,
    snap_date,
    views,
    lag(views) over (partition by social_account_id, post_short_code order by snap_date) as prev_views
  from public.social_post_daily
) d
group by d.social_account_id, d.snap_date;

revoke all on public.social_account_daily_views from public, anon, authenticated;
grant select on public.social_account_daily_views to service_role;
