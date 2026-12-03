import { NextRequest, NextResponse } from 'next/server'
import { syncLinkhubTraffic } from '@/lib/linkhub'
import { verifyCronSecret } from '@/lib/auth'

export const maxDuration = 60

// GET /api/cron/linkhub-traffic — protected by CRON_SECRET.
//
// Once a day: read visitors and clicks per link page per day from link-hub
// (see lib/linkhub.ts) into link_pages and link_page_daily.
export async function GET(req: NextRequest) {
  if (!verifyCronSecret(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const startedAt = Date.now()
  try {
    const result = await syncLinkhubTraffic()
    return NextResponse.json({
      message: `link-hub traffic: ${result.rows} page-days for ${result.pages} pages`,
      ...result,
      elapsedMs: Date.now() - startedAt,
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err), elapsedMs: Date.now() - startedAt },
      { status: 500 },
    )
  }
}
