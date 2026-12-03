import { describe, it, expect } from 'vitest'
import { buildSltRows, utcDay } from '@/lib/slt'

const NOW = '2026-12-03T05:40:00.000Z'

/** Shape from slt.bio's API documentation for GET /v1/summary. */
function payload(visitors: unknown[]) {
  return { summary: [], visitors, visitor_totals: [] }
}

const entry = {
  day: '2026-12-02',
  page_id: 'page-1',
  page_slug: 'JessySanderrs',
  visitors: 120,
  engaged_visitors: 66,
  journey_views: 212,
  ctr_pct: 55,
}

describe('buildSltRows', () => {
  it('maps a visitors entry to one row per page per day, with a lower-cased slug', () => {
    expect(buildSltRows(payload([entry]), NOW)).toEqual([
      {
        source: 'slt',
        page_key: 'jessysanderrs',
        page_id: 'page-1',
        day: '2026-12-02',
        visitors: 120,
        engaged_visitors: 66,
        views: 212,
        ctr_pct: 55,
        fetched_at: NOW,
      },
    ])
  })

  it('keeps pages and days apart', () => {
    const rows = buildSltRows(
      payload([entry, { ...entry, day: '2026-12-01' }, { ...entry, page_slug: 'other', page_id: 'page-2' }]),
      NOW,
    )
    expect(rows).toHaveLength(3)
  })

  it('keeps the later entry when a page appears twice for one day', () => {
    const rows = buildSltRows(payload([entry, { ...entry, visitors: 130 }]), NOW)
    expect(rows).toHaveLength(1)
    expect(rows[0].visitors).toBe(130)
  })

  it('drops entries without a slug or with a malformed day', () => {
    const rows = buildSltRows(
      payload([{ ...entry, page_slug: null }, { ...entry, day: 'yesterday' }, { ...entry, day: undefined }]),
      NOW,
    )
    expect(rows).toEqual([])
  })

  it('treats missing or negative counts as zero and a missing rate as null', () => {
    const [row] = buildSltRows(
      payload([{ day: '2026-12-02', page_slug: 'p', visitors: -3, engaged_visitors: undefined }]),
      NOW,
    )
    expect(row).toMatchObject({ visitors: 0, engaged_visitors: 0, views: 0, ctr_pct: null, page_id: null })
  })

  it('handles a response without a visitors list', () => {
    expect(buildSltRows({}, NOW)).toEqual([])
    expect(buildSltRows(null, NOW)).toEqual([])
  })
})

describe('utcDay', () => {
  it('counts back in UTC calendar days, across a month boundary', () => {
    const now = new Date('2026-12-03T00:30:00.000Z')
    expect(utcDay(now, 0)).toBe('2026-12-03')
    expect(utcDay(now, 3)).toBe('2026-11-30')
    expect(utcDay(now, 60)).toBe('2026-10-04')
  })
})
