/**
 * Link page traffic from link-hub's stats API.
 *
 * link-hub is the link-in-bio tool most of the Instagram accounts funnel
 * through. Its API is undocumented; this is written against what it returns:
 *
 *   GET {base}/api/stats/pages?from=YYYY-MM-DD&to=YYYY-MM-DD   (at most 92 days)
 *   GET {base}/api/stats/pages?range=today|yesterday|7d|30d    (default 7d)
 *   header  x-api-key: <key>
 *
 *   { range, timezone: "UTC", pages: [{
 *       page_id, domain, slug, path, title, url, note, destination_url,
 *       daily: [{ day, views, u_views, clicks, u_clicks, confirms, u_confirms,
 *                 targets: [{ target_id, label, url, clicks, u_clicks }] }] }] }
 *
 * `u_*` are unique visitors. `confirms` are visitors who passed the 18+ gate.
 * `page_id` survives a rename of slug or domain (confirmed by link-hub); only
 * copying a page makes a new one.
 *
 * from/to exists since 2026-12-03. Before that, anything but the four keywords
 * silently came back as 7d; an invalid span is now answered with HTTP 400.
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

/** The most days one from/to request may span. */
export const LINKHUB_MAX_DAYS = 92
/** Stored history shorter than this is topped up to LINKHUB_MAX_DAYS. */
const LINKHUB_BACKFILL_BELOW_DAYS = 60

function utcDay(now: Date, daysAgo = 0): string {
  return new Date(now.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10)
}

/**
 * Which days to ask for.
 *
 * Normally the last week — link-hub still corrects recent days, and today is
 * partial until it closes. The span grows back to the newest stored day when
 * runs were missed, and to the full 92 days while the stored history is still
 * short (nothing stored yet, or only the 30 days the keyword API allowed).
 */
export function linkhubWindow(
  now: Date,
  stored: { oldest: string | null; newest: string | null },
): { from: string; to: string } {
  const to = utcDay(now)
  const floor = utcDay(now, LINKHUB_MAX_DAYS - 1)
  if (!stored.oldest || !stored.newest || stored.oldest > utcDay(now, LINKHUB_BACKFILL_BELOW_DAYS)) {
    return { from: floor, to }
  }
  const week = utcDay(now, 7)
  const from = stored.newest < week ? stored.newest : week
  return { from: from < floor ? floor : from, to }
}

type LinkhubQuery = { from: string; to: string } | { range: LinkhubRange }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchLinkhub(query: LinkhubQuery): Promise<any> {
  if (!LINKHUB_API_KEY) throw new Error('LINKHUB_API_KEY is not set')
  const params = 'range' in query ? `range=${query.range}` : `range=custom&from=${query.from}&to=${query.to}`
  const res = await fetch(`${LINKHUB_BASE}/api/stats/pages?${params}`, {
    headers: { 'x-api-key': LINKHUB_API_KEY },
    cache: 'no-store',
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`link-hub returned ${res.status}: ${body.slice(0, 200)}`)
  }
  const json = await res.json()
  const answered = json?.range?.key
  // The old silent fallback: a keyword answer to a different question.
  if ('range' in query) {
    if (answered && answered !== query.range) {
      throw new Error(`link-hub answered range "${answered}" instead of "${query.range}"`)
    }
  } else if (answered === '7d' || answered === '30d' || answered === 'today' || answered === 'yesterday') {
    // Say exactly what came back, so the report to link-hub needs no guessing.
    const days: string[] = []
    for (const page of Array.isArray(json?.pages) ? json.pages : []) {
      for (const entry of Array.isArray(page?.daily) ? page.daily : []) {
        if (typeof entry?.day === 'string') days.push(entry.day)
      }
    }
    days.sort()
    throw new Error(
      `link-hub answered ${JSON.stringify(json.range).slice(0, 160)} with days ${days[0] ?? '-'}..${days[days.length - 1] ?? '-'} ` +
      `to ${params}`,
    )
  }
  return json
}

export interface LinkhubSyncResult {
  /** What was asked for: a from..to span, or a keyword when from/to failed. */
  asked: string
  /** Set when from/to was refused and the keyword API was used instead. */
  fallback: string | null
  pages: number
  rows: number
  from: string | null
  to: string | null
}

/**
 * Fetch and store link-hub traffic for the days linkhubWindow picks.
 *
 * Should from/to be refused, the run still stores what the keyword API gives
 * (30 days) instead of storing nothing, and says so in `fallback`.
 */
export async function syncLinkhubTraffic(
  opts: { from?: string; to?: string; now?: Date } = {},
): Promise<LinkhubSyncResult> {
  const supabase = createServerSupabaseClient()
  const now = opts.now ?? new Date()

  let span: { from: string; to: string }
  if (opts.from && opts.to) {
    span = { from: opts.from, to: opts.to }
  } else {
    const edge = async (ascending: boolean): Promise<string | null> => {
      const { data, error } = await supabase
        .from('link_page_daily')
        .select('day')
        .eq('source', LINKHUB_SOURCE)
        .order('day', { ascending })
        .limit(1)
      if (error) throw new Error(error.message)
      return (data?.[0]?.day as string | undefined) ?? null
    }
    const [oldest, newest] = await Promise.all([edge(true), edge(false)])
    span = linkhubWindow(now, { oldest, newest })
  }

  let asked = `${span.from}..${span.to}`
  let fallback: string | null = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let payload: any
  try {
    payload = await fetchLinkhub(span)
  } catch (err) {
    fallback = err instanceof Error ? err.message : String(err)
    asked = '30d'
    payload = await fetchLinkhub({ range: '30d' })
  }

  const { pages, daily } = buildLinkhubRows(payload, now.toISOString())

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
  return { asked, fallback, pages: pages.length, rows: daily.length, from: days[0] ?? null, to: days[days.length - 1] ?? null }
}
