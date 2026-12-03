-- Funnel view: reel views -> link page visitors -> link clicks -> subs.
--
-- Three additions, all additive. Safe to run more than once.

-- 1. Who looks after an Instagram account. Free text on purpose: the manager
--    does not have to be a dashboard user.
alter table public.social_accounts add column if not exists manager text;

-- 2. Hand-made corrections to "which account does this link page belong to".
--    Pages are matched to accounts automatically (by the OnlyFans link they
--    send people to, then by name); a row here overrides that for one page.
--    social_account_id null + ignored = "this page is no Instagram account".
create table if not exists public.link_page_overrides (
  source text not null check (source in ('slt', 'linkhub')),
  page_key text not null,
  social_account_id uuid references public.social_accounts(id) on delete cascade,
  ignored boolean not null default false,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (source, page_key),
  check (not (ignored and social_account_id is not null)),
  check (ignored or social_account_id is not null)
);

alter table public.link_page_overrides enable row level security;
revoke all on table public.link_page_overrides from public, anon, authenticated;
grant select, insert, update, delete on table public.link_page_overrides to service_role;
drop policy if exists link_page_overrides_server_only on public.link_page_overrides;
create policy link_page_overrides_server_only on public.link_page_overrides
  for all to service_role using (true) with check (true);

comment on table public.link_page_overrides is
  'Manual link page -> Instagram account assignments. Written by /api/admin/funnel/assign.';

-- 3. Views gained per account per day, without the first-day spike.
--    A reel read for the first time used to count with its full total. On the
--    day tracking starts for an account that books a week of views as one day.
--    Now a first reading only counts in full when the reel is new (posted in
--    the two days before the reading); an older reel just sets its baseline.
create or replace view public.social_account_daily_views
with (security_invoker = true) as
select
  d.social_account_id,
  d.snap_date,
  sum(
    case
      when d.prev_views is not null then greatest(d.views - d.prev_views, 0)
      when d.posted_on >= d.snap_date - 2 then d.views
      else 0
    end
  )::bigint as views_gained,
  sum(d.views)::bigint as views_total,
  count(*)::int as reels
from (
  select
    s.social_account_id,
    s.post_short_code,
    s.snap_date,
    s.views,
    lag(s.views) over (partition by s.social_account_id, s.post_short_code order by s.snap_date) as prev_views,
    p.post_timestamp::date as posted_on
  from public.social_post_daily s
  left join public.social_posts p
    on p.social_account_id = s.social_account_id
   and p.post_short_code = s.post_short_code
) d
group by d.social_account_id, d.snap_date;

revoke all on public.social_account_daily_views from public, anon, authenticated;
grant select on public.social_account_daily_views to service_role;
