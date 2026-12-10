import { describe, it, expect } from 'vitest'
import {
  accountByName, buildFunnel, funnelDays, pageRef, pageSlug, parseOfLink, resolvePageOwners, shiftDay,
  type FunnelAccountRow, type FunnelCreatorRow, type FunnelLinkRow, type FunnelPageRow,
} from '@/lib/funnel'
import { change, previousWindow, rate, sumWindow, weekAverage } from '@/lib/funnel-math'

const creators: FunnelCreatorRow[] = [
  { id: 'c-lily', display_name: 'Lily', of_handle: 'LilyyBrown' },
  { id: 'c-sophia', display_name: 'Sophia', of_handle: 'sophiaawest' },
  { id: 'c-alice', display_name: 'Alice', of_handle: null },
]

const account = (id: string, creator_id: string, username: string, manager: string | null = null): FunnelAccountRow =>
  ({ id, creator_id, username, platform: 'instagram', status: 'ok', manager })

const accounts: FunnelAccountRow[] = [
  account('a-ohits', 'c-lily', 'ohitsliily', 'Jano'),
  account('a-miss', 'c-lily', 'misslilybrown', 'Jano'),
  account('a-soph-dot', 'c-sophia', 'sophiaa.wesst', 'Felix'),
  account('a-soph', 'c-sophia', 'sophiaawesst', 'Felix'),
  account('a-its', 'c-sophia', 'its.sophiawest', 'Felix'),
  account('a-alice', 'c-alice', 'alicegotrhythm'),
]

const link = (id: string, creator_id: string, social_account_id: string, code: string | null): FunnelLinkRow =>
  ({ id, creator_id, social_account_id, label: id, infloww_link_id: code ? `inf-${id}` : null, infloww_code: code })

const links: FunnelLinkRow[] = [
  link('l-ohits', 'c-lily', 'a-ohits', '36'),
  link('l-miss', 'c-lily', 'a-miss', '43'),
  link('l-soph', 'c-sophia', 'a-soph', null),
]

const page = (page_key: string, destination_url: string | null, source = 'linkhub'): FunnelPageRow => ({
  source, page_key, slug: source === 'slt' ? null : page_key.split('/').pop() || null,
  url: source === 'slt' ? null : `https://${page_key}`, destination_url,
})

describe('parseOfLink', () => {
  it('reads the handle and the campaign code', () => {
    expect(parseOfLink('https://onlyfans.com/LilyyBrown/c36')).toEqual({ handle: 'lilyybrown', code: '36' })
    expect(parseOfLink('https://onlyfans.com/lilyybrown')).toEqual({ handle: 'lilyybrown', code: null })
  })
  it('is null for anything that is not an OnlyFans link', () => {
    expect(parseOfLink(null)).toBeNull()
    expect(parseOfLink('https://example.com/x/c36')).toBeNull()
  })
})

describe('accountByName', () => {
  it('tells apart two accounts that differ by one dot', () => {
    expect(accountByName('sophiaawesst', accounts)?.id).toBe('a-soph')
    expect(accountByName('sophiaa-wesst', accounts)?.id).toBe('a-soph-dot')
    expect(accountByName('sophiaa.wesst', accounts)?.id).toBe('a-soph-dot')
  })
  it('accepts a name written without separators when only one account fits', () => {
    expect(accountByName('itssophiawest', accounts)?.id).toBe('a-its')
  })
  it('refuses when two accounts collapse to the same letters', () => {
    const two = [account('x', 'c', 'so.phia'), account('y', 'c', 'sop.hia')]
    expect(accountByName('sophia', two)).toBeNull()
  })
  it('never matches a near miss', () => {
    expect(accountByName('lilybrown', accounts)).toBeNull()
    expect(accountByName('', accounts)).toBeNull()
  })
})

