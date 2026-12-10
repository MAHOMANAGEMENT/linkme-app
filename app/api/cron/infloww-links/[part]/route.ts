import { NextRequest, NextResponse } from 'next/server'
import { verifyCronSecret } from '@/lib/auth'
import { runInflowwLinkPass } from '@/lib/infloww-sync'

export const maxDuration = 300

/** The roster is walked in this many slices, one cron entry each (vercel.json). */
const PARTS = 8

// GET /api/cron/infloww-links/0 … /7 — the nightly tracking-link pass, an
// eighth of the creators per call.
//
// Each call walks its creators' links back to the oldest one known (up to
// 1,500 days on Sundays: 49 requests a creator against Infloww's 60 a minute),
// binds new exact-match links, snapshots the connected ones and records every
// link's counters in infloww_link_totals. The entries are five minutes apart
// so they never share the rate limit.
export async function GET(req: NextRequest, { params }: { params: { part: string } }) {
  if (!verifyCronSecret(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const part = Number(params.part)
  if (!Number.isInteger(part) || part < 0 || part >= PARTS) {
    return NextResponse.json({ error: `part must be 0..${PARTS - 1}` }, { status: 400 })
  }

  const startedAt = Date.now()
  const result = await runInflowwLinkPass(undefined, { part, parts: PARTS })
  const summary = {
    part,
    creatorsChecked: result.creatorsChecked,
    linksSeen: result.linksSeen,
    newlyConnected: result.newlyConnected.length,
    snapshotsWritten: result.snapshotsWritten,
    dailyRowsWritten: result.dailyRowsWritten,
    totalsWritten: result.totalsWritten,
    errors: result.errors.slice(0, 5),
    elapsedMs: Date.now() - startedAt,
  }
  // The response body is not kept anywhere; the log line is how a run is checked.
  console.log('[infloww-links]', JSON.stringify(summary))
  return NextResponse.json({ ...result, part, elapsedMs: summary.elapsedMs })
}
