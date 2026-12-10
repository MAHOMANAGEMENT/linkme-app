# MAHO Tracking — Project Context

## Overview
A Next.js 14 (App Router, TypeScript) admin app for an adult-content creator agency. It is a **tracking dashboard for the traffic team** —

1. **Social media tracking** (Instagram follower/engagement snapshots, per-post analytics)
2. **Revenue tracking** (live Infloww OnlyFans revenue, per-creator + agency totals)
3. **Conversion tracking** (two layers — see below)

The **LinkMe link-in-bio** feature was **removed on 2026-10-26**: public creator pages, the page/theme editor, custom domains, short-link routing and the built-in click tracker are all gone. "Links" now means a **tracking link** — the URL in an IG bio whose daily traffic the team types in by hand.

### Conversion model (two layers)
```
creator  (= the OF account every IG link funnels into)
  ├── creator_daily         one row per creator per day — new_subs      (hand-entered)
  ├── creator_expectations  one row per creator        — daily_sub_target
  └── tracking_links        N links (one per IG bio link)
        ├── link_daily      one row per link per day
        │                     views / profile_views / link_clicks        (hand-entered)
        │                     infloww_clicks / infloww_new_subs /
        │                     infloww_earnings_net_cents                 (from Infloww)
        └── infloww_link_snapshots   cumulative Infloww counters, one row per link per day
```
Subscribers are counted **per creator** because every IG account's link funnels into the same OF account. Traffic is counted **per link**. Rows are generated for every creator/link so the team only types numbers.

Migration `supabase/creator_link_layers_2026-10-26.sql` created these tables and backfilled `creator_daily` from `conversion_daily.new_subs` (summed per creator per day — 763,560 subs, 2025-10-16 → 2026-10-25). `conversion_daily` / `conversion_accounts` / `conversion_expectations` are **legacy, read-only** and no longer written. `link_daily` started empty by design.

> **Back-compat shim:** the subscriber MCP (`/api/subscribers`) and the management MCP (`lib/conversion-dataset.ts`) still speak the old per-account shape, so both project each creator as a single synthetic account whose id **is** the creator id (`conversion_account_id === creator_id`). Those MCP servers did not need redeploying.

- **Stack:** Next.js 14, TypeScript, Tailwind CSS, Supabase (Postgres), Vercel, lucide-react, recharts
- **Hosting:** Vercel · **DB:** Supabase

---

## Navigation (left sidebar)
Navigation is a **left sidebar** (`components/admin/Sidebar.tsx`, `w-60`), rendered by `app/admin/layout.tsx` as a flex shell (fixed sidebar + scrollable main). Active items use a **solid blue pill**.

- **Creator switcher** (top, CreatorHero-style): a card showing the active creator (avatar + name + chevrons); clicking opens a searchable popover of all creators. Selecting one persists `activeCreatorId` (localStorage) and navigates to that creator's Social Media page. On first load the active creator defaults to the route's creator → last selected → the first creator, so the creator tabs are always populated.
- **Creator** group — the active creator's tabs (always visible): Social Media (`/analysis`), Conversions (`/conversions?creator=`), Links (`/links` — manage tracking links), Settings (super-admin). Filtered by per-creator permission (layout passes a serialized `userPermissions` snapshot; the sidebar fetches `/api/admin/creators` once, module-cached, to resolve creators).
- **Workspace** group — Overview (`/admin`), All Creators (`/admin/creators`), Revenue, Social Accounts (super-admin), Domains.
- **Admin** group (super-admin only) — Access (`/admin/access` — manage users, roles, and per-creator permissions; this is where access is granted).

Bottom: theme toggle, the signed-in user's name (links to **`/admin/profile`**), and logout. Mobile uses a hamburger + off-canvas drawer.

> Note: super-admin nav visibility reads the signed session token, so a user promoted to super-admin must **log out and back in** for super-admin items to appear (the API guards re-check the DB immediately regardless).

## Pages
- **`/admin` — Overview** (`DashboardClient`): KPI cards (followers, engagement, new subs, revenue-today-from-cache — no live Infloww fetch), a **Needs attention** panel (revenue emergencies, accounts below sub target today, unmapped Infloww, stale scrapes), and Quick actions. Data: `getOverviewData` in `lib/dashboard-data.ts`.
- **`/admin/creators` — Creators list** (`CreatorsClient`): the searchable/sortable creator list (moved off the dashboard). Data: `getCreatorStats` in `lib/dashboard-data.ts`.
- **`/admin/profile` — Profile** (`ProfileClient` + `app/api/admin/profile/route.ts`): self-service change own display name + password (`requireUser`, self only; re-issues the signed cookie on name change).

