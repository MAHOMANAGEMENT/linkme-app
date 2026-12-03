-- Link page traffic per page per day, from the link tools (slt.bio first,
-- link-hub later).
--
-- The middle of the funnel: views -> link page visitors -> link clicks -> subs.
-- `page_key` is the page's slug (the last path segment of its public URL,
-- lower-cased), which is what a Funnel-Link entered for an Instagram account
-- is matched on.
--
-- Additive only: no existing table or column is changed. Safe to run twice.
create table if not exists public.link_page_daily (
  source text not null check (source in ('slt', 'linkhub')),
  page_key text not null,
  page_id text,
  day date not null,
  visitors integer not null default 0 check (visitors >= 0),
  engaged_visitors integer not null default 0 check (engaged_visitors >= 0),
  views integer not null default 0 check (views >= 0),
  ctr_pct numeric,
  fetched_at timestamptz not null default now(),
  primary key (source, page_key, day)
);

create index if not exists idx_link_page_daily_day
  on public.link_page_daily (day desc);

alter table public.link_page_daily enable row level security;
revoke all on table public.link_page_daily from public, anon, authenticated;
grant select, insert, update on table public.link_page_daily to service_role;
drop policy if exists link_page_daily_server_only on public.link_page_daily;
create policy link_page_daily_server_only on public.link_page_daily
  for all to service_role using (true) with check (true);

comment on table public.link_page_daily is
  'Visitors, clicking visitors and views per link page per UTC day. Written by lib/slt.ts.';
