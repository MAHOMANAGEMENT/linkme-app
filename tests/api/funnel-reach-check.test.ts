import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const ACCOUNT = '11111111-1111-4111-8111-111111111111'

const mock = vi.hoisted(() => ({ allowed: true, exists: true, upsert: vi.fn() }))

vi.mock('@/lib/auth', () => ({
  requireCreatorAccess: async () =>
    mock.allowed
      ? { ok: true, user: { id: 'user', display_name: 'Felix', is_super_admin: false } }
      : { ok: false, status: 403, error: 'Forbidden' },
  guardResponse: (r: any) => NextResponse.json({ error: r.error }, { status: r.status }),
}))

vi.mock('@/lib/supabase', () => ({
  createServerSupabaseClient: () => ({
    from: () => {
      const q: any = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: mock.exists ? { creator_id: 'c-lily' } : null, error: null }),
        upsert: async (...args: any[]) => { mock.upsert(...args); return { error: null } },
      }
      return q
    },
  }),
}))

import { POST } from '@/app/api/admin/funnel/reach-check/route'

const post = (body: any) => POST(new NextRequest('http://localhost/api/admin/funnel/reach-check', {
  method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
}))

beforeEach(() => { vi.clearAllMocks(); mock.allowed = true; mock.exists = true })

describe('POST /api/admin/funnel/reach-check', () => {
  it('saves the answer with the name of who gave it', async () => {
    const res = await post({ social_account_id: ACCOUNT, since: '2026-11-30', answer: 'no' })
    expect(res.status).toBe(200)
    expect(mock.upsert.mock.calls[0][0]).toMatchObject({
      social_account_id: ACCOUNT, since: '2026-11-30', answer: 'no', answered_by: 'user', answered_by_name: 'Felix',
    })
    expect(mock.upsert.mock.calls[0][1]).toEqual({ onConflict: 'social_account_id,since' })
  })

  it('refuses accounts of creators the caller cannot see, and unknown accounts alike', async () => {
    mock.allowed = false
    expect((await post({ social_account_id: ACCOUNT, since: '2026-11-30', answer: 'yes' })).status).toBe(403)
    mock.allowed = true
    mock.exists = false
    expect((await post({ social_account_id: ACCOUNT, since: '2026-11-30', answer: 'yes' })).status).toBe(403)
    expect(mock.upsert).not.toHaveBeenCalled()
  })

  it.each([
    [{ social_account_id: 'x', since: '2026-11-30', answer: 'yes' }],
    [{ social_account_id: ACCOUNT, since: '30.11.2026', answer: 'yes' }],
    [{ social_account_id: ACCOUNT, since: '2026-11-30', answer: 'maybe' }],
  ])('rejects %j', async body => {
    expect((await post(body)).status).toBe(400)
    expect(mock.upsert).not.toHaveBeenCalled()
  })
})