## Loading / responsiveness
Every slow segment has a `loading.tsx` rendering `<PageLoader/>` (from `components/admin/ui.tsx`) so a spinner appears **instantly** on navigation. Shared primitives in `components/admin/ui.tsx`: `Spinner`, `Skeleton`, `PageLoader`, `Card`, `Button`, `ButtonLink`, `SectionHeader`.

---

## Auth (IMPORTANT — changed)
Custom email/password auth backed by the `admin_users` table (NOT Supabase Auth).

- **Session cookie:** `admin_session`, an **HMAC-SHA256-signed** token (`lib/auth.ts`) — `<base64url(payload)>.<base64url(sig)>`. The payload (incl. `is_super_admin`) cannot be forged. Signing secret: `SESSION_SECRET` (falls back to `SUPABASE_SERVICE_ROLE_KEY`).
- **The legacy unsigned token and the `admin_auth=true` cookie are gone.** Revenue routes/page previously gated on `admin_auth` (which login never set) — that was both broken and forgeable; all now use the guards below.
- **Guards (`lib/auth.ts`):**
  - `requireUser()` — any logged-in admin.
  - `requireSuperAdmin()` — re-validates `is_super_admin`/`is_active` against the DB (defeats stale tokens). Used for user/role management, Infloww config, creator create/delete, bulk social-account ops, global scrape/recompute.
  - `requireCreatorAccess(creatorId, permission?)` — per-creator permission via `getUserPermissions` (super-admins bypass). Used on all creator-scoped routes.
  - `childBelongsToCreator(table, childId, creatorId)` — closes IDOR on nested resources (links, conversion accounts).
  - `verifyCronSecret(req)` — cron routes fail **closed** if `CRON_SECRET` is unset.
- **Rate limiting:** login is limited per-IP and per-email via `lib/rate-limit.ts` (Upstash; no-op without Upstash env vars).

Permission types: `view_social · view_conversions · edit_settings · input_conversions · edit_social` (the three link-page permissions went with LinkMe), granted per-creator to users or roles (`getUserPermissions`). List reads (dashboard, creators, conversions, social accounts) are scoped to the user's visible creators.

---

## Required environment variables
See `.env.example`. Notable:
- `SUPABASE_SERVICE_ROLE_KEY` — server-side DB access (the app uses this for all DB access; the anon key is not used for DB reads).
- `SESSION_SECRET` — session signing (set explicitly in prod).
- `CRON_SECRET` — **required** for `/api/cron/*` (Vercel Cron sends it as a bearer; routes reject everything if unset).
- `UPSTASH_REDIS_REST_URL` / `_TOKEN` — rate limiting (else limiters are no-ops).

---

## Database (Supabase)
Service-role server-side everywhere; **anon key is not used for DB access**. RLS hardening + an `of_handle` unique constraint are shipped as reviewed SQL in `supabase/` (apply manually):
- `supabase/security_rls_hardening_2026-06-05.sql` — locks anon/authenticated out of all sensitive tables (admin/infloww/revenue/conversion/social/tags), enables RLS on `scrape_jobs` + `conversion_accounts`, keeps only active `creators`/`links` publicly readable.
- `supabase/of_handle_unique_2026-06-05.sql` — case-insensitive unique `creators.of_handle`.

Key tables:
- **creators** — hub. `of_handle` (Infloww mapping key, unique). The LinkMe styling columns and `linkme_enabled` are now unused.
- **social_accounts → social_snapshots / social_posts** — IG accounts, daily metric snapshots, per-post analytics. `social_posts.is_trial` flags a post as a Trial on the Social page. `social_accounts.profile_pic_url` holds the cached avatar (see below).
- **creator_daily / creator_expectations** — per-creator daily subs + target (the live conversion tables).
- **tracking_links → link_daily** — per-creator IG bio links + their daily traffic. `infloww_link_id` binds a link to its Infloww counterpart (unique where set); `infloww_link_name` / `infloww_code` / `infloww_synced_at` cache what Infloww last reported.
- **infloww_link_snapshots** — cumulative clicks/subs/earnings per tracking link, snapshotted daily (see Tracking links).
- **conversion_accounts / conversion_daily / conversion_expectations** — LEGACY, read-only.
- **revenue_expectations / revenue_emergency_status / revenue_cache** + **infloww_config / infloww_creator_map / infloww_creators_cache** — Infloww revenue integration & caching.
- **admin_users / admin_roles / admin_user_roles / admin_permissions / admin_creator_access** — RBAC.
- **tags / creator_tags**, **scrape_jobs** (async scrape progress).
- **links / clicks** — LEGACY LinkMe. Nothing reads or writes them; safe to drop once the history is no longer wanted.

