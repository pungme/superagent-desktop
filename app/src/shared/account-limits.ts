/**
 * What Superagent knows about an account's allowance, and the rule that picks
 * where a chat goes when its account runs out. Pure, so it is tested without the
 * accounts file.
 *
 * Why it exists (2026-11-29): a chat that ran out moved to the next account in the
 * order, which was often out as well (nobody had told Superagent yet), so a chat
 * hopped admin@ → pung@ → wepush-team → campaigns@, one failed turn per hop, while
 * the usage numbers already said which accounts were at 100%.
 */

export interface LimitWindowLike {
  label: string
  model?: string
  percent: number
  resetsAt: number | null
}

export interface UsageLike {
  windows: LimitWindowLike[]
  at: number
}

/**
 * The time a window of the account's own (not one model's) that is fully used starts
 * over, or null when none is known to be full. The latest such reset: an account out
 * on both its 5-hour and its weekly window is out until the weekly one.
 */
export function exhaustedUntil(usage: UsageLike | null | undefined, now = Date.now()): number | null {
  if (!usage) return null
  let until: number | null = null
  for (const w of usage.windows) {
    if (w.model || w.percent < 100 || !w.resetsAt || w.resetsAt <= now) continue
    until = Math.max(until ?? 0, w.resetsAt)
  }
  return until
}

/**
 * How much room an account has left, 0–100: what is left of its fullest window.
 * Unknown (never read) counts as half, so an account known to have room comes
 * before it and one known to be nearly full comes after.
 */
export function headroom(usage: UsageLike | null | undefined): number {
  const counted = (usage?.windows ?? []).filter((w) => !w.model)
  if (!counted.length) return 50
  return 100 - Math.max(...counted.map((w) => w.percent))
}

export interface Pickable {
  id: string
  limitedUntil: number | null
  needsAuth: string | null
  usage: UsageLike | null
  isDefault: boolean
}

/** Signed in and not out of allowance. */
export function canTake(a: Pickable): boolean {
  return !a.limitedUntil && !a.needsAuth
}

/**
 * Where a chat goes: the preferred account (the user's default) while it has room,
 * else the one with the most headroom, the list's own order breaking ties. Null when
 * every account is out.
 */
export function bestAccount<T extends Pickable>(list: T[], exclude?: string): T | null {
  const open = list.filter((a) => a.id !== exclude && canTake(a))
  if (!open.length) return null
  const preferred = open.find((a) => a.isDefault)
  if (preferred) return preferred
  return open
    .map((a, i) => ({ a, i, room: headroom(a.usage) }))
    .sort((x, y) => y.room - x.room || x.i - y.i)[0].a
}

/** The earliest time any account in the list is free again, or null when none says. */
export function earliestReset(list: Pickable[]): number | null {
  const times = list.map((a) => a.limitedUntil).filter((t): t is number => !!t)
  return times.length ? Math.min(...times) : null
}

// --- the CLI's own words ---------------------------------------------------------

/** "weekly limit", "5-hour limit": which window the CLI's message names, or null. */
export function limitWindowFrom(text: string): string | null {
  const m = /hit your ((?:weekly|daily|\d+[- ](?:hour|day|week))) limit/i.exec(text)
  if (!m) return null
  return `${m[1].toLowerCase().replace(' ', '-')} limit`
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** Milliseconds `tz` is ahead of UTC at `at`. */
function tzOffset(at: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric'
  }).formatToParts(new Date(at))
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 0)
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
  return asUtc - Math.floor(at / 1000) * 1000
}

/** The instant a wall-clock time in `tz` is. */
function zonedTime(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo, d, h, mi)
  let at = guess - tzOffset(guess, tz)
  // Once more, for a guess on the other side of a daylight-saving change.
  at = guess - tzOffset(at, tz)
  return at
}

/** The calendar day `at` is in `tz`. */
function zonedDay(at: number, tz: string): { y: number; mo: number; d: number } {
  const shifted = new Date(at + tzOffset(at, tz))
  return { y: shifted.getUTCFullYear(), mo: shifted.getUTCMonth(), d: shifted.getUTCDate() }
}

function validZone(tz: string | undefined): string | null {
  if (!tz) return null
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return tz
  } catch {
    return null
  }
}

/**
 * The reset time in the CLI's limit message, as epoch ms:
 *   "resets Nov 30 at 9pm (Europe/Berlin)", "resets 9:20pm (Europe/Berlin)",
 *   "resets 9pm". Without a date it is the next time the clock says that; without
 * a zone, the Mac's own. Null when the text names no time.
 */
export function resetFromText(text: string, now = Date.now(), localZone?: string): number | null {
  const m =
    /resets\s+(?:(?:on\s+)?([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([^)]+)\))?/i.exec(
      text
    )
  if (!m) return null
  const [, monName, dayStr, yearStr, hStr, minStr, ampm, zone] = m
  // "resets 15" with neither am/pm nor minutes is not a time.
  if (!ampm && minStr === undefined) return null
  let h = Number(hStr)
  const mi = minStr ? Number(minStr) : 0
  if (h > 23 || mi > 59) return null
  if (ampm) {
    if (h < 1 || h > 12) return null
    h = (h % 12) + (ampm.toLowerCase() === 'pm' ? 12 : 0)
  }
  const tz =
    validZone(zone?.trim()) ??
    validZone(localZone) ??
    Intl.DateTimeFormat().resolvedOptions().timeZone ??
    'UTC'
  const today = zonedDay(now, tz)
  if (monName) {
    const mo = MONTHS.indexOf(monName.slice(0, 3).toLowerCase())
    if (mo < 0) return null
    const d = Number(dayStr)
    let y = yearStr ? Number(yearStr) : today.y
    let at = zonedTime(y, mo, d, h, mi, tz)
    // "Jan 2" said in late December is next year's.
    if (!yearStr && at < now - 86_400_000) at = zonedTime(++y, mo, d, h, mi, tz)
    return at
  }
  let at = zonedTime(today.y, today.mo, today.d, h, mi, tz)
  if (at <= now) at = zonedTime(today.y, today.mo, today.d + 1, h, mi, tz)
  return at
}

// --- what the chat says ------------------------------------------------------------

/** "9:20pm" today, "Nov 30, 9pm" another day. */
export function formatReset(at: number, now = Date.now(), tz?: string): string {
  const zone = validZone(tz) ?? undefined
  const d = new Date(at)
  const time = d
    .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone })
    .replace(':00', '')
    .replace(/\s?(AM|PM)$/i, (_, p: string) => p.toLowerCase())
  const sameDay =
    new Date(at).toLocaleDateString('en-US', { timeZone: zone }) ===
    new Date(now).toLocaleDateString('en-US', { timeZone: zone })
  if (sameDay) return time
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: zone })
  return `${day}, ${time}`
}

/** "Switched to campaigns@ (admin@ hit its weekly limit until Nov 30, 9pm)". */
export function switchedText(
  to: string,
  from: string,
  window: string | null | undefined,
  until: number | null | undefined,
  now = Date.now(),
  tz?: string
): string {
  const what = window ? `hit its ${window}` : 'ran out of allowance'
  const when = until ? ` until ${formatReset(until, now, tz)}` : ''
  return `Switched to ${to} (${from} ${what}${when})`
}

/** One line when there is nowhere to go. */
export function allOutText(resumeAt: number | null, now = Date.now(), tz?: string): string {
  return resumeAt
    ? `Every account is out of allowance. Superagent carries on by itself at ${formatReset(resumeAt, now, tz)}, when the first one resets.`
    : 'Every account is out of allowance. Superagent carries on by itself when the first one resets.'
}
