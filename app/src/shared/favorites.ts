/**
 * Favorites: the chats you are working in, above Projects in the sidebar, so a
 * long tree does not have to be walked to reach them. A chat stays where it is
 * under its project as well; Favorites is a second way in, not a move.
 *
 * Two ways in:
 * - by hand: the star on a row (hover) or "Add to Favorites" in its menu. Kept
 *   until you take it out.
 * - by itself, only when the person turns it on in Settings (off by default,
 *   2026-12-21: "i never use fav but somehow fav is showing up"): once a day,
 *   every chat you sent a message in the day before is added (`FAV_AUTO`). One that sits untouched for `keepDays` goes again, so the
 *   section does not grow without end. A chat you took out by hand is never
 *   added back by itself (starring it again brings it back).
 *
 * These are the pure rules; main/favorites.ts applies them to the database.
 */

/** chats.favorite: not a favorite, starred by hand, added by the daily sweep. */
export const FAV_NONE = 0
export const FAV_HAND = 1
export const FAV_AUTO = 2

/** Settings, per Mac (localStorage, mirrored to main's kv). */
export const FAV_AUTO_KEY = 'cove.favoritesAuto'
export const FAV_KEEP_KEY = 'cove.favoritesKeepDays'

/** Days an auto-added favorite stays untouched before it goes; 0 = until you remove it. */
export const FAV_KEEP_CHOICES = [3, 7, 14, 30, 0] as const
export const FAV_KEEP_DEFAULT = 7

/** How many favorites the section shows before "Show all". */
export const FAV_SHOWN = 8

/** Off unless the person turned it on: nothing becomes a favorite by itself by default. */
export function favAutoOn(raw: string | null | undefined): boolean {
  return raw === '1'
}

export function favKeepDays(raw: string | null | undefined): number {
  const n = Number(raw)
  return raw != null && raw !== '' && (FAV_KEEP_CHOICES as readonly number[]).includes(n)
    ? n
    : FAV_KEEP_DEFAULT
}

/** Local midnight at or before `t`. */
export function dayStart(t: number): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** The midnight `days` calendar days before `start` (DST-safe). */
export function daysBefore(start: number, days: number): number {
  const d = new Date(start)
  d.setDate(d.getDate() - days)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/**
 * What the sweep at `now` adds from: the days since the last sweep, never today
 * (that day is not over), and never further back than an auto favorite would be
 * kept. The first sweep ever looks at yesterday, so the section has something in
 * it the first day. Null: already swept today.
 */
export function sweepWindow(
  now: number,
  lastSweepDay: number | null,
  keepDays: number
): { from: number; to: number } | null {
  const to = dayStart(now)
  if (lastSweepDay != null && lastSweepDay >= to) return null
  let from = lastSweepDay ?? daysBefore(to, 1)
  if (keepDays > 0) from = Math.max(from, daysBefore(to, keepDays))
  // A week away (or more) with "until you remove them": a month back at most.
  from = Math.max(from, daysBefore(to, 30))
  return { from, to }
}

/** Auto favorites last worked in before this go; null when they are kept for good. */
export function pruneBefore(now: number, keepDays: number): number | null {
  return keepDays > 0 ? daysBefore(dayStart(now), keepDays) : null
}