---

## Infloww rate limiting
`lib/infloww-rate-limit.ts` is the single throttle for every Infloww call — the live revenue route, the revenue-cache rebuild and the tracking-link passes. Infloww allows **5 requests/second per key** and **60/minute per agency**; the module holds 4 concurrent, ~4.5/s and 55/min, handing out slots one at a time so two callers never claim the same gap while the fetches overlap.

It replaced two near-identical copies that each left a 600ms gap *and* ran strictly sequentially. A full revenue pull took ~75s and was killed by the function timeout, which is the real reason Revenue often showed nothing in production while working locally. Every long route now also sets `maxDuration = 300`.

The per-minute ceiling, not our own pacing, is what bounds a big pull: a full revenue refresh is still ~65s. The interactive page reads `revenue_cache`; the cron rebuilds it.

**Revenue expectations were removed.** Per-creator targets (`revenue_expectations`, the Expectations tab, "Gen. Revenue %", the 1/3/7-day report grouping) were never kept current, so the percentages were noise. Revenue Tracking is now one table over every mapped creator. The table still exists in Postgres; nothing reads it. Emergencies stay — those are set by hand. `creator_expectations` (daily **sub** targets on Conversions) is a different thing and is untouched.

---

## Revenue cache
`lib/revenue-cache.ts` holds the shared in-process rebuild (`rebuildRevenueCache(fromMs, toMs)`, `resolveRevenueRange`). Both the cron route (`/api/cron/revenue-cache`) and the admin cache route (`/api/admin/revenue/cache`) call it directly — no internal HTTP self-call or shared-secret coupling. Cache keys: `live:<from>-<bucketedTo>` (≤2 min from now), `rng:<from>-<to>`, plus legacy `today` / `YYYY-MM-DD`. Cleanup cron prunes `live:*` >24h and `rng:*` >90d.

---

## Scraping (how it runs)
`/api/cron/daily-scrape` (Vercel Cron, **every 4 hours**, `CRON_SECRET`-gated) pulls active Instagram accounts via Apify's `instagram-profile-scraper`, writing a `social_snapshots` row, the account's posts, and the cached avatar.

It processes the **stalest accounts first** (no snapshot at all, then longest since last snapshot), up to `MAX_ACCOUNTS_PER_RUN` (45) and within a 4-minute budget, then returns `{attempted, remaining}`. Anything left over is picked up by the next run, so a roster larger than one invocation can handle still gets covered.

Three things previously stopped it working, all fixed 2026-10-26:
- the route had **no `maxDuration`**, so it inherited Vercel's default few seconds and was killed after one or two accounts (`maxDuration = 300` now);
- posts were upserted **one round trip per post** (~1000 sequential writes at 80 accounts) — now one batched upsert per account;
- it scraped the whole roster in one pass with no budget, so a slow Apify run lost everything.

> `verifyCronSecret` **fails closed**: if `CRON_SECRET` is unset in Vercel, every cron request gets a 401 and nothing is scraped, silently.

---

## Tracking links (the OF side of conversions)
Each IG account carries one OnlyFans tracking link in its bio. Infloww counts the clicks and subs that link produced, so a link bound to Infloww reports real numbers instead of needing them typed in.

**Adding an account asks for its link.** `components/admin/AddAccountFlow.tsx` (used on **Social Accounts → + Add account**) is two steps: the handle, then *"Which OnlyFans tracking link is behind @handle?"*, offering the creator's real Infloww links. **"No link yet"** is always available — a handle can be added before its link exists, and the Overview reports it until one is connected.

**Existing accounts** connect on the creator's **Links** page: *Connect to Infloww* lists the creator's Infloww links with the account each looks like it belongs to, one click each. *Sync stats now* pulls counters on demand.

**The views-per-post chart** (`components/admin/SocialClient.tsx`) is hover- and click-driven: hovering a bar shows the post's thumbnail, date, views, like-quote, comments and percentage against the median; clicking it clears the grid filters (so the post is not filtered out), scrolls to that post's card and rings it for a couple of seconds. Cards carry `id="post-<id>"` for that.

