import { NextRequest, NextResponse } from 'next/server'
import { requireSuperAdmin, guardResponse } from '@/lib/auth'
import { snapshotCreatorLinkTotals } from '@/lib/infloww-sync'

export const maxDuration = 120

// POST /api/admin/infloww/link-totals   { creator_id }
//
// Records all of one creator's Infloww tracking links for today, if today has
// no reading yet. Super-admin only; exists to check the nightly job on one
// creator without waiting for the night.
export async function POST(req: NextRequest) {
  const gate = await requireSuperAdmin()
  if (!gate.ok) return guardResponse(gate)

  const body = await req.json().catch(() => ({}))
  const creatorId = typeof body.creator_id === 'string' ? body.creator_id : ''
  if (!/^[0-9a-f-]{36}$/i.test(creatorId)) {
    return NextResponse.json({ error: 'creator_id is required' }, { status: 400 })
  }

  try {
    return NextResponse.json({ ok: true, ...(await snapshotCreatorLinkTotals(creatorId)) })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Failed' }, { status: 502 })
  }
}
