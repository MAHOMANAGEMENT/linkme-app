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
