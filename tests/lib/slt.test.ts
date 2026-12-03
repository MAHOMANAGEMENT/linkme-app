import { describe, it, expect } from 'vitest'
import { buildSltRows, sltWindows, utcDay } from '@/lib/slt'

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

describe('sltWindows', () => {
  it('covers every day from `days` ago to today exactly once, oldest first', () => {
    const windows = sltWindows(60)
    const days: number[] = []
    for (const w of windows) for (let d = w.from; d >= w.to; d--) days.push(d)
    expect(days).toEqual(Array.from({ length: 61 }, (_, i) => 60 - i))
    expect(windows[0]).toEqual({ from: 60, to: 54 })
    expect(windows[windows.length - 1].to).toBe(0)
  })

  it('keeps each window to a week', () => {
    for (const w of sltWindows(60)) expect(w.from - w.to).toBeLessThanOrEqual(6)
  })

  it('needs two requests for the daily seven-day re-read (today is the eighth day)', () => {
    expect(sltWindows(7)).toEqual([{ from: 7, to: 1 }, { from: 0, to: 0 }])
  })

  it('clamps to the 60 days SLT keeps', () => {
    expect(sltWindows(500)[0].from).toBe(60)
  })
})
