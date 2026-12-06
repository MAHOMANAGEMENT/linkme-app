'use client'

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react'
import { useTheme } from './ThemeProvider'
import { Card, Button, Spinner } from './ui'
import FunnelDaily from './FunnelDaily'
import FunnelAlerts from './FunnelAlerts'
import FunnelTop from './FunnelTop'
import type { FunnelData, FunnelAccount, FunnelUnassignedPage } from '@/lib/funnel'
import type { DailyMetric } from '@/lib/funnel-daily'
import {
  type Stage, type Window, EMPTY_STAGE, addStage, addNullable, change, previousWindow,
  rate, stageOf, sumWindow, weekAverage,
} from '@/lib/funnel-math'

// The funnel per account, creator or manager:
//   reel views → link page visitors → visitors who clicked → new subs
// Numbers come from /api/admin/funnel (lib/funnel.ts explains the sources and
// why a day is only complete the morning after).

type Mode = 'day' | '7d' | '30d'
type View = 'funnel' | 'daily'
type GroupBy = 'manager' | 'creator' | 'account'
type SortKey = 'name' | 'views' | 'visitors' | 'clickers' | 'subs'

interface Props {
  isSuperAdmin: boolean
  editableCreatorIds: string[] | 'all'
}

interface Row {
  key: string
  name: string
  sub?: string
  now: Stage
  before: Stage
  /** 7-day per-day averages, single-day mode only. */
  avg: Stage | null
  /** Every new sub of the creator, creator rows only. */
  allSubs?: number | null
  /** How many of the row's accounts have each stage measured. */
  measured?: { views: number; visitors: number; subs: number; total: number }
  account?: FunnelAccount
  children?: Row[]
}

const NO_MANAGER = 'No manager yet'
const nf = new Intl.NumberFormat('en-US')
const fmt = (v: number | null) => (v === null ? '–' : nf.format(Math.round(v)))
const pct = (v: number | null, digits = 1) => (v === null ? '–' : `${(v * 100).toFixed(digits)}%`)

function dayLabel(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
  })
}

function accountRow(a: FunnelAccount, w: Window, single: boolean): Row {
  return {
    key: a.id,
    name: `@${a.username}`,
    now: stageOf(a, w),
    before: stageOf(a, previousWindow(w)),
    avg: single
      ? {
          views: weekAverage(a.views, w.end),
          visitors: weekAverage(a.visitors, w.end),
          clickers: weekAverage(a.clickers, w.end),
          subs: weekAverage(a.subs, w.end),
        }
      : null,
    account: a,
  }
}

function groupRow(key: string, name: string, children: Row[], extra?: { now: Stage; before: Stage; avg: Stage | null }): Row {
  let now = extra?.now ?? EMPTY_STAGE
  let before = extra?.before ?? EMPTY_STAGE
  let avg: Stage | null = children.some(c => c.avg) || extra?.avg ? extra?.avg ?? EMPTY_STAGE : null
  const measured = { views: 0, visitors: 0, subs: 0, total: children.length }
  for (const c of children) {
    now = addStage(now, c.now)
    before = addStage(before, c.before)
    if (avg && c.avg) avg = addStage(avg, c.avg)
    if (c.now.views !== null) measured.views++
    if (c.now.visitors !== null) measured.visitors++
    if (c.now.subs !== null) measured.subs++
  }
  return { key, name, now, before, avg, measured, children }
}

