// One creator, day by day: the Conversions page's "Creator table".
//
// New subs are what the team types in per creator (creator_daily). Views, link
// page visitors and link clicks are no longer typed in: they are summed from
// the creator's Instagram accounts and link pages (see lib/funnel.ts). Each
// day can be opened to see which account brought what, and the same split is
// summed over the whole range.

import type { FunnelData, FunnelAccount } from '@/lib/funnel'
import { addNullable, rate } from '@/lib/funnel-math'

export interface AccountShare {
  account: FunnelAccount
  views: number | null
  visitors: number | null
  clicks: number | null
  /** Subs through the account's tracked OnlyFans link. */
  subs: number | null
}

/** Subs through an OnlyFans link that no account is connected to. */
export interface LinkShare {
  id: string
  name: string
  code: string | null
  subs: number | null
}

export interface CreatorDay {
  date: string
  views: number | null
  visitors: number | null
  clicks: number | null
  /** All new subs of the creator, as entered. */
  new_subs: number | null
  /** clicks / visitors and new subs / clicks, as fractions. */
  ctr: number | null
  sub_rate: number | null
  accounts: AccountShare[]
  /** Link pages that send to the creator but belong to none of the accounts. */
  other: { visitors: number | null; clicks: number | null } | null
  /** OnlyFans links without an account that brought subs that day. */
  links: LinkShare[]
  /**
   * New subs neither an account nor any known link accounts for — only on a
   * day all of the creator's OnlyFans links were read. Before that (and for a
   * creator whose links cannot be read at all) the remainder says nothing
   * about tracking: it is simply not measured, and lands in `unread_subs`.
   */
  untracked_subs: number | null
  unread_subs: number | null
}

export interface CreatorTable {
  days: CreatorDay[]
  totals: { views: number | null; visitors: number | null; clicks: number | null; new_subs: number | null }
  /** The same split summed over the range, biggest contributor first. */
  accounts: (AccountShare & { share: number | null })[]
  other: { visitors: number | null; clicks: number | null } | null
  links: (LinkShare & { share: number | null })[]
  untracked_subs: number | null
  untracked_share: number | null
  /** The same remainder as a share of the subs on the days links were read. */
  untracked_share_read: number | null
  /** Remainder on days the creator's unconnected links were not read yet. */
  unread_subs: number | null
  unread_share: number | null
}

