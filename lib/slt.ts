/**
 * Link page traffic from slt.bio's read-only API.
 *
 * One request to /v1/summary returns, for every link page of the account and
 * every completed UTC day of the last 60 days, the figures the SLT dashboard
 * shows:
 *
 *   visitors          unique human sessions on the page that day
 *   engaged_visitors  those sessions with at least one link click
 *   journey_views     the dashboard's daily views figure
 *   ctr_pct           engaged_visitors / visitors
 *
 * That is the middle of the funnel (views -> link page visitors -> link clicks
 * -> subs). The `visitors` list is never truncated, unlike the per-country
 * `summary` rows, so it is the only part read here.
 *
 * SLT does not report today: a day appears once it has closed.
 */

import { createServerSupabaseClient } from '@/lib/supabase'

/**
 * One key per SLT account. A key only sees the pages of the account it was
 * made in — pages a manager built under another login (found 6 Dec: six live
 * pages, one with ~40 link clicks a day) are invisible to the first key. Each
 * further account gets its own variable.
 */
export function sltApiKeys(env: Record<string, string | undefined> = process.env): string[] {
  return [env.SLT_API_KEY, env.SLT_API_KEY_2, env.SLT_API_KEY_3, env.SLT_API_KEY_4]
    .map(k => (k || '').trim())
    .filter(Boolean)
}
const SLT_BASE = 'https://api.slt.bio/v1'

/** Source tag in link_page_daily. link-hub will use its own. */
export const SLT_SOURCE = 'slt'

/** SLT keeps 60 days. */
export const SLT_MAX_DAYS = 60

export interface LinkPageDailyRow {
  source: string
  /** The page's slug, lower-cased: the last path segment of its public URL. */
  page_key: string
  page_id: string | null
  day: string
  visitors: number
  engaged_visitors: number
  views: number
  ctr_pct: number | null
  fetched_at: string
}

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * Rows for link_page_daily from a /v1/summary response.
 *
 * Pure, so the mapping is testable. Rows without a slug or a valid day are
 * dropped; a page appearing twice for the same day keeps the later entry.
 */
export function buildSltRows(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  payload: any,
  nowIso: string,
): LinkPageDailyRow[] {
  const rows = new Map<string, LinkPageDailyRow>()
  const visitors = Array.isArray(payload?.visitors) ? payload.visitors : []

  for (const entry of visitors) {
    const slug = typeof entry?.page_slug === 'string' ? entry.page_slug.trim().toLowerCase() : ''
    const day = typeof entry?.day === 'string' ? entry.day : ''
    if (!slug || !DAY.test(day)) continue

    const ctr = typeof entry.ctr_pct === 'number' && Number.isFinite(entry.ctr_pct) ? entry.ctr_pct : null
    rows.set(`${slug}:${day}`, {
      source: SLT_SOURCE,
      page_key: slug,
      page_id: typeof entry.page_id === 'string' ? entry.page_id : null,
      day,
      visitors: nonNegativeInt(entry.visitors),
      engaged_visitors: nonNegativeInt(entry.engaged_visitors),
      views: nonNegativeInt(entry.journey_views),
      ctr_pct: ctr,
      fetched_at: nowIso,
    })
  }

  return [...rows.values()]
}

/** `YYYY-MM-DD` for a UTC date `daysAgo` days before `now`. */
export function utcDay(now: Date, daysAgo: number): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo))
  return d.toISOString().split('T')[0]
}

/**
 * SLT returns at most this many `visitors` rows per request, oldest first.
 * (Its documentation says the list is uncapped; a 60-day request for 46 pages
 * came back with exactly 1,000 rows ending a month short.)
 */
export const SLT_ROW_CAP = 1000

/** Days per request. 7 days x ~140 pages stays under the cap. */
const WINDOW_DAYS = 7

/**
 * Split "the last `days` days" into consecutive windows, oldest first.
 * Each window is `{ from, to }` as days-ago offsets, both inclusive.
 */
export function sltWindows(days: number, size = WINDOW_DAYS): { from: number; to: number }[] {
  const span = Math.min(Math.max(1, Math.round(days)), SLT_MAX_DAYS)
  const windows: { from: number; to: number }[] = []
  for (let from = span; from >= 0; from -= size) {
    windows.push({ from, to: Math.max(from - size + 1, 0) })
  }
  return windows
}

