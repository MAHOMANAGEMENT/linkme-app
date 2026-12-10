import { NextRequest, NextResponse } from 'next/server'
import { requireSuperAdmin, guardResponse } from '@/lib/auth'
import { getInflowwConfig, probeLinks, resolveInflowwCreatorId } from '@/lib/infloww'

export const maxDuration = 120

// POST /api/admin/infloww/link-probe
//   { creator_id, link_type: 'TRACKING' | 'TRIAL', windows: [[startDaysAgo, endDaysAgo], …] }
//
// Asks Infloww for one creator's links of a type in the given creation-time
// windows and reports what came back per window. Read-only, super-admin only.
// It exists to find out why subs stay "not tracked to any link": which links
// the API hands over that the nightly reading does not ask for.
export async function POST(req: NextRequest) {
  const gate = await requireSuperAdmin()
  if (!gate.ok) return guardResponse(gate)

  const body = await req.json().catch(() => ({}))
  const creatorId = typeof body.creator_id === 'string' ? body.creator_id : ''
  const linkType = body.link_type === 'TRIAL' ? 'TRIAL' : 'TRACKING'
  const windows: [number, number][] = Array.isArray(body.windows)
    ? body.windows
        .filter((w: unknown): w is [number, number] => Array.isArray(w) && w.length === 2 && w.every(n => Number.isFinite(n)))
        .slice(0, 12)
    : []
  if (!/^[0-9a-f-]{36}$/i.test(creatorId) || windows.length === 0) {
    return NextResponse.json({ error: 'creator_id and windows are required' }, { status: 400 })
  }

  try {
    const cfg = await getInflowwConfig()
    const inflowwCreatorId = await resolveInflowwCreatorId(creatorId, cfg)
    if (!inflowwCreatorId) return NextResponse.json({ error: 'Creator is not matched to an Infloww account' }, { status: 400 })

    const results = []
    for (const [start, end] of windows) {
      try {
        const links = await probeLinks(cfg, inflowwCreatorId, linkType, start, end)
        results.push({
          window: [start, end],
          links: links.length,
          subs: links.reduce((s, l) => s + l.subCount, 0),
          top: links.sort((a, b) => b.subCount - a.subCount).slice(0, 6)
            .map(l => ({ name: l.name, code: l.code, subs: l.subCount, clicks: l.clickCount, created: l.createdTime?.slice(0, 10) ?? null })),
        })
      } catch (err) {
        results.push({ window: [start, end], error: err instanceof Error ? err.message : 'failed' })
      }
    }
    return NextResponse.json({ link_type: linkType, results })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Failed' }, { status: 502 })
  }
}