describe('resolvePageOwners', () => {
  const pages = [
    page('ohitsliily.com/promo', 'https://onlyfans.com/lilyybrown/c36'),          // code
    page('ohitsliily.com/lilybrown', 'https://onlyfans.com/lilyybrown/c99'),      // creator only
    page('itssophiawesst.com/sophiaawesst', 'https://onlyfans.com/sophiaawest/c32'), // name inside creator
    page('alicegotrhythm', null, 'slt'),                                          // name, no destination
    page('somewhere.com/unknown', 'https://onlyfans.com/nobody/c1'),              // nothing
    page('ohitsliily.com/misslilybrown', 'https://onlyfans.com/sophiaawest/c5'),  // name of another creator's account
  ]
  const run = (overrides: Parameters<typeof resolvePageOwners>[0]['overrides'] = []) =>
    resolvePageOwners({ pages, accounts, links, creators, overrides })
  const get = (m: ReturnType<typeof run>, key: string, source = 'linkhub') => m.get(pageRef(source, key))!

  it('follows the OnlyFans link to the tracking link and its account first', () => {
    expect(get(run(), 'ohitsliily.com/promo')).toMatchObject({ origin: 'code', social_account_id: 'a-ohits', creator_id: 'c-lily' })
  })
  it('keeps the creator when the code is unknown and no account is named', () => {
    expect(get(run(), 'ohitsliily.com/lilybrown')).toMatchObject({ origin: 'creator', social_account_id: null, creator_id: 'c-lily' })
  })
  it('falls back to the page name', () => {
    expect(get(run(), 'itssophiawesst.com/sophiaawesst')).toMatchObject({ origin: 'name', social_account_id: 'a-soph' })
    expect(get(run(), 'alicegotrhythm', 'slt')).toMatchObject({ origin: 'name', social_account_id: 'a-alice', creator_id: 'c-alice' })
  })
  it('does not put a page on an account of a different creator than it sends to', () => {
    expect(get(run(), 'ohitsliily.com/misslilybrown')).toMatchObject({ origin: 'creator', social_account_id: null, creator_id: 'c-sophia' })
  })
  it('leaves an unknown page unowned', () => {
    expect(get(run(), 'somewhere.com/unknown')).toMatchObject({ origin: 'none', social_account_id: null, creator_id: null })
  })
  it('lets a hand-made assignment win, and an ignore silence a page', () => {
    const m = run([
      { source: 'linkhub', page_key: 'ohitsliily.com/promo', social_account_id: 'a-miss', ignored: false },
      { source: 'linkhub', page_key: 'somewhere.com/unknown', social_account_id: null, ignored: true },
    ])
    expect(get(m, 'ohitsliily.com/promo')).toMatchObject({ origin: 'manual', social_account_id: 'a-miss' })
    expect(get(m, 'somewhere.com/unknown')).toMatchObject({ origin: 'ignored', social_account_id: null })
  })
  it('falls back to automatic when the assigned account is not loaded', () => {
    const m = run([{ source: 'linkhub', page_key: 'ohitsliily.com/promo', social_account_id: 'gone', ignored: false }])
    expect(get(m, 'ohitsliily.com/promo')).toMatchObject({ origin: 'code', social_account_id: 'a-ohits' })
  })
})

describe('days', () => {
  it('shifts across a month end', () => {
    expect(shiftDay('2026-11-30', 1)).toBe('2026-12-01')
    expect(shiftDay('2026-12-01', -1)).toBe('2026-11-30')
  })
  it('ends yesterday, oldest first', () => {
    expect(funnelDays(new Date('2026-12-03T11:00:00Z'), 3)).toEqual(['2026-11-30', '2026-12-01', '2026-12-02'])
  })
  it('names a page by its last path part', () => {
    expect(pageSlug({ slug: null, page_key: 'ohitsliily.com/LilyBrown' })).toBe('lilybrown')
    expect(pageSlug({ slug: 'Abc', page_key: 'x.com/zzz' })).toBe('abc')
  })
})

