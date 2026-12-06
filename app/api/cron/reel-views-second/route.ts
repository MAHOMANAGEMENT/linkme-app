import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase'
import { scrapeReelsSecondSource } from '@/lib/reels'
import { verifyCronSecret } from '@/lib/auth'

export const maxDuration = 300

/** Runs of the second actor all start at once and may take 150 s each. */
const TIME_BUDGET_MS = 120_000

const UNREACHABLE = new Set(['removed', 'private'])

// GET /api/cron/reel-views-second — protected by CRON_SECRET.
//
// Ten minutes after reel-views: every account that still has no reel reading
// for today is asked for through the second actor (logged-in sessions), which
// is what reads age-restricted accounts. It used to run at the end of
// reel-views, but the first pass takes ~200 of the 300 seconds a function may
// run, which leaves the second pass no room when its runs are slow.
//
// Safe to run again the same day: it only looks at accounts still without a
// reading, and rows are upserted per reel and day. It is scheduled twice for
// that reason — on a slow morning the actor does not get through every
// account in one run, and the second run asks for the rest.
export async function GET(req: NextRequest) {
  if (!verifyCronSecret(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const startedAt = Date.now()
  const supabase = createServerSupabaseClient()
  const today = new Date().toISOString().slice(0, 10)

  const { data: accounts, error } = await supabase
    .from('social_accounts')
    .select('id, username, status')
    .eq('is_active', true)
    .eq('platform', 'instagram')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const reachable = (accounts ?? []).filter(a => !UNREACHABLE.has(a.status ?? ''))

  // Who already has a reading today. Paged: one row per reel.
  const done = new Set<string>()
  for (let from = 0; ; from += 1000) {
    const { data, error: readErr } = await supabase
      .from('social_post_daily')
      .select('social_account_id')
      .eq('snap_date', today)
      .order('social_account_id')
      .order('post_short_code')
      .range(from, from + 999)
    if (readErr) return NextResponse.json({ error: readErr.message }, { status: 500 })
    for (const row of data || []) done.add(row.social_account_id)
    if (!data || data.length < 1000) break
  }

  const missing = reachable.filter(a => !done.has(a.id))
  const { results, skipped, dailySaved, dailyError } = await scrapeReelsSecondSource(
    missing.map(a => ({ id: a.id, username: a.username })),
    { deadlineMs: startedAt + TIME_BUDGET_MS },
  )

  const summary = {
    accounts: reachable.length,
    alreadyRead: reachable.length - missing.length,
    asked: missing.length,
    withReels: results.filter(r => r.reels > 0).length,
    failed: results.filter(r => (r.note || '').startsWith('second source failed')).length,
    skipped: skipped.length,
    elapsedMs: Date.now() - startedAt,
  }
  console.log('[reel-views-second]', JSON.stringify(summary))
  return NextResponse.json({
    ...summary,
    dailySaved,
    dailyError,
    results: results.map(r => ({ username: r.username, reels: r.reels, views: r.views, note: r.note })),
  })
}
