import { describe, it, expect } from 'vitest'
import { buildLinkhubRows, linkhubPageKey, linkhubWindow } from '@/lib/linkhub'

const NOW = '2026-12-03T05:50:00.000Z'

/** Shape taken from a real response of link-hub's /api/stats/pages. */
function page(overrides: Record<string, unknown> = {}) {
  return {
    page_id: 35,
    domain: 'JustAmberMoore.com',
    slug: 'justambermoore',
    path: 'justambermoore',
    title: 'Amber Moore',
    destination_url: 'https://onlyfans.com/amberrmoore/c58',
    url: 'https://justambermoore.com/justambermoore',
    note: '',
    daily: [
      {
        day: '2026-11-04',
        views: 334,
        u_views: 315,
        clicks: 258,
        u_clicks: 244,
        confirms: 219,
        u_confirms: 219,
        targets: [{ target_id: 'x', label: 'FREE', url: 'https://onlyfans.com/amberrmoore/c58', clicks: 258, u_clicks: 244 }],
      },
    ],
    ...overrides,
  }
}

describe('linkhubPageKey', () => {
  it('is domain/path, lower-cased, without www or stray slashes', () => {
    expect(linkhubPageKey(page())).toBe('justambermoore.com/justambermoore')
    expect(linkhubPageKey(page({ domain: 'www.Example.com', path: '/Abc/' }))).toBe('example.com/abc')
  })

  it('falls back to the slug, then to the bare domain', () => {
    expect(linkhubPageKey(page({ path: undefined }))).toBe('justambermoore.com/justambermoore')
    expect(linkhubPageKey(page({ path: '', slug: '' }))).toBe('justambermoore.com')
  })

  it('is null without a domain', () => {
    expect(linkhubPageKey(page({ domain: null }))).toBeNull()
  })
})

describe('buildLinkhubRows', () => {
  it('stores the page with its destination link', () => {
    const { pages } = buildLinkhubRows({ pages: [page()] }, NOW)
    expect(pages).toEqual([
      {
        source: 'linkhub',
        page_key: 'justambermoore.com/justambermoore',
        page_id: '35',
        domain: 'JustAmberMoore.com',
        slug: 'justambermoore',
        title: 'Amber Moore',
        url: 'https://justambermoore.com/justambermoore',
        destination_url: 'https://onlyfans.com/amberrmoore/c58',
        note: null,
        updated_at: NOW,
      },
    ])
  })

  it('maps unique views to visitors and unique clicks to clicking visitors', () => {
    const { daily } = buildLinkhubRows({ pages: [page()] }, NOW)
    expect(daily).toEqual([
      {
        source: 'linkhub',
        page_key: 'justambermoore.com/justambermoore',
        page_id: '35',
        day: '2026-11-04',
        visitors: 315,
        engaged_visitors: 244,
        views: 334,
        clicks: 258,
        confirmed_visitors: 219,
        ctr_pct: 77.5,
        fetched_at: NOW,
      },
    ])
  })

  it('keeps a page that had no traffic, without daily rows', () => {
    const { pages, daily } = buildLinkhubRows({ pages: [page({ daily: [] })] }, NOW)
    expect(pages).toHaveLength(1)
    expect(daily).toEqual([])
  })

  it('leaves the rate empty on a day without visitors', () => {
    const { daily } = buildLinkhubRows(
      { pages: [page({ daily: [{ day: '2026-12-03', views: 1, u_views: 0, clicks: 0, u_clicks: 0 }] })] },
      NOW,
    )
    expect(daily[0]).toMatchObject({ visitors: 0, engaged_visitors: 0, confirmed_visitors: 0, ctr_pct: null })
  })

  it('keeps same-named paths on different domains apart', () => {
    const { pages } = buildLinkhubRows({ pages: [page(), page({ domain: 'other.com', page_id: 36 })] }, NOW)
    expect(pages.map(p => p.page_key).sort()).toEqual(['justambermoore.com/justambermoore', 'other.com/justambermoore'])
  })

  it('drops pages without a domain and days that are not dates', () => {
    const { pages, daily } = buildLinkhubRows(
      { pages: [page({ domain: '' }), page({ daily: [{ day: 'today', u_views: 5 }] })] },
      NOW,
    )
    expect(pages).toHaveLength(1)
    expect(daily).toEqual([])
  })

  it('handles an empty or malformed response', () => {
    expect(buildLinkhubRows({}, NOW)).toEqual({ pages: [], daily: [] })
    expect(buildLinkhubRows(null, NOW)).toEqual({ pages: [], daily: [] })
  })
})

describe('linkhubWindow', () => {
  const now = new Date('2026-12-03T05:50:00.000Z')

  it('takes the full 92 days while nothing or only a short history is stored', () => {
    expect(linkhubWindow(now, { oldest: null, newest: null })).toEqual({ from: '2026-09-03', to: '2026-12-03' })
    expect(linkhubWindow(now, { oldest: '2026-11-04', newest: '2026-12-03' })).toEqual({ from: '2026-09-03', to: '2026-12-03' })
  })

  it('re-reads the last week once the history is long enough', () => {
    expect(linkhubWindow(now, { oldest: '2026-09-03', newest: '2026-12-02' })).toEqual({ from: '2026-11-26', to: '2026-12-03' })
  })

  it('reaches back to the newest stored day after missed runs, never past 92 days', () => {
    expect(linkhubWindow(now, { oldest: '2026-06-01', newest: '2026-11-10' })).toEqual({ from: '2026-11-10', to: '2026-12-03' })
    expect(linkhubWindow(now, { oldest: '2026-01-01', newest: '2026-07-01' })).toEqual({ from: '2026-09-03', to: '2026-12-03' })
  })
})
