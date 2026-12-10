// Day-by-day table behind the funnel page's "Daily" view: one row per creator,
// manager or account, one column per day. Pure — the data comes from
// /api/admin/funnel (see lib/funnel.ts).

import type { FunnelData, FunnelAccount } from '@/lib/funnel'
import { addNullable, type Series } from '@/lib/funnel-math'

export type DailyMetric = 'subs' | 'views' | 'visitors' | 'clickers'
export type DailyGroup = 'manager' | 'creator' | 'account'

export interface DailyRow {
  key: string
  name: string
  sub?: string
  /** One value per loaded funnel day, oldest first. null = not measured. */
  values: Series
  account?: FunnelAccount
  /** A remainder row ("not tracked", "pages without an account"), not an account. */
  rest?: boolean
  children?: DailyRow[]
}

export const NO_MANAGER = 'No manager yet'

function sumSeries(list: Series[], length: number): Series {
  const out: Series = Array.from({ length }, () => null)
  for (const s of list) {
    for (let i = 0; i < length; i++) out[i] = addNullable(out[i], s[i] ?? null)
  }
  return out
}

/** Sum of the newest `span` days of a row. */
export function spanTotal(values: Series, span: number): number | null {
  let total: number | null = null
  for (let i = Math.max(0, values.length - span); i < values.length; i++) {
    total = addNullable(total, values[i] ?? null)
  }
  return total
}

/**
 * Rows for the daily table.
 *
 * Subs by creator is the one place two sources meet: the creator row is every
 * new sub of the creator (typed in on Conversions), the account rows are the
 * subs that came through each account's tracked OnlyFans link, and a closing
 * "not tracked" row is the difference — subs no account can be credited with.
 * A day without an entered total falls back to the tracked sum.
 *
 * Visitors and clicks by creator close with the pages that send to the creator
 * but belong to none of its accounts, so the creator row is the whole traffic.
 */
export function buildDailyRows(
  data: FunnelData,
  opts: { group: DailyGroup; metric: DailyMetric; query?: string; span: number },
): DailyRow[] {
  const n = data.days.length
  const q = (opts.query || '').trim().toLowerCase()
  const creatorName = new Map(data.creators.map(c => [c.id, c.name]))

  const accounts = data.accounts.filter(a => {
    if (!q) return true
    return (
      a.username.toLowerCase().includes(q) ||
      (a.manager || '').toLowerCase().includes(q) ||
      (creatorName.get(a.creator_id) || '').toLowerCase().includes(q)
    )
  })

  const accountRow = (a: FunnelAccount): DailyRow => ({
    key: a.id,
    name: `@${a.username}`,
    sub: opts.group === 'creator' ? a.manager || undefined : creatorName.get(a.creator_id),
    values: a[opts.metric],
    account: a,
  })

  const byTotal = (a: DailyRow, b: DailyRow) => {
    if (!!a.rest !== !!b.rest) return a.rest ? 1 : -1
    return (spanTotal(b.values, opts.span) ?? -1) - (spanTotal(a.values, opts.span) ?? -1)
  }

  if (opts.group === 'account') return accounts.map(accountRow).sort(byTotal)

  if (opts.group === 'manager') {
    const by = new Map<string, DailyRow[]>()
    for (const a of accounts) {
      const key = a.manager || NO_MANAGER
      by.set(key, [...(by.get(key) || []), accountRow(a)])
    }
    return Array.from(by.entries())
      .map(([name, children]) => ({
        key: `m:${name}`,
        name,
        values: sumSeries(children.map(c => c.values), n),
        children: children.sort(byTotal),
      }))
      .sort(byTotal)
  }

  const by = new Map<string, DailyRow[]>()
  for (const a of accounts) by.set(a.creator_id, [...(by.get(a.creator_id) || []), accountRow(a)])

  const rows: DailyRow[] = []
  for (const c of data.creators) {
    const children = by.get(c.id) || []
    const tracked = sumSeries(children.map(r => r.values), n)
    let values = tracked

    if (opts.metric === 'subs') {
      const hasTotals = c.total_subs.some(v => v !== null)
      if (children.length === 0 && !hasTotals) continue
      if (q && children.length === 0) continue
      // Links nobody is connected to get a row each, by name.
      const linkRows: DailyRow[] = q ? [] : c.other_links.map(l => ({
        key: `link:${c.id}:${l.id}`,
        name: `OF link “${l.name}”`,
        sub: 'not connected to an account',
        rest: true,
        values: l.subs,
      }))
      const known = sumSeries([tracked, ...linkRows.map(r => r.values)], n)
      children.push(...linkRows)
      if (hasTotals) {
        values = c.total_subs.map((total, i) => (total === null ? known[i] : total))
        // Only where all of the creator's links were read that day; before
        // that the remainder is not "untracked", it is not measured.
        const read = (i: number) => (
          c.other_links.length > 0
            ? c.other_links.some(l => (l.subs[i] ?? null) !== null)
            : (tracked[i] ?? null) !== null
        )
        children.push({
          key: `rest:${c.id}`,
          name: 'Not tracked to any link',
          sub: 'on days all OF links were read',
          rest: true,
          values: c.total_subs.map((total, i) => (total === null || !read(i) ? null : Math.max(0, total - (known[i] ?? 0)))),
        })
      }
    } else if (opts.metric === 'visitors' || opts.metric === 'clickers') {
      const other = opts.metric === 'visitors' ? c.other_visitors : c.other_clickers
      const hasOther = c.other_pages.length > 0 && !q
      if (children.length === 0 && !hasOther) continue
      if (hasOther) {
        values = sumSeries([tracked, other], n)
        children.push({
          key: `rest:${c.id}`,
          name: `${c.other_pages.length} page${c.other_pages.length === 1 ? '' : 's'} without an account`,
          rest: true,
          values: other,
        })
      }
    } else if (children.length === 0) {
      continue
    }

    rows.push({ key: `c:${c.id}`, name: c.name, values, children: children.sort(byTotal) })
  }
  return rows.sort(byTotal)
}
