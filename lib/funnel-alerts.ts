// "Did this account just lose its reach?" — the funnel page's shadowban check.
//
// An account is flagged when its daily number over the last 3 complete days is
// at most half of the 7 days before, although it kept posting. The number is
// reel views per day; while an account has too little view history (views are
// only recorded since 2026-12-03, and never for accounts Instagram hides from
// logged-out visitors) it is link page visitors per day instead, which fall
// with reach and go back two months.
//
// Not flagged: accounts Instagram removed, numbers too small to mean anything,
// and drops that come with a matching drop in output — fewer reels explain
// fewer views without any ban.

import type { Series } from '@/lib/funnel-math'

export const RECENT_DAYS = 3
export const BASE_DAYS = 7
/** Recent average at or below this share of the baseline counts as a drop. */
const DROP_TO = 0.5
/** A day at or below this share of the baseline belongs to the drop. */
const LOW_DAY = 0.6
/** Output below this share of the baseline explains the drop. */
const OUTPUT_KEPT = 0.6
const FLOOR = { views: 2000, visitors: 30 } as const

export type ReachMetric = 'views' | 'visitors'
export type ReachAnswer = 'yes' | 'no' | 'unknown'

export interface ReachCheck {
  social_account_id: string
  since: string
  answer: ReachAnswer
  answered_by_name: string | null
  answered_at: string
}

export interface ReachDrop {
  account_id: string
  metric: ReachMetric
  /** First day of the run of low days. */
  since: string
  /** Per-day averages: the 7 days before, and the last 3. */
  before: number
  now: number
  /** 0.61 = down 61 %. */
  drop: number
  /** Reels per day in the same two windows; null when posts cannot be read. */
  posts_before: number | null
  posts_now: number | null
  check: ReachCheck | null
}

interface AccountLike {
  id: string
  status: string | null
  pages: unknown[]
  views: Series
  visitors: Series
  posts: Series
}

function average(series: Series, start: number, end: number): { avg: number; measured: number } {
  let total = 0
  let measured = 0
  for (let i = start; i <= end; i++) {
    const v = series[i]
    if (v === null || v === undefined) continue
    total += v
    measured++
  }
  return { avg: measured === 0 ? 0 : total / measured, measured }
}

function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000)
}

export function detectReachDrops(accounts: AccountLike[], days: string[], checks: ReachCheck[] = []): ReachDrop[] {
  const n = days.length
  if (n < RECENT_DAYS + BASE_DAYS) return []
  const recent = { start: n - RECENT_DAYS, end: n - 1 }
  const base = { start: n - RECENT_DAYS - BASE_DAYS, end: n - RECENT_DAYS - 1 }

  const checksByAccount = new Map<string, ReachCheck[]>()
  for (const c of checks) {
    checksByAccount.set(c.social_account_id, [...(checksByAccount.get(c.social_account_id) || []), c])
  }

  const out: ReachDrop[] = []
  for (const a of accounts) {
    if (a.status === 'removed') continue

    // Views need most of both windows measured; otherwise fall back to the
    // link page, which is 0 rather than unknown on a quiet day.
    const viewsBase = average(a.views, base.start, base.end)
    const viewsNow = average(a.views, recent.start, recent.end)
    let metric: ReachMetric
    let series: Series
    if (viewsBase.measured >= 5 && viewsNow.measured >= 2) {
      metric = 'views'
      series = a.views
    } else if (a.pages.length > 0) {
      metric = 'visitors'
      series = a.visitors
    } else {
      continue
    }

    const before = average(series, base.start, base.end).avg
    const now = average(series, recent.start, recent.end).avg
    if (before < FLOOR[metric] || now > before * DROP_TO) continue

    const postsBase = average(a.posts, base.start, base.end)
    const postsNow = average(a.posts, recent.start, recent.end)
    const postsKnown = postsBase.measured > 0 && postsNow.measured > 0
    if (postsKnown && postsBase.avg > 0 && postsNow.avg < postsBase.avg * OUTPUT_KEPT) continue

    // The drop began with the first day of the unbroken run of low days that
    // reaches up to yesterday — at the latest where the recent window starts.
    let first = recent.start
    for (let i = n - 1; i >= base.start; i--) {
      const v = series[i]
      if (v === null || v === undefined || v > before * LOW_DAY) break
      first = Math.min(first, i)
    }
    const since = days[first]

    const check = (checksByAccount.get(a.id) || [])
      .filter(c => Math.abs(dayDiff(c.since, since)) <= 4)
      .sort((x, y) => y.answered_at.localeCompare(x.answered_at))[0] || null

    out.push({
      account_id: a.id,
      metric,
      since,
      before,
      now,
      drop: 1 - now / before,
      posts_before: postsKnown ? postsBase.avg : null,
      posts_now: postsKnown ? postsNow.avg : null,
      check,
    })
  }

  // Open questions first, then the biggest relative drops.
  return out.sort((x, y) => {
    if (!!x.check !== !!y.check) return x.check ? 1 : -1
    return y.drop - x.drop
  })
}
