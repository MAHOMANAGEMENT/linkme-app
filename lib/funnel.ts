/**
 * The funnel per Instagram account per day:
 *
 *   reel views  →  link page visitors  →  visitors who clicked  →  new subs
 *
 * Four sources feed it, each already stored by its own job:
 *
 *   social_account_daily_views   views gained per account      (lib/reels.ts)
 *   link_page_daily              visitors and clicks per page  (lib/slt.ts, lib/linkhub.ts)
 *   link_daily.infloww_*         clicks and subs per OF link   (lib/infloww-sync.ts)
 *   creator_daily.new_subs       all new subs of a creator     (typed in by the team)
 *
 * Which day a number belongs to. The link tools report true UTC days. The reel
 * job and the Infloww job both run early in the morning and store "total now
 * minus total yesterday morning" under today's date — so a row dated the 3rd
 * is, to about four fifths, what happened on the 2nd. The funnel therefore
 * reads those two one day later: funnel day X = link pages of X, reel and
 * Infloww rows dated X+1. The newest complete funnel day is yesterday.
 *
 * Which link page belongs to which account (resolvePageOwners), strongest
 * first: a hand-made assignment; the OnlyFans link the page sends people to
 * (onlyfans.com/<handle>/c<code> names the creator and the tracking link, and
 * the tracking link names the account); the page being called like the
 * account. A page whose OnlyFans link names a creator but no known tracking
 * link still counts for that creator, just not for one of its accounts.
 */

import { createServerSupabaseClient } from '@/lib/supabase'
import { detectReachDrops, type ReachCheck, type ReachDrop } from '@/lib/funnel-alerts'

// ── Inputs ──────────────────────────────────────────────────────────────────

export interface FunnelCreatorRow {
  id: string
  display_name: string
  of_handle: string | null
  avatar_url?: string | null
}

export interface FunnelAccountRow {
  id: string
  creator_id: string
  platform: string
  username: string
  status: string | null
  manager: string | null
}

export interface FunnelLinkRow {
  id: string
  creator_id: string
  social_account_id: string | null
  label: string
  infloww_link_id: string | null
  infloww_code: string | null
}

export interface FunnelPageRow {
  source: string
  page_key: string
  slug: string | null
  url: string | null
  destination_url: string | null
}

export interface PageOverrideRow {
  source: string
  page_key: string
  social_account_id: string | null
  ignored: boolean
}

export interface PageDailyRow {
  source: string
  page_key: string
  day: string
  visitors: number | null
  engaged_visitors: number | null
  clicks: number | null
}

export interface ViewsDailyRow {
  social_account_id: string
  snap_date: string
  views_gained: number | null
  reels: number | null
}

export interface LinkDailyRow {
  tracking_link_id: string
  date: string
  infloww_clicks: number | null
  infloww_new_subs: number | null
}

export interface CreatorDailyRow {
  creator_id: string
  date: string
  new_subs: number | null
}

export interface LinkTotalRow {
  creator_id: string
  infloww_link_id: string
  date: string
  name: string | null
  code: string | null
  sub_count: number | null
  click_count: number | null
  captured_at: string
}

export interface PostRow {
  social_account_id: string
  post_timestamp: string | null
}

// ── Page → account ──────────────────────────────────────────────────────────

/** How a page got its owner. `creator` = creator known, account not. */
export type PageOrigin = 'manual' | 'code' | 'name' | 'creator' | 'ignored' | 'none'

export interface PageOwner {
  source: string
  page_key: string
  creator_id: string | null
  social_account_id: string | null
  origin: PageOrigin
}

export function pageRef(source: string, pageKey: string): string {
  return `${source}:${pageKey}`
}

