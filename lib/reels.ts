/**
 * Reel view counts via Apify's Instagram Reel Scraper.
 *
 * Why this exists: the profile scraper (lib/scraper.ts) still returns each
 * account's latest posts, but Instagram no longer hands it a view count for
 * them — `videoViewCount` is simply absent, so every post landed with 0 views.
 * The reel scraper reads the reels tab instead and does carry the play count
 * (`videoPlayCount`), which is the number Instagram itself shows as "views".
 *
 * It is billed per reel returned, so the request is bounded twice: a cap per
 * account and a "newer than" window. Reels older than the window keep the last
 * count we stored for them.
 *
 * Two things are written per reel:
 *   social_posts       — the current totals (what the Social Media page reads)
 *   social_post_daily  — one row per reel per day, so views gained per day can
 *                        be derived later (the top of the funnel)
 */

import { createServerSupabaseClient } from '@/lib/supabase'
import { safeTimestamp } from '@/lib/scraper'

const APIFY_TOKEN = process.env.APIFY_API_TOKEN

/** Apify actor, in the `owner~name` form the API expects. Overridable so the
 *  source can be swapped without a code change. */
export const REEL_ACTOR = process.env.APIFY_REEL_ACTOR || 'apify~instagram-reel-scraper'

/** Upper bound of reels fetched per account per run (each one is billed). */
export const REELS_PER_ACCOUNT = Number(process.env.REELS_PER_ACCOUNT) || 12

/** Only reels published within this window are fetched. Apify accepts relative
 *  values such as "7 days" as well as ISO dates. */
export const REEL_WINDOW = process.env.REEL_WINDOW || '7 days'

/** Usernames per Apify run. The reel scraper is slower than the profile one. */
const BATCH_SIZE = 8

/** Apify runs in flight at once. */
const CONCURRENCY = 3

export interface ReelAccount {
  id: string
  username: string
}

export interface ReelPostRow {
  social_account_id: string
  post_short_code: string
  post_type: string | null
  caption: string
  display_url: string | null
  post_timestamp: string | null
  video_view_count: number
  likes_count: number
  comments_count: number
  last_seen_at: string
  last_views: number
  last_likes: number
  last_comments: number
}

export interface ReelDailyRow {
  social_account_id: string
  post_short_code: string
  snap_date: string
  views: number
  likes: number
  comments: number
}

export interface ReelAccountResult {
  account_id: string
  username: string
  status: 'ok' | 'error'
  /** Reels written for this account in this run. */
  reels: number
  /** Sum of the current view counts of those reels. */
  views: number
  error?: string
  /**
   * Why an otherwise successful account came back without reels, in Apify's
   * own words — e.g. `no_items` when Instagram hides an age-restricted
   * account's reels from logged-out visitors. Not a failure of the run, but
   * the account's views cannot be read this way.
   */
  note?: string
}

/**
 * The view count of one scraped reel, or null when the item carries none.
 *
 * `videoPlayCount` is what Instagram displays as views on a reel. The other
 * names are fallbacks: older payloads and third-party actors use them.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function reelViews(item: any): number | null {
  for (const key of ['videoPlayCount', 'playCount', 'videoViewCount', 'viewCount']) {
    const value = item?.[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.round(value)
  }
  return null
}

/** A count that may be missing or negative (Instagram sends -1 for hidden likes). */
function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

/**
 * Which of our accounts a scraped reel belongs to.
 *
 * `ownerUsername` is the direct answer. `inputUrl` is the profile the reel was
 * requested for, which still attributes it when the owner field is missing.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function handleOf(item: any): string | null {
  const owner = typeof item?.ownerUsername === 'string' ? item.ownerUsername.trim() : ''
  if (owner) return owner.toLowerCase()
  const input = typeof item?.inputUrl === 'string' ? item.inputUrl : ''
  const match = input.match(/instagram\.com\/([A-Za-z0-9._]+)\/?(?:$|\?)/)
  return match ? match[1].toLowerCase() : null
}

/**
 * Turn raw Apify items into rows for our accounts.
 *
 * Pure on purpose — no network, no database — so the mapping is testable.
 * Items that cannot be attributed, have no short code, or carry no view count
 * are dropped rather than written as zeros: a zero would overwrite a real
 * number stored earlier.
 */
export function buildReelRows(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  items: any[],
  accounts: ReelAccount[],
  nowIso: string,
): { posts: ReelPostRow[]; daily: ReelDailyRow[] } {
  const byHandle = new Map(accounts.map(a => [a.username.toLowerCase(), a]))
  const snapDate = nowIso.split('T')[0]
  const rows = new Map<string, ReelPostRow>()

  for (const item of items ?? []) {
    const shortCode = typeof item?.shortCode === 'string' ? item.shortCode.trim() : ''
    if (!shortCode) continue
    const handle = handleOf(item)
    const account = handle ? byHandle.get(handle) : undefined
    if (!account) continue
    const views = reelViews(item)
    if (views === null) continue

    const likes = count(item.likesCount)
    const comments = count(item.commentsCount)
    const key = `${account.id}:${shortCode}`

    // A pinned reel can come back twice in one run; keep the higher reading.
    const existing = rows.get(key)
    if (existing && existing.video_view_count >= views) continue

    rows.set(key, {
      social_account_id: account.id,
      post_short_code: shortCode,
      post_type: typeof item.type === 'string' ? item.type : 'Video',
      caption: String(item.caption ?? '').slice(0, 2000),
      display_url: typeof item.displayUrl === 'string' ? item.displayUrl : null,
      post_timestamp: safeTimestamp(item.timestamp),
      video_view_count: views,
      likes_count: likes,
      comments_count: comments,
      last_seen_at: nowIso,
      last_views: views,
      last_likes: likes,
      last_comments: comments,
    })
  }

  const posts = [...rows.values()]
  const daily = posts.map(p => ({
    social_account_id: p.social_account_id,
    post_short_code: p.post_short_code,
    snap_date: snapDate,
    views: p.video_view_count,
    likes: p.likes_count,
    comments: p.comments_count,
  }))
  return { posts, daily }
}

