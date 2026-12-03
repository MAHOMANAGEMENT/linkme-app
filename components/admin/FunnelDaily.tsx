'use client'

import { Fragment, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useTheme } from './ThemeProvider'
import type { FunnelData } from '@/lib/funnel'
import { buildDailyRows, spanTotal, type DailyGroup, type DailyMetric, type DailyRow } from '@/lib/funnel-daily'

// Day-by-day table: creators (or managers, or accounts) down, days across,
// newest day first. Opening a creator shows how its number splits across the
// Instagram accounts.

const nf = new Intl.NumberFormat('en-US')
const fmt = (v: number | null | undefined) => (v === null || v === undefined ? '–' : nf.format(Math.round(v)))

const LABELS: Record<DailyMetric, string> = {
  subs: 'New subs',
  views: 'Reel views',
  visitors: 'Link page visitors',
  clickers: 'Visitors who clicked',
}

function dayHead(day: string): { weekday: string; date: string; weekend: boolean } {
  const d = new Date(`${day}T12:00:00Z`)
  const wd = d.getUTCDay()
  return {
    weekday: d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' }),
    date: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
    weekend: wd === 0 || wd === 6,
  }
}

export default function FunnelDaily({ data, group, metric, span, query, loading }: {
  data: FunnelData
  group: DailyGroup
  metric: DailyMetric
  span: number
  query: string
  loading: boolean
}) {
  const { resolved } = useTheme()
  const isLight = resolved === 'light'
  const text1 = isLight ? 'text-black/90' : 'text-white/90'
  const text2 = isLight ? 'text-black/50' : 'text-white/50'
  const text3 = isLight ? 'text-black/30' : 'text-white/30'
  const border = isLight ? 'border-black/[0.06]' : 'border-white/[0.06]'
  const rowHover = isLight ? 'hover:bg-black/[0.02]' : 'hover:bg-white/[0.03]'
  // The first column stays put while the days scroll, so it needs a solid fill.
  const sticky = isLight ? 'bg-[#fbfafb]' : 'bg-[#0b0a0b]'

  const [open, setOpen] = useState<Set<string>>(new Set())

  const rows = useMemo(
    () => buildDailyRows(data, { group, metric, query, span }),
    [data, group, metric, query, span],
  )

  // Newest day first: yesterday sits next to the names.
  const n = data.days.length
  const shown = Math.min(span, n)
  const columns = Array.from({ length: shown }, (_, k) => n - 1 - k)

  const totals = useMemo(() => {
    const out: (number | null)[] = data.days.map(() => null)
    for (const r of rows) {
      r.values.forEach((v, i) => {
        if (v !== null && v !== undefined) out[i] = (out[i] ?? 0) + v
      })
    }
    return out
  }, [rows, data.days])

  function toggle(key: string) {
    setOpen(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function renderRow(row: DailyRow, depth: number): JSX.Element {
    const hasChildren = !!row.children && row.children.length > 0
    const isOpen = open.has(row.key)
    const top = depth === 0 && group !== 'account'
    const total = spanTotal(row.values, shown)
    return (
      <Fragment key={row.key}>
        <tr className={`border-t ${border} ${rowHover}`}>
          <td className={`sticky left-0 z-10 ${sticky} px-3 py-2 whitespace-nowrap`} style={{ paddingLeft: 12 + depth * 22 }}>
            <div className="flex items-center gap-1.5">
              {hasChildren ? (
                <button type="button" onClick={() => toggle(row.key)} aria-label={isOpen ? 'Collapse' : 'Expand'} className={text3}>
                  {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                </button>
              ) : (
                <span className="w-3.5" />
              )}
              <div>
                <div className={`text-[13px] ${top ? 'font-semibold' : ''} ${row.rest ? text2 : text1}`}>
                  {row.account ? (
                    <a href={`https://instagram.com/${row.account.username}`} target="_blank" rel="noreferrer" className="hover:underline">{row.name}</a>
                  ) : hasChildren ? (
                    <button type="button" onClick={() => toggle(row.key)} className="hover:underline text-left">{row.name}</button>
                  ) : row.name}
                </div>
                {row.sub && <div className={`text-[11px] ${text3}`}>{row.sub}</div>}
              </div>
            </div>
          </td>
          <td className={`px-3 py-2 text-right text-[13px] tabular-nums font-semibold ${total === null ? text3 : text1}`}>{fmt(total)}</td>
          {columns.map(i => {
            const v = row.values[i]
            return (
              <td key={i} className={`px-3 py-2 text-right text-[13px] tabular-nums ${v === null || v === undefined ? text3 : top ? text1 : text2}`}>
                {fmt(v)}
              </td>
            )
          })}
        </tr>
        {hasChildren && isOpen && row.children!.map(c => renderRow(c, depth + 1))}
      </Fragment>
    )
  }

  if (rows.length === 0) {
    return <div className={`text-center py-12 text-[13px] ${text2}`}>Nothing to show</div>
  }

  const headCls = `px-3 py-2.5 text-right text-[10.5px] font-medium uppercase tracking-wider ${text3}`
  return (
    <div className="space-y-3">
      <div className={`rounded-xl border ${border} overflow-x-auto transition-opacity ${loading ? 'opacity-50' : ''}`}>
        <table className="w-full">
          <thead>
            <tr className={isLight ? 'bg-black/[0.02]' : 'bg-white/[0.02]'}>
              <th className={`sticky left-0 z-10 ${sticky} px-3 py-2.5 text-left text-[10.5px] font-medium uppercase tracking-wider ${text3}`}>
                {group === 'manager' ? 'Manager' : group === 'creator' ? 'Creator' : 'Account'}
              </th>
              <th className={headCls}>{shown} days</th>
              {columns.map(i => {
                const h = dayHead(data.days[i])
                return (
                  <th key={i} className={`${headCls} whitespace-nowrap`}>
                    <span className={h.weekend ? (isLight ? 'text-black/55' : 'text-white/55') : ''}>{h.weekday}</span>
                    <span className="block normal-case tracking-normal">{h.date}</span>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            <tr className={`border-t ${border}`}>
              <td className={`sticky left-0 z-10 ${sticky} px-3 py-2 text-[12px] font-medium ${text2}`} style={{ paddingLeft: 12 + 20 }}>Total</td>
              <td className={`px-3 py-2 text-right text-[13px] tabular-nums font-semibold ${text1}`}>{fmt(spanTotal(totals, shown))}</td>
              {columns.map(i => (
                <td key={i} className={`px-3 py-2 text-right text-[13px] tabular-nums font-medium ${totals[i] === null ? text3 : text1}`}>{fmt(totals[i])}</td>
              ))}
            </tr>
            {rows.map(r => renderRow(r, 0))}
          </tbody>
        </table>
      </div>
      <p className={`text-[11.5px] leading-relaxed ${text3}`}>
        {LABELS[metric]} per day, newest first. Days are UTC; the newest complete day is yesterday. “–” means not measured, not zero.
        {metric === 'subs' && group === 'creator' && ' Creator rows are all new subs as entered on Conversions. Account rows are the subs that came through the account’s connected OnlyFans link; OnlyFans links without an account are listed by name, and “Not tracked” is what no link explains.'}
        {metric === 'subs' && group !== 'creator' && ' Only subs that came through an account’s tracked OnlyFans link are counted here — switch to “By creator” for all subs.'}
        {metric === 'views' && ' Views are counted on reels from the last 7 days and only for accounts Instagram shows to logged-out visitors.'}
      </p>
    </div>
  )
}
