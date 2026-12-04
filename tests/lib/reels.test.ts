import { describe, it, expect } from 'vitest'
import { buildReelRows, reelInputErrors, reelViews , fromFallbackItem, fallbackSinceDate } from '@/lib/reels'
import { profilePostRows } from '@/lib/scraper'

const NOW = '2026-12-02T20:00:00.000Z'
const accounts = [
  { id: 'acc-1', username: 'Its.SophiaWest' },
  { id: 'acc-2', username: 'second.account' },
]

/** Shape taken from a real run of apify/instagram-reel-scraper. */
function reel(overrides: Record<string, unknown> = {}) {
  return {
    inputUrl: 'https://www.instagram.com/its.sophiawest',
    type: 'Video',
    shortCode: 'Dga2rZUKkTB',
    caption: 'hello',
    commentsCount: 30,
    likesCount: 2750,
    videoPlayCount: 72187,
    timestamp: '2026-12-01T20:37:58.000Z',
    ownerUsername: 'its.sophiawest',
    productType: 'clips',
    displayUrl: 'https://cdn.example/thumb.jpg',
    ...overrides,
  }
}

describe('reelViews', () => {
  it('prefers videoPlayCount, the number Instagram shows as views', () => {
    expect(reelViews({ videoPlayCount: 72187, videoViewCount: 4073 })).toBe(72187)
  })

  it('falls back to other view fields', () => {
    expect(reelViews({ videoViewCount: 4073 })).toBe(4073)
    expect(reelViews({ playCount: 12 })).toBe(12)
  })

  it('returns null when the item carries no usable count', () => {
    expect(reelViews({})).toBeNull()
    expect(reelViews({ videoPlayCount: null })).toBeNull()
    expect(reelViews({ videoPlayCount: -1 })).toBeNull()
    expect(reelViews(undefined)).toBeNull()
  })

  it('keeps a genuine zero', () => {
    expect(reelViews({ videoPlayCount: 0 })).toBe(0)
  })
})

describe('buildReelRows', () => {
  it('maps a reel onto the matching account, ignoring username case', () => {
    const { posts, daily } = buildReelRows([reel()], accounts, NOW)
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({
      social_account_id: 'acc-1',
      post_short_code: 'Dga2rZUKkTB',
      video_view_count: 72187,
      last_views: 72187,
      likes_count: 2750,
      comments_count: 30,
      post_timestamp: '2026-12-01T20:37:58.000Z',
      last_seen_at: NOW,
    })
    expect(daily).toEqual([
      {
        social_account_id: 'acc-1',
        post_short_code: 'Dga2rZUKkTB',
        snap_date: '2026-12-02',
        views: 72187,
        likes: 2750,
        comments: 30,
      },
    ])
  })

  it('attributes by inputUrl when the owner field is missing', () => {
    const { posts } = buildReelRows([reel({ ownerUsername: undefined })], accounts, NOW)
    expect(posts[0].social_account_id).toBe('acc-1')
  })

  it('drops reels of accounts we did not ask for', () => {
    const { posts } = buildReelRows(
      [reel({ ownerUsername: 'stranger', inputUrl: 'https://www.instagram.com/stranger/' })],
      accounts,
      NOW,
    )
    expect(posts).toHaveLength(0)
  })

  it('drops items without a short code or without a view count instead of writing zeros', () => {
    const { posts } = buildReelRows(
      [reel({ shortCode: undefined }), reel({ shortCode: 'NoViews1', videoPlayCount: undefined }), { error: 'not_found' }],
      accounts,
      NOW,
    )
    expect(posts).toHaveLength(0)
  })

  it('keeps the higher reading when a reel appears twice', () => {
    const { posts } = buildReelRows([reel({ videoPlayCount: 100 }), reel({ videoPlayCount: 250 })], accounts, NOW)
    expect(posts).toHaveLength(1)
    expect(posts[0].video_view_count).toBe(250)
  })

  it('treats hidden likes (-1) as zero and keeps the views', () => {
    const { posts } = buildReelRows([reel({ likesCount: -1 })], accounts, NOW)
    expect(posts[0].likes_count).toBe(0)
    expect(posts[0].video_view_count).toBe(72187)
  })

  it('keeps reels of different accounts apart', () => {
    const { posts } = buildReelRows(
      [reel(), reel({ ownerUsername: 'second.account', shortCode: 'Other123', videoPlayCount: 5 })],
      accounts,
      NOW,
    )
    expect(posts.map(p => p.social_account_id).sort()).toEqual(['acc-1', 'acc-2'])
  })

  it('handles an empty or missing item list', () => {
    expect(buildReelRows([], accounts, NOW).posts).toEqual([])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(buildReelRows(undefined as any, accounts, NOW).posts).toEqual([])
  })
})

