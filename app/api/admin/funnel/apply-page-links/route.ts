import { NextRequest, NextResponse } from 'next/server'
import { knownLookbackDays } from '@/lib/infloww-sync'
import { createServerSupabaseClient } from '@/lib/supabase'
import { requireSuperAdmin, guardResponse } from '@/lib/auth'
import { loadFunnel } from '@/lib/funnel'
import { getInflowwConfig, listTrackingLinks, matchScore, resolveInflowwCreatorId } from '@/lib/infloww'

export const maxDuration = 120

interface Outcome {
  account: string
  from: string | null
  to: string
  link: string | null
  status: 'connected' | 'would connect' | 'skipped'
  reason?: string
}

// POST /api/admin/funnel/apply-page-links   { creator_id, dry_run? }
//
// Makes the CRM follow what happens in practice: every account of the creator
// whose own link page sends to an OnlyFans link (…/c33) gets connected to
// exactly that Infloww link — accounts with no link yet, and accounts still
// connected to an older one ("wrong OF link?" on the funnel page).
//
// A page alone is not trusted: stale pages point at somebody else's link. The
// link must also be NAMED after the account (the team names links by handle),
// so two independent signs agree before anything is written.
//
// Left alone, with the reason reported: accounts whose pages disagree, links
// named after another account or as a Facebook link, links Infloww no longer
// returns (older than a year), and links another account is already connected
// to. Super-admin only. `dry_run` reports without writing.
export async function POST(req: NextRequest) {
  const gate = await requireSuperAdmin()
  if (!gate.ok) return guardResponse(gate)

  const body = await req.json().catch(() => ({}))
  const creatorId = typeof body.creator_id === 'string' ? body.creator_id : ''
  const dryRun = body.dry_run === true
  if (!/^[0-9a-f-]{36}$/i.test(creatorId)) {
    return NextResponse.json({ error: 'creator_id is required' }, { status: 400 })
  }

  try {
    const funnel = await loadFunnel({ days: 2, visibleCreatorIds: [creatorId] })
    const todo = funnel.accounts
      .map(a => {
        const codes = Array.from(new Set(a.pages.map(p => p.of_code).filter((c): c is string => !!c)))
        const connected = a.link?.bound ? String(a.link.code ?? '').replace(/^c/i, '') : null
        return { a, codes, connected }
      })
      .filter(x => x.codes.length > 0 && !(x.connected && x.codes.includes(x.connected) && x.codes.length === 1))

    if (todo.length === 0) return NextResponse.json({ ok: true, dry_run: dryRun, outcomes: [] })

    const cfg = await getInflowwConfig()
    const inflowwCreatorId = await resolveInflowwCreatorId(creatorId, cfg)
    if (!inflowwCreatorId) {
      return NextResponse.json({ error: 'This creator is not matched to an Infloww account' }, { status: 409 })
    }
    const links = await listTrackingLinks(cfg, inflowwCreatorId, await knownLookbackDays(creatorId))
    const byCode = new Map(links.map(l => [String(l.code).replace(/^c/i, ''), l]))

    const supabase = createServerSupabaseClient()
    const { data: existing } = await supabase
      .from('tracking_links')
      .select('id, social_account_id, label, infloww_link_id')
      .eq('creator_id', creatorId)
    const rows = existing || []

    const outcomes: Outcome[] = []
    for (const { a, codes, connected } of todo) {
      const base = { account: a.username, from: connected ? `c${connected}` : null }
      if (codes.length > 1) {
        outcomes.push({ ...base, to: codes.map(c => `c${c}`).join(' / '), link: null, status: 'skipped', reason: 'its link pages send to different links' })
        continue
      }
      const code = codes[0]
      const target = byCode.get(code)
      if (!target) {
        outcomes.push({ ...base, to: `c${code}`, link: null, status: 'skipped', reason: 'Infloww does not return this link (older than a year?)' })
        continue
      }
      if (matchScore(target.name, a.username) < 90) {
        outcomes.push({ ...base, to: `c${code}`, link: target.name, status: 'skipped', reason: 'that link is not named after this account' })
        continue
      }
      if (a.platform === 'instagram' && /(^|[^a-z])(fb|facebook)([^a-z]|$)/i.test(target.name)) {
        outcomes.push({ ...base, to: `c${code}`, link: target.name, status: 'skipped', reason: 'that link is named as a Facebook link' })
        continue
      }
      const holder = rows.find(r => r.infloww_link_id && String(r.infloww_link_id) === target.id)
      if (holder && holder.social_account_id !== a.id) {
        outcomes.push({ ...base, to: `c${code}`, link: target.name, status: 'skipped', reason: `already connected to "${holder.label}"` })
        continue
      }
      if (holder && holder.social_account_id === a.id) continue // already right

      if (!dryRun) {
        const fields = {
          infloww_link_id: target.id,
          infloww_link_name: target.name,
          infloww_code: target.code,
          infloww_created_at: target.createdTime,
          infloww_synced_at: new Date().toISOString(),
          label: target.name || `@${a.username}`,
          updated_at: new Date().toISOString(),
        }
        const own = rows.find(r => r.social_account_id === a.id)
        const { error } = own
          ? await supabase.from('tracking_links').update(fields).eq('id', own.id)
          : await supabase.from('tracking_links').insert({
              ...fields, creator_id: creatorId, social_account_id: a.id, sort_order: rows.length,
            })
        if (error) {
          outcomes.push({ ...base, to: `c${code}`, link: target.name, status: 'skipped', reason: error.message })
          continue
        }
        // Later accounts in this run must see the link as taken.
        if (own) own.infloww_link_id = target.id
        else rows.push({ id: 'new', social_account_id: a.id, label: fields.label, infloww_link_id: target.id })
      }
      outcomes.push({ ...base, to: `c${code}`, link: target.name, status: dryRun ? 'would connect' : 'connected' })
    }

    return NextResponse.json({ ok: true, dry_run: dryRun, outcomes })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Failed' }, { status: 502 })
  }
}
