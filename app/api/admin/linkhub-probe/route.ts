import { NextResponse } from 'next/server'
import { requireSuperAdmin, guardResponse } from '@/lib/auth'

export const maxDuration = 30

const BASE = process.env.LINKHUB_BASE_URL || 'https://links-eight-wheat.vercel.app'

/**
 * The shape of a JSON value without its content: keys, types, array lengths
 * and the first element. Strings are cut short so no bulk data leaves here.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function shape(value: any, depth = 0): unknown {
  if (value === null) return null
  if (Array.isArray(value)) {
    return { _array: value.length, first: depth < 4 && value.length ? shape(value[0], depth + 1) : undefined }
  }
  if (typeof value === 'object') {
    if (depth >= 4) return '{…}'
    return Object.fromEntries(Object.entries(value).slice(0, 40).map(([k, v]) => [k, shape(v, depth + 1)]))
  }
  if (typeof value === 'string') return value.length > 40 ? `${value.slice(0, 40)}…` : value
  return value
}

// GET /api/admin/linkhub-probe — super admin only, temporary.
//
// link-hub's stats API came without documentation. This asks it a few ways
// (how the key is passed, which range parameter it takes) and reports the
// status and the SHAPE of each answer, so lib/linkhub.ts can be written against
// what it really returns. The key is read from the environment and never
// echoed. Remove once the sync is in place.
export async function GET() {
  const gate = await requireSuperAdmin()
  if (!gate.ok) return guardResponse(gate)

  const key = process.env.LINKHUB_API_KEY
  if (!key) return NextResponse.json({ error: 'LINKHUB_API_KEY is not set' }, { status: 500 })

  const queries = ['?range=30d', '?range=60d', '?range=90d', '?range=today', '?from=2026-11-01&to=2026-11-03', '?days=3']
  const results: unknown[] = []
  const working = 'x-api-key /api/stats/pages'

  for (const query of queries) {
    try {
      const res = await fetch(`${BASE}/api/stats/pages${query}`, { headers: { 'x-api-key': key }, cache: 'no-store' })
      const text = await res.text()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let json: any = null
      try {
        json = JSON.parse(text)
      } catch {
        /* not JSON */
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pages: any[] = Array.isArray(json?.pages) ? json.pages : []
      const withDaily = pages.filter(p => Array.isArray(p?.daily) && p.daily.length > 0)
      const sample = withDaily[0]
      results.push({
        query,
        status: res.status,
        bytes: text.length,
        range: json?.range,
        timezone: json?.timezone,
        topKeys: json ? Object.keys(json) : undefined,
        pages: pages.length,
        pagesWithDaily: withDaily.length,
        samplePage: sample ? shape({ ...sample, daily: undefined }) : undefined,
        sampleDailyCount: sample?.daily.length,
        sampleDailyFirst: sample?.daily[0],
        sampleDailyLast: sample?.daily[sample.daily.length - 1],
        err: res.ok ? undefined : text.slice(0, 120),
      })
    } catch (err) {
      results.push({ query, error: err instanceof Error ? err.message : String(err) })
    }
  }

  return NextResponse.json({ base: BASE, working, results })
}
