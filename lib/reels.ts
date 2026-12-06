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
 * Second source. Instagram hands age-restricted and "sensitive" accounts' reels
 * only to logged-in adults, so the official scraper — which browses logged out
 * — gets an empty list for them (about a third of our roster). Accounts that
 * came back empty are asked for again through a community actor that browses
 * with its own logged-in sessions (REEL_FALLBACK_ACTOR). It returns posts of
 * every kind; only those with a view count are kept, so an account that posts
 * carousels still has no views — carousels have none.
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

/**
 * The actor asked for accounts the first one could not read. `off` disables
 * the second pass. Billed per post returned and per account scanned.
 */
export const REEL_FALLBACK_ACTOR = process.env.APIFY_REEL_FALLBACK_ACTOR ?? 'intropix~instagram-posts-reels-scraper'

/** Days of posts the second pass asks for — the same week as REEL_WINDOW. */
const FALLBACK_WINDOW_DAYS = 7

/**
 * Posts asked for per account in the second pass. Higher than REELS_PER_ACCOUNT
 * because this actor returns photos and carousels too: an account that posts
 * two carousels a day pushed its only reel of the week past the twelfth post.
 */
export const FALLBACK_POSTS_PER_ACCOUNT = Number(process.env.REEL_FALLBACK_POSTS) || 30

/** An Apify run of the second actor is cut off after this long (it can hang). */
const FALLBACK_TIMEOUT_SECS = 150

/** Usernames per run of the second actor — small, because a run that is cut
 *  off loses its whole batch for the day. */
const FALLBACK_BATCH_SIZE = 3

/** Runs of the second actor in flight at once. All of them, in practice: the
 *  second pass starts late in the cron's window and has no time for rounds. */
const FALLBACK_CONCURRENCY = 24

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
  /** Set when the views came from the second actor (logged-in sessions). */
  source?: 'fallback'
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

/**
 * One item of the second actor, reshaped into the first actor's field names so
 * buildReelRows can take both. Pure.
 *
 * Its fields: `username`, `shortcode`, `post_type` (reel | image | carousel),
 * `taken_at`, `like_count`, `comment_count`, `view_count` (null for anything
 * that is not a video — "not available", not zero).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function fromFallbackItem(item: any): Record<string, unknown> {
  let taken: unknown = item?.taken_at
  // "2026-12-03 17:03:28 UTC" → ISO; numbers and ISO strings pass through.
  if (typeof taken === 'string') {
    const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?\s*(?:UTC|Z)?$/.exec(taken.trim())
    if (m) taken = `${m[1]}T${m[2]}Z`
  }
  const cover = Array.isArray(item?.media) ? item.media[0]?.cover_url || item.media[0]?.media_url : null
  return {
    shortCode: typeof item?.shortcode === 'string' ? item.shortcode : '',
    ownerUsername: typeof item?.username === 'string' ? item.username : '',
    videoPlayCount: typeof item?.view_count === 'number' ? item.view_count : null,
    likesCount: item?.like_count,
    commentsCount: item?.comment_count,
    timestamp: taken,
    type: item?.post_type === 'reel' ? 'Video' : item?.post_type,
    caption: item?.caption,
    displayUrl: typeof cover === 'string' ? cover : null,
  }
}

/** `2026-12-04T05:10:00Z` minus n days, as the YYYY-MM-DD the second actor takes. */
export function fallbackSinceDate(nowIso: string, days = FALLBACK_WINDOW_DAYS): string {
  return new Date(Date.parse(nowIso) - days * 86_400_000).toISOString().slice(0, 10)
}

/** Run states after which nothing more will be written to the dataset. */
const RUN_OVER = new Set(['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED'])