describe('profilePostRows', () => {
  /** What the profile scraper returns today: no view count at all. */
  const post = { shortCode: 'Dga5M-2o9Vg', type: 'Video', likesCount: 163, commentsCount: 2, timestamp: '2026-12-01T20:59:51.000Z' }

  it('omits the view columns when Instagram sent no view count, so stored views survive the upsert', () => {
    const { withViews, withoutViews } = profilePostRows([post], 'acc-1', NOW)
    expect(withViews).toHaveLength(0)
    expect(withoutViews).toHaveLength(1)
    expect(withoutViews[0]).not.toHaveProperty('video_view_count')
    expect(withoutViews[0]).not.toHaveProperty('last_views')
    expect(withoutViews[0]).toMatchObject({ post_short_code: 'Dga5M-2o9Vg', likes_count: 163, comments_count: 2 })
  })

  it('still writes views when the profile scrape does carry them', () => {
    const { withViews, withoutViews } = profilePostRows([{ ...post, videoViewCount: 900 }], 'acc-1', NOW)
    expect(withoutViews).toHaveLength(0)
    expect(withViews[0]).toMatchObject({ video_view_count: 900, last_views: 900 })
  })

  it('does not treat a zero from the profile scrape as a real reading', () => {
    const { withViews, withoutViews } = profilePostRows([{ ...post, videoViewCount: 0 }], 'acc-1', NOW)
    expect(withViews).toHaveLength(0)
    expect(withoutViews).toHaveLength(1)
  })

  it('gives every row in a group the same columns, as a batched upsert requires', () => {
    const { withoutViews } = profilePostRows([post, { ...post, shortCode: 'Second1', likesCount: undefined }], 'acc-1', NOW)
    const shapes = new Set(withoutViews.map(r => Object.keys(r).sort().join(',')))
    expect(shapes.size).toBe(1)
  })

  it('skips posts without a short code', () => {
    const { withViews, withoutViews } = profilePostRows([{ type: 'Video' }], 'acc-1', NOW)
    expect(withViews.length + withoutViews.length).toBe(0)
  })
})

describe('reelInputErrors', () => {
  /** Shape taken from a real run: Instagram hides an age-restricted account's reels. */
  const noItems = {
    inputUrl: 'https://www.instagram.com/second.account',
    error: 'no_items',
    errorDescription: 'Empty or private data for provided input',
  }

  it('reports the error Apify returned for an account instead of reels', () => {
    const errors = reelInputErrors([reel(), noItems], accounts, )
    expect(errors.get('acc-2')).toBe('no_items: Empty or private data for provided input')
    expect(errors.has('acc-1')).toBe(false)
  })

  it('ignores error rows for profiles that are not ours and rows without an error', () => {
    const errors = reelInputErrors(
      [{ ...noItems, inputUrl: 'https://www.instagram.com/stranger' }, reel()],
      accounts,
    )
    expect(errors.size).toBe(0)
  })

  it('does not turn an error row into a post', () => {
    expect(buildReelRows([noItems], accounts, NOW).posts).toEqual([])
  })
})

describe('second source (logged-in sessions)', () => {
  const accounts = [{ id: 'a1', username: 'sophiaawesst' }, { id: 'a2', username: 'rideswithceline' }]

  it('reshapes its items so the same row builder takes them', () => {
    const items = [
      { username: 'sophiaawesst', shortcode: 'ABC', post_type: 'reel', taken_at: '2026-12-03 17:03:28 UTC', like_count: 1302, comment_count: 15, view_count: 63095, caption: 'hi', media: [{ cover_url: 'https://x/c.jpg' }] },
      // A carousel has no view count — "not available", so it is not written.
      { username: 'rideswithceline', shortcode: 'CAR', post_type: 'carousel', taken_at: '2026-12-03 10:00:00 UTC', like_count: 101, comment_count: 2, view_count: null },
    ].map(fromFallbackItem)
    const { posts, daily } = buildReelRows(items, accounts, '2026-12-04T05:10:00.000Z')
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({
      social_account_id: 'a1', post_short_code: 'ABC', post_type: 'Video', video_view_count: 63095,
      likes_count: 1302, comments_count: 15, post_timestamp: '2026-12-03T17:03:28.000Z', display_url: 'https://x/c.jpg',
    })
    expect(daily).toEqual([{ social_account_id: 'a1', post_short_code: 'ABC', snap_date: '2026-12-04', views: 63095, likes: 1302, comments: 15 }])
  })

  it('keeps ISO and numeric timestamps as they are', () => {
    expect(fromFallbackItem({ taken_at: '2026-12-03T17:03:28Z' }).timestamp).toBe('2026-12-03T17:03:28Z')
    expect(fromFallbackItem({ taken_at: 1796317408 }).timestamp).toBe(1796317408)
  })

  it('asks for the same week as the first source', () => {
    expect(fallbackSinceDate('2026-12-04T05:10:00.000Z')).toBe('2026-11-27')
  })
})
