import { NextRequest, NextResponse } from 'next/server'
import { requireUser, guardResponse, getUserPermissions } from '@/lib/auth'
import { loadFunnel, FUNNEL_DEFAULT_DAYS } from '@/lib/funnel'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// GET /api/admin/funnel?days=15[&creator=<id>]
//
// Reel views → link page visitors → clicks → subs, per account per day, for
// the last `days` complete days. Scoped to the creators the user may see.
export async function GET(req: NextRequest) {
  const gate = await requireUser()
  if (!gate.ok) return guardResponse(gate)

  let visibleCreatorIds: string[] | null = null
  if (!gate.user.is_super_admin) {
    const perms = await getUserPermissions(gate.user.id)
    if (!perms.grantAllCreators) visibleCreatorIds = perms.visibleCreatorIds
  }

  // ?creator=<id> narrows everything to one creator (the Conversions page's
  // creator table), which also keeps a long range cheap.
  const creator = req.nextUrl.searchParams.get('creator')
  if (creator) {
    if (!/^[0-9a-f-]{36}$/i.test(creator)) {
      return NextResponse.json({ error: 'Invalid creator' }, { status: 400 })
    }
    if (visibleCreatorIds !== null && !visibleCreatorIds.includes(creator)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    visibleCreatorIds = [creator]
  }

  const raw = Number(req.nextUrl.searchParams.get('days'))
  const days = Number.isFinite(raw) && raw > 0 ? raw : FUNNEL_DEFAULT_DAYS

  try {
    const data = await loadFunnel({ days, visibleCreatorIds })
    return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Could not load the funnel' },
      { status: 500 },
    )
  }
}