/** One /v1/summary request for an inclusive range of UTC days. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchSltRange(from: string, to: string, key: string): Promise<any> {
  // limit=1 trims the per-country `summary` rows, which are not used here.
  const res = await fetch(`${SLT_BASE}/summary?from=${from}&to=${to}&limit=1`, {
    headers: { Authorization: `Bearer ${key}` },
    cache: 'no-store',
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`SLT returned ${res.status}: ${body.slice(0, 200)}`)
  }
  return res.json()
}

/**
 * All `visitors` entries for a window, splitting it in half whenever a
 * response hits the row cap, so no day is silently cut off.
 */
async function fetchSltVisitors(
  window: { from: number; to: number },
  now: Date,
  key: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any[]> {
  const payload = await fetchSltRange(utcDay(now, window.from), utcDay(now, window.to), key)
  const visitors = Array.isArray(payload?.visitors) ? payload.visitors : []
  if (visitors.length < SLT_ROW_CAP || window.from === window.to) return visitors

  const mid = Math.floor((window.from + window.to) / 2)
  const older = await fetchSltVisitors({ from: window.from, to: mid + 1 }, now, key)
  const newer = await fetchSltVisitors({ from: mid, to: window.to }, now, key)
  return [...older, ...newer]
}

/**
 * Fetch and store SLT traffic.
 *
 * The first run (empty table) takes the full 60 days SLT keeps; later runs
 * re-read the last week, which also picks up a day SLT filled in late.
 */
export async function syncSltTraffic(
  opts: { days?: number } = {},
): Promise<{ days: number; rows: number; pages: number; from: string | null; to: string | null }> {
  const supabase = createServerSupabaseClient()

  let days = opts.days
  if (!days) {
    const { count, error } = await supabase
      .from('link_page_daily')
      .select('day', { count: 'exact', head: true })
      .eq('source', SLT_SOURCE)
    if (error) throw new Error(error.message)
    days = (count ?? 0) === 0 ? SLT_MAX_DAYS : 7
    // A first run that was cut short leaves the newest days missing, so also
    // backfill when the newest stored day is more than a week old.
    if (days === 7) {
      const { data: newest } = await supabase
        .from('link_page_daily')
        .select('day')
        .eq('source', SLT_SOURCE)
        .order('day', { ascending: false })
        .limit(1)
      const last = newest?.[0]?.day as string | undefined
      if (!last || last < utcDay(new Date(), 8)) days = SLT_MAX_DAYS
    }
  }

  const now = new Date()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const visitors: any[] = []
  const keys = sltApiKeys()
  if (keys.length === 0) throw new Error('SLT_API_KEY is not set')
  for (const key of keys) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const recent: any[] = []
    for (const window of sltWindows(days)) {
      recent.push(...(await fetchSltVisitors(window, now, key)))
    }
    visitors.push(...recent)
    if (days >= SLT_MAX_DAYS) continue

    // A page never stored before — a new page, or a whole account whose key
    // was just added — gets its full history, not only the last week.
    const slugs = Array.from(new Set(buildSltRows({ visitors: recent }, now.toISOString()).map(r => r.page_key)))
    if (slugs.length === 0) continue
    const { data: known } = await supabase
      .from('link_page_daily')
      .select('page_key')
      .eq('source', SLT_SOURCE)
      .in('page_key', slugs)
      .lt('day', utcDay(now, 1))
      .limit(5000)
    const have = new Set((known || []).map(r => r.page_key))
    if (slugs.every(slug => have.has(slug))) continue
    for (const window of sltWindows(SLT_MAX_DAYS)) {
      visitors.push(...(await fetchSltVisitors(window, now, key)))
    }
  }
  const rows = buildSltRows({ visitors }, now.toISOString())

  // Upsert in chunks: 60 days x ~50 pages is a few thousand rows.
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabase
      .from('link_page_daily')
      .upsert(rows.slice(i, i + 500), { onConflict: 'source,page_key,day' })
    if (error) throw new Error(error.message)
  }

  const allDays = rows.map(r => r.day).sort()
  return {
    days,
    rows: rows.length,
    pages: new Set(rows.map(r => r.page_key)).size,
    from: allDays[0] ?? null,
    to: allDays[allDays.length - 1] ?? null,
  }
}