**Matching** (`matchScore` in `lib/infloww.ts`) reads the team's hand-written link names — `IG sophiaawesst 11.10`, `FB jennasmomdiary 14.10` — stripping the platform word and the date. Scores: **100** exact spelling, **90** equal once dots/underscores are dropped, **75** a near-miss of nearly the same length, **0** otherwise; `suggestAccountForLink` ignores anything under 75. The 100/90 gap matters because Sophia runs both `@sophiaawesst` and `@sophiaa.wesst` — different Instagram accounts that collapse to the same string without punctuation. A suggestion is only ever pre-selected, never applied silently, and generic names (`Sophia Tiktok`) deliberately match nothing. Covered by `tests/lib/infloww-match.test.ts`.

**A link page a manager cannot see.** "Link pages without an account" on the funnel page lists a page only if it had visitors in the loaded days and its OnlyFans link points at a creator the viewer may see; pages that resolve to no creator are listed for super-admins only. A new, quiet or indirectly-linking page is therefore invisible to its manager. "Page not listed?" under that heading looks one page up by its exact address (`POST /api/admin/funnel/find-page`, `lib/funnel-find.ts`: link-hub by `domain/path`; SLT by the last path segment of any address, because SLT serves its pages on several domains — slt.bio, clicklo.co — and reports only the slug) and assigns it through the normal assign route. The answer also says when the page already counts for an account (by name, OnlyFans link or hand), so nobody assigns what is in place. SLT reports a page only once it has had a visitor. "Not in the data" means link-hub/SLT do not report that address at all.

**"Subs not tracked to any link"** (creator table, Funnel → Daily) is entered subs minus everything a link accounts for — the connected accounts' links plus the unconnected ones (`infloww_link_totals`). It is only shown for days on which all of the creator's links were read (an unconnected link has a reading that day; without unconnected links, an account has). Days before that — everything before 4 Dec 2026, and every day of a creator not in Infloww — go into a separate **"Not measured"** row: the remainder there says nothing about tracking. What stays untracked on read days is real: OnlyFans has no link to report for a fan who opens the profile directly or finds it in search, and TRIAL links are not read (`listTrackingLinks` asks for `linkType: 'TRACKING'` only; a probe of one creator found none in 93 days).

**Managers do it by hand on the Links page** (creator → Links). "Show Infloww links" lists every tracking link of the creator; next to each unconnected one is an account dropdown (preselected when the link is named after an account) and **Connect**. Choosing an account that already has a link replaces it — that is how a "wrong OF link?" is fixed. A missing Instagram account is added on the same page ("Instagram account missing?" → Add account → pick its link). Both need `input_conversions` on the creator; `POST /api/admin/social-accounts` accepts it as well as `edit_social`, and gives the new account the creator's manager when all siblings share one.

**Links bind themselves.** `/api/cron/infloww-links` runs discovery before the snapshot pass: it pulls each creator's recent Infloww links and binds any whose name contains an **exact** account handle (score 100 only — a 90 or 75 is a suggestion for a human, never an automatic write). `lib/infloww-sync.ts` → `discoverTrackingLinks`. The **Sync now** button on the Links page does the same thing on demand.

**Window budgeting.** `/v1/links` filters on *creation* time and caps the window at 31 days, so every creator costs one request per 31 days of lookback. A year per creator across the roster does not fit in one cron run, so: discovery looks back **93 days** (a link worth auto-binding is recent), and the snapshot pass derives its lookback per creator from `tracking_links.infloww_created_at` — the oldest link it already knows about. A full pass is currently ~87 + ~60 requests ≈ 2.7 min against Infloww's 55/min ceiling, inside the 300s `maxDuration`. If that gets tight, the next lever is one shared fetch per creator for both passes.

**Stats are cumulative, so days are deltas.** `/v1/links` reports totals since a link was made, and caps its window at **31 days** while filtering on *creation* time — `listTrackingLinks` therefore walks backwards a month at a time (a year by default) and dedupes by id. `lib/infloww-sync.ts` snapshots today's counters into `infloww_link_snapshots`, then writes `today − yesterday` into `link_daily.infloww_*`. **A day is only written when yesterday's snapshot exists**, so a gap stays blank rather than booking weeks as one day; a counter that moves backwards clamps to 0. The first sync on a link only lays the baseline.

The `infloww_*` columns sit **beside** the hand-entered ones and never overwrite them — the upsert names only those columns, so `views` / `profile_views` / `link_clicks` survive a sync untouched.

