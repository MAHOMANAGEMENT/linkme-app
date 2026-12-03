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

  const auths: Record<string, Record<string, string>> = {
    bearer: { Authorization: `Bearer ${key}` },
    'x-api-key': { 'x-api-key': key },
  }
  const queries = ['', '?range=yesterday', '?range=7d', '?range=30d', '?from=2026-12-01&to=2026-12-02', '?days=2']

  const results: unknown[] = []
  let working: string | null = null

  for (const [authName, headers] of Object.entries(auths)) {
    if (working && working !== authName) break
    for (const query of queries) {
      if (!working && query !== '') continue // find the auth style first
      try {
        const res = await fetch(`${BASE}/api/stats${query}`, { headers, cache: 'no-store' })
        const text = await res.text()
        let body: unknown
        try {
          body = shape(JSON.parse(text))
        } catch {
          body = text.slice(0, 200)
        }
        results.push({ auth: authName, query, status: res.status, bytes: text.length, body })
        if (res.ok && !working) {
          working = authName
        }
      } catch (err) {
        results.push({ auth: authName, query, error: err instanceof Error ? err.message : String(err) })
      }
    }
    // Once an auth style works, run the remaining queries with it.
    if (working === authName) {
      for (const query of queries.slice(1)) {
        try {
          const res = await fetch(`${BASE}/api/stats${query}`, { headers, cache: 'no-store' })
          const text = await res.text()
          let body: unknown
          try {
            body = shape(JSON.parse(text))
          } catch {
            body = text.slice(0, 200)
          }
          results.push({ auth: authName, query, status: res.status, bytes: text.length, body })
        } catch (err) {
          results.push({ auth: authName, query, error: err instanceof Error ? err.message : String(err) })
        }
      }
    }
  }

  return NextResponse.json({ base: BASE, working, results })
}
