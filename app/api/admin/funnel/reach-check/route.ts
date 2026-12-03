import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase'
import { requireCreatorAccess, guardResponse } from '@/lib/auth'

const ANSWERS = new Set(['yes', 'no', 'unknown'])

// POST /api/admin/funnel/reach-check   { social_account_id, since, answer }
//
// The answer to "is this account shadowbanned?" for a drop that began on
// `since`: yes · no (other cause) · unknown (will check). Anyone who may see
// the account's creator may answer; the answer is kept with their name.
export async function POST(req: NextRequest) {
  let body: { social_account_id?: unknown; since?: unknown; answer?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const accountId = typeof body.social_account_id === 'string' ? body.social_account_id : ''
  const since = typeof body.since === 'string' ? body.since : ''
  const answer = typeof body.answer === 'string' ? body.answer : ''
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) {
    return NextResponse.json({ error: 'social_account_id is required' }, { status: 400 })
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || Number.isNaN(Date.parse(`${since}T00:00:00Z`))) {
    return NextResponse.json({ error: 'since must be a day (YYYY-MM-DD)' }, { status: 400 })
  }
  if (!ANSWERS.has(answer)) {
    return NextResponse.json({ error: 'answer must be yes, no or unknown' }, { status: 400 })
  }

  const supabase = createServerSupabaseClient()
  const { data: account } = await supabase
    .from('social_accounts')
    .select('creator_id')
    .eq('id', accountId)
    .maybeSingle()
  // Same answer for "does not exist" and "not yours", so ids cannot be probed.
  if (!account) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const gate = await requireCreatorAccess(account.creator_id)
  if (!gate.ok) return guardResponse(gate)

  const { error } = await supabase.from('reach_drop_checks').upsert(
    {
      social_account_id: accountId,
      since,
      answer,
      answered_by: gate.user.id,
      answered_by_name: gate.user.display_name || null,
      answered_at: new Date().toISOString(),
    },
    { onConflict: 'social_account_id,since' },
  )
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ ok: true })
}
