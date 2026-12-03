import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase'
import { requireSuperAdmin, guardResponse } from '@/lib/auth'

// POST /api/admin/funnel/manager   { social_account_id, manager }
//
// Who looks after an Instagram account. Super-admin only. An empty name
// removes the manager.
export async function POST(req: NextRequest) {
  const gate = await requireSuperAdmin()
  if (!gate.ok) return guardResponse(gate)

  let body: { social_account_id?: unknown; manager?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const accountId = typeof body.social_account_id === 'string' ? body.social_account_id : ''
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) {
    return NextResponse.json({ error: 'social_account_id is required' }, { status: 400 })
  }
  const raw = typeof body.manager === 'string' ? body.manager.trim().replace(/\s+/g, ' ') : ''
  if (raw.length > 60) return NextResponse.json({ error: 'Name is too long' }, { status: 400 })

  const supabase = createServerSupabaseClient()
  const { data, error } = await supabase
    .from('social_accounts')
    .update({ manager: raw || null })
    .eq('id', accountId)
    .select('id, manager')
    .maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  if (!data) return NextResponse.json({ error: 'Account not found' }, { status: 404 })
  return NextResponse.json({ ok: true, manager: data.manager })
}