/**
 * Error rows Apify returned instead of reels, keyed by account id.
 *
 * The reel scraper answers an unreadable profile with a single row that has an
 * `error` code and the `inputUrl` it was asked for, and no reel fields. The
 * common one is `no_items` ("Empty or private data"): Instagram serves an
 * age-restricted account's reels only to logged-in users.
 */
export function reelInputErrors(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  items: any[],
  accounts: ReelAccount[],
): Map<string, string> {
  const byHandle = new Map(accounts.map(a => [a.username.toLowerCase(), a]))
  const errors = new Map<string, string>()
  for (const item of items ?? []) {
    if (typeof item?.error !== 'string' || !item.error) continue
    const handle = handleOf(item)
    const account = handle ? byHandle.get(handle) : undefined
    if (!account) continue
    const detail = typeof item.errorDescription === 'string' && item.errorDescription
      ? `${item.error}: ${item.errorDescription}`
      : item.error
    errors.set(account.id, detail.slice(0, 200))
  }
  return errors
}

/** One Apify run for a handful of usernames. Returns the raw dataset items. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function scrapeReelsBatch(usernames: string[]): Promise<any[]> {
  if (!APIFY_TOKEN) throw new Error('APIFY_API_TOKEN is not set')
  if (usernames.length === 0) return []

  // The token travels in a header, not the query string, so it never ends up
  // in a logged URL.
  const res = await fetch(`https://api.apify.com/v2/acts/${REEL_ACTOR}/run-sync-get-dataset-items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${APIFY_TOKEN}` },
    body: JSON.stringify({
      username: usernames,
      resultsLimit: REELS_PER_ACCOUNT,
      onlyPostsNewerThan: REEL_WINDOW,
      skipPinnedPosts: false,
      // Each of these is billed extra and none of it is used here.
      includeSharesCount: false,
      includeTranscript: false,
      includeDownloadedVideo: false,
    }),
    cache: 'no-store',
  })

  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Apify returned ${res.status}: ${body.slice(0, 200)}`)
  }
  const items = await res.json()
  return Array.isArray(items) ? items : []
}

/**
 * Fetch reel views for the given accounts and store them.
 *
 * Stops starting new Apify runs once `deadlineMs` has passed; whatever was not
 * reached is reported as `skipped` so the caller can say so instead of
 * pretending the roster was covered.
 */
export async function scrapeAndSaveReels(
  accounts: ReelAccount[],
  opts: { deadlineMs?: number } = {},
): Promise<{ results: ReelAccountResult[]; skipped: string[]; dailySaved: boolean; dailyError?: string }> {
  const supabase = createServerSupabaseClient()
  const results: ReelAccountResult[] = []
  const skipped: string[] = []
  let dailySaved = true
  let dailyError: string | undefined

  const batches: ReelAccount[][] = []
  for (let i = 0; i < accounts.length; i += BATCH_SIZE) batches.push(accounts.slice(i, i + BATCH_SIZE))

  const runBatch = async (batch: ReelAccount[]) => {
    const fail = (message: string) => {
      for (const a of batch) {
        results.push({ account_id: a.id, username: a.username, status: 'error', reels: 0, views: 0, error: message })
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let items: any[]
    try {
      items = await scrapeReelsBatch(batch.map(a => a.username))
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err))
      return
    }

    const { posts, daily } = buildReelRows(items, batch, new Date().toISOString())
    const inputErrors = reelInputErrors(items, batch)

    if (posts.length > 0) {
      const { error } = await supabase
        .from('social_posts')
        .upsert(posts, { onConflict: 'social_account_id,post_short_code' })
      if (error) {
        fail(error.message)
        return
      }

      // The day table is additive history. If it is missing (migration not run
      // yet) the current totals above are still saved, so this must not fail
      // the run — it is reported instead.
      const { error: dailyErr } = await supabase
        .from('social_post_daily')
        .upsert(daily, { onConflict: 'social_account_id,post_short_code,snap_date' })
      if (dailyErr) {
        dailySaved = false
        dailyError = dailyErr.message
      }
    }

    for (const a of batch) {
      const own = posts.filter(p => p.social_account_id === a.id)
      results.push({
        account_id: a.id,
        username: a.username,
        status: 'ok',
        reels: own.length,
        views: own.reduce((sum, p) => sum + p.video_view_count, 0),
        ...(own.length === 0 && inputErrors.has(a.id) ? { note: inputErrors.get(a.id) } : {}),
      })
    }
  }

  for (let i = 0; i < batches.length; i += CONCURRENCY) {
    if (opts.deadlineMs && Date.now() > opts.deadlineMs) {
      for (const batch of batches.slice(i)) skipped.push(...batch.map(a => a.username))
      break
    }
    await Promise.all(batches.slice(i, i + CONCURRENCY).map(runBatch))
  }

  return { results, skipped, dailySaved, dailyError }
}