describe('buildFunnel', () => {
  const days = ['2026-12-01', '2026-12-02']
  const pages = [
    page('ohitsliily.com/promo', 'https://onlyfans.com/lilyybrown/c36'),
    page('ohitsliily.com/lilybrown', 'https://onlyfans.com/lilyybrown/c99'),
    page('somewhere.com/unknown', null),
  ]
  const owners = resolvePageOwners({ pages, accounts, links, creators, overrides: [] })
  const build = (includeOrphans: boolean) => buildFunnel({
    days, creators, accounts, links, pages, owners, includeOrphans, nowIso: '2026-12-03T06:00:00.000Z',
    pageDaily: [
      { source: 'linkhub', page_key: 'ohitsliily.com/promo', day: '2026-12-02', visitors: 100, engaged_visitors: 80, clicks: 90 },
      { source: 'linkhub', page_key: 'ohitsliily.com/promo', day: '2026-12-03', visitors: 999, engaged_visitors: 999, clicks: 999 },
      { source: 'linkhub', page_key: 'ohitsliily.com/lilybrown', day: '2026-12-02', visitors: 40, engaged_visitors: 30, clicks: 31 },
      { source: 'linkhub', page_key: 'somewhere.com/unknown', day: '2026-12-01', visitors: 7, engaged_visitors: 1, clicks: 1 },
    ],
    // Dated the morning after the day they measure.
    viewsDaily: [{ social_account_id: 'a-ohits', snap_date: '2026-12-03', views_gained: 5000, reels: 4 }],
    linkDaily: [
      { tracking_link_id: 'l-ohits', date: '2026-12-03', infloww_clicks: 70, infloww_new_subs: 9 },
      { tracking_link_id: 'l-ohits', date: '2026-12-02', infloww_clicks: 10, infloww_new_subs: 2 },
    ],
    creatorDaily: [{ creator_id: 'c-lily', date: '2026-12-02', new_subs: 25 }],
  })

  it('lines the four stages up on the same day', () => {
    const a = build(true).accounts.find(x => x.id === 'a-ohits')!
    expect(a.views).toEqual([null, 5000])
    expect(a.visitors).toEqual([0, 100])
    expect(a.clickers).toEqual([0, 80])
    expect(a.subs).toEqual([2, 9])
    expect(a.of_clicks).toEqual([10, 70])
    expect(a.link).toMatchObject({ bound: true, code: '36' })
    expect(a.pages.map(p => p.page_key)).toEqual(['ohitsliily.com/promo'])
  })

  it('keeps "not measured" apart from zero', () => {
    const noPage = build(true).accounts.find(x => x.id === 'a-miss')!
    expect(noPage.visitors).toEqual([null, null])
    expect(noPage.views).toEqual([null, null])
    expect(noPage.subs).toEqual([null, null])
  })

  it('counts a creator-only page for the creator and lists it as unassigned', () => {
    const f = build(true)
    const lily = f.creators.find(c => c.id === 'c-lily')!
    expect(lily.other_visitors).toEqual([0, 40])
    expect(lily.other_clickers).toEqual([0, 30])
    expect(lily.total_subs).toEqual([null, 25])
    expect(f.unassigned.map(p => p.page_key)).toEqual(['ohitsliily.com/lilybrown', 'somewhere.com/unknown'])
  })

  it('hides pages without any creator from users with a limited scope', () => {
    expect(build(false).unassigned.map(p => p.page_key)).toEqual(['ohitsliily.com/lilybrown'])
  })
})

describe('funnel math', () => {
  it('sums only what was measured and refuses to reach outside the loaded days', () => {
    expect(sumWindow([1, null, 3], { start: 0, end: 2 })).toBe(4)
    expect(sumWindow([null, null], { start: 0, end: 1 })).toBeNull()
    expect(sumWindow([1, 2], { start: -1, end: 0 })).toBeNull()
  })
  it('compares with the same span before', () => {
    expect(previousWindow({ start: 8, end: 14 })).toEqual({ start: 1, end: 7 })
    expect(change(150, 100)).toBeCloseTo(0.5)
    expect(change(5, 0)).toBeNull()
    expect(rate(5, 0)).toBeNull()
    expect(rate(1, 4)).toBe(0.25)
  })
  it('averages the week over measured days only', () => {
    expect(weekAverage([null, null, null, null, null, 10, 20, 99], 7)).toBe(15)
    expect(weekAverage([null, null, 5], 2)).toBeNull()
  })
})

import { buildDailyRows, spanTotal } from '@/lib/funnel-daily'
import type { FunnelData } from '@/lib/funnel'