function addDay(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function buildCreatorTable(input: {
  funnel: FunnelData | null
  creatorId: string
  from: string
  to: string
  /** Entered new subs by date, including days the funnel has not reached yet. */
  subs: Record<string, number>
}): CreatorTable {
  const { funnel, creatorId, from, to, subs } = input
  const accounts = (funnel?.accounts || []).filter(a => a.creator_id === creatorId)
  const creator = funnel?.creators.find(c => c.id === creatorId) || null
  const hasOther = !!creator && creator.other_pages.length > 0
  const index = new Map((funnel?.days || []).map((d, i) => [d, i]))

  const days: CreatorDay[] = []
  const sums = new Map<string, AccountShare>(
    accounts.map(a => [a.id, { account: a, views: null, visitors: null, clicks: null, subs: null }]),
  )
  const otherLinks = creator?.other_links || []
  const linkSums = new Map<string, number | null>(otherLinks.map(l => [l.id, null]))
  let otherVisitors: number | null = null
  let otherClicks: number | null = null
  let totalViews: number | null = null
  let totalVisitors: number | null = null
  let totalClicks: number | null = null
  let totalSubs: number | null = null
  // Shares only make sense over days that have both an entered total and a
  // tracked split, so those are summed separately.
  let comparedSubs: number | null = null
  let comparedTracked: number | null = null
  let readSubs: number | null = null
  let untrackedSum: number | null = null
  let unreadSum: number | null = null

  for (let date = to; date >= from; date = addDay(date, -1)) {
    const i = index.get(date)
    const entered = Object.prototype.hasOwnProperty.call(subs, date) ? subs[date] : null

    let views: number | null = null
    let visitors: number | null = null
    let clicks: number | null = null
    let tracked: number | null = null
    const split: AccountShare[] = []
    const links: LinkShare[] = []
    let other: CreatorDay['other'] = null

    if (i !== undefined) {
      for (const a of accounts) {
        const part: AccountShare = {
          account: a,
          views: a.views[i] ?? null,
          visitors: a.visitors[i] ?? null,
          clicks: a.clickers[i] ?? null,
          subs: a.subs[i] ?? null,
        }
        split.push(part)
        views = addNullable(views, part.views)
        visitors = addNullable(visitors, part.visitors)
        clicks = addNullable(clicks, part.clicks)
        tracked = addNullable(tracked, part.subs)

        const sum = sums.get(a.id)!
        sum.views = addNullable(sum.views, part.views)
        sum.visitors = addNullable(sum.visitors, part.visitors)
        sum.clicks = addNullable(sum.clicks, part.clicks)
        sum.subs = addNullable(sum.subs, part.subs)
      }
      for (const l of otherLinks) {
        const v = l.subs[i] ?? null
        if (v === null) continue
        linkSums.set(l.id, addNullable(linkSums.get(l.id) ?? null, v))
        tracked = addNullable(tracked, v)
        if (v > 0) links.push({ id: l.id, name: l.name, code: l.code, subs: v })
      }
      if (hasOther && creator) {
        other = { visitors: creator.other_visitors[i] ?? null, clicks: creator.other_clickers[i] ?? null }
        visitors = addNullable(visitors, other.visitors)
        clicks = addNullable(clicks, other.clicks)
        otherVisitors = addNullable(otherVisitors, other.visitors)
        otherClicks = addNullable(otherClicks, other.clicks)
      }
    }

    if (entered === null && views === null && visitors === null && clicks === null) continue

    // Were all of the creator's links read that day? With unconnected links,
    // when one of them has a reading; without any, when an account has.
    const linksRead = i !== undefined && (
      otherLinks.length > 0
        ? otherLinks.some(l => (l.subs[i] ?? null) !== null)
        : accounts.some(a => (a.subs[i] ?? null) !== null)
    )
    const rest = entered !== null && i !== undefined ? Math.max(0, entered - (tracked ?? 0)) : null
    const untracked = linksRead ? rest : null
    const unread = linksRead ? null : rest
    if (entered !== null && i !== undefined) {
      comparedSubs = addNullable(comparedSubs, entered)
      comparedTracked = addNullable(comparedTracked, tracked ?? 0)
      if (linksRead) {
        readSubs = addNullable(readSubs, entered)
        untrackedSum = addNullable(untrackedSum, rest)
      } else {
        unreadSum = addNullable(unreadSum, rest)
      }
    }

    totalViews = addNullable(totalViews, views)
    totalVisitors = addNullable(totalVisitors, visitors)
    totalClicks = addNullable(totalClicks, clicks)
    totalSubs = addNullable(totalSubs, entered)

    split.sort((a, b) => (b.subs ?? -1) - (a.subs ?? -1) || (b.clicks ?? -1) - (a.clicks ?? -1))
    days.push({
      date,
      views,
      visitors,
      clicks,
      new_subs: entered,
      ctr: rate(clicks, visitors),
      sub_rate: rate(entered, clicks),
      accounts: split,
      other,
      links: links.sort((a, b) => (b.subs ?? 0) - (a.subs ?? 0)),
      untracked_subs: untracked,
      unread_subs: unread,
    })
  }

  const untrackedTotal = untrackedSum
  return {
    days,
    totals: { views: totalViews, visitors: totalVisitors, clicks: totalClicks, new_subs: totalSubs },
    accounts: Array.from(sums.values())
      .map(s => ({ ...s, share: rate(s.subs, comparedSubs) }))
      .sort((a, b) => (b.subs ?? -1) - (a.subs ?? -1) || (b.clicks ?? -1) - (a.clicks ?? -1)),
    other: hasOther ? { visitors: otherVisitors, clicks: otherClicks } : null,
    links: otherLinks
      .map(l => ({ id: l.id, name: l.name, code: l.code, subs: linkSums.get(l.id) ?? null }))
      .filter(l => (l.subs ?? 0) > 0)
      .map(l => ({ ...l, share: rate(l.subs, comparedSubs) }))
      .sort((a, b) => (b.subs ?? 0) - (a.subs ?? 0)),
    untracked_subs: untrackedTotal,
    untracked_share: rate(untrackedTotal, comparedSubs),
    untracked_share_read: rate(untrackedTotal, readSubs),
    unread_subs: unreadSum,
    unread_share: rate(unreadSum, comparedSubs),
  }
}
