import { NextRequest, NextResponse } from 'next/server'
import { syncSltTraffic } from '@/lib/slt'
import { verifyCronSecret } from '@/lib/auth'

export const maxDuration = 60

// GET /api/cron/slt-traffic — protected by CRON_SECRET.
//
// Once a day: read link page visitors and clicking visitors per page per day
// from slt.bio (see lib/slt.ts) into link_page_daily. The first run backfills
// the 60 days SLT keeps.
export async function GET(req: NextRequest) {
  if (!verifyCronSecret(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const startedAt = Date.now()
  try {
    const result = await syncSltTraffic()
    return NextResponse.json({
      message: `SLT traffic: ${result.rows} page-days for ${result.pages} pages`,
      ...result,
      elapsedMs: Date.now() - startedAt,
    })
  } catch (err) {
    // A 500 makes a failed sync visible in Vercel's cron view instead of
    // looking like a quiet success.
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err), elapsedMs: Date.now() - startedAt },
      { status: 500 },
    )
  }
}