describe('buildDailyRows', () => {
  const acc = (id: string, username: string, creator_id: string, manager: string | null, subs: (number | null)[], visitors: (number | null)[]) => ({
    id, username, platform: 'instagram', status: 'ok', manager, creator_id,
    link: null, link_mismatch: null, pages: [], views: [null, null, null], visitors, clickers: [null, null, null], clicks: [null, null, null],
    of_clicks: [null, null, null], subs, posts: [null, null, null],
  })
  const data: FunnelData = {
    days: ['2026-11-30', '2026-12-01', '2026-12-02'],
    generated_at: '2026-12-03T06:00:00.000Z',
    unassigned: [],
    alerts: [],
    accounts: [
      acc('a1', 'ohitsliily', 'c-lily', 'Jano', [5, 7, 9], [100, 120, 90]),
      acc('a2', 'misslilybrown', 'c-lily', 'Jano', [1, null, 2], [null, null, null]),
      acc('a3', 'sophiaawesst', 'c-sophia', 'Felix', [null, null, null], [10, 10, 10]),
    ],
    creators: [
      { id: 'c-lily', name: 'Lily', avatar_url: null, other_pages: [{ source: 'linkhub', page_key: 'x.com/lily', url: null, origin: 'creator', of_code: null }], other_visitors: [50, 40, 30], other_clickers: [5, 4, 3], total_subs: [20, null, 8], other_links: [] },
      { id: 'c-sophia', name: 'Sophia', avatar_url: null, other_pages: [], other_visitors: [null, null, null], other_clickers: [null, null, null], total_subs: [null, null, null], other_links: [] },
      { id: 'c-empty', name: 'Nobody', avatar_url: null, other_pages: [], other_visitors: [null, null, null], other_clickers: [null, null, null], total_subs: [null, null, null], other_links: [] },
    ],
  }

  it('shows all subs of a creator, split into tracked accounts and the rest', () => {
    const rows = buildDailyRows(data, { group: 'creator', metric: 'subs', span: 3 })
    const lily = rows.find(r => r.name === 'Lily')!
    // Entered totals where there are any; the tracked sum on the day without one.
    expect(lily.values).toEqual([20, 7, 8])
    expect(lily.children!.map(c => c.name)).toEqual(['@ohitsliily', '@misslilybrown', 'Not tracked to any link'])
    const rest = lily.children!.find(c => c.rest)!
    // 20 − (5+1); no total entered; 8 − (9+2) never goes negative.
    expect(rest.values).toEqual([14, null, 0])
    // A creator with accounts but no numbers still shows; one with nothing at all does not.
    expect(rows.map(r => r.name)).toEqual(['Lily', 'Sophia'])
  })

  it('adds a creator’s pages without an account to its visitors', () => {
    const lily = buildDailyRows(data, { group: 'creator', metric: 'visitors', span: 3 }).find(r => r.name === 'Lily')!
    expect(lily.values).toEqual([150, 160, 120])
    expect(lily.children!.at(-1)).toMatchObject({ rest: true, values: [50, 40, 30] })
  })

  it('groups by manager and sorts by the span total', () => {
    const rows = buildDailyRows(data, { group: 'manager', metric: 'subs', span: 2 })
    expect(rows.map(r => r.name)).toEqual(['Jano', 'Felix'])
    expect(rows[0].values).toEqual([6, 7, 11])
    expect(spanTotal(rows[0].values, 2)).toBe(18)
    expect(spanTotal(rows[1].values, 2)).toBeNull()
  })

  it('filters accounts by the search text', () => {
    const rows = buildDailyRows(data, { group: 'account', metric: 'subs', span: 3, query: 'miss' })
    expect(rows.map(r => r.name)).toEqual(['@misslilybrown'])
  })
})

import { detectReachDrops } from '@/lib/funnel-alerts'