/** `https://onlyfans.com/lilyybrown/c36` → { handle: 'lilyybrown', code: '36' }. */
export function parseOfLink(url: string | null | undefined): { handle: string; code: string | null } | null {
  if (!url) return null
  const m = /onlyfans\.com\/([^/?#\s]+)(?:\/c(\d+))?/i.exec(url)
  if (!m) return null
  return { handle: m[1].toLowerCase(), code: m[2] ?? null }
}

/** The part of a page that is compared with an account name. */
export function pageSlug(page: Pick<FunnelPageRow, 'slug' | 'page_key'>): string {
  const raw = page.slug || page.page_key.split('/').filter(Boolean).pop() || page.page_key
  return raw.trim().toLowerCase()
}

const dotted = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '')
const bare = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * The account a page is named after, or null when that is not unambiguous.
 *
 * Three passes, each only accepted when exactly one account fits: the same
 * spelling; the same once every separator counts as a dot (`sophiaa-wesst` is
 * @sophiaa.wesst); the same with separators dropped (`itssophiawest` is
 * @its.sophiawest). The order matters: @sophiaawesst and @sophiaa.wesst are
 * two accounts that only the first two passes can tell apart.
 */
export function accountByName<T extends { username: string }>(slug: string, accounts: T[]): T | null {
  const s = slug.trim().toLowerCase().replace(/^@+/, '')
  if (!s) return null
  const passes: ((v: string) => string)[] = [v => v.trim().toLowerCase(), dotted, bare]
  for (const norm of passes) {
    const want = norm(s)
    if (!want) continue
    const hits = accounts.filter(a => norm(a.username) === want)
    if (hits.length === 1) return hits[0]
    if (hits.length > 1) return null
  }
  return null
}

export function resolvePageOwners(input: {
  pages: FunnelPageRow[]
  accounts: FunnelAccountRow[]
  links: FunnelLinkRow[]
  creators: FunnelCreatorRow[]
  overrides: PageOverrideRow[]
}): Map<string, PageOwner> {
  const { pages, accounts, links, creators, overrides } = input
  const accountById = new Map(accounts.map(a => [a.id, a]))
  const creatorByHandle = new Map(
    creators.filter(c => c.of_handle).map(c => [(c.of_handle as string).trim().toLowerCase(), c]),
  )
  const overrideByRef = new Map(overrides.map(o => [pageRef(o.source, o.page_key), o]))
  const accountsByCreator = new Map<string, FunnelAccountRow[]>()
  for (const a of accounts) {
    const list = accountsByCreator.get(a.creator_id) || []
    list.push(a)
    accountsByCreator.set(a.creator_id, list)
  }

  const out = new Map<string, PageOwner>()
  for (const page of pages) {
    const ref = pageRef(page.source, page.page_key)
    const base = { source: page.source, page_key: page.page_key }
    const of = parseOfLink(page.destination_url)
    const creator = of ? creatorByHandle.get(of.handle) || null : null

    const override = overrideByRef.get(ref)
    if (override) {
      if (override.ignored) {
        out.set(ref, { ...base, creator_id: creator?.id ?? null, social_account_id: null, origin: 'ignored' })
        continue
      }
      const account = override.social_account_id ? accountById.get(override.social_account_id) : null
      if (account) {
        out.set(ref, { ...base, creator_id: account.creator_id, social_account_id: account.id, origin: 'manual' })
        continue
      }
      // The assigned account is outside what was loaded (inactive, or not
      // visible to this user): fall through to the automatic answer.
    }

    if (creator && of?.code) {
      const link = links.find(l =>
        l.creator_id === creator.id &&
        l.social_account_id &&
        accountById.has(l.social_account_id) &&
        String(l.infloww_code ?? '').replace(/^c/i, '') === of.code,
      )
      if (link) {
        out.set(ref, { ...base, creator_id: creator.id, social_account_id: link.social_account_id, origin: 'code' })
        continue
      }
    }

    // By name — inside the creator when the OnlyFans link named one, so a page
    // can never land on an account of somebody else.
    const pool = creator ? accountsByCreator.get(creator.id) || [] : accounts
    const named = accountByName(pageSlug(page), pool)
    if (named) {
      out.set(ref, { ...base, creator_id: named.creator_id, social_account_id: named.id, origin: 'name' })
      continue
    }

    out.set(ref, {
      ...base,
      creator_id: creator?.id ?? null,
      social_account_id: null,
      origin: creator ? 'creator' : 'none',
    })
  }
  return out
}

// ── Days ────────────────────────────────────────────────────────────────────

/** `2026-12-03` plus n days, in UTC. */
export function shiftDay(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** The last `count` complete funnel days, oldest first. Today is never complete. */
export function funnelDays(now: Date, count: number): string[] {
  const today = now.toISOString().slice(0, 10)
  const out: string[] = []
  for (let i = count; i >= 1; i--) out.push(shiftDay(today, -i))
  return out
}

// ── Assembly ────────────────────────────────────────────────────────────────

export interface FunnelPageInfo {
  source: string
  page_key: string
  url: string | null
  origin: PageOrigin
  /** The campaign code of the OnlyFans link the page sends to (`36` for …/c36). */
  of_code: string | null
}

/** An OnlyFans tracking link of the creator that no account is connected to. */
export interface FunnelOtherLink {
  id: string
  name: string
  code: string | null
  subs: Series
  of_clicks: Series
}

/** One value per funnel day. null = nothing was measured, which is not 0. */
export type Series = (number | null)[]

export interface FunnelAccount {
  id: string
  username: string
  platform: string
  status: string | null
  manager: string | null
  creator_id: string
  link: { id: string; label: string; bound: boolean; code: string | null } | null
  /** Set when the connected OnlyFans link is not the one the account's link page sends to. */
  link_mismatch: { connected: string; page: string } | null
  pages: FunnelPageInfo[]
  views: Series
  visitors: Series
  clickers: Series
  clicks: Series
  of_clicks: Series
  subs: Series
  /** Posts published per day. null when Instagram does not show the account's posts. */
  posts: Series
}

export interface FunnelCreator {
  id: string
  name: string
  avatar_url: string | null
  /** Pages that send people to this creator but belong to none of the accounts. */
  other_pages: FunnelPageInfo[]
  other_visitors: Series
  other_clickers: Series
  /** Every new sub of the creator, whatever link it came through. */
  total_subs: Series
  /** Subs through OnlyFans links no account is connected to, by link. */
  other_links: FunnelOtherLink[]
}

export interface FunnelUnassignedPage {
  source: string
  page_key: string
  url: string | null
  destination_url: string | null
  creator_id: string | null
  origin: PageOrigin
  visitors: number
  clickers: number
}

export interface FunnelData {
  days: string[]
  accounts: FunnelAccount[]
  creators: FunnelCreator[]
  /** Pages with traffic in the window that no account owns. */
  unassigned: FunnelUnassignedPage[]
  /** Accounts whose reach fell by half while they kept posting. */
  alerts: ReachDrop[]
  generated_at: string
}

const num = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

function add(series: Series, index: number, value: number) {
  series[index] = (series[index] ?? 0) + value
}

export function buildFunnel(input: {
  days: string[]
  creators: FunnelCreatorRow[]
  accounts: FunnelAccountRow[]
  links: FunnelLinkRow[]
  pages: FunnelPageRow[]
  owners: Map<string, PageOwner>
  pageDaily: PageDailyRow[]
  viewsDaily: ViewsDailyRow[]
  linkDaily: LinkDailyRow[]
  creatorDaily: CreatorDailyRow[]
  /** Posts with their publishing time, for output per day. */
  posts?: PostRow[]
  /** Daily counters of every Infloww link, connected or not. */
  linkTotals?: LinkTotalRow[]
  /** Saved answers to the shadowban question. */
  checks?: ReachCheck[]
  /** Show pages with no creator at all (only for users who may see everything). */
  includeOrphans: boolean
  nowIso: string
}): FunnelData {
  const { days } = input
  const dayIndex = new Map(days.map((d, i) => [d, i]))
  const empty = (): Series => days.map(() => null)

  const pageByRef = new Map(input.pages.map(p => [pageRef(p.source, p.page_key), p]))
  const info = (o: PageOwner): FunnelPageInfo => {
    const page = pageByRef.get(pageRef(o.source, o.page_key))
    return {
      source: o.source,
      page_key: o.page_key,
      url: page?.url ?? null,
      origin: o.origin,
      of_code: parseOfLink(page?.destination_url)?.code ?? null,
    }
  }

  // One tracking link per account; prefer the one bound to Infloww.
  const linkByAccount = new Map<string, FunnelLinkRow>()
  for (const l of input.links) {
    if (!l.social_account_id) continue
    const current = linkByAccount.get(l.social_account_id)
    if (!current || (!current.infloww_link_id && l.infloww_link_id)) linkByAccount.set(l.social_account_id, l)
  }

  const accounts = new Map<string, FunnelAccount>()
  for (const a of input.accounts) {
    const link = linkByAccount.get(a.id) || null
    accounts.set(a.id, {
      id: a.id,
      username: a.username,
      platform: a.platform,
      status: a.status,
      manager: a.manager?.trim() || null,
      creator_id: a.creator_id,
      link: link
        ? { id: link.id, label: link.label, bound: !!link.infloww_link_id, code: link.infloww_code }
        : null,
      link_mismatch: null,
      pages: [],
      views: empty(),
      visitors: empty(),
      clickers: empty(),
      clicks: empty(),
      of_clicks: empty(),
      subs: empty(),
      // Only a fully readable account has a trustworthy post list: 0 on a day
      // without a post, unknown for everything Instagram hides.
      posts: a.status === 'ok' ? days.map(() => 0) : empty(),
    })
  }

  const creators = new Map<string, FunnelCreator>()
  for (const c of input.creators) {
    creators.set(c.id, {
      id: c.id,
      name: c.display_name,
      avatar_url: c.avatar_url ?? null,
      other_pages: [],
      other_visitors: empty(),
      other_clickers: empty(),
      total_subs: empty(),
      other_links: [],
    })
  }

  // Pages onto their owners. An account with a page has "0 visitors" on a day
  // without a row; an account without any page has "not measured".
  for (const owner of Array.from(input.owners.values())) {
    if (owner.social_account_id) {
      const account = accounts.get(owner.social_account_id)
      if (!account) continue
      account.pages.push(info(owner))
      if (account.visitors[0] === null) {
        account.visitors = days.map(() => 0)
        account.clickers = days.map(() => 0)
        account.clicks = days.map(() => 0)
      }
    } else if (owner.creator_id && owner.origin === 'creator') {
      const creator = creators.get(owner.creator_id)
      if (!creator) continue
      creator.other_pages.push(info(owner))
      if (creator.other_visitors[0] === null) {
        creator.other_visitors = days.map(() => 0)
        creator.other_clickers = days.map(() => 0)
      }
    }
  }

  const unassigned = new Map<string, FunnelUnassignedPage>()
  for (const row of input.pageDaily) {
    const i = dayIndex.get(row.day)
    if (i === undefined) continue
    const ref = pageRef(row.source, row.page_key)
    const owner = input.owners.get(ref)
    if (!owner || owner.origin === 'ignored') continue

    if (owner.social_account_id) {
      const account = accounts.get(owner.social_account_id)
      if (!account) continue
      add(account.visitors, i, num(row.visitors))
      add(account.clickers, i, num(row.engaged_visitors))
      add(account.clicks, i, num(row.clicks))
      continue
    }

    if (owner.creator_id) {
      const creator = creators.get(owner.creator_id)
      if (!creator) continue
      add(creator.other_visitors, i, num(row.visitors))
      add(creator.other_clickers, i, num(row.engaged_visitors))
    } else if (!input.includeOrphans) {
      continue
    }

    const page = pageByRef.get(ref)
    const entry = unassigned.get(ref) || {
      source: row.source,
      page_key: row.page_key,
      url: page?.url ?? null,
      destination_url: page?.destination_url ?? null,
      creator_id: owner.creator_id,
      origin: owner.origin,
      visitors: 0,
      clickers: 0,
    }
    entry.visitors += num(row.visitors)
    entry.clickers += num(row.engaged_visitors)
    unassigned.set(ref, entry)
  }

  // Reel and Infloww rows are dated one day after what they measure.
  for (const row of input.viewsDaily) {
    const i = dayIndex.get(shiftDay(row.snap_date, -1))
    const account = accounts.get(row.social_account_id)
    if (i === undefined || !account) continue
    add(account.views, i, num(row.views_gained))
  }

  const accountByLink = new Map<string, FunnelAccount>()
  for (const l of input.links) {
    const account = l.social_account_id ? accounts.get(l.social_account_id) : undefined
    if (account) accountByLink.set(l.id, account)
  }
  for (const row of input.linkDaily) {
    const i = dayIndex.get(shiftDay(row.date, -1))
    const account = accountByLink.get(row.tracking_link_id)
    if (i === undefined || !account) continue
    if (row.infloww_new_subs !== null && row.infloww_new_subs !== undefined) add(account.subs, i, num(row.infloww_new_subs))
    if (row.infloww_clicks !== null && row.infloww_clicks !== undefined) add(account.of_clicks, i, num(row.infloww_clicks))
  }

  for (const row of input.posts || []) {
    const account = accounts.get(row.social_account_id)
    if (!account || !row.post_timestamp || account.posts[0] === null) continue
    const i = dayIndex.get(String(row.post_timestamp).slice(0, 10))
    if (i !== undefined) add(account.posts, i, 1)
  }

  for (const row of input.creatorDaily) {
    const i = dayIndex.get(row.date)
    const creator = creators.get(row.creator_id)
    if (i === undefined || !creator || row.new_subs === null || row.new_subs === undefined) continue
    add(creator.total_subs, i, num(row.new_subs))
  }

  // A connected link that differs from the one the account's own link page
  // sends to is almost always an old link left connected.
  for (const account of Array.from(accounts.values())) {
    const connected = account.link?.bound ? String(account.link.code ?? '').replace(/^c/i, '') : ''
    if (!connected) continue
    const other = account.pages.find(p => p.of_code && p.of_code !== connected)
    if (other?.of_code) account.link_mismatch = { connected, page: other.of_code }
  }

  // Links nobody is connected to. A day is the difference between two
  // consecutive readings; readings that are not about a day apart (a manual
  // reading in the afternoon, a missed night) are skipped rather than booked.
  const connectedIds = new Set(input.links.map(l => l.infloww_link_id).filter(Boolean).map(String))
  const byLink = new Map<string, LinkTotalRow[]>()
  for (const row of input.linkTotals || []) {
    if (connectedIds.has(String(row.infloww_link_id))) continue
    const key = `${row.creator_id}:${row.infloww_link_id}`
    byLink.set(key, [...(byLink.get(key) || []), row])
  }
  for (const rows of Array.from(byLink.values())) {
    const creator = creators.get(rows[0].creator_id)
    if (!creator) continue
    rows.sort((a, b) => a.date.localeCompare(b.date))
    const subs = empty()
    const clicks = empty()
    let any = false
    for (let k = 1; k < rows.length; k++) {
      const prev = rows[k - 1]
      const cur = rows[k]
      if (shiftDay(prev.date, 1) !== cur.date) continue
      const hours = (Date.parse(cur.captured_at) - Date.parse(prev.captured_at)) / 3_600_000
      if (!(hours >= 18 && hours <= 30)) continue
      const i = dayIndex.get(prev.date)
      if (i === undefined) continue
      subs[i] = Math.max(0, num(cur.sub_count) - num(prev.sub_count))
      clicks[i] = Math.max(0, num(cur.click_count) - num(prev.click_count))
      if ((subs[i] as number) > 0) any = true
    }
    if (!any) continue
    const last = rows[rows.length - 1]
    creator.other_links.push({
      id: String(last.infloww_link_id),
      name: last.name || `Link ${last.code ?? last.infloww_link_id}`,
      code: last.code,
      subs,
      of_clicks: clicks,
    })
  }

  const accountList = Array.from(accounts.values()).sort((a, b) => a.username.localeCompare(b.username))
  return {
    days,
    accounts: accountList,
    alerts: detectReachDrops(accountList, days, input.checks || []),
    creators: Array.from(creators.values()).sort((a, b) => a.name.localeCompare(b.name)),
    unassigned: Array.from(unassigned.values())
      .filter(p => p.visitors > 0)
      .sort((a, b) => b.visitors - a.visitors),
    generated_at: input.nowIso,
  }
}

// ── Loading ─────────────────────────────────────────────────────────────────

const PAGE_SIZE = 1000

/** Supabase caps a response at 1000 rows; read until a short page comes back. */
async function fetchAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; from < 50 * PAGE_SIZE; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    const rows = (data as T[] | null) || []
    out.push(...rows)
    if (rows.length < PAGE_SIZE) break
  }
  return out
}