/** Who looks after an account. Editable for super-admins; saves on blur. */
function ManagerInput({ account, editable, disabled, className, mutedClass, onSave }: {
  account: FunnelAccount
  editable: boolean
  disabled: boolean
  className: string
  mutedClass: string
  onSave: (name: string) => void
}) {
  const [value, setValue] = useState(account.manager || '')
  useEffect(() => { setValue(account.manager || '') }, [account.manager])
  if (!editable) return <span className={`text-[12px] ${mutedClass}`}>{account.manager || '–'}</span>
  return (
    <input
      value={value}
      list="funnel-managers"
      placeholder="Add manager"
      disabled={disabled}
      onChange={e => setValue(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      onBlur={() => {
        const next = value.trim()
        if (next !== (account.manager || '')) onSave(next)
      }}
      className={className}
    />
  )
}

export default function FunnelClient({ isSuperAdmin, editableCreatorIds }: Props) {
  const { resolved } = useTheme()
  const isLight = resolved === 'light'
  const text1 = isLight ? 'text-black/90' : 'text-white/90'
  const text2 = isLight ? 'text-black/50' : 'text-white/50'
  const text3 = isLight ? 'text-black/30' : 'text-white/30'
  const border = isLight ? 'border-black/[0.06]' : 'border-white/[0.06]'
  const rowHover = isLight ? 'hover:bg-black/[0.02]' : 'hover:bg-white/[0.03]'
  const selectCls = `rounded-lg px-2.5 py-1.5 text-[12px] focus:outline-none ${
    isLight ? 'bg-white border border-black/10 text-black/80' : 'bg-white/[0.05] border border-white/10 text-white/90'
  }`
  const pill = (active: boolean) =>
    `px-3 py-1.5 rounded-lg text-[12px] font-medium transition-colors ${
      active
        ? isLight ? 'bg-black text-white' : 'bg-white text-black'
        : isLight ? 'bg-black/[0.04] text-black/50 hover:bg-black/[0.08]' : 'bg-white/[0.04] text-white/50 hover:bg-white/[0.08]'
    }`

  const [data, setData] = useState<FunnelData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>('day')
  const [dayBack, setDayBack] = useState(0)
  const [groupBy, setGroupBy] = useState<GroupBy>('manager')
  const [view, setView] = useState<View>('funnel')
  const [metric, setMetric] = useState<DailyMetric>('subs')
  const [span, setSpan] = useState<7 | 14 | 30>(14)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'visitors', dir: 'desc' })
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  // A single day needs itself, the day before and a week to average over; a
  // 30-day view needs the 30 days before it to compare with.
  const daysNeeded = view === 'daily' ? (span === 30 ? 30 : 15) : mode === '30d' ? 60 : 15

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/admin/funnel?days=${daysNeeded}`, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json?.error || 'Could not load the funnel')
      setData(json as FunnelData)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the funnel')
    } finally {
      setLoading(false)
    }
  }, [daysNeeded])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 4000)
    return () => clearTimeout(t)
  }, [notice])

  const n = data?.days.length ?? 0
  const win: Window = useMemo(() => {
    if (mode === '7d') return { start: n - 7, end: n - 1 }
    if (mode === '30d') return { start: n - 30, end: n - 1 }
    const i = n - 1 - dayBack
    return { start: i, end: i }
  }, [mode, n, dayBack])
  const single = mode === 'day'

  const creatorName = useMemo(
    () => new Map((data?.creators || []).map(c => [c.id, c.name])),
    [data],
  )
  const managers = useMemo(
    () => Array.from(new Set((data?.accounts || []).map(a => a.manager).filter((m): m is string => !!m))).sort(),
    [data],
  )

  const rows: Row[] = useMemo(() => {
    if (!data || n === 0) return []
    const q = query.trim().toLowerCase()
    const accounts = data.accounts.filter(a => {
      if (!q) return true
      return (
        a.username.toLowerCase().includes(q) ||
        (a.manager || '').toLowerCase().includes(q) ||
        (creatorName.get(a.creator_id) || '').toLowerCase().includes(q)
      )
    })
    const accountRows = accounts.map(a => ({
      ...accountRow(a, win, single),
      sub: groupBy === 'creator' ? a.manager || undefined : creatorName.get(a.creator_id),
    }))

    let out: Row[]
    if (groupBy === 'account') {
      out = accountRows
    } else if (groupBy === 'manager') {
      const by = new Map<string, Row[]>()
      for (const r of accountRows) {
        const key = r.account?.manager || NO_MANAGER
        by.set(key, [...(by.get(key) || []), r])
      }
      out = Array.from(by.entries()).map(([name, children]) => groupRow(`m:${name}`, name, children))
    } else {
      const by = new Map<string, Row[]>()
      for (const r of accountRows) {
        const key = r.account!.creator_id
        by.set(key, [...(by.get(key) || []), r])
      }
      out = data.creators
        .filter(c => by.has(c.id) || (!q && c.other_pages.length > 0))
        .map(c => {
          // Pages that send to this creator but belong to none of its accounts
          // still count for the creator.
          const blank: (number | null)[] = data.days.map(() => null)
          const series = { views: blank, visitors: c.other_visitors, clickers: c.other_clickers, subs: blank }
          const row = groupRow(`c:${c.id}`, c.name, by.get(c.id) || [], {
            now: stageOf(series, win),
            before: stageOf(series, previousWindow(win)),
            avg: single
              ? { views: null, visitors: weekAverage(c.other_visitors, win.end), clickers: weekAverage(c.other_clickers, win.end), subs: null }
              : null,
          })
          row.allSubs = sumWindow(c.total_subs, win)
          if (c.other_pages.length > 0) {
            row.sub = `incl. ${c.other_pages.length} page${c.other_pages.length === 1 ? '' : 's'} without an account`
          }
          return row
        })
    }

    const value = (r: Row): number | string =>
      sort.key === 'name' ? r.name.toLowerCase() : r.now[sort.key] ?? -1
    const cmp = (a: Row, b: Row) => {
      const va = value(a), vb = value(b)
      const d = typeof va === 'string' ? va.localeCompare(vb as string) : (va as number) - (vb as number)
      return sort.dir === 'asc' ? d : -d
    }
    out.sort(cmp)
    for (const r of out) r.children?.sort(cmp)

    // Pages that send to a creator but belong to none of its accounts have no
    // manager either. Creator rows already include them; the other two views
    // get one closing row, so all three add up to the same totals.
    if (groupBy !== 'creator' && !q) {
      const blank: (number | null)[] = data.days.map(() => null)
      let now = EMPTY_STAGE
      let before = EMPTY_STAGE
      let avg: Stage | null = single ? EMPTY_STAGE : null
      let pages = 0
      for (const c of data.creators) {
        if (c.other_pages.length === 0) continue
        pages += c.other_pages.length
        const series = { views: blank, visitors: c.other_visitors, clickers: c.other_clickers, subs: blank }
        now = addStage(now, stageOf(series, win))
        before = addStage(before, stageOf(series, previousWindow(win)))
        if (avg) {
          avg = addStage(avg, {
            views: null, subs: null,
            visitors: weekAverage(c.other_visitors, win.end),
            clickers: weekAverage(c.other_clickers, win.end),
          })
        }
      }
      if (pages > 0) {
        out.push({
          key: 'other-pages',
          name: 'Link pages without an account',
          sub: `${pages} page${pages === 1 ? '' : 's'} — assign them in the list below`,
          now, before, avg,
        })
      }
    }
    return out
  }, [data, n, query, groupBy, win, single, sort, creatorName])

  const total = useMemo(() => {
    let now = EMPTY_STAGE
    let before = EMPTY_STAGE
    let allSubs: number | null = null
    for (const r of rows) {
      now = addStage(now, r.now)
      before = addStage(before, r.before)
      if (groupBy === 'creator') allSubs = addNullable(allSubs, r.allSubs ?? null)
    }
    return { now, before, allSubs }
  }, [rows, groupBy])

  const gaps = useMemo(() => {
    const accounts = data?.accounts || []
    return {
      total: accounts.length,
      noPage: accounts.filter(a => a.pages.length === 0).length,
      noOfLink: accounts.filter(a => !a.link?.bound).length,
      noViews: accounts.filter(a => sumWindow(a.views, win) === null).length,
      noManager: accounts.filter(a => !a.manager).length,
    }
  }, [data, win])

  function toggle(key: string) {
    setOpen(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function sortBy(key: SortKey) {
    setSort(prev => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' ? 'asc' : 'desc' }))
  }

  // ── A page that is not in the list: look it up by its address ──────────
  interface FoundPage {
    source: string; page_key: string; url: string | null; destination_url: string | null
    visitors: number; assigned_to: string | null; ignored: boolean
    counts_for: string | null; counts_by: 'manual' | 'code' | 'name' | null
  }
  const [findUrl, setFindUrl] = useState('')
  const [finding, setFinding] = useState(false)
  const [foundPages, setFoundPages] = useState<FoundPage[] | null>(null)
  const [findError, setFindError] = useState<string | null>(null)

  async function findPage() {
    if (!findUrl.trim()) return
    setFinding(true); setFindError(null); setFoundPages(null)
    try {
      const res = await fetch('/api/admin/funnel/find-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: findUrl }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || 'Could not look the page up')
      setFoundPages(json.pages || [])
    } catch (e) {
      setFindError(e instanceof Error ? e.message : 'Could not look the page up')
    } finally {
      setFinding(false)
    }
  }

  async function post(url: string, body: Record<string, unknown>, okText: string, busyKey: string) {
    setBusy(busyKey)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || 'Could not save')
      setNotice({ kind: 'ok', text: okText })
      await load(true)
      return true
    } catch (e) {
      setNotice({ kind: 'error', text: e instanceof Error ? e.message : 'Could not save' })
      return false
    } finally {
      setBusy(null)
    }
  }

  function canEdit(creatorId: string | null): boolean {
    if (isSuperAdmin || editableCreatorIds === 'all') return true
    return !!creatorId && editableCreatorIds.includes(creatorId)
  }

  // ── Cells ──────────────────────────────────────────────────────────────

  function Delta({ now, before }: { now: number | null; before: number | null }) {
    const c = change(now, before)
    if (c === null) return null
    const up = c >= 0
    return (
      <span className={up ? 'text-emerald-500' : 'text-rose-500'}>
        {up ? '▲' : '▼'} {Math.abs(c * 100).toFixed(0)}%
      </span>
    )
  }

  function Metric({ row, k, hint }: { row: Row; k: keyof Stage; hint?: string }) {
    const v = row.now[k]
    return (
      <td className="px-3 py-2 text-right align-top">
        <div className={`text-[13px] tabular-nums ${v === null ? text3 : text1}`} title={v === null ? 'Not measured' : undefined}>
          {fmt(v)}
        </div>
        <div className={`text-[10.5px] tabular-nums leading-tight ${text3}`}>
          <Delta now={v} before={row.before[k]} />
          {row.avg && row.avg[k] !== null && <span className="ml-1.5">ø {fmt(row.avg[k])}</span>}
        </div>
        {hint && <div className={`text-[10px] leading-tight ${text3}`}>{hint}</div>}
      </td>
    )
  }

  function Rate({ part, whole }: { part: number | null; whole: number | null }) {
    const r = rate(part, whole)
    return (
      <td className={`px-2 py-2 text-right align-top text-[11.5px] tabular-nums ${r === null ? text3 : text2}`}>
        {pct(r, r !== null && r < 0.1 ? 2 : 1)}
      </td>
    )
  }

  function Badges({ a }: { a: FunnelAccount }) {
    const chip = (label: string, tone: 'amber' | 'red' | 'muted', title: string) => (
      <span
        key={label}
        title={title}
        className={`inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium ${
          tone === 'red' ? 'bg-rose-500/10 text-rose-500' : tone === 'amber' ? 'bg-amber-500/10 text-amber-500' : isLight ? 'bg-black/[0.05] text-black/45' : 'bg-white/[0.06] text-white/45'
        }`}
      >
        {label}
      </span>
    )
    const out: JSX.Element[] = []
    if (a.status === 'removed') out.push(chip('gone', 'red', 'Instagram no longer shows this account'))
    else if (a.status === 'restricted' || a.status === 'private' || a.status === 'partial') {
      out.push(chip(a.status, 'amber', 'Instagram hides this account or its reels from visitors who are not logged in, so views cannot be read'))
    }
    if (a.pages.length === 0) out.push(chip('no link page', 'amber', 'No link page is matched to this account — visitors and clicks are missing'))
    if (!a.link?.bound) {
      const code = a.pages.find(p => p.of_code)?.of_code
      out.push(chip('no OF link', 'amber', `No Infloww tracking link is connected — subs cannot be attributed to this account${code ? `. Its link page sends to c${code}` : ''}`))
    }
    if (a.link_mismatch) {
      out.push(chip('wrong OF link?', 'amber', `Connected to c${a.link_mismatch.connected}, but its link page sends to c${a.link_mismatch.page}. Connect that link on the Links page`))
    }
    return out.length ? <span className="ml-2 inline-flex flex-wrap gap-1 align-middle">{out}</span> : null
  }

  function renderRow(row: Row, depth: number): JSX.Element {
    const hasChildren = !!row.children && row.children.length > 0
    const isOpen = open.has(row.key)
    const a = row.account
    const m = row.measured
    const partial = (count: number) => (m && m.total > 0 && count < m.total ? `${count} of ${m.total} accounts` : undefined)
    return (
      <Fragment key={row.key}>
        <tr className={`border-t ${border} ${rowHover} ${depth === 0 && hasChildren ? (isLight ? 'bg-black/[0.015]' : 'bg-white/[0.015]') : ''}`}>
          <td className="px-3 py-2 align-top" style={{ paddingLeft: 12 + depth * 22 }}>
            <div className="flex items-start gap-1.5">
              {hasChildren ? (
                <button type="button" onClick={() => toggle(row.key)} aria-label={isOpen ? 'Collapse' : 'Expand'} className={`mt-0.5 ${text3}`}>
                  {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                </button>
              ) : (
                <span className="w-3.5" />
              )}
              <div className="min-w-0">
                <div className={`text-[13px] ${depth === 0 && hasChildren ? 'font-semibold' : ''} ${text1}`}>
                  {a ? (
                    <a href={`https://instagram.com/${a.username}`} target="_blank" rel="noreferrer" className="hover:underline">{row.name}</a>
                  ) : hasChildren ? (
                    <button type="button" onClick={() => toggle(row.key)} className="hover:underline text-left">{row.name}</button>
                  ) : row.name}
                  {hasChildren && <span className={`ml-2 text-[11px] font-normal ${text3}`}>{row.children!.length} account{row.children!.length === 1 ? '' : 's'}</span>}
                  {a && <Badges a={a} />}
                </div>
                {row.sub && <div className={`text-[11px] ${text3}`}>{row.sub}</div>}
              </div>
            </div>
          </td>
          {groupBy === 'account' && <td className="px-3 py-2 align-top">{a && (
              <ManagerInput
                account={a}
                editable={isSuperAdmin}
                disabled={busy === `mgr:${a.id}`}
                mutedClass={a.manager ? text2 : text3}
                className={`w-28 rounded px-2 py-1 text-[12px] bg-transparent border ${border} ${text1} focus:outline-none focus:border-blue-400/50 ${isLight ? 'placeholder:text-black/25' : 'placeholder:text-white/20'}`}
                onSave={name => post(
                  '/api/admin/funnel/manager',
                  { social_account_id: a.id, manager: name },
                  name ? `@${a.username} → ${name}` : `Manager removed from @${a.username}`,
                  `mgr:${a.id}`,
                )}
              />
            )}</td>}
          <Metric row={row} k="views" hint={partial(m?.views ?? 0)} />
          <Rate part={row.now.visitors} whole={row.now.views} />
          <Metric row={row} k="visitors" hint={partial(m?.visitors ?? 0)} />
          <Rate part={row.now.clickers} whole={row.now.visitors} />
          <Metric row={row} k="clickers" />
          <Rate part={row.now.subs} whole={row.now.clickers} />
          <Metric row={row} k="subs" hint={partial(m?.subs ?? 0)} />
          {groupBy === 'creator' && (
            <td className={`px-3 py-2 text-right align-top text-[13px] tabular-nums ${row.allSubs == null ? text3 : text2}`}>
              {depth === 0 ? fmt(row.allSubs ?? null) : ''}
            </td>
          )}
        </tr>
        {hasChildren && isOpen && row.children!.map(c => renderRow(c, depth + 1))}
      </Fragment>
    )
  }

  // `id` is the React key: three columns share the label "→".
  const th = (id: string, label: string, key?: SortKey, align: 'left' | 'right' = 'right', title?: string) => (
    <th
      key={id}
      title={title}
      onClick={key ? () => sortBy(key) : undefined}
      className={`px-3 py-2.5 ${align === 'left' ? 'text-left' : 'text-right'} text-[10.5px] font-medium uppercase tracking-wider select-none ${key ? 'cursor-pointer' : ''} ${
        key && sort.key === key ? (isLight ? 'text-black/70' : 'text-white/70') : text3
      }`}
    >
      {label}
      {key && sort.key === key && <span className="ml-1">{sort.dir === 'asc' ? '↑' : '↓'}</span>}
    </th>
  )

  // ── Pages nobody owns yet ──────────────────────────────────────────────

  function UnassignedRow({ p }: { p: FunnelUnassignedPage }) {
    const key = `${p.source}:${p.page_key}`
    const pool = (data?.accounts || []).filter(a => (p.creator_id ? a.creator_id === p.creator_id : true))
    const editable = p.creator_id ? canEdit(p.creator_id) : isSuperAdmin || editableCreatorIds === 'all' || editableCreatorIds.length > 0
    return (
      <tr className={`border-t ${border}`}>
        <td className="px-3 py-2">
          <div className={`text-[12.5px] ${text1}`}>
            {p.url ? <a href={p.url} target="_blank" rel="noreferrer" className="hover:underline">{p.page_key}</a> : p.page_key}
          </div>
          <div className={`text-[11px] ${text3}`}>
            {p.source === 'slt' ? 'slt.bio' : 'link-hub'}
            {p.creator_id && <> · sends to {creatorName.get(p.creator_id) || 'a creator'}</>}
            {p.destination_url && <> · {p.destination_url.replace(/^https?:\/\//, '')}</>}
          </div>
        </td>
        <td className={`px-3 py-2 text-right text-[12.5px] tabular-nums ${text1}`}>{fmt(p.visitors)}</td>
        <td className={`px-3 py-2 text-right text-[12.5px] tabular-nums ${text2}`}>{fmt(p.clickers)}</td>
        <td className="px-3 py-2 text-right">
          {editable ? (
            <select
              className={selectCls}
              value=""
              disabled={busy === key}
              onChange={e => {
                const v = e.target.value
                if (!v) return
                if (v === '__ignore__') {
                  post('/api/admin/funnel/assign', { source: p.source, page_key: p.page_key, ignored: true }, `${p.page_key} is no longer listed`, key)
                } else {
                  const acc = pool.find(a => a.id === v)
                  post('/api/admin/funnel/assign', { source: p.source, page_key: p.page_key, social_account_id: v }, `${p.page_key} → @${acc?.username || 'account'}`, key)
                }
              }}
            >
              <option value="">Assign to account…</option>
              {pool.map(a => (
                <option key={a.id} value={a.id}>
                  @{a.username}{p.creator_id ? '' : ` · ${creatorName.get(a.creator_id) || ''}`}
                </option>
              ))}
              {isSuperAdmin && <option value="__ignore__">Not an Instagram account</option>}
            </select>
          ) : (
            <span className={`text-[11px] ${text3}`}>Ask an admin</span>
          )}
        </td>
      </tr>
    )
  }

  // ── Render ─────────────────────────────────────────────────────────────

  const periodLabel = !data || n === 0
    ? ''
    : single
      ? dayLabel(data.days[win.start] || data.days[n - 1])
      : `${dayLabel(data.days[Math.max(0, win.start)])} – ${dayLabel(data.days[win.end])}`

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className={`text-xl font-semibold tracking-tight ${text1}`}>Funnel</h1>
          <p className={`text-[13px] mt-1 ${text2}`}>
            {view === 'daily' ? 'Day by day, per creator and split by Instagram account' : <>Reel views → link page visitors → clicks → subs{periodLabel && <> · {periodLabel}</>}</>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className={`flex gap-1 pr-2 mr-1 border-r ${border}`}>
            <button type="button" className={pill(view === 'funnel')} onClick={() => setView('funnel')}>Funnel</button>
            <button
              type="button"
              className={pill(view === 'daily')}
              onClick={() => { if (view !== 'daily') { setView('daily'); setGroupBy('creator'); setOpen(new Set()) } }}
            >
              Daily
            </button>
          </div>
          {view === 'funnel' ? (
            <div className="flex gap-1">
              {(['day', '7d', '30d'] as Mode[]).map(m => (
                <button key={m} type="button" className={pill(mode === m)} onClick={() => setMode(m)}>
                  {m === 'day' ? 'Day' : m === '7d' ? '7 days' : '30 days'}
                </button>
              ))}
            </div>
          ) : (
            <>
              <select className={selectCls} value={metric} onChange={e => setMetric(e.target.value as DailyMetric)} aria-label="Number">
                <option value="subs">New subs</option>
                <option value="visitors">Link page visitors</option>
                <option value="clickers">Visitors who clicked</option>
                <option value="views">Reel views</option>
              </select>
              <div className="flex gap-1">
                {([7, 14, 30] as const).map(d => (
                  <button key={d} type="button" className={pill(span === d)} onClick={() => setSpan(d)}>{d} days</button>
                ))}
              </div>
            </>
          )}
          {view === 'funnel' && single && data && n > 0 && (
            <select className={selectCls} value={dayBack} onChange={e => setDayBack(Number(e.target.value))} aria-label="Day">
              {Array.from({ length: Math.min(7, n) }, (_, i) => (
                <option key={i} value={i}>{i === 0 ? `Yesterday · ${dayLabel(data.days[n - 1])}` : dayLabel(data.days[n - 1 - i])}</option>
              ))}
            </select>
          )}
          <Button variant="ghost" onClick={() => load()} disabled={loading} aria-label="Reload">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {data && (
        <FunnelAlerts
          data={data}
          busy={busy}
          onAnswer={(drop, answer) => post(
            '/api/admin/funnel/reach-check',
            // Keep answering the same question when the start day drifts by a day.
            { social_account_id: drop.account_id, since: drop.check?.since ?? drop.since, answer },
            'Answer saved',
            `reach:${drop.account_id}`,
          )}
        />
      )}

      {/* Totals */}
      {view === 'funnel' && <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {([
          { k: 'views', label: 'Reel views', share: null, of: '' },
          { k: 'visitors', label: 'Link page visitors', share: rate(total.now.visitors, total.now.views), of: 'of views' },
          { k: 'clickers', label: 'Visitors who clicked', share: rate(total.now.clickers, total.now.visitors), of: 'of visitors' },
          { k: 'subs', label: 'New subs (tracked links)', share: rate(total.now.subs, total.now.clickers), of: 'of clickers' },
        ] as { k: keyof Stage; label: string; share: number | null; of: string }[]).map(c => (
          <Card key={c.k} className="px-4 py-3">
            <div className={`text-[11px] uppercase tracking-wider ${text3}`}>{c.label}</div>
            <div className={`mt-1 text-2xl font-semibold tabular-nums ${text1}`}>{fmt(total.now[c.k])}</div>
            <div className={`text-[11px] tabular-nums ${text3}`}>
              <Delta now={total.now[c.k]} before={total.before[c.k]} />
              <span className={total.before[c.k] !== null ? 'ml-1.5' : ''}>{single ? 'vs day before' : 'vs period before'}</span>
              {c.share !== null && <span className="ml-1.5">· {pct(c.share, c.share < 0.1 ? 2 : 1)} {c.of}</span>}
            </div>
          </Card>
        ))}
      </div>}

      {view === 'funnel' && data && n > 0 && win.start >= 0 && <FunnelTop data={data} win={win} />}

      {/* What is missing */}
      {view === 'funnel' && data && gaps.total > 0 && (
        <div className={`flex flex-wrap gap-x-5 gap-y-1 text-[12px] ${text2}`}>
          <span>{gaps.total} accounts</span>
          <span title="Instagram hides the reels of these accounts from visitors who are not logged in, or nothing was posted in the last 7 days">
            {gaps.noViews} without views
          </span>
          <span title="No link page is matched to these accounts yet">{gaps.noPage} without a link page</span>
          <span title="No Infloww tracking link is connected, so subs cannot be attributed">{gaps.noOfLink} without an OF link</span>
          <span>{gaps.noManager} without a manager</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1">
          {(['manager', 'creator', 'account'] as GroupBy[]).map(g => (
            <button key={g} type="button" className={pill(groupBy === g)} onClick={() => { setGroupBy(g); setOpen(new Set()) }}>
              {g === 'manager' ? 'By manager' : g === 'creator' ? 'By creator' : 'All accounts'}
            </button>
          ))}
        </div>
        <input
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search account, creator or manager"
          className={`w-64 rounded-lg px-3 py-1.5 text-[12px] focus:outline-none ${
            isLight ? 'bg-white border border-black/10 text-black/80 placeholder:text-black/25' : 'bg-white/[0.05] border border-white/10 text-white/90 placeholder:text-white/20'
          }`}
        />
      </div>

      <datalist id="funnel-managers">{managers.map(m => <option key={m} value={m} />)}</datalist>

      {error ? (
        <Card className="px-4 py-6 text-center">
          <p className="text-[13px] text-rose-500">{error}</p>
          <Button className="mt-3" onClick={() => load()}>Try again</Button>
        </Card>
      ) : loading && !data ? (
        <div className="flex justify-center py-16"><Spinner size={22} className={text3} /></div>
      ) : view === 'daily' && data ? (
        <FunnelDaily data={data} group={groupBy} metric={metric} span={span} query={query} loading={loading} />
      ) : rows.length === 0 ? (
        <div className={`text-center py-12 text-[13px] ${text2}`}>No accounts to show</div>
      ) : (
        <div className={`rounded-xl border ${border} overflow-x-auto transition-opacity ${loading ? 'opacity-50' : ''}`}>
          <table className="w-full min-w-[860px]">
            <thead>
              <tr className={isLight ? 'bg-black/[0.02]' : 'bg-white/[0.02]'}>
                {th('name', groupBy === 'manager' ? 'Manager' : groupBy === 'creator' ? 'Creator' : 'Account', 'name', 'left')}
                {groupBy === 'account' && th('manager', 'Manager', undefined, 'left')}
                {th('views', 'Reel views', 'views', 'right', 'Views gained on reels from the last 7 days')}
                {th('r1', '→', undefined, 'right', 'Visitors per view')}
                {th('visitors', 'Visitors', 'visitors', 'right', 'Unique visitors on the link page')}
                {th('r2', '→', undefined, 'right', 'Share of visitors who clicked')}
                {th('clickers', 'Clicked', 'clickers', 'right', 'Unique visitors who clicked through to OnlyFans')}
                {th('r3', '→', undefined, 'right', 'Subs per clicking visitor')}
                {th('subs', 'Subs', 'subs', 'right', 'New subs through the account’s Infloww tracking link')}
                {groupBy === 'creator' && th('allsubs', 'All subs', undefined, 'right', 'Every new sub of the creator, as entered on Conversions')}
              </tr>
            </thead>
            <tbody>{rows.map(r => renderRow(r, 0))}</tbody>
          </table>
        </div>
      )}

      {view === 'funnel' && <p className={`text-[11.5px] leading-relaxed ${text3}`}>
        Days are UTC. Views and subs for a day are read the following morning, so the newest complete day is yesterday.
        ▲▼ compares with the {single ? 'day' : 'period'} before{single ? '; ø is the average of the 7 days before' : ''}. “–” means not measured, not zero.
      </p>}

      {data && (
        <div className="space-y-2">
          <div>
            <h2 className={`text-[13px] font-semibold uppercase tracking-wider ${text2}`}>Link pages without an account</h2>
            <p className={`text-[12px] mt-1 ${text3}`}>
              {data.unassigned.length > 0
                ? 'These pages had visitors in the loaded days but are matched to no Instagram account. Pages that send to a known creator already count for that creator.'
                : 'No page with visitors in the loaded days is waiting for an account.'}
              {' '}Listed are only pages with visitors whose OnlyFans link points at one of your creators — a new or quiet page, or one that sends somewhere else first, is not. Find it by its address below.
            </p>
          </div>

          {(isSuperAdmin || editableCreatorIds === 'all' || editableCreatorIds.length > 0) && (
            <div className={`rounded-xl border ${border} p-3 space-y-2`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className={`text-[12.5px] font-medium ${text1}`}>Page not listed?</span>
                <input
                  value={findUrl}
                  onChange={e => setFindUrl(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') findPage() }}
                  placeholder="Paste the funnel link, e.g. https://example.com/mypage"
                  className={`flex-1 min-w-[260px] rounded-lg px-2.5 py-1.5 text-[12px] focus:outline-none ${
                    isLight ? 'bg-white border border-black/10 text-black/80 placeholder:text-black/30' : 'bg-white/[0.05] border border-white/10 text-white/90 placeholder:text-white/25'
                  }`}
                />
                <button
                  onClick={findPage}
                  disabled={finding || !findUrl.trim()}
                  className={`rounded-lg px-3 py-1.5 text-[12px] font-medium disabled:opacity-40 ${isLight ? 'bg-black text-white' : 'bg-white text-black'}`}
                >
                  {finding ? 'Looking…' : 'Find'}
                </button>
              </div>
              {findError && <p className="text-[12px] text-red-400">{findError}</p>}
              {foundPages && foundPages.length === 0 && (
                <p className={`text-[12px] ${text2}`}>
                  No page with this address has reported visitors yet. slt.bio pages (also on clickylo.co and its other
                  domains) only show up after their first visitor — once that happens, a page named exactly like the
                  Instagram account is matched to it automatically, nothing to assign. If the page has had visitors for
                  days and is still missing, check the spelling of the link in the story, or the page lives in another tool.
                </p>
              )}
              {foundPages && foundPages.map(fp => {
                const key = `find:${fp.source}:${fp.page_key}`
                const pool = (data.accounts || []).filter(a => canEdit(a.creator_id))
                return (
                  <div key={key} className="flex flex-wrap items-center gap-2">
                    <span className={`text-[12.5px] ${text1}`}>{fp.page_key}</span>
                    <span className={`text-[11px] ${text3}`}>
                      {fp.source === 'slt' ? 'slt.bio' : 'link-hub'} · {fmt(fp.visitors)} visitors in 30 days
                      {fp.destination_url && <> · sends to {fp.destination_url.replace(/^https?:\/\//, '')}</>}
                      {fp.ignored && <> · marked as not an Instagram page</>}
                    </span>
                    {fp.counts_for && (
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-500">
                        already counts for @{fp.counts_for}
                        {fp.counts_by === 'name' ? ' (same name)' : fp.counts_by === 'code' ? ' (its OnlyFans link)' : ' (assigned by hand)'} — nothing to do
                      </span>
                    )}
                    <select
                      className={selectCls}
                      value=""
                      disabled={busy === key}
                      onChange={e => {
                        const v = e.target.value
                        if (!v) return
                        const acc = pool.find(a => a.id === v)
                        post('/api/admin/funnel/assign', { source: fp.source, page_key: fp.page_key, social_account_id: v }, `${fp.page_key} → @${acc?.username || 'account'}`, key)
                          .then(ok => { if (ok) { setFoundPages(null); setFindUrl('') } })
                      }}
                    >
                      <option value="">{fp.counts_for ? 'Move to another account…' : 'Assign to account…'}</option>
                      {pool.map(a => (
                        <option key={a.id} value={a.id}>@{a.username} · {creatorName.get(a.creator_id) || ''}</option>
                      ))}
                    </select>
                  </div>
                )
              })}
            </div>
          )}

          {data.unassigned.length > 0 && <div className={`rounded-xl border ${border} overflow-x-auto`}>
            <table className="w-full min-w-[640px]">
              <thead>
                <tr className={isLight ? 'bg-black/[0.02]' : 'bg-white/[0.02]'}>
                  {th('u-page', 'Page', undefined, 'left')}
                  {th('u-visitors', `Visitors · ${n} days`)}
                  {th('u-clicked', 'Clicked')}
                  {th('u-owner', 'Belongs to')}
                </tr>
              </thead>
              <tbody>{data.unassigned.map(p => <UnassignedRow key={`${p.source}:${p.page_key}`} p={p} />)}</tbody>
            </table>
          </div>}
        </div>
      )}

      {notice && (
        <div className={`fixed bottom-8 right-8 z-[100] rounded-xl px-4 py-2.5 text-[13px] text-white shadow-lg backdrop-blur-xl ${notice.kind === 'ok' ? 'bg-emerald-500/90' : 'bg-red-500/90'}`}>
          {notice.text}
        </div>
      )}
    </div>
  )
}