describe('detectReachDrops', () => {
  const days = Array.from({ length: 12 }, (_, i) => shiftDay('2026-11-21', i)) // … 2026-12-02
  const fill = (v: number | null) => days.map(() => v)
  const acct = (id: string, over: Record<string, unknown> = {}) => ({
    id, status: 'ok', pages: [{}], views: fill(null), visitors: fill(0), posts: fill(2), ...over,
  })
  // 9 normal days, then 3 low ones.
  const dropped = (high: number, low: number) => days.map((_, i) => (i >= 9 ? low : high))

  it('flags link traffic that halved while the account kept posting', () => {
    const [d] = detectReachDrops([acct('a', { visitors: dropped(400, 100) })], days)
    expect(d).toMatchObject({ account_id: 'a', metric: 'visitors', since: '2026-11-30', before: 400, now: 100, posts_before: 2, posts_now: 2 })
    expect(d.drop).toBeCloseTo(0.75)
  })

  it('prefers views once there is enough view history', () => {
    const [d] = detectReachDrops([acct('a', { views: dropped(30000, 9000), visitors: fill(500) })], days)
    expect(d).toMatchObject({ metric: 'views', before: 30000, now: 9000 })
  })

  it('dates the drop to the first day of the low run', () => {
    const visitors = days.map((_, i) => (i >= 7 ? 50 : 400))
    const [d] = detectReachDrops([acct('a', { visitors })], days)
    expect(d.since).toBe('2026-11-28')
  })

  it('stays quiet when less posting explains it, when numbers are tiny, or the account is gone', () => {
    const lessOutput = acct('a', { visitors: dropped(400, 100), posts: dropped(2, 0) })
    const tiny = acct('b', { visitors: dropped(10, 1) })
    const gone = acct('c', { visitors: dropped(400, 0), status: 'removed' })
    const mild = acct('d', { visitors: dropped(400, 300) })
    const noPage = acct('e', { pages: [], visitors: fill(null) })
    expect(detectReachDrops([lessOutput, tiny, gone, mild, noPage], days)).toEqual([])
  })

  it('still flags an account whose posts cannot be read', () => {
    const [d] = detectReachDrops([acct('a', { status: 'restricted', visitors: dropped(400, 100), posts: fill(null) })], days)
    expect(d).toMatchObject({ posts_before: null, posts_now: null })
  })

  it('attaches a saved answer from around the same day and sorts open questions first', () => {
    const check = { social_account_id: 'a', since: '2026-11-29', answer: 'no' as const, answered_by_name: 'Felix', answered_at: '2026-12-01T10:00:00Z' }
    const old = { ...check, social_account_id: 'b', since: '2026-11-10' }
    const drops = detectReachDrops(
      [acct('a', { visitors: dropped(400, 40) }), acct('b', { visitors: dropped(400, 100) })],
      days, [check, old],
    )
    expect(drops.map(d => d.account_id)).toEqual(['b', 'a'])
    expect(drops[1].check).toMatchObject({ answer: 'no', answered_by_name: 'Felix' })
    expect(drops[0].check).toBeNull()
  })
})

import { buildCreatorTable } from '@/lib/creator-funnel'