Runs nightly via `/api/cron/infloww-links/0..2` (`30/36/42 4 * * *`, after Infloww's ~2h link lag settles), or on demand via `POST /api/admin/infloww/sync-links` (`{creator_id?}`; omitting it is super-admin only).

The Overview flags **live accounts with no Infloww-bound link** — their clicks and subs cannot be attributed. Accounts Instagram has already removed are excluded: they need replacing, not a link. Social Accounts has a matching **OF Link** column and Linked / No link filters.

---

## Funnel (`/admin/funnel`)
Reel views → link page visitors → visitors who clicked → new subs, per Instagram account, rolled up by manager or creator. `lib/funnel.ts` (loader + assembly), `lib/funnel-math.ts` (window sums, rates), `components/admin/FunnelClient.tsx`, `GET /api/admin/funnel?days=`.

| Stage | Source | Written by |
|---|---|---|
| Reel views | `social_account_daily_views` (view over `social_post_daily`) | `/api/cron/reel-views` |
| Visitors, clicked | `link_page_daily` (`slt`, `linkhub`) | `/api/cron/slt-traffic`, `/api/cron/linkhub-traffic` |
| Subs | `link_daily.infloww_new_subs` | `/api/cron/infloww-links` |
| All subs (creator rows) | `creator_daily.new_subs` | typed in on Conversions |

**Day alignment.** Link tools report true UTC days. The reel and Infloww jobs run early in the morning and store "total now − total yesterday morning" under today's date, so a row dated the 3rd mostly happened on the 2nd. The funnel reads those two one day later (funnel day X = link pages of X, reel/Infloww rows dated X+1). The newest complete day is therefore **yesterday**; today is never shown.

**Which page belongs to which account** (`resolvePageOwners`), strongest first: a row in `link_page_overrides` (hand-made, via the "Link pages without an account" list → `POST /api/admin/funnel/assign`); the OnlyFans link the page sends to — `onlyfans.com/<of_handle>/c<infloww_code>` names the creator and the tracking link, which names the account; the page being called like the account (`accountByName`, exact → separators as dots → separators dropped, each only when exactly one account fits, and only inside the creator the page sends to). A page whose link names a creator but no known tracking link counts for the creator and is listed for assignment. slt.bio reports no destination, so its pages match by name only. SLT's public domain is `clicklo.co` (pages carry `data-slt-report` and a `pageId`). **An SLT API key only sees the pages of the account it was created in.** On 6 Dec six live pages named like accounts (`celinehorsediary`, `youraliceebaker`, `jessyoutwest`, `jessysstabledays`, `stablegirljessy`, `haileyinthefields`) were found that the key never reported — their `pageId` appears in no row. Further accounts go into `SLT_API_KEY_2` … `_4` (`sltApiKeys`); a key whose pages are new to the table is backfilled 60 days on its first run.

**Not measured ≠ 0.** Every series is `number | null` per day. An account without a link page has `null` visitors, a restricted account `null` views, an account without an Infloww-bound link `null` subs — shown as "–" and left out of sums, with "n of m accounts" under a group total that is incomplete.

**Two view sources.** Instagram serves age-restricted and "sensitive" accounts' reels only to logged-in adults; the official Apify reel scraper browses logged out and gets an empty list for about a third of the roster. Accounts that come back empty are asked for again through `intropix~instagram-posts-reels-scraper` (`APIFY_REEL_FALLBACK_ACTOR`, `off` disables), which uses its own logged-in sessions — no login of ours. In the nightly job it runs as its own cron, `/api/cron/reel-views-second` (05:20 UTC, ten minutes after `reel-views`), for every account still without a reading that day — the first pass alone takes ~200 of a function's 300 seconds, which left the second pass no room when its runs got slow. It is safe to run again the same day. It is scheduled twice (05:20 and 05:45 UTC): runs take up to 150 s (3 accounts each, all started together), and when Instagram is slow the actor stops itself shortly before that limit — it then reports the run as **FAILED** although it delivered and billed most posts. The run's dataset is therefore read whatever state the run ended in (`scrapeReelsFallbackBatch` starts the run, waits, reads the dataset; the one-call `run-sync-get-dataset-items` answers a FAILED run with an error and loses the items). Accounts a run did not reach are picked up by the second scheduled run, and a third at 08:00 UTC (`?late=1`, same route) catches mornings on which the actor's source is "temporarily unavailable" for some accounts — on 6 Dec about a dozen readable accounts stayed empty after three tries. A late reading moves a few hours of the next day into this one, which is better than a day with no number. It is billed per post and per account, and returns photos and carousels too, so it is asked for up to 30 posts of the last 7 days (`REEL_FALLBACK_POSTS`) — with 12, a reel behind a week of carousels was never reached. `includeOffGridReels` is on: reels posted to the Reels tab only are otherwise left out, and some accounts post all of theirs that way. Accounts that post carousels still have no views: carousels carry none.

**Views** only cover reels from the last 7 days (the reel job's window). The view counts a reel's first reading in full only when the reel was posted in the two days before it; an older reel just sets its baseline, so the day tracking starts does not book a week of views as one day.

**Daily view** (`FunnelDaily.tsx`, `lib/funnel-daily.ts`): the same data as a day-by-day table — creators, managers or accounts down, days across, newest first, for subs, visitors, clicks or views. Subs by creator is where two sources meet: the creator row is `creator_daily.new_subs` (all subs), the account rows are the Infloww-tracked subs, and a closing "Not tracked to an account" row is the difference.

**Reach drops** (`lib/funnel-alerts.ts`, `FunnelAlerts.tsx`): the shadowban check. An account is flagged when its last 3 complete days average at most half of the 7 days before while it kept posting (output per day from `social_posts.post_timestamp`, only for accounts with status `ok`). The number is reel views per day once an account has enough view history, link page visitors per day until then. Removed accounts, tiny numbers and drops that come with less output are not flagged. The answer (yes / no, other cause / will check) is stored in `reach_drop_checks` with the user's name via `POST /api/admin/funnel/reach-check`; migration `20261203170000_reach_drop_checks.sql`.

**Conversions → Creator table** (`CreatorFunnelTable.tsx`, `lib/creator-funnel.ts`) reads the same data for one creator (`GET /api/admin/funnel?creator=<id>&days=`): new subs stay hand-entered (`creator_daily`), while views, link visitors and link clicks are summed from the creator's accounts and link pages instead of being typed into `link_daily`. A day opens into its accounts; the same split, with each account's share of subs, is summed over the range. "Profile views" is gone from that table — nothing measures it.

**All OnlyFans links, not only the connected ones.** `infloww_link_totals` holds the cumulative counters of every tracking link of a creator per day (written by the nightly pass only). In the funnel a link no account is connected to appears by name under its creator (`FunnelCreator.other_links`), so "not tracked" shrinks to what no link explains. A day is the difference of two consecutive readings and is skipped unless they are 18–30 hours apart. The nightly pass is eight cron entries (`/api/cron/infloww-links/0..7`, five minutes apart from 04:05 UTC), each walking an eighth of the creators back to their oldest known link (`knownLookbackDays`; the deep walk of `DEEP_LOOKBACK_DAYS` = 1,500 days on Sundays and for a creator with nothing recorded). **`/v1/links` has no age limit** — the earlier one-year walk was our own, and it mattered: the links that carry most subs were made 1–5 Dec 2025, slipped out of the walk a year later, and their subs turned into "not tracked" (58 % of all subs on 5–9 Dec 2026; Skye 99 % with one link of 4,214 subs unread). `POST /api/admin/infloww/link-probe` asks for any type and window, read-only. `POST /api/admin/infloww/link-totals` records one creator on demand (super-admin, never overwrites the nightly reading).

**"wrong OF link?"** marks an account whose connected link's code differs from the code its own link page sends to (`FunnelAccount.link_mismatch`) — usually an old link left connected.

**Reconnecting a link is safe for the daily numbers.** Every snapshot records which Infloww link it was taken of (`infloww_link_snapshots.infloww_link_id`); when yesterday's snapshot belongs to a different link than today's, the sync writes no day and today only lays the new baseline. `POST /api/admin/funnel/apply-page-links { creator_id, dry_run? }` (super-admin) connects every account of a creator to the link its own link page sends to and reports what it skipped and why.

**Daily new subs stay hand-entered.** Infloww has no "new subs per day"; summing the links of the last year covered 63 % of Sophia's entered subs over a year (older links were not read then).

**Manager** is `social_accounts.manager` (free text — a manager need not be a dashboard user). Super-admins edit it inline under "All accounts" (`POST /api/admin/funnel/manager`).

**Permissions.** Reading is scoped to the creators a user may see. Assigning a page needs `input_conversions` on the account's creator; pulling a page that sends to a different creator, changing another team's assignment, and "Not an Instagram account" are super-admin only.

Migration: `supabase/migrations/20261203150000_funnel.sql` (`manager` column, `link_page_overrides`, the view). The page opens without it (no managers, no overrides).

---

## Bio links
`social_accounts.bio_link` records whatever Instagram reports as the account's external link, refreshed on every scrape (`bioLink()` in `lib/scraper.ts`), with `bio_link_checked_at` so "we looked and there was nothing" is distinguishable from "never checked". Shown under the OF Link column on Social Accounts.

It does **not** give us the OnlyFans tracking link, and cannot:
- Only a handful of accounts set a bio link at all — most route through a story highlight, and their bios say so ("check my highlight 👇"). Instagram exposes nothing about highlights.
- The ones that do set it point at a link-in-bio aggregator (`link.me`, `sltb.io`, `linklylo.co`), not at OnlyFans.
- Infloww's `/v1/links` returns a tracking link's `id`, `name` and `code` but **no URL**, so even after following an aggregator there would be nothing to match a URL against.

Name matching (see Tracking links) is therefore the only route from an Infloww link to an account, and the bio link is useful as its own signal: an account with no bio link and no highlight is giving visitors nothing to click.

---

## What Instagram withholds from logged-out visitors (tested 2026-10-26)
Apify is not erroring on these accounts — it gets exactly what Instagram serves a logged-out client, and for some accounts that is a reduced profile. Three public accounts, same batch, same proxy, three different results:

| Account | followers | posts | what we store |
|---|---|---|---|
| `sophiiaa.west` | ✅ | ✅ | `ok` |
| `its.sophiawest` | ✅ 1.6M | ❌ | `partial` |
| `alicegotrhythm` | ❌ | ❌ | `restricted` |

All three return HTTP 200 to a plain logged-out browser request, all report `private: false`, and all carry a bio, full name and avatar. They open normally for anyone **logged in** — which is why they look fine when the team checks them.

Ruled out, by testing rather than assumption: Apify's datacenter proxy, Apify's RESIDENTIAL proxy, the alternative `apify/instagram-scraper` actor, and three consecutive retries on the same handle. Every combination returns the identical reduced payload, so it is Instagram's decision, not a proxy or actor problem.

The only thing that would lift it is an authenticated Instagram session in the scraper, which breaks Instagram's ToS and risks the account being banned. **Not implemented — it is a business decision, not a technical one.**

`partial` is therefore its own health state: the follower number is real and gets stored, but the account contributes nothing to any per-post view, so it must not sit in the dashboard looking healthy. Filter for it on Social Accounts.

---

## Account health
Every scrape attempt records what Instagram served, on `social_accounts.status`:

| status | meaning | shown as |
|---|---|---|
| `ok` | profile came back in full | Live |
| `restricted` | exists and public, but Instagram hides it from logged-out visitors | Restricted |
| `private` | exists, flagged private | Private |
| `removed` | Instagram no longer serves the handle — removed, banned or misspelt | Gone |
| `never_seen` | added but not yet scraped | Not checked |

`consecutive_failures` counts how many attempts in a row came back unusable, which separates a blip from an account that is genuinely dark.

**Telling restricted from removed.** Apify returns an item for both, with no `followersCount` either way — so the two are indistinguishable from the counts alone. The avatar is the discriminator: a restricted account still hands back its identity and `profilePicUrl`, a removed one comes back as a bare shell with neither. Verified against a known-restricted and a known-removed handle, matching Instagram's own "Restricted profile" vs "Profile isn't available" pages. Because the avatar survives, **restricted accounts still get a cached profile picture**.

An Apify HTTP failure is classified `transient` and deliberately leaves the stored status untouched — it says nothing about the account.

Surfaced on **Social Accounts** (Health column + filters) and on the **Overview** attention panel, where `removed` is red and `restricted`/`private` amber. Restricted matters beyond tracking: a logged-out visitor sees the same wall the scraper does, so the account is dark to its audience too.

---

## Creator avatars (automatic)
Creators have no avatar of their own — it comes from their Instagram accounts and refreshes itself.

On every scrape `lib/scraper.ts` reads `profilePicUrlHD || profilePicUrl`, and `cacheProfilePic()` copies the **bytes** into the public `creators` storage bucket at `avatars/<social_account_id>.<ext>` (upsert, so no file pile-up). Instagram's own CDN links are signed and expire within about a day, so storing them directly would leave most avatars broken — the cached copy gives a permanent URL, with a `?v=<ts>` suffix to bust caches when the picture changes. `refreshCreatorAvatar()` then points `creators.avatar_url` at the most recently refreshed account.

Render avatars through `avatarSrc()` (`lib/avatar.ts`), which proxies `*.cdninstagram.com` / `*.fbcdn.net` through the image proxy and passes stored URLs straight through. Every avatar `<img>` in the admin uses it.

> A creator only gets an avatar once one of its accounts has been scraped.

---

## Image proxy (SSRF-guarded)
`/api/admin/proxy-image?url=` — admin-only; only fetches `*.cdninstagram.com` / `*.fbcdn.net` over https, blocks private/loopback/link-local/metadata IPs, no redirects, image content-type + size capped. Used by `SocialClient` / `SocialTab`. `lib/ssrf.ts` holds the guard.

---

## File structure (relevant)
```
app/admin/                layout.tsx (sidebar shell + .admin-shell glow), page.tsx (dashboard),
  conversions/ revenue/ social-accounts/ access/ creators/[id]/{analysis,links,settings}
app/api/admin/...         all guarded per lib/auth (see Auth)
app/api/cron/...          CRON_SECRET-gated (fail closed)
components/admin/         Sidebar, ThemeProvider, DashboardClient, ConversionsClient, RevenueClient,
                          SocialClient (Social Media page), TrackingLinksClient, SocialAccountsClient,
                          SettingsClient, DateRangePicker, ui.tsx
lib/                       auth.ts, supabase.ts, rate-limit.ts, ssrf.ts, revenue-cache.ts, scraper.ts,
                           conversion-dataset.ts (management MCP), dashboard-data.ts
supabase/                  schema + migrations (creator_link_layers_2026-10-26.sql is the current model)
```

---

## Build notes
- `next.config.js` sets `typescript.ignoreBuildErrors` and `eslint.ignoreDuringBuilds` (true). A few **pre-existing** type errors remain (RevenueClient casts, `CreatorPage` `lock_*` fields not on the `Creator` type) — they don't block the SWC build. `tsconfig.json` now sets `target: es2017`.
- Tests: `npm test` (vitest) — auth/login/creators/redirect/track/rate-limit covered.


## November 2026 employee challenge

- Route `/admin/challenge`, linked from Workspace navigation and Conversions (daily entries / Targets).
- Central rules and verified `admin_users.id` / `creators.id` bindings: `lib/challenge/config.ts`. Inactive creators remain included; employee totals are explicit, independent of rounded creator targets.
- Source is **daily new subs** in `creator_daily.new_subs`, unique `(creator_id, date)`. Link snapshots, net growth and cumulative account counts are excluded. No new tables or migration required.
- `lib/challenge/calculate.ts` computes exact percentage ranking, ties, one shared expandable scale, missing-day coverage and pacing. Reporting uses Europe/Berlin business dates; default cutoff is yesterday (or today if already entered), capped at November 30. Actual latest recorded date is shown separately. Missing days suppress reliable pacing; zero rows remain valid observations.
- Full release authorized by Jonas on 2026-11-08: all active, signed-in dashboard users may open the challenge. The Max-only review allowlist has been removed. `lib/challenge/access.ts` still checks authentication, current account activity and current admin privileges for the page and uncached API on every request. The sidebar and Conversions shortcut are visible to all dashboard users. The six participants share aggregate standings; creator-level breakdown remains scoped to the existing Conversions permissions and is redacted server-side. Other users retain their existing creator read scope.
- The UI uses the existing theme, native accessible dialog (desktop drawer / mobile sheet), slim progress bars (per Jonas’s revised visual direction), 750ms position transitions and reduced-motion support. Uses the shared Card component with a transparent glass surface and blur; the standard magenta/violet shell background remains visible, as requested in the design follow-up. The shell stacking selector was narrowed to the main column to restore the mobile sidebar's fixed positioning.
- Confirmed conversion saves emit a local event + cross-tab storage signal; visible races also refresh on focus, visibility change and every 30 seconds to pick up saves from other users. No realtime publication or browser service-role access.
- Daily entry deletion uses `update_creator_cell` with `value: null` and the existing `input_conversions` guard. Clearing an input does not silently create a zero; the explicit delete button removes its row. Corrections upsert the same creator/date. New-sub writes reject negative/fractional values and invalid dates.
- Report selector supports cutoffs 08.11., 15.11., 22.11., 30.11. using current corrected entries (not immutable historical archives). Felix's estimated baseline/target and Jolena's separate minimum targets are explicit. No additional Jolena bonus lock is defined.
- Verification: calculation, API authorization, redaction, save/correction/delete tests in `tests/lib/challenge*.test.ts`, `tests/api/challenge.test.ts`, `tests/api/conversions-daily.test.ts`; production build + separate TypeScript check, desktop/mobile browser QA with live read-only data. No production test values inserted.

The central Challenge rules panel uses the five rules verbatim from `Challenge_November_intern_v3.pdf` (document dated 2026-11-05), with a shared renderer and source/date label. The internal planning assessments from the PDF are not included.

Employee detail drawers show personal progress, pace/chart and creator breakdown only. Per Jonas’s UI cleanup, the separate data-status section, target derivation / repeated rules accordion and estimated-target notice have been removed for every participant. Target configuration, calculations, header data date and central Rules button remain intact.
