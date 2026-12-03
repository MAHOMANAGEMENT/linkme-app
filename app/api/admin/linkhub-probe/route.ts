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
    'x-api-key': { 'x-api-key': key },
    bearer: { Authorization: `Bearer ${key}` },
    'authorization-raw': { Authorization: key },
    'api-key': { 'api-key': key },
    apikey: { apikey: key },
    'x-linkhub-key': { 'x-linkhub-key': key },
    'x-api-token': { 'x-api-token': key },
  }
  const paths = ['/api/stats', '/api/stats/pages', '/api/admin/stats', '/api/admin/pages']
  const queries = ['', '?range=yesterday', '?range=30d']

  const results: unknown[] = []
  let working: string | null = null

  const ask = async (path: string, authName: string, query: string) => {
    try {
      const res = await fetch(`${BASE}${path}${query}`, { headers: auths[authName], cache: 'no-store' })
      const text = await res.text()
      let body: unknown
      try {
        body = shape(JSON.parse(text))
      } catch {
        body = text.slice(0, 120)
      }
      results.push({ path, auth: authName, query, status: res.status, bytes: text.length, body: res.ok ? body : undefined, err: res.ok ? undefined : body })
      return res.ok
    } catch (err) {
      results.push({ path, auth: authName, query, error: err instanceof Error ? err.message : String(err) })
      return false
    }
  }

  // Which header and path does the key open?
  for (const path of paths) {
    for (const authName of Object.keys(auths)) {
      if (await ask(path, authName, '')) {
        working = working ?? `${authName} ${path}`
        // Then see what the range parameter does on that path.
        for (const query of queries.slice(1)) await ask(path, authName, query)
        break
      }
    }
  }

  return NextResponse.json({ base: BASE, working, results })
}
