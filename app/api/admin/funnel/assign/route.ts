import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase'
import { requireUser, requireSuperAdmin, requireCreatorAccess, guardResponse } from '@/lib/auth'
import { parseOfLink } from '@/lib/funnel'

const SOURCES = new Set(['slt', 'linkhub'])

interface Body {
  source?: unknown
  page_key?: unknown
  social_account_id?: unknown
  ignored?: unknown
  clear?: unknown
}

// POST /api/admin/funnel/assign
//
//   { source, page_key, social_account_id }   this page belongs to that account
//   { source, page_key, ignored: true }       this page is no Instagram account
//   { source, page_key, clear: true }         forget the correction, match automatically again
//
// Assigning needs `input_conversions` on the account's creator. A page whose
// OnlyFans link names a different creator, and a page somebody already put on
// an account of a creator the caller cannot edit, are super-admin only — so
// nobody can pull another team's page onto their own account. Ignoring is
// super-admin only as well.
export async function POST(req: NextRequest) {
  const gate = await requireUser()
  if (!gate.ok) return guardResponse(gate)

  let body: Body
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const source = typeof body.source === 'string' ? body.source : ''
  const pageKey = typeof body.page_key === 'string' ? body.page_key.trim().toLowerCase() : ''
  if (!SOURCES.has(source) || !pageKey || pageKey.length > 300) {
    return NextResponse.json({ error: 'source and page_key are required' }, { status: 400 })
  }

  const supabase = createServerSupabaseClient()

  // What is already on record for this page.
  const [{ data: existing }, { data: page }] = await Promise.all([
    supabase
      .from('link_page_overrides')
      .select('social_account_id, ignored')
      .eq('source', source)
      .eq('page_key', pageKey)
      .maybeSingle(),
    supabase
      .from('link_pages')
      .select('destination_url')
      .eq('source', source)
      .eq('page_key', pageKey)
      .maybeSingle(),
  ])

  async function creatorOfAccount(accountId: string): Promise<string | null> {
    const { data } = await supabase
      .from('social_accounts')
      .select('creator_id')
      .eq('id', accountId)
      .maybeSingle()
    return data?.creator_id ?? null
  }

  // Changing somebody else's correction needs access to that creator too.
  if (existing?.ignored) {
    const admin = await requireSuperAdmin()
    if (!admin.ok) return guardResponse(admin)
  } else if (existing?.social_account_id) {
    const owner = await creatorOfAccount(existing.social_account_id)
    if (owner) {
      const access = await requireCreatorAccess(owner, 'input_conversions')
      if (!access.ok) return guardResponse(access)
    }
  }

  if (body.clear === true) {
    if (!existing) return NextResponse.json({ ok: true, cleared: false })
    const { error } = await supabase
      .from('link_page_overrides')
      .delete()
      .eq('source', source)
      .eq('page_key', pageKey)
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    return NextResponse.json({ ok: true, cleared: true })
  }

  if (body.ignored === true) {
    const admin = await requireSuperAdmin()
    if (!admin.ok) return guardResponse(admin)
    const { error } = await supabase.from('link_page_overrides').upsert(
      {
        source, page_key: pageKey, social_account_id: null, ignored: true,
        updated_by: gate.user.id, updated_at: new Date().toISOString(),
      },
      { onConflict: 'source,page_key' },
    )
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    return NextResponse.json({ ok: true })
  }

  const accountId = typeof body.social_account_id === 'string' ? body.social_account_id : ''
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) {
    return NextResponse.json({ error: 'social_account_id is required' }, { status: 400 })
  }
  const creatorId = await creatorOfAccount(accountId)
  if (!creatorId) return NextResponse.json({ error: 'Account not found' }, { status: 404 })

  const access = await requireCreatorAccess(creatorId, 'input_conversions')
  if (!access.ok) return guardResponse(access)

  // The page's own OnlyFans link says which creator it sends people to.
  const of = parseOfLink(page?.destination_url)
  if (of) {
    const { data: named } = await supabase
      .from('creators')
      .select('id')
      .ilike('of_handle', of.handle)
      .maybeSingle()
    if (named && named.id !== creatorId) {
      const admin = await requireSuperAdmin()
      if (!admin.ok) {
        return NextResponse.json(
          { error: 'This page sends people to a different creator. Ask an admin to assign it.' },
          { status: 403 },
        )
      }
    }
  }

  const { error } = await supabase.from('link_page_overrides').upsert(
    {
      source, page_key: pageKey, social_account_id: accountId, ignored: false,
      updated_by: gate.user.id, updated_at: new Date().toISOString(),
    },
    { onConflict: 'source,page_key' },
  )
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ ok: true })
}
