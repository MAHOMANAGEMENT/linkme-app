import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase'
import { scrapeAndSaveReels } from '@/lib/reels'
import { verifyCronSecret } from '@/lib/auth'

// Each Apify run is synchronous, so take the longest window Vercel allows.
export const maxDuration = 300

/** Stop starting new Apify runs once this much of the window is gone. */
const TIME_BUDGET_MS = 200_000

/**
 * Statuses the profile scrape records for accounts Instagram does not serve.
 * Asking for their reels returns nothing and still costs a request.
 */
const UNREACHABLE = new Set(['removed', 'private', 'restricted'])

// GET /api/cron/reel-views — protected by CRON_SECRET.
//
// Once a day: fetch the view counts of each reachable account's recent reels
// (see lib/reels.ts for why the profile scrape cannot do this) and store both
// the current totals and one row per reel per day.
export async function GET(req: NextRequest) {
  if (!verifyCronSecret(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const startedAt = Date.now()
  const supabase = createServerSupabaseClient()

  const { data: accounts, error } = await supabase
    .from('social_accounts')
    .select('id, username, status')
    .eq('is_active', true)
    .eq('platform', 'instagram')

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const reachable = (accounts ?? []).filter(a => !UNREACHABLE.has(a.status ?? ''))
  if (reachable.length === 0) {
    return NextResponse.json({ message: 'No reachable Instagram accounts', results: [] })
  }

  const { results, skipped, dailySaved, dailyError } = await scrapeAndSaveReels(
    reachable.map(a => ({ id: a.id, username: a.username })),
    // The second source has its own cron ten minutes later (reel-views-second):
    // this pass alone takes most of the window.
    { deadlineMs: startedAt + TIME_BUDGET_MS, secondSource: false },
  )

  const errors = results.filter(r => r.status === 'error')
  // The response body is not kept anywhere; the log line is how a run is checked.
  console.log('[reel-views]', JSON.stringify({
    accounts: reachable.length,
    withReels: results.filter(r => r.reels > 0).length,
    viaSecondSource: results.filter(r => r.source === 'fallback').length,
    errors: errors.length,
    skipped: skipped.length,
    elapsedMs: Date.now() - startedAt,
  }))
  // Accounts Apify could not read at all (typically age-restricted): the run
  // succeeded, but their views have to come from somewhere else.
  const unreadable = results.filter(r => r.note).map(r => r.username)
  return NextResponse.json({
    message: `Reel views for ${results.length - errors.length} of ${reachable.length} accounts`,
    accounts: reachable.length,
    reels: results.reduce((sum, r) => sum + r.reels, 0),
    errors: errors.length,
    unreadable,
    skipped,
    dailySaved,
    dailyError,
    elapsedMs: Date.now() - startedAt,
    viaSecondSource: results.filter(r => r.source === 'fallback').length,
    results: results.map(r => ({ username: r.username, status: r.status, reels: r.reels, views: r.views, source: r.source, error: r.error, note: r.note })),
  })
}
