-- Which Infloww link a snapshot was taken of.
--
-- A day's clicks and subs are "today's counters minus yesterday's". When an
-- account is connected to a different Infloww link, yesterday's counters
-- belong to the old link, and the difference is nonsense. Recording the link
-- on every snapshot lets the sync skip that one day instead.
--
-- Additive. The backfill labels existing snapshots with the link their
-- tracking link is connected to right now; run it BEFORE reconnecting anything.
alter table public.infloww_link_snapshots add column if not exists infloww_link_id text;

update public.infloww_link_snapshots s
   set infloww_link_id = tl.infloww_link_id
  from public.tracking_links tl
 where tl.id = s.tracking_link_id
   and s.infloww_link_id is null
   and tl.infloww_link_id is not null;