/**
 * One run of the second actor. Returns its items in the first actor's shape.
 *
 * The run is started, waited for, and its dataset read — whatever state it
 * ended in. On a slow morning this actor stops itself shortly before its time
 * limit and reports the run as FAILED although it delivered (and billed) most
 * of the posts; the one-call `run-sync-get-dataset-items` answers such a run
 * with an error, and on 6 Dec that threw away every reading of the day.
 * Accounts the run did not get to simply have no items and are asked for again
 * by the next run of the job.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function scrapeReelsFallbackBatch(usernames: string[], nowIso: string): Promise<any[]> {
  if (!APIFY_TOKEN) throw new Error('APIFY_API_TOKEN is not set')
  if (usernames.length === 0) return []
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${APIFY_TOKEN}` }

  const started = await fetch(
    `https://api.apify.com/v2/acts/${REEL_FALLBACK_ACTOR}/runs?timeout=${FALLBACK_TIMEOUT_SECS}&waitForFinish=60`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        usernames,
        maxPostsPerAccount: FALLBACK_POSTS_PER_ACCOUNT,
        sinceDate: fallbackSinceDate(nowIso),
        includeViews: true,
        // Reels kept off the profile grid (Reels tab only) are left out by
        // default — for some accounts that is every reel they post.
        includeOffGridReels: true,
        // No media filter on purpose: with `video` the actor kept paging
        // through an account that only posts carousels and never returned.
      }),
      cache: 'no-store',
    },
  )
  if (!started.ok) {
    const body = await started.text().catch(() => '')
    throw new Error(`Apify returned ${started.status}: ${body.slice(0, 200)}`)
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let run: any = (await started.json())?.data
  if (!run?.id) throw new Error('Apify started no run')

  // Apify ends the run at FALLBACK_TIMEOUT_SECS; a little longer for it to settle.
  const giveUpAt = Date.now() + (FALLBACK_TIMEOUT_SECS + 15) * 1000
  while (!RUN_OVER.has(run.status) && Date.now() < giveUpAt) {
    const res = await fetch(`https://api.apify.com/v2/actor-runs/${run.id}?waitForFinish=30`, { headers, cache: 'no-store' })
    if (res.ok) run = (await res.json())?.data ?? run
    else await new Promise(resolve => setTimeout(resolve, 3000))
  }

  const res = await fetch(
    `https://api.apify.com/v2/datasets/${run.defaultDatasetId}/items?clean=true&format=json`,
    { headers, cache: 'no-store' },
  )
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Apify returned ${res.status} for the results (run ${run.status}): ${body.slice(0, 160)}`)
  }
  const items = await res.json()
  return Array.isArray(items) ? items.map(fromFallbackItem) : []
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
  opts: { deadlineMs?: number; secondSource?: boolean } = {},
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

  // Second pass: accounts the first actor read nothing for. The nightly job
  // leaves it to its own cron (see scrapeReelsSecondSource) — both passes do
  // not fit into one function's time limit.
  if (opts.secondSource !== false) {
    const byId = new Map(accounts.map(a => [a.id, a]))
    const empty = results
      .filter(r => r.status === 'ok' && r.reels === 0)
      .map(r => byId.get(r.account_id))
      .filter((a): a is ReelAccount => !!a)
    const second = await scrapeReelsSecondSource(empty, { deadlineMs: opts.deadlineMs })
    for (const r2 of second.results) {
      const r = results.find(x => x.account_id === r2.account_id)
      if (!r) continue
      if (r2.reels > 0) {
        r.reels = r2.reels; r.views = r2.views; r.source = 'fallback'; delete r.note
      } else if (r2.note) {
        r.note = r2.note
      }
    }
    skipped.push(...second.skipped)
    if (!second.dailySaved) { dailySaved = false; dailyError = second.dailyError }
  }

  return { results, skipped, dailySaved, dailyError }
}

/**
 * Reel views through the second actor (logged-in sessions), for accounts the
 * first one reads nothing for — Instagram hides an age-restricted account's
 * reels from logged-out visitors.
 *
 * All runs start together: each may take FALLBACK_TIMEOUT_SECS, so there is no
 * time for rounds. A failed run never makes an account an error; it stays
 * without views and says why in `note`.
 */
export async function scrapeReelsSecondSource(
  accounts: ReelAccount[],
  opts: { deadlineMs?: number } = {},
): Promise<{ results: ReelAccountResult[]; skipped: string[]; dailySaved: boolean; dailyError?: string }> {
  const results: ReelAccountResult[] = accounts.map(a => ({
    account_id: a.id, username: a.username, status: 'ok', reels: 0, views: 0,
  }))
  const skipped: string[] = []
  let dailySaved = true
  let dailyError: string | undefined
  if (accounts.length === 0 || !REEL_FALLBACK_ACTOR || REEL_FALLBACK_ACTOR === 'off') {
    return { results, skipped, dailySaved }
  }
  const supabase = createServerSupabaseClient()

  const runFallback = async (batch: ReelAccount[]) => {
    const nowIso = new Date().toISOString()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let items: any[]
    try {
      items = await scrapeReelsFallbackBatch(batch.map(a => a.username), nowIso)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      for (const a of batch) {
        const r = results.find(x => x.account_id === a.id)
        if (r) r.note = `second source failed: ${message}`.slice(0, 200)
      }
      return
    }
    const { posts, daily } = buildReelRows(items, batch, nowIso)
    // Say why an account stays empty: read, but nothing in it carries views.
    for (const a of batch) {
      if (posts.some(p => p.social_account_id === a.id)) continue
      const seen = items.filter(i => handleOf(i) === a.username.toLowerCase()).length
      const r = results.find(x => x.account_id === a.id)
      if (r && seen > 0) r.note = `${seen} posts in the last ${FALLBACK_WINDOW_DAYS} days, none of them a reel`
    }
    if (posts.length === 0) return
    const { error } = await supabase
      .from('social_posts')
      .upsert(posts, { onConflict: 'social_account_id,post_short_code' })
    if (error) return
    const { error: dailyErr } = await supabase
      .from('social_post_daily')
      .upsert(daily, { onConflict: 'social_account_id,post_short_code,snap_date' })
    if (dailyErr) {
      dailySaved = false
      dailyError = dailyErr.message
    }
    for (const a of batch) {
      const own = posts.filter(p => p.social_account_id === a.id)
      const r = results.find(x => x.account_id === a.id)
      if (!r || own.length === 0) continue
      r.reels = own.length
      r.views = own.reduce((sum, p) => sum + p.video_view_count, 0)
      r.source = 'fallback'
      delete r.note
    }
  }

  const batches: ReelAccount[][] = []
  for (let i = 0; i < accounts.length; i += FALLBACK_BATCH_SIZE) batches.push(accounts.slice(i, i + FALLBACK_BATCH_SIZE))
  for (let i = 0; i < batches.length; i += FALLBACK_CONCURRENCY) {
    // Do not start a run that cannot finish — and say which accounts were left out.
    if (opts.deadlineMs && Date.now() > opts.deadlineMs) {
      for (const batch of batches.slice(i)) skipped.push(...batch.map(a => a.username))
      break
    }
    await Promise.all(batches.slice(i, i + FALLBACK_CONCURRENCY).map(runFallback))
  }
  return { results, skipped, dailySaved, dailyError }
}
