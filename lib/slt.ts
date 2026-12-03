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

const SLT_API_KEY = process.env.SLT_API_KEY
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

/** Fetch the summary for the last `days` days (clamped to SLT's retention). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchSltSummary(days: number, now = new Date()): Promise<any> {
  if (!SLT_API_KEY) throw new Error('SLT_API_KEY is not set')
  const span = Math.min(Math.max(1, Math.round(days)), SLT_MAX_DAYS)
  const url = `${SLT_BASE}/summary?from=${utcDay(now, span)}&to=${utcDay(now, 0)}&limit=1`

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${SLT_API_KEY}` },
    cache: 'no-store',
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`SLT returned ${res.status}: ${body.slice(0, 200)}`)
  }
  return res.json()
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
  }

  const payload = await fetchSltSummary(days)
  const rows = buildSltRows(payload, new Date().toISOString())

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
