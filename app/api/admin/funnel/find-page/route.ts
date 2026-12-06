import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase'
import { requireUser, guardResponse } from '@/lib/auth'
import { normalizePageUrl, pageLookupKeys } from '@/lib/funnel-find'
import { resolvePageOwners, pageRef, type FunnelAccountRow, type FunnelLinkRow, type FunnelCreatorRow, type PageOverrideRow } from '@/lib/funnel'

interface Found {
  source: string
  page_key: string
  url: string | null
  destination_url: string | null
  /** Visitors over the last 30 days, 0 when the page had none. */
  visitors: number
  /** The account somebody already put this page on by hand, if any. */
  assigned_to: string | null
  ignored: boolean
  /** The account the page counts for right now, however that came about. */
  counts_for: string | null
  /** How: by hand, by its OnlyFans link, or by being called like the account. */
  counts_by: 'manual' | 'code' | 'name' | null
}

// POST /api/admin/funnel/find-page   { url }
//
// The funnel page lists a link page under "without an account" only when it
// had visitors in the loaded days AND its OnlyFans link points at a creator the
// viewer may see. A page that is new, quiet, or whose destination names no
// creator never shows up there for a manager — so they could not assign it.
// This looks one page up by its exact address instead, so it can be assigned
// with /api/admin/funnel/assign (which keeps its own rules about whose page it is).
//
// Exact match only: it answers "is this address known", never "what is there".
export async function POST(req: NextRequest) {
  const gate = await requireUser()
  if (!gate.ok) return guardResponse(gate)

  const body = await req.json().catch(() => ({}))
  const wanted = normalizePageUrl(typeof body.url === 'string' ? body.url : '')
  if (!wanted) return NextResponse.json({ error: 'Paste the address of the link page' }, { status: 400 })

  const supabase = createServerSupabaseClient()
  const keys = pageLookupKeys(wanted)

  const found = new Map<string, Found>()
  const put = (source: string, page_key: string, url: string | null, destination_url: string | null) => {
    const ref = `${source}:${page_key}`
    if (!found.has(ref)) found.set(ref, { source, page_key, url, destination_url, visitors: 0, assigned_to: null, ignored: false, counts_for: null, counts_by: null })
  }

  // link-hub pages are stored under `domain/path`.
  const { data: hub } = await supabase
    .from('link_pages')
    .select('source, page_key, url, destination_url')
    .in('page_key', keys.linkhub)
  for (const p of hub || []) put(p.source, p.page_key, p.url, p.destination_url)

  // SLT pages exist only as daily rows, under their slug.
  if (keys.slt) {
    const { data: slt } = await supabase
      .from('link_page_daily')
      .select('page_key')
      .eq('source', 'slt')
      .eq('page_key', keys.slt)
      .limit(1)
    // The pasted address is kept: SLT serves a page on several domains.
    if (slt && slt.length > 0) put('slt', keys.slt, null, null)
  }

  if (found.size === 0) {
    return NextResponse.json({ pages: [], looked_for: wanted, tried_slt_slug: keys.slt })
  }

  const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)
  for (const page of Array.from(found.values())) {
    const [{ data: days }, { data: override }] = await Promise.all([
      supabase
        .from('link_page_daily')
        .select('visitors')
        .eq('source', page.source)
        .eq('page_key', page.page_key)
        .gte('day', since),
      supabase
        .from('link_page_overrides')
        .select('social_account_id, ignored')
        .eq('source', page.source)
        .eq('page_key', page.page_key)
        .maybeSingle(),
    ])
    page.visitors = (days || []).reduce((s, d) => s + (Number(d.visitors) || 0), 0)
    page.ignored = Boolean(override?.ignored)
    if (override?.social_account_id) {
      const { data: acc } = await supabase
        .from('social_accounts')
        .select('username')
        .eq('id', override.social_account_id)
        .maybeSingle()
      page.assigned_to = acc?.username ?? null
    }
  }

  // Most pages already count for an account without anybody assigning them —
  // by their OnlyFans link or by being called like the account. Say so, or the
  // person looking would assign what is already in place.
  try {
    const [accountsRes, linksRes, creatorsRes, overridesRes] = await Promise.all([
      supabase.from('social_accounts').select('id, creator_id, platform, username, status').eq('is_active', true),
      supabase.from('tracking_links').select('id, creator_id, social_account_id, label, infloww_link_id, infloww_code').eq('is_active', true),
      supabase.from('creators').select('id, display_name, of_handle').eq('is_active', true),
      supabase.from('link_page_overrides').select('source, page_key, social_account_id, ignored'),
    ])
    const accounts = ((accountsRes.data || []) as Omit<FunnelAccountRow, 'manager'>[]).map(a => ({ ...a, manager: null }))
    const owners = resolvePageOwners({
      pages: Array.from(found.values()).map(p => ({
        source: p.source, page_key: p.page_key, slug: null, url: p.url, destination_url: p.destination_url,
      })),
      accounts,
      links: (linksRes.data || []) as FunnelLinkRow[],
      creators: (creatorsRes.data || []) as FunnelCreatorRow[],
      overrides: (overridesRes.data || []) as PageOverrideRow[],
    })
    const nameOf = new Map(accounts.map(a => [a.id, a.username]))
    for (const page of Array.from(found.values())) {
      const owner = owners.get(pageRef(page.source, page.page_key))
      if (owner?.social_account_id && (owner.origin === 'manual' || owner.origin === 'code' || owner.origin === 'name')) {
        page.counts_for = nameOf.get(owner.social_account_id) ?? null
        page.counts_by = page.counts_for ? owner.origin : null
      }
    }
  } catch { /* the page is still found; only the hint is missing */ }

  return NextResponse.json({ pages: Array.from(found.values()), looked_for: wanted, tried_slt_slug: keys.slt })
}
