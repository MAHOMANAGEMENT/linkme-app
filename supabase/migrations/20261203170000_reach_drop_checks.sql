-- Answers to "is this account shadowbanned?".
--
-- The funnel page flags an account whose views (or, while there is too little
-- view history, link page visitors) per day fell by half while it kept
-- posting. Whoever looks after the account answers once; the answer is kept
-- with their name and the day the drop began.
--
-- Additive only. Safe to run more than once.
create table if not exists public.reach_drop_checks (
  social_account_id uuid not null references public.social_accounts(id) on delete cascade,
  since date not null,
  answer text not null check (answer in ('yes', 'no', 'unknown')),
  answered_by uuid,
  answered_by_name text,
  answered_at timestamptz not null default now(),
  primary key (social_account_id, since)
);

alter table public.reach_drop_checks enable row level security;
revoke all on table public.reach_drop_checks from public, anon, authenticated;
grant select, insert, update, delete on table public.reach_drop_checks to service_role;
drop policy if exists reach_drop_checks_server_only on public.reach_drop_checks;
create policy reach_drop_checks_server_only on public.reach_drop_checks
  for all to service_role using (true) with check (true);

comment on table public.reach_drop_checks is
  'Answers to the funnel page''s shadowban question. Written by /api/admin/funnel/reach-check.';
