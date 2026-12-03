// Small pure helpers behind the funnel table. Kept apart from lib/funnel.ts so
// the browser bundle does not pull in the server-side loader.

export type Series = (number | null)[]

/** Inclusive index range into the funnel's day list. */
export interface Window {
  start: number
  end: number
}

/**
 * Sum of a series over a window. null when the window reaches outside the
 * loaded days or holds no measured value at all — "not measured" must not
 * turn into 0.
 */
export function sumWindow(series: Series, w: Window): number | null {
  if (w.start < 0 || w.end >= series.length || w.end < w.start) return null
  let total = 0
  let any = false
  for (let i = w.start; i <= w.end; i++) {
    const v = series[i]
    if (v === null || v === undefined) continue
    total += v
    any = true
  }
  return any ? total : null
}

/** The window of the same length directly before `w`. */
export function previousWindow(w: Window): Window {
  const len = w.end - w.start + 1
  return { start: w.start - len, end: w.end - len }
}

export function addNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b
  if (b === null) return a
  return a + b
}

/** part / whole, or null when either is unknown or there is nothing to divide by. */
export function rate(part: number | null, whole: number | null): number | null {
  if (part === null || whole === null || whole <= 0) return null
  return part / whole
}

/** Relative change from `before` to `now` (0.25 = +25 %). null when not comparable. */
export function change(now: number | null, before: number | null): number | null {
  if (now === null || before === null || before <= 0) return null
  return (now - before) / before
}

export interface Stage {
  views: number | null
  visitors: number | null
  clickers: number | null
  subs: number | null
}

export const EMPTY_STAGE: Stage = { views: null, visitors: null, clickers: null, subs: null }

export function addStage(a: Stage, b: Stage): Stage {
  return {
    views: addNullable(a.views, b.views),
    visitors: addNullable(a.visitors, b.visitors),
    clickers: addNullable(a.clickers, b.clickers),
    subs: addNullable(a.subs, b.subs),
  }
}

export function stageOf(
  s: { views: Series; visitors: Series; clickers: Series; subs: Series },
  w: Window,
): Stage {
  return {
    views: sumWindow(s.views, w),
    visitors: sumWindow(s.visitors, w),
    clickers: sumWindow(s.clickers, w),
    subs: sumWindow(s.subs, w),
  }
}

/**
 * Per-day average over the 7 days before `end` — the yardstick for a single
 * day. Averaged over the days that were measured, so a source that only
 * started three days ago is not watered down by four empty ones.
 */
export function weekAverage(series: Series, end: number): number | null {
  let total = 0
  let measured = 0
  for (let i = Math.max(0, end - 7); i < end && i < series.length; i++) {
    const v = series[i]
    if (v === null || v === undefined) continue
    total += v
    measured++
  }
  return measured === 0 ? null : total / measured
}
