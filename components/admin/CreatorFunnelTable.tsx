'use client'

import { Fragment, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Card, Spinner } from './ui'
import DateRangePicker from './DateRangePicker'
import type { FunnelData } from '@/lib/funnel'
import { buildCreatorTable, type AccountShare } from '@/lib/creator-funnel'

// Conversions → Creator table. New subs are typed in per creator; views, link
// page visitors and link clicks are summed from the creator's Instagram
// accounts (lib/funnel.ts). A day opens into the accounts behind it, and the
// same split is shown for the whole range above the days.

interface Creator { id: string; display_name: string }
interface Expectation { creator_id: string; daily_sub_target: number }
interface CreatorDailyRow { creator_id: string; date: string; new_subs: number }

const nf = new Intl.NumberFormat('en-US')
function fmt(v: number | null): string {
  if (v === null) return '—'
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(1) + 'M'
  if (v >= 10_000) return (v / 1_000).toFixed(1) + 'K'
  return nf.format(Math.round(v))
}
const pct = (v: number | null) => (v === null ? '—' : (v * 100).toFixed(1) + '%')
const iso = (d: Date) => d.toISOString().split('T')[0]
function fmtDate(day: string): string {
  return new Date(`${day}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' })
}

export default function CreatorFunnelTable({ creators, creatorDaily, expectations, preselected, onNeedHistory, isLight }: {
  creators: Creator[]
  creatorDaily: CreatorDailyRow[]
  expectations: Expectation[]
  preselected: string | null
  onNeedHistory: (from: string) => void
  isLight: boolean
}) {
  const [creatorId, setCreatorId] = useState<string>(preselected || creators[0]?.id || '')
  const [dateStart, setDateStart] = useState<Date>(() => {
    const d = new Date(); d.setDate(d.getDate() - 30); return d
  })
  const [dateEnd, setDateEnd] = useState<Date>(new Date())
  const [dateLabel, setDateLabel] = useState('Last 30 days')
  const [funnel, setFunnel] = useState<FunnelData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<Set<string>>(new Set())

  const from = iso(dateStart)
  const to = iso(dateEnd)
  const target = expectations.find(e => e.creator_id === creatorId)?.daily_sub_target ?? 0

  // The funnel always ends yesterday, so ask for enough days to reach `from`.
  const daysNeeded = Math.min(120, Math.max(2, Math.ceil((Date.now() - dateStart.getTime()) / 86_400_000) + 1))

  useEffect(() => {
    if (!creatorId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    fetch(`/api/admin/funnel?creator=${creatorId}&days=${daysNeeded}`, { cache: 'no-store' })
      .then(async res => {
        const json = await res.json()
        if (!res.ok) throw new Error(json?.error || 'Could not load account numbers')
        if (!cancelled) setFunnel(json as FunnelData)
      })
      .catch(e => { if (!cancelled) { setFunnel(null); setError(e instanceof Error ? e.message : 'Could not load account numbers') } })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [creatorId, daysNeeded])

  const table = useMemo(() => {
    const subs: Record<string, number> = {}
    for (const r of creatorDaily) {
      if (r.creator_id === creatorId && r.date >= from && r.date <= to) subs[r.date] = r.new_subs
    }
    // A funnel answer for another creator (mid-switch) must not be mixed in.
    const mine = funnel && funnel.creators.some(c => c.id === creatorId) ? funnel : null
    return buildCreatorTable({ funnel: mine, creatorId, from, to, subs })
  }, [funnel, creatorDaily, creatorId, from, to])

  const text1 = isLight ? 'text-black/90' : 'text-white/90'
  const text2 = isLight ? 'text-black/50' : 'text-white/50'
  const text3 = isLight ? 'text-black/30' : 'text-white/30'
  const border = isLight ? 'border-black/[0.06]' : 'border-white/[0.06]'
  const rowHover = isLight ? 'hover:bg-black/[0.02]' : 'hover:bg-white/[0.03]'
  const subBg = isLight ? 'bg-black/[0.02]' : 'bg-white/[0.02]'
  const selectCls = isLight
    ? 'bg-white border border-black/10 text-black/80'
    : 'bg-white/[0.05] border border-white/10 text-white/90'
  const thBase = `px-3 py-2.5 text-[10px] uppercase tracking-wider font-semibold ${text3}`
  const th = `${thBase} text-right`
  const thLeft = `${thBase} text-left pl-5`
  const td = 'px-3 py-2 text-right text-[12.5px] tabular-nums'
  const dash = <span className={text3}>—</span>
  const num = (v: number | null) => (v === null ? dash : fmt(v))

  function toggle(date: string) {
    setOpen(prev => {
      const next = new Set(prev)
      if (next.has(date)) next.delete(date)
      else next.add(date)
      return next
    })
  }

  const badge = (label: string, title: string) => (
    <span title={title} className="ml-2 inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/10 text-amber-500">{label}</span>
  )

  function accountName(a: AccountShare['account']) {
    return (
      <>
        <a href={`https://instagram.com/${a.username}`} target="_blank" rel="noreferrer" className="hover:underline">@{a.username}</a>
        {a.status === 'removed' && <span className="ml-2 inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium bg-rose-500/10 text-rose-500">gone</span>}
        {a.pages.length === 0 && badge('no link page', 'No link page is matched to this account — visitors and clicks are missing')}
        {!a.link?.bound && badge('no OF link', (() => {
          const code = a.pages.find(p => p.of_code)?.of_code
          return `No Infloww tracking link is connected — its subs cannot be counted${code ? `. Its link page sends to c${code}` : ''}`
        })())}
        {a.link_mismatch && badge(
          'wrong OF link?',
          `Connected to c${a.link_mismatch.connected}, but its link page sends to c${a.link_mismatch.page}. Connect that link on the Links page`,
        )}
      </>
    )
  }

  const hasAccounts = table.accounts.length > 0

  return (
    <>
      <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
        <div className="flex items-center gap-3">
          <select
            value={creatorId}
            onChange={e => { setCreatorId(e.target.value); setOpen(new Set()) }}
            className={`rounded-lg px-3 py-1.5 text-[13px] outline-none ${selectCls}`}
          >
            {creators.map(c => <option key={c.id} value={c.id}>{c.display_name}</option>)}
          </select>
          {loading && <Spinner size={14} className={text3} />}
        </div>
        <DateRangePicker
          dateStart={dateStart}
          dateEnd={dateEnd}
          dateLabel={dateLabel}
          isLight={isLight}
          onApply={(label, start, end) => {
            setDateLabel(label); setDateStart(start); setDateEnd(end)
            onNeedHistory(start.toISOString().split('T')[0])
          }}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 mb-4">
        {[
          { label: 'Views', value: fmt(table.totals.views) },
          { label: 'Link visitors', value: fmt(table.totals.visitors) },
          { label: 'Link clicks', value: fmt(table.totals.clicks) },
          { label: 'New subs', value: fmt(table.totals.new_subs) },
          { label: 'Daily target', value: target ? String(target) : '—' },
        ].map(s => (
          <Card key={s.label} className="px-4 py-3">
            <p className={`text-[10px] uppercase tracking-wider font-semibold ${text3}`}>{s.label}</p>
            <p className={`text-[18px] font-bold mt-1 tabular-nums ${text1}`}>{s.value}</p>
          </Card>
        ))}
      </div>

      {error && (
        <Card className={`px-4 py-3 mb-4 ${isLight ? 'bg-amber-50 border-amber-200' : 'bg-yellow-900/15 border-yellow-700/30'}`}>
          <p className={`text-[12px] ${isLight ? 'text-amber-700' : 'text-yellow-300'}`}>
            Account numbers could not be loaded ({error}). New subs are shown as entered.
          </p>
        </Card>
      )}

      {/* Which account brought what, over the whole range */}
      {hasAccounts && (
        <Card className="overflow-x-auto mb-4">
          <div className={`px-5 pt-3 pb-1 text-[12px] font-semibold ${text1}`}>
            By Instagram account <span className={`font-normal ${text3}`}>· {dateLabel}</span>
          </div>
          <table className="w-full min-w-[640px]">
            <thead>
              <tr>
                <th className={thLeft}>Account</th>
                <th className={th}>Views</th>
                <th className={th}>Link visitors</th>
                <th className={th}>Link clicks</th>
                <th className={th}>Subs</th>
                <th className={`${th} pr-5`}>Share of subs</th>
              </tr>
            </thead>
            <tbody>
              {table.accounts.map(a => (
                <tr key={a.account.id} className={`border-t ${border} ${rowHover}`}>
                  <td className={`px-3 pl-5 py-2 text-[12.5px] ${text1}`}>{accountName(a.account)}</td>
                  <td className={`${td} ${text2}`}>{num(a.views)}</td>
                  <td className={`${td} ${text2}`}>{num(a.visitors)}</td>
                  <td className={`${td} ${text1}`}>{num(a.clicks)}</td>
                  <td className={`${td} font-medium ${text1}`}>{num(a.subs)}</td>
                  <td className={`${td} pr-5 ${text2}`}>{a.share === null ? dash : pct(a.share)}</td>
                </tr>
              ))}
              {table.other && (
                <tr className={`border-t ${border}`}>
                  <td className={`px-3 pl-5 py-2 text-[12.5px] ${text2}`}>Link pages without an account</td>
                  <td className={`${td} ${text3}`}>—</td>
                  <td className={`${td} ${text2}`}>{num(table.other.visitors)}</td>
                  <td className={`${td} ${text2}`}>{num(table.other.clicks)}</td>
                  <td className={`${td} ${text3}`}>—</td>
                  <td className={`${td} pr-5 ${text3}`}>—</td>
                </tr>
              )}
              {table.links.map(l => (
                <tr key={l.id} className={`border-t ${border}`}>
                  <td className={`px-3 pl-5 py-2 text-[12.5px] ${text2}`}>
                    OF link “{l.name}”{l.code ? ` (c${l.code})` : ''} <span className={text3}>· not connected to an account</span>
                  </td>
                  <td className={`${td} ${text3}`}>—</td>
                  <td className={`${td} ${text3}`}>—</td>
                  <td className={`${td} ${text3}`}>—</td>
                  <td className={`${td} font-medium ${text2}`}>{num(l.subs)}</td>
                  <td className={`${td} pr-5 ${text2}`}>{pct(l.share)}</td>
                </tr>
              ))}
              {table.untracked_subs !== null && (
                <tr className={`border-t ${border}`}>
                  <td className={`px-3 pl-5 py-2 text-[12.5px] ${text2}`}>
                    Subs not tracked to any link
                    <span className={`block text-[11px] ${text3}`}>
                      Subscribed without a tracking link (profile opened directly, OnlyFans search, a link older than a
                      year or a free-trial link){table.untracked_share_read !== null && <> — {pct(table.untracked_share_read)} of the subs on the days all links were read</>}
                    </span>
                  </td>
                  <td className={`${td} ${text3}`}>—</td>
                  <td className={`${td} ${text3}`}>—</td>
                  <td className={`${td} ${text3}`}>—</td>
                  <td className={`${td} font-medium ${text2}`}>{num(table.untracked_subs)}</td>
                  <td className={`${td} pr-5 ${text2}`}>{pct(table.untracked_share)}</td>
                </tr>
              )}
              {table.unread_subs !== null && table.unread_subs > 0 && (
                <tr className={`border-t ${border}`}>
                  <td className={`px-3 pl-5 py-2 text-[12.5px] ${text2}`}>
                    Not measured
                    <span className={`block text-[11px] ${text3}`}>
                      Subs on days before all of this creator&apos;s OnlyFans links were read daily — they may well have
                      come through a link; nobody counted
                    </span>
                  </td>
                  <td className={`${td} ${text3}`}>—</td>
                  <td className={`${td} ${text3}`}>—</td>
                  <td className={`${td} ${text3}`}>—</td>
                  <td className={`${td} font-medium ${text3}`}>{num(table.unread_subs)}</td>
                  <td className={`${td} pr-5 ${text3}`}>{pct(table.unread_share)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </Card>
      )}

      {/* Day by day */}
      <Card className="overflow-x-auto">
        <table className="w-full min-w-[720px]">
          <thead>
            <tr>
              <th className={thLeft}>Date</th>
              <th className={th}>Views</th>
              <th className={th}>Link visitors</th>
              <th className={th}>Link clicks</th>
              <th className={th}>CTR</th>
              <th className={th}>New subs</th>
              <th className={`${th} pr-5`}>Sub rate</th>
            </tr>
          </thead>
          <tbody>
            {table.days.length === 0 ? (
              <tr><td colSpan={7} className={`text-[13px] text-center py-14 ${text2}`}>No data in this range</td></tr>
            ) : table.days.map(d => {
              const hit = target > 0 && (d.new_subs ?? 0) >= target
              const canOpen = d.accounts.length > 0
              const isOpen = open.has(d.date)
              return (
                <Fragment key={d.date}>
                  <tr
                    className={`border-t ${border} ${canOpen ? `cursor-pointer ${rowHover}` : ''}`}
                    onClick={canOpen ? () => toggle(d.date) : undefined}
                  >
                    <td className={`px-3 pl-5 py-2 text-[12px] whitespace-nowrap ${text2}`}>
                      <span className={`inline-block w-4 align-middle ${text3}`}>
                        {canOpen && (isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />)}
                      </span>
                      {fmtDate(d.date)}
                    </td>
                    <td className={`${td} ${text1}`}>{num(d.views)}</td>
                    <td className={`${td} ${text1}`}>{num(d.visitors)}</td>
                    <td className={`${td} ${text1}`}>{num(d.clicks)}</td>
                    <td className={`${td} ${text2}`}>{d.ctr === null ? dash : pct(d.ctr)}</td>
                    <td className={`${td} font-medium ${hit ? 'text-emerald-500' : text1}`}>{d.new_subs === null ? dash : nf.format(d.new_subs)}</td>
                    <td className={`${td} pr-5 ${text2}`}>{d.sub_rate === null ? dash : pct(d.sub_rate)}</td>
                  </tr>
                  {isOpen && d.accounts.map(a => (
                    <tr key={a.account.id} className={`border-t ${border} ${subBg}`}>
                      <td className={`px-3 pl-12 py-1.5 text-[12px] ${text1}`}>{accountName(a.account)}</td>
                      <td className={`${td} ${text2}`}>{num(a.views)}</td>
                      <td className={`${td} ${text2}`}>{num(a.visitors)}</td>
                      <td className={`${td} ${text2}`}>{num(a.clicks)}</td>
                      <td className={`${td} ${text3}`}>{a.visitors && a.clicks !== null ? pct(a.clicks / a.visitors) : '—'}</td>
                      <td className={`${td} ${text1}`}>{num(a.subs)}</td>
                      <td className={`${td} pr-5 ${text3}`}>{a.clicks && a.subs !== null ? pct(a.subs / a.clicks) : '—'}</td>
                    </tr>
                  ))}
                  {isOpen && d.other && (
                    <tr className={`border-t ${border} ${subBg}`}>
                      <td className={`px-3 pl-12 py-1.5 text-[12px] ${text2}`}>Link pages without an account</td>
                      <td className={`${td} ${text3}`}>—</td>
                      <td className={`${td} ${text2}`}>{num(d.other.visitors)}</td>
                      <td className={`${td} ${text2}`}>{num(d.other.clicks)}</td>
                      <td className={`${td} ${text3}`}>—</td>
                      <td className={`${td} ${text3}`}>—</td>
                      <td className={`${td} pr-5 ${text3}`}>—</td>
                    </tr>
                  )}
                  {isOpen && d.links.map(l => (
                    <tr key={l.id} className={`border-t ${border} ${subBg}`}>
                      <td className={`px-3 pl-12 py-1.5 text-[12px] ${text2}`}>
                        OF link “{l.name}”{l.code ? ` (c${l.code})` : ''} <span className={text3}>· no account</span>
                      </td>
                      <td className={`${td} ${text3}`}>—</td>
                      <td className={`${td} ${text3}`}>—</td>
                      <td className={`${td} ${text3}`}>—</td>
                      <td className={`${td} ${text3}`}>—</td>
                      <td className={`${td} ${text2}`}>{num(l.subs)}</td>
                      <td className={`${td} pr-5 ${text3}`}>—</td>
                    </tr>
                  ))}
                  {isOpen && d.untracked_subs !== null && (
                    <tr className={`border-t ${border} ${subBg}`}>
                      <td className={`px-3 pl-12 py-1.5 text-[12px] ${text2}`}>Subs not tracked to any link</td>
                      <td className={`${td} ${text3}`}>—</td>
                      <td className={`${td} ${text3}`}>—</td>
                      <td className={`${td} ${text3}`}>—</td>
                      <td className={`${td} ${text3}`}>—</td>
                      <td className={`${td} ${text2}`}>{num(d.untracked_subs)}</td>
                      <td className={`${td} pr-5 ${text3}`}>—</td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </Card>

      <p className={`mt-3 text-[11.5px] leading-relaxed ${text3}`}>
        New subs are entered per creator. Views, link visitors and link clicks are added up automatically from the creator’s Instagram accounts and link pages; they arrive the morning after, so today stays empty. Click a day to see which account brought what. Account subs are those through the account’s connected OnlyFans link; OnlyFans links without an account are listed by name, and what no link explains is “not tracked”. “—” means not measured.
      </p>
    </>
  )
}
