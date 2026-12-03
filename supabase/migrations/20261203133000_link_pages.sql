-- Link pages and the extra per-day counts link-hub reports.
--
-- link_pages holds one row per link page with where it sends people
-- (destination_url, the OnlyFans tracking link). That is what ties a link page
-- to a tracking link without anyone typing it in.
--
-- link_page_daily gains two counts link-hub has and slt.bio does not: raw
-- clicks and visitors who passed the 18+ confirmation.
--
-- Additive only. Safe to run twice.
create table if not exists public.link_pages (
  source text not null check (source in ('slt', 'linkhub')),
  page_key text not null,
  page_id text,
  domain text,
  slug text,
  title text,
  url text,
  destination_url text,
  note text,
  updated_at timestamptz not null default now(),
  primary key (source, page_key)
);

alter table public.link_pages enable row level security;
revoke all on table public.link_pages from public, anon, authenticated;
grant select, insert, update on table public.link_pages to service_role;
drop policy if exists link_pages_server_only on public.link_pages;
create policy link_pages_server_only on public.link_pages
  for all to service_role using (true) with check (true);

comment on table public.link_pages is
  'One row per link page (link-hub, slt.bio) with its destination link. Written by lib/linkhub.ts.';

alter table public.link_page_daily add column if not exists clicks integer;
alter table public.link_page_daily add column if not exists confirmed_visitors integer;