describe('buildCreatorTable', () => {
  const acc = (id: string, username: string, s: { views: (number | null)[]; visitors: (number | null)[]; clickers: (number | null)[]; subs: (number | null)[] }) => ({
    id, username, platform: 'instagram', status: 'ok', manager: null, creator_id: 'c-lily', link: null, link_mismatch: null, pages: [],
    clicks: [null, null], of_clicks: [null, null], posts: [null, null], ...s,
  })
  const funnel: FunnelData = {
    days: ['2026-12-01', '2026-12-02'],
    generated_at: '2026-12-03T06:00:00.000Z',
    unassigned: [],
    alerts: [],
    accounts: [
      acc('a1', 'ohitsliily', { views: [1000, 2000], visitors: [100, 80], clickers: [80, 60], subs: [6, 4] }),
      acc('a2', 'misslilybrown', { views: [null, null], visitors: [null, null], clickers: [null, null], subs: [2, null] }),
      { ...acc('x', 'someoneelse', { views: [9, 9], visitors: [9, 9], clickers: [9, 9], subs: [9, 9] }), creator_id: 'c-other' },
    ],
    creators: [
      { id: 'c-lily', name: 'Lily', avatar_url: null, other_pages: [{ source: 'linkhub', page_key: 'x.com/lily', url: null, origin: 'creator', of_code: null }], other_visitors: [20, 10], other_clickers: [10, 5], total_subs: [20, 10], other_links: [{ id: 'L24', name: 'old main link', code: '24', subs: [5, null], of_clicks: [50, null] }] },
    ],
  }
  const table = buildCreatorTable({
    funnel, creatorId: 'c-lily', from: '2026-11-30', to: '2026-12-03',
    subs: { '2026-12-03': 3, '2026-12-02': 10, '2026-12-01': 20 },
  })

  it('sums the creator’s accounts and its pages without an account, newest day first', () => {
    expect(table.days.map(d => d.date)).toEqual(['2026-12-03', '2026-12-02', '2026-12-01'])
    const day = table.days[1]
    expect(day).toMatchObject({ views: 2000, visitors: 90, clicks: 65, new_subs: 10 })
    expect(day.ctr).toBeCloseTo(65 / 90)
    expect(day.sub_rate).toBeCloseTo(10 / 65)
    expect(day.other).toEqual({ visitors: 10, clicks: 5 })
  })

  it('shows today’s entered subs before the funnel has reached the day', () => {
    expect(table.days[0]).toMatchObject({ date: '2026-12-03', new_subs: 3, views: null, visitors: null, untracked_subs: null })
  })

  it('splits each day by account and leaves the rest as untracked', () => {
    const day = table.days[2]
    expect(day.accounts.map(a => [a.account.username, a.subs])).toEqual([['ohitsliily', 6], ['misslilybrown', 2]])
    // 20 entered − 8 through accounts − 5 through a link nobody is connected to.
    expect(day.links).toEqual([{ id: 'L24', name: 'old main link', code: '24', subs: 5 }])
    expect(day.untracked_subs).toBe(7)
  })

  it('sums the split over the range with each account’s share of all subs', () => {
    expect(table.totals).toEqual({ views: 3000, visitors: 210, clicks: 155, new_subs: 33 })
    expect(table.accounts.map(a => [a.account.username, a.subs])).toEqual([['ohitsliily', 10], ['misslilybrown', 2]])
    // Shares are taken over the days that have both numbers: 30 subs, not 33.
    expect(table.accounts[0].share).toBeCloseTo(10 / 30)
    expect(table.links).toHaveLength(1)
    expect(table.links[0]).toMatchObject({ name: 'old main link', subs: 5 })
    expect(table.links[0].share).toBeCloseTo(5 / 30)
    // 1 Dec: every link was read, so the 7 left over really came through no
    // link. 2 Dec: the unconnected link has no reading — the 6 left over are
    // not measured, not untracked.
    expect(table.untracked_subs).toBe(7)
    expect(table.untracked_share).toBeCloseTo(7 / 30)
    expect(table.untracked_share_read).toBeCloseTo(7 / 20)
    expect(table.unread_subs).toBe(6)
    expect(table.unread_share).toBeCloseTo(6 / 30)
    expect(table.days[1]).toMatchObject({ untracked_subs: null, unread_subs: 6 })
    expect(table.other).toEqual({ visitors: 30, clicks: 15 })
  })

  it('still lists entered subs when the funnel has not loaded', () => {
    const bare = buildCreatorTable({ funnel: null, creatorId: 'c-lily', from: '2026-12-01', to: '2026-12-02', subs: { '2026-12-02': 10 } })
    expect(bare.days).toHaveLength(1)
    expect(bare.days[0]).toMatchObject({ new_subs: 10, views: null, accounts: [] })
  })
})

describe('links without an account', () => {
  const days = ['2026-12-01', '2026-12-02']
  const total = (id: string, date: string, subs: number, at: string, creator = 'c-lily') => ({
    creator_id: creator, infloww_link_id: id, date, name: `link ${id}`, code: id.replace('L', ''),
    sub_count: subs, click_count: subs * 10, captured_at: at,
  })
  const pages = [page('ohitsliily.com/ohitsliily', 'https://onlyfans.com/lilyybrown/c99')]
  const owners = resolvePageOwners({ pages, accounts, links, creators, overrides: [] })
  const build = (linkTotals: ReturnType<typeof total>[]) => buildFunnel({
    days, creators, accounts, links, pages, owners, includeOrphans: true, nowIso: '2026-12-03T06:00:00.000Z',
    pageDaily: [], viewsDaily: [], linkDaily: [], creatorDaily: [], linkTotals,
  })

  it('books the difference of two nightly readings on the earlier day', () => {
    const f = build([
      total('L24', '2026-12-01', 1000, '2026-12-01T04:30:00Z'),
      total('L24', '2026-12-02', 1040, '2026-12-02T04:31:00Z'),
      total('L24', '2026-12-03', 1055, '2026-12-03T04:30:00Z'),
    ])
    const lily = f.creators.find(c => c.id === 'c-lily')!
    expect(lily.other_links).toHaveLength(1)
    expect(lily.other_links[0]).toMatchObject({ id: 'L24', name: 'link L24', subs: [40, 15], of_clicks: [400, 150] })
  })

  it('skips a day whose readings are not about a day apart, and links that are connected', () => {
    const f = build([
      // An afternoon reading followed by the nightly one: only 14 hours.
      total('L24', '2026-12-01', 1000, '2026-12-01T14:00:00Z'),
      total('L24', '2026-12-02', 1040, '2026-12-02T04:30:00Z'),
      total('L24', '2026-12-03', 1055, '2026-12-03T04:30:00Z'),
      // inf-l-ohits is the Infloww id of a connected link.
      total('inf-l-ohits', '2026-12-02', 500, '2026-12-02T04:30:00Z'),
      total('inf-l-ohits', '2026-12-03', 600, '2026-12-03T04:30:00Z'),
    ])
    const lily = f.creators.find(c => c.id === 'c-lily')!
    expect(lily.other_links.map(l => l.id)).toEqual(['L24'])
    expect(lily.other_links[0].subs).toEqual([null, 15])
  })

  it('flags an account whose connected link is not the one its page sends to', () => {
    const a = build([]).accounts.find(x => x.id === 'a-ohits')!
    expect(a.pages[0]).toMatchObject({ origin: 'name', of_code: '99' })
    expect(a.link_mismatch).toEqual({ connected: '36', page: '99' })
    expect(build([]).accounts.find(x => x.id === 'a-miss')!.link_mismatch).toBeNull()
  })
})