export const FUNNEL_MAX_DAYS = 120
export const FUNNEL_DEFAULT_DAYS = 15

/**
 * Everything the funnel page needs for the last `days` complete days.
 * `visibleCreatorIds` null = no restriction (super-admin or grant-all).
 */
export async function loadFunnel(opts: {
  days?: number
  visibleCreatorIds: string[] | null
  now?: Date
}): Promise<FunnelData> {
  const now = opts.now ?? new Date()
  const count = Math.min(FUNNEL_MAX_DAYS, Math.max(2, Math.floor(opts.days ?? FUNNEL_DEFAULT_DAYS)))
  const days = funnelDays(now, count)
  const from = days[0]
  const to = days[days.length - 1]
  const scope = opts.visibleCreatorIds
  const nowIso = now.toISOString()

  if (scope && scope.length === 0) {
    return { days, accounts: [], creators: [], unassigned: [], alerts: [], generated_at: nowIso }
  }

  const supabase = createServerSupabaseClient()

  const creatorsQ = supabase.from('creators').select('id, display_name, of_handle, avatar_url').eq('is_active', true)
  const linksQ = supabase
    .from('tracking_links')
    .select('id, creator_id, social_account_id, label, infloww_link_id, infloww_code')
    .eq('is_active', true)

  // `manager` arrives with this feature's migration. Until that has been run
  // the page should still open, so fall back to the columns that always exist.
  async function loadAccounts(): Promise<FunnelAccountRow[]> {
    const run = (columns: string) => {
      const q = supabase.from('social_accounts').select(columns).eq('is_active', true)
      return scope ? q.in('creator_id', scope) : q
    }
    const full = await run('id, creator_id, platform, username, status, manager')
    if (!full.error) return (full.data as unknown as FunnelAccountRow[]) || []
    const basic = await run('id, creator_id, platform, username, status')
    if (basic.error) throw new Error(basic.error.message)
    return ((basic.data as unknown as Omit<FunnelAccountRow, 'manager'>[]) || []).map(a => ({ ...a, manager: null }))
  }

  const [creatorsRes, accounts, linksRes, pagesRes, overridesRes] = await Promise.all([
    scope ? creatorsQ.in('id', scope) : creatorsQ,
    loadAccounts(),
    scope ? linksQ.in('creator_id', scope) : linksQ,
    supabase.from('link_pages').select('source, page_key, slug, url, destination_url'),
    supabase.from('link_page_overrides').select('source, page_key, social_account_id, ignored'),
  ])
  if (creatorsRes.error) throw new Error(creatorsRes.error.message)
  if (linksRes.error) throw new Error(linksRes.error.message)

  const creators = (creatorsRes.data || []) as FunnelCreatorRow[]
  const links = (linksRes.data || []) as FunnelLinkRow[]
  const knownPages = (pagesRes.data || []) as FunnelPageRow[]
  // Same reasoning as `manager`: no overrides table yet means no overrides.
  const overrides = overridesRes.error ? [] : ((overridesRes.data || []) as PageOverrideRow[])

  const accountIds = accounts.map(a => a.id)
  const linkIds = links.map(l => l.id)
  const creatorIds = creators.map(c => c.id)

  // Output per day only matters for the shadowban check's two windows.
  const postsFrom = days[Math.max(0, days.length - 10)]
  async function loadPosts(): Promise<PostRow[]> {
    if (accountIds.length === 0) return []
    return fetchAll<PostRow>((a, b) =>
      supabase
        .from('social_posts')
        .select('social_account_id, post_timestamp')
        .in('social_account_id', accountIds)
        .gte('post_timestamp', `${postsFrom}T00:00:00Z`)
        .order('post_timestamp')
        .order('social_account_id')
        .range(a, b),
    )
  }
  // The answers table arrives with its own migration; without it, no answers.
  async function loadChecks(): Promise<ReachCheck[]> {
    if (accountIds.length === 0) return []
    const { data, error } = await supabase
      .from('reach_drop_checks')
      .select('social_account_id, since, answer, answered_by_name, answered_at')
      .in('social_account_id', accountIds)
      .gte('since', shiftDay(postsFrom, -7))
    return error ? [] : ((data || []) as ReachCheck[])
  }

  // Only links that ever brought a sub; the dead ones would be most of the rows.
  async function loadLinkTotals(): Promise<LinkTotalRow[]> {
    if (creatorIds.length === 0) return []
    return fetchAll<LinkTotalRow>((a, b) =>
      supabase
        .from('infloww_link_totals')
        .select('creator_id, infloww_link_id, date, name, code, sub_count, click_count, captured_at')
        .in('creator_id', creatorIds)
        .gt('sub_count', 0)
        .gte('date', from)
        .lte('date', shiftDay(to, 1))
        .order('date')
        .order('creator_id')
        .order('infloww_link_id')
        .range(a, b),
    )
  }

  const [pageDaily, viewsDaily, linkDaily, creatorDaily, posts, checks, linkTotals] = await Promise.all([
    fetchAll<PageDailyRow>((a, b) =>
      supabase
        .from('link_page_daily')
        .select('source, page_key, day, visitors, engaged_visitors, clicks')
        .gte('day', from)
        .lte('day', to)
        .order('day')
        .order('source')
        .order('page_key')
        .range(a, b),
    ),
    accountIds.length === 0
      ? Promise.resolve([] as ViewsDailyRow[])
      : fetchAll<ViewsDailyRow>((a, b) =>
          supabase
            .from('social_account_daily_views')
            .select('social_account_id, snap_date, views_gained, reels')
            .in('social_account_id', accountIds)
            .gte('snap_date', shiftDay(from, 1))
            .lte('snap_date', shiftDay(to, 1))
            .order('snap_date')
            .order('social_account_id')
            .range(a, b),
        ),
    linkIds.length === 0
      ? Promise.resolve([] as LinkDailyRow[])
      : fetchAll<LinkDailyRow>((a, b) =>
          supabase
            .from('link_daily')
            .select('tracking_link_id, date, infloww_clicks, infloww_new_subs')
            .in('tracking_link_id', linkIds)
            .gte('date', shiftDay(from, 1))
            .lte('date', shiftDay(to, 1))
            .order('date')
            .order('tracking_link_id')
            .range(a, b),
        ),
    creatorIds.length === 0
      ? Promise.resolve([] as CreatorDailyRow[])
      : fetchAll<CreatorDailyRow>((a, b) =>
          supabase
            .from('creator_daily')
            .select('creator_id, date, new_subs')
            .in('creator_id', creatorIds)
            .gte('date', from)
            .lte('date', to)
            .order('date')
            .order('creator_id')
            .range(a, b),
        ),
    loadPosts().catch(() => [] as PostRow[]),
    loadChecks(),
    // The table arrives with its own migration; without it, no extra links.
    loadLinkTotals().catch(() => [] as LinkTotalRow[]),
  ])

  // slt.bio pages have no row in link_pages (its API reports traffic only), so
  // every page seen in the traffic rows is added with what is known about it.
  const pages = [...knownPages]
  const seen = new Set(knownPages.map(p => pageRef(p.source, p.page_key)))
  for (const row of pageDaily) {
    const ref = pageRef(row.source, row.page_key)
    if (seen.has(ref)) continue
    seen.add(ref)
    pages.push({ source: row.source, page_key: row.page_key, slug: null, url: null, destination_url: null })
  }

  const owners = resolvePageOwners({ pages, accounts, links, creators, overrides })

  return buildFunnel({
    days, creators, accounts, links, pages, owners,
    pageDaily, viewsDaily, linkDaily, creatorDaily, posts, checks, linkTotals,
    includeOrphans: scope === null,
    nowIso,
  })
}
