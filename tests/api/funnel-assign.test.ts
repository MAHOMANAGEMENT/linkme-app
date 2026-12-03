import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const ACCOUNT = '11111111-1111-4111-8111-111111111111'
const OTHER_ACCOUNT = '22222222-2222-4222-8222-222222222222'

const mock = vi.hoisted(() => ({
  superAdmin: false,
  /** Creators the caller may edit. */
  editable: new Set<string>(),
  override: null as null | { social_account_id: string | null; ignored: boolean },
  destination: null as string | null,
  accounts: {} as Record<string, string>,
  creatorByHandle: {} as Record<string, string>,
  upsert: vi.fn(),
  remove: vi.fn(),
}))

vi.mock('@/lib/auth', () => {
  const user = { id: 'user', is_super_admin: false }
  const forbidden = { ok: false, status: 403, error: 'Forbidden' }
  return {
    requireUser: async () => ({ ok: true, user }),
    requireSuperAdmin: async () => (mock.superAdmin ? { ok: true, user } : forbidden),
    requireCreatorAccess: async (creatorId: string) =>
      mock.superAdmin || mock.editable.has(creatorId) ? { ok: true, user } : forbidden,
    guardResponse: (r: any) => NextResponse.json({ error: r.error }, { status: r.status }),
  }
})

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => ({
    from: (table: string) => {
      const filters: Record<string, string> = {}
      const q: any = {
        select: () => q,
        eq: (k: string, v: string) => { filters[k] = v; return q },
        ilike: (k: string, v: string) => { filters[k] = v; return q },
        maybeSingle: async () => {
          if (table === 'link_page_overrides') return { data: mock.override, error: null }
          if (table === 'link_pages') return { data: mock.destination ? { destination_url: mock.destination } : null, error: null }
          if (table === 'social_accounts') {
            const creator_id = mock.accounts[filters.id]
            return { data: creator_id ? { creator_id } : null, error: null }
          }
          if (table === 'creators') {
            const id = mock.creatorByHandle[filters.of_handle]
            return { data: id ? { id } : null, error: null }
          }
          return { data: null, error: null }
        },
        upsert: async (...args: any[]) => { mock.upsert(...args); return { error: null } },
        delete: () => { mock.remove(); return { eq: () => ({ eq: async () => ({ error: null }) }) } },
      }
      return q
    },
  }),
}))

import { POST } from '@/app/api/admin/funnel/assign/route'

const post = (body: any) => POST(new NextRequest('http://localhost/api/admin/funnel/assign', {
  method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
}))
const page = { source: 'linkhub', page_key: 'ohitsliily.com/lilybrown' }

beforeEach(() => {
  vi.clearAllMocks()
  mock.superAdmin = false
  mock.editable = new Set(['c-lily'])
  mock.override = null
  mock.destination = 'https://onlyfans.com/lilyybrown/c99'
  mock.accounts = { [ACCOUNT]: 'c-lily', [OTHER_ACCOUNT]: 'c-sophia' }
  mock.creatorByHandle = { lilyybrown: 'c-lily' }
})

describe('POST /api/admin/funnel/assign', () => {
  it('lets a manager put a page on an account of their own creator', async () => {
    const res = await post({ ...page, social_account_id: ACCOUNT })
    expect(res.status).toBe(200)
    expect(mock.upsert.mock.calls[0][0]).toMatchObject({ ...page, social_account_id: ACCOUNT, ignored: false, updated_by: 'user' })
  })

  it('refuses an account of a creator the caller cannot edit', async () => {
    mock.editable = new Set(['c-lily'])
    const res = await post({ ...page, social_account_id: OTHER_ACCOUNT })
    expect(res.status).toBe(403)
    expect(mock.upsert).not.toHaveBeenCalled()
  })

  it('refuses to pull a page that sends to another creator, unless super-admin', async () => {
    mock.editable = new Set(['c-lily', 'c-sophia'])
    expect((await post({ ...page, social_account_id: OTHER_ACCOUNT })).status).toBe(403)
    expect(mock.upsert).not.toHaveBeenCalled()
    mock.superAdmin = true
    expect((await post({ ...page, social_account_id: OTHER_ACCOUNT })).status).toBe(200)
  })

  it('refuses to change a correction that belongs to another team', async () => {
    mock.override = { social_account_id: OTHER_ACCOUNT, ignored: false }
    expect((await post({ ...page, social_account_id: ACCOUNT })).status).toBe(403)
    expect((await post({ ...page, clear: true })).status).toBe(403)
    expect(mock.upsert).not.toHaveBeenCalled()
    expect(mock.remove).not.toHaveBeenCalled()
  })

  it('keeps ignoring a page to super-admins', async () => {
    expect((await post({ ...page, ignored: true })).status).toBe(403)
    mock.superAdmin = true
    expect((await post({ ...page, ignored: true })).status).toBe(200)
    expect(mock.upsert.mock.calls[0][0]).toMatchObject({ social_account_id: null, ignored: true })
  })

  it('clears a correction back to automatic matching', async () => {
    mock.override = { social_account_id: ACCOUNT, ignored: false }
    const res = await post({ ...page, clear: true })
    expect(res.status).toBe(200)
    expect(mock.remove).toHaveBeenCalledTimes(1)
  })

  it.each([
    [{ source: 'other', page_key: 'x' }],
    [{ source: 'linkhub', page_key: '' }],
    [{ source: 'linkhub', page_key: 'x', social_account_id: 'not-a-uuid' }],
    [{ source: 'linkhub', page_key: 'x', social_account_id: '33333333-3333-4333-8333-333333333333' }],
  ])('rejects %j before writing', async body => {
    const res = await post(body)
    expect([400, 404]).toContain(res.status)
    expect(mock.upsert).not.toHaveBeenCalled()
  })
})
