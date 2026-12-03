/**
 * Link page traffic from link-hub's stats API.
 *
 * link-hub is the link-in-bio tool most of the Instagram accounts funnel
 * through. Its API is undocumented; this is written against what it returns:
 *
 *   GET {base}/api/stats/pages?range=today|yesterday|7d|30d   (default 7d)
 *   header  x-api-key: <key>
 *
 *   { range, timezone: "UTC", pages: [{
 *       page_id, domain, slug, path, title, url, note, destination_url,
 *       daily: [{ day, views, u_views, clicks, u_clicks, confirms, u_confirms,
 *                 targets: [{ target_id, label, url, clicks, u_clicks }] }] }] }
 *
 * `u_*` are unique visitors. `confirms` are visitors who passed the 18+ gate.
 * Any other range value silently falls back to 7d, so 30 days is the most one
 * request can backfill.
 *
 * Two things are stored: the page itself (link_pages — including the OnlyFans
 * link it sends people to, which is what ties a page to a tracking link) and
 * one row per page per day (link_page_daily, shared with slt.bio).
 *
 * Unlike SLT, link-hub reports the running day too. That row is partial until
 * the day closes and is simply overwritten by the next run.
 */

import { createServerSupabaseClient } from '@/lib/supabase'

const LINKHUB_API_KEY = process.env.LINKHUB_API_KEY
const LINKHUB_BASE = process.env.LINKHUB_BASE_URL || 'https://links-eight-wheat.vercel.app'

export const LINKHUB_SOURCE = 'linkhub'

export type LinkhubRange = '7d' | '30d'

export interface LinkPageRow {
  source: string
  page_key: string
  page_id: string | null
  domain: string | null
  slug: string | null
  title: string | null
  url: string | null
  destination_url: string | null
  note: string | null
  updated_at: string
}

export interface LinkhubDailyRow {
  source: string
  page_key: string
  page_id: string | null
  day: string
  visitors: number
  engaged_visitors: number
  views: number
  clicks: number
  confirmed_visitors: number
  ctr_pct: number | null
  fetched_at: string
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/**
 * The key a page is stored and matched under: `domain/path`, lower-cased.
 *
 * Unlike SLT slugs, link-hub paths are only unique per domain (each creator
 * page sits on its own domain), so the domain is part of the key. That is also
 * the form a Funnel-Link has once its scheme and trailing slash are removed.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function linkhubPageKey(page: any): string | null {
  const domain = text(page?.domain)?.toLowerCase().replace(/^www\./, '')
  const path = (text(page?.path) ?? text(page?.slug))?.toLowerCase().replace(/^\/+|\/+$/g, '')
  if (!domain) return null
  return path ? `${domain}/${path}` : domain
}

/**
 * Rows for link_pages and link_page_daily from an /api/stats/pages response.
 * Pure, so the mapping is testable.
 */
export function buildLinkhubRows(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  payload: any,
  nowIso: string,
): { pages: LinkPageRow[]; daily: LinkhubDailyRow[] } {
  const pages = new Map<string, LinkPageRow>()
  const daily = new Map<string, LinkhubDailyRow>()

  for (const page of Array.isArray(payload?.pages) ? payload.pages : []) {
    const key = linkhubPageKey(page)
    if (!key) continue
    const pageId = page.page_id != null ? String(page.page_id) : null

    pages.set(key, {
      source: LINKHUB_SOURCE,
      page_key: key,
      page_id: pageId,
      domain: text(page.domain),
      slug: text(page.slug),
      title: text(page.title),
      url: text(page.url),
      destination_url: text(page.destination_url),
      note: text(page.note),
      updated_at: nowIso,
    })

    for (const entry of Array.isArray(page.daily) ? page.daily : []) {
      const day = typeof entry?.day === 'string' ? entry.day : ''
      if (!DAY.test(day)) continue
      const visitors = nonNegativeInt(entry.u_views)
      const engaged = nonNegativeInt(entry.u_clicks)
      daily.set(`${key}:${day}`, {
        source: LINKHUB_SOURCE,
        page_key: key,
        page_id: pageId,
        day,
        visitors,
        engaged_visitors: engaged,
        views: nonNegativeInt(entry.views),
        clicks: nonNegativeInt(entry.clicks),
        confirmed_visitors: nonNegativeInt(entry.u_confirms),
        ctr_pct: visitors > 0 ? Math.round((engaged / visitors) * 1000) / 10 : null,
        fetched_at: nowIso,
      })
    }
  }

  return { pages: [...pages.values()], daily: [...daily.values()] }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchLinkhub(range: LinkhubRange): Promise<any> {
  if (!LINKHUB_API_KEY) throw new Error('LINKHUB_API_KEY is not set')
  const res = await fetch(`${LINKHUB_BASE}/api/stats/pages?range=${range}`, {
    headers: { 'x-api-key': LINKHUB_API_KEY },
    cache: 'no-store',
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`link-hub returned ${res.status}: ${body.slice(0, 200)}`)
  }
  const json = await res.json()
  // An unknown range silently becomes 7d; say so rather than store a short window.
  if (json?.range?.key && json.range.key !== range) {
    throw new Error(`link-hub answered range "${json.range.key}" instead of "${range}"`)
  }
  return json
}

/**
 * Fetch and store link-hub traffic.
 *
 * The first run (nothing stored yet, or the newest stored day is over a week
 * old) takes 30 days, the most the API gives; later runs re-read the last week.
 */
export async function syncLinkhubTraffic(
  opts: { range?: LinkhubRange } = {},
): Promise<{ range: LinkhubRange; pages: number; rows: number; from: string | null; to: string | null }> {
  const supabase = createServerSupabaseClient()

  let range = opts.range
  if (!range) {
    const { data: newest, error } = await supabase
      .from('link_page_daily')
      .select('day')
      .eq('source', LINKHUB_SOURCE)
      .order('day', { ascending: false })
      .limit(1)
    if (error) throw new Error(error.message)
    const last = newest?.[0]?.day as string | undefined
    const weekAgo = new Date(Date.now() - 8 * 86_400_000).toISOString().split('T')[0]
    range = !last || last < weekAgo ? '30d' : '7d'
  }

  const payload = await fetchLinkhub(range)
  const { pages, daily } = buildLinkhubRows(payload, new Date().toISOString())

  if (pages.length > 0) {
    const { error } = await supabase.from('link_pages').upsert(pages, { onConflict: 'source,page_key' })
    if (error) throw new Error(error.message)
  }
  for (let i = 0; i < daily.length; i += 500) {
    const { error } = await supabase
      .from('link_page_daily')
      .upsert(daily.slice(i, i + 500), { onConflict: 'source,page_key,day' })
    if (error) throw new Error(error.message)
  }

  const days = daily.map(r => r.day).sort()
  return { range, pages: pages.length, rows: daily.length, from: days[0] ?? null, to: days[days.length - 1] ?? null }
}