import { normalizePageUrl, pageLookupKeys } from '@/lib/funnel-find'

describe('finding a link page by its address', () => {
  it('reduces a pasted link to domain/path', () => {
    expect(normalizePageUrl(' https://www.CelineWest.com/HorseDiary/?utm=1#top ')).toBe('celinewest.com/horsediary')
    expect(normalizePageUrl('celinewest.com')).toBe('celinewest.com')
    expect(normalizePageUrl('mypage')).toBe('mypage')
  })

  it('rejects what is not an address', () => {
    expect(normalizePageUrl('')).toBe('')
    expect(normalizePageUrl('two words')).toBe('')
    expect(normalizePageUrl("x';drop table")).toBe('')
  })

  it('looks a link-hub page up under domain/path', () => {
    expect(pageLookupKeys('celinewest.com/horsediary').linkhub).toEqual(['celinewest.com/horsediary'])
    expect(pageLookupKeys('celinewest.com')).toEqual({ linkhub: ['celinewest.com'], slt: null })
  })

  it('looks an slt.bio page up under its slug', () => {
    expect(pageLookupKeys('slt.bio/jessyranch')).toEqual({ linkhub: [], slt: 'jessyranch' })
    expect(pageLookupKeys('jessyranch')).toEqual({ linkhub: [], slt: 'jessyranch' })
    expect(pageLookupKeys('slt.bio')).toEqual({ linkhub: [], slt: null })
  })

  it('tries the slug of any other domain too — SLT serves pages on several', () => {
    expect(pageLookupKeys('clicklo.co/jessyathebarn')).toEqual({ linkhub: ['clicklo.co/jessyathebarn'], slt: 'jessyathebarn' })
  })
})

import { sltApiKeys } from '@/lib/slt'

describe('SLT accounts', () => {
  it('reads one key per account and skips empty ones', () => {
    expect(sltApiKeys({ SLT_API_KEY: 'a', SLT_API_KEY_2: ' b ', SLT_API_KEY_3: '' })).toEqual(['a', 'b'])
    expect(sltApiKeys({})).toEqual([])
  })
})

import { lookbackToOldest, DEEP_LOOKBACK_DAYS } from '@/lib/infloww-sync'

describe('how far back a creator\'s links are read', () => {
  const now = Date.parse('2026-12-10T04:30:00Z')
  it('reaches the oldest known link, padded by a window', () => {
    expect(lookbackToOldest('2025-12-01T10:00:00Z', now)).toBe(374 + 31)
    expect(lookbackToOldest('2024-06-22T00:00:00Z', now)).toBe(902 + 31)
  })
  it('never less than a year, never more than the deep walk', () => {
    expect(lookbackToOldest('2026-11-01T00:00:00Z', now)).toBe(365)
    expect(lookbackToOldest('2019-01-01T00:00:00Z', now)).toBe(DEEP_LOOKBACK_DAYS)
  })
  it('walks deep when nothing is known yet', () => {
    expect(lookbackToOldest(null, now)).toBe(DEEP_LOOKBACK_DAYS)
  })
})
