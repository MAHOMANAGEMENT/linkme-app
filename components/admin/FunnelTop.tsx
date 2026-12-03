'use client'

import { useMemo } from 'react'
import { useTheme } from './ThemeProvider'
import { Card } from './ui'
import type { FunnelData, FunnelAccount } from '@/lib/funnel'
import { rate, sumWindow, type Window } from '@/lib/funnel-math'

// The day at a glance: which accounts brought the subs, which brought the
// clicks, and which bring clicks nobody can turn into counted subs because no
// OnlyFans tracking link is connected.

const nf = new Intl.NumberFormat('en-US')
const fmt = (v: number | null) => (v === null ? '–' : nf.format(Math.round(v)))
const TOP = 8

interface Line {
  account: FunnelAccount
  visitors: number | null
  clickers: number | null
  subs: number | null
}

export default function FunnelTop({ data, win }: { data: FunnelData; win: Window }) {
  const { resolved } = useTheme()
  const isLight = resolved === 'light'
  const text1 = isLight ? 'text-black/90' : 'text-white/90'
  const text2 = isLight ? 'text-black/50' : 'text-white/50'
  const text3 = isLight ? 'text-black/30' : 'text-white/30'
  const border = isLight ? 'border-black/[0.06]' : 'border-white/[0.06]'

  const creatorName = useMemo(() => new Map(data.creators.map(c => [c.id, c.name])), [data])

  const lines: Line[] = useMemo(
    () => data.accounts.map(a => ({
      account: a,
      visitors: sumWindow(a.visitors, win),
      clickers: sumWindow(a.clickers, win),
      subs: sumWindow(a.subs, win),
    })),
    [data, win],
  )

  const bySubs = lines.filter(l => (l.subs ?? 0) > 0).sort((a, b) => (b.subs ?? 0) - (a.subs ?? 0)).slice(0, TOP)
  const byClicks = lines.filter(l => (l.clickers ?? 0) > 0).sort((a, b) => (b.clickers ?? 0) - (a.clickers ?? 0)).slice(0, TOP)
  const untracked = lines
    .filter(l => !l.account.link?.bound && (l.clickers ?? 0) > 0)
    .sort((a, b) => (b.clickers ?? 0) - (a.clickers ?? 0))
    .slice(0, TOP)

  if (bySubs.length === 0 && byClicks.length === 0) return null

  const head = `px-2 py-1.5 text-right text-[10px] font-medium uppercase tracking-wider ${text3}`

  function List({ title, note, rows, columns }: {
    title: string
    note: string
    rows: Line[]
    columns: { label: string; value: (l: Line) => string; strong?: boolean }[]
  }) {
    return (
      <Card className="px-3 py-3">
        <div className={`px-1 text-[12px] font-semibold ${text1}`}>{title}</div>
        <div className={`px-1 text-[11px] ${text3}`}>{note}</div>
        {rows.length === 0 ? (
          <div className={`px-1 py-4 text-[12px] ${text3}`}>None</div>
        ) : (
          <table className="mt-1.5 w-full">
            <thead>
              <tr>
                <th className={`${head} text-left`}>Account</th>
                {columns.map(c => <th key={c.label} className={head}>{c.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((l, i) => (
                <tr key={l.account.id} className={`border-t ${border}`}>
                  <td className="px-2 py-1.5">
                    <div className={`text-[12.5px] ${text1}`}>
                      <span className={`mr-1.5 tabular-nums ${text3}`}>{i + 1}</span>
                      <a href={`https://instagram.com/${l.account.username}`} target="_blank" rel="noreferrer" className="hover:underline">@{l.account.username}</a>
                    </div>
                    <div className={`pl-4 text-[10.5px] ${text3}`}>
                      {creatorName.get(l.account.creator_id)}{l.account.manager ? ` · ${l.account.manager}` : ''}
                    </div>
                  </td>
                  {columns.map(c => (
                    <td key={c.label} className={`px-2 py-1.5 text-right align-top text-[12.5px] tabular-nums ${c.strong ? `font-semibold ${text1}` : text2}`}>
                      {c.value(l)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    )
  }

  const subRate = (l: Line) => {
    const r = rate(l.subs, l.clickers)
    return r === null ? '–' : `${(r * 100).toFixed(1)}%`
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
      <List
        title="Most subs"
        note="Through the account’s tracked OnlyFans link"
        rows={bySubs}
        columns={[
          { label: 'Clicked', value: l => fmt(l.clickers) },
          { label: 'Subs', value: l => fmt(l.subs), strong: true },
          { label: 'Rate', value: subRate },
        ]}
      />
      <List
        title="Most link clicks"
        note="Visitors who clicked through to OnlyFans"
        rows={byClicks}
        columns={[
          { label: 'Visitors', value: l => fmt(l.visitors) },
          { label: 'Clicked', value: l => fmt(l.clickers), strong: true },
          { label: 'Subs', value: l => fmt(l.subs) },
        ]}
      />
      <List
        title="Clicks without counted subs"
        note="No OnlyFans tracking link connected — connect one on the creator’s Links page"
        rows={untracked}
        columns={[
          { label: 'Visitors', value: l => fmt(l.visitors) },
          { label: 'Clicked', value: l => fmt(l.clickers), strong: true },
        ]}
      />
    </div>
  )
}
