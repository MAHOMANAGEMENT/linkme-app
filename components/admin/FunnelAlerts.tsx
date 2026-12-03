'use client'

import { useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react'
import { useTheme } from './ThemeProvider'
import type { FunnelData } from '@/lib/funnel'
import type { ReachAnswer, ReachDrop } from '@/lib/funnel-alerts'

// Accounts whose reach fell by half while they kept posting, each with the
// question a manager answers once: shadowbanned or not? (lib/funnel-alerts.ts)

const nf = new Intl.NumberFormat('en-US')
const perDay = (v: number) => nf.format(Math.round(v))
const reels = (v: number) => (Math.round(v * 10) / 10).toString()

const ANSWER_LABEL: Record<ReachAnswer, string> = {
  yes: 'Shadowbanned',
  no: 'Other cause',
  unknown: 'Checking',
}

function shortDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

export default function FunnelAlerts({ data, busy, onAnswer }: {
  data: FunnelData
  busy: string | null
  onAnswer: (drop: ReachDrop, answer: ReachAnswer) => void
}) {
  const { resolved } = useTheme()
  const isLight = resolved === 'light'
  const text1 = isLight ? 'text-black/90' : 'text-white/90'
  const text2 = isLight ? 'text-black/55' : 'text-white/55'
  const text3 = isLight ? 'text-black/35' : 'text-white/35'
  const border = isLight ? 'border-black/[0.06]' : 'border-white/[0.06]'
  const [open, setOpen] = useState(true)
  const [editing, setEditing] = useState<string | null>(null)

  const drops = data.alerts || []
  if (drops.length === 0) return null

  const accountById = new Map(data.accounts.map(a => [a.id, a]))
  const creatorName = new Map(data.creators.map(c => [c.id, c.name]))
  const unanswered = drops.filter(d => !d.check).length

  const btn = (active: boolean) =>
    `px-2.5 py-1 rounded-lg text-[11.5px] font-medium transition-colors disabled:opacity-50 ${
      active
        ? isLight ? 'bg-black text-white' : 'bg-white text-black'
        : isLight ? 'bg-black/[0.05] text-black/60 hover:bg-black/[0.09]' : 'bg-white/[0.06] text-white/60 hover:bg-white/[0.1]'
    }`

  return (
    <div className={`rounded-xl border ${isLight ? 'border-amber-500/30 bg-amber-500/[0.04]' : 'border-amber-400/20 bg-amber-400/[0.04]'}`}>
      <button type="button" onClick={() => setOpen(o => !o)} className="flex w-full items-center gap-2 px-4 py-3 text-left">
        <AlertTriangle className="h-4 w-4 text-amber-500" />
        <span className={`text-[13px] font-semibold ${text1}`}>Reach drops</span>
        <span className={`text-[12px] ${text2}`}>
          {drops.length} account{drops.length === 1 ? '' : 's'} lost half their reach while posting as before
          {unanswered > 0 && <> · {unanswered} to answer</>}
        </span>
        <span className={`ml-auto ${text3}`}>{open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</span>
      </button>
      {open && (
        <div>
          {drops.map(d => {
            const a = accountById.get(d.account_id)
            if (!a) return null
            const key = `reach:${d.account_id}`
            const answering = !d.check || editing === d.account_id
            return (
              <div key={d.account_id} className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-t ${border} px-4 py-2.5`}>
                <div className="min-w-0 flex-1">
                  <div className={`text-[13px] ${text1}`}>
                    <a href={`https://instagram.com/${a.username}`} target="_blank" rel="noreferrer" className="font-medium hover:underline">@{a.username}</a>
                    <span className={`ml-2 text-[11.5px] ${text3}`}>
                      {creatorName.get(a.creator_id)}{a.manager ? ` · ${a.manager}` : ''}
                    </span>
                  </div>
                  <div className={`text-[12px] tabular-nums ${text2}`}>
                    {d.metric === 'views' ? 'Views' : 'Link page visitors'} per day:{' '}
                    <span className={text1}>{perDay(d.before)}</span> → <span className="text-rose-500 font-medium">{perDay(d.now)}</span>{' '}
                    (−{Math.round(d.drop * 100)}%) since {shortDay(d.since)}
                    {d.posts_before !== null && d.posts_now !== null
                      ? <> · output {reels(d.posts_before)} → {reels(d.posts_now)} posts per day</>
                      : <> · output not readable ({a.status || 'unknown'})</>}
                  </div>
                </div>
                {answering ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`mr-1 text-[11.5px] ${text3}`}>Shadowbanned?</span>
                    {(['yes', 'no', 'unknown'] as ReachAnswer[]).map(answer => (
                      <button
                        key={answer}
                        type="button"
                        disabled={busy === key}
                        className={btn(d.check?.answer === answer)}
                        onClick={() => { setEditing(null); onAnswer(d, answer) }}
                      >
                        {answer === 'yes' ? 'Yes' : answer === 'no' ? 'No, other cause' : 'Don’t know, I’ll check'}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className={`text-[12px] ${text2}`}>
                    <span className={`font-medium ${d.check!.answer === 'yes' ? 'text-rose-500' : text1}`}>{ANSWER_LABEL[d.check!.answer]}</span>
                    <span className={`ml-1.5 ${text3}`}>
                      {d.check!.answered_by_name || 'someone'} · {shortDay(d.check!.answered_at.slice(0, 10))}
                    </span>
                    <button type="button" onClick={() => setEditing(d.account_id)} className={`ml-2 underline ${text3}`}>change</button>
                  </div>
                )}
              </div>
            )
          })}
          <p className={`border-t ${border} px-4 py-2 text-[11px] ${text3}`}>
            Last 3 days against the 7 days before. Uses reel views once an account has enough view history, link page visitors until then. Your answer is saved with your name.
          </p>
        </div>
      )}
    </div>
  )
}
