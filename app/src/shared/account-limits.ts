import { NO_SELF_ANSWER } from './awaits-person'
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
  pool?: string
  percent: number
  resetsAt: number | null
}

export interface UsageLike {
  windows: LimitWindowLike[]
  at: number
  /** Claude's extra usage is on with credit left: a full window is paid from it (main/usage.ts). */
  credits?: boolean
}

/**
 * When a shared quota pool (`'gemini'`, `'3p'`) is fully used, return the reset
 * time of its latest exhausted window; null when that pool still has room.
 */
export function poolExhaustedUntil(
  usage: UsageLike | null | undefined,
  pool: string,
  now = Date.now()
): number | null {
  if (!usage) return null
  let until: number | null = null
  for (const w of usage.windows) {
    if (w.pool !== pool || w.percent < 100 || !w.resetsAt || w.resetsAt <= now) continue
    until = Math.max(until ?? 0, w.resetsAt)
  }
  return until
}

/**
 * The time a window of the account's own (not one model's) that is fully used starts
 * over, or null when none is known to be full. The latest such reset: an account out
 * on both its 5-hour and its weekly window is out until the weekly one.
 *
 * For pooled accounts (Antigravity: Gemini vs Claude/GPT), the account still has
 * usable models while ANY pool has allowance left; it is only exhausted once EVERY
 * pool is out, until the earliest pool resets.
 */
export function exhaustedUntil(
  usage: UsageLike | null | undefined,
  now = Date.now()
): number | null {
  if (!usage) return null
  // Extra usage pays for the turns past a full window: the account is not out.
  if (usage.credits) return null
  let until: number | null = null
  const pools = new Set<string>()
  for (const w of usage.windows) {
    if (w.model) continue
    if (w.pool) {
      pools.add(w.pool)
      continue
    }
    if (w.percent < 100 || !w.resetsAt || w.resetsAt <= now) continue
    until = Math.max(until ?? 0, w.resetsAt)
  }
  if (until !== null || pools.size === 0) return until
  let soonestPoolReset: number | null = null
  for (const pool of pools) {
    const poolUntil = poolExhaustedUntil(usage, pool, now)
    if (poolUntil === null) return null // at least one pool still has allowance
    soonestPoolReset = soonestPoolReset === null ? poolUntil : Math.min(soonestPoolReset, poolUntil)
  }
  return soonestPoolReset
}

/**
 * How much room an account has left, 0–100: what is left of its fullest window.
 * For pooled accounts (Antigravity), what is left of its roomiest pool — since
 * a chat can automatically run on whichever pool still has quota. Unknown (never
 * read) counts as half, so an account known to have room comes before it and one
 * known to be nearly full comes after.
 */
export function headroom(usage: UsageLike | null | undefined): number {
  const counted = (usage?.windows ?? []).filter((w) => !w.model)
  if (!counted.length) return 50
  const unpooled = counted.filter((w) => !w.pool)
  if (unpooled.length) return 100 - Math.max(...unpooled.map((w) => w.percent))
  const byPool = new Map<string, number>()
  for (const w of counted) {
    const p = w.pool!
    byPool.set(p, Math.max(byPool.get(p) ?? 0, w.percent))
  }
  return 100 - Math.min(...byPool.values())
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
 * A preferred account this close to its limit (percent left) is the worse choice when
 * another has at least CLEARLY_MORE points more room: a turn started there would most
 * likely be cut off a moment later.
 */
export const NEARLY_FULL = 5
export const CLEARLY_MORE = 20

/**
 * Which account comes first (2026-12-13, the person: "smart mode where it use the account that
 * is closer to rest first if it has a lot of token left"). Smart spends quota that is about to
 * expire first; manual keeps the user's own order and default.
 */
export type AccountOrder = 'smart' | 'manual'

/** An account with at least this much room (percent) counts as having plenty left. */
export const PLENTY_ROOM = 30
/** A window starting over within this long is near its reset. */
export const NEAR_RESET_MS = 2 * 3_600_000

let policy: AccountOrder = 'smart'
/** The order every pick follows; the accounts file sets it at load and when Settings changes it. */
export function setAccountOrderPolicy(order: AccountOrder): void {
  policy = order === 'manual' ? 'manual' : 'smart'
}

/**
 * Room left and the soonest reset of an account's own windows, counting a window whose reset
 * has passed as empty (its numbers are older than the reset). Null when never read.
 */
export function liveRoom(
  usage: UsageLike | null | undefined,
  now = Date.now()
): { room: number; resetsAt: number | null } | null {
  const counted = (usage?.windows ?? []).filter((w) => !w.model)
  if (!counted.length) return null
  const unpooled = counted.filter((w) => !w.pool)
  if (unpooled.length) {
    let used = 0
    let resetsAt: number | null = null
    for (const w of unpooled) {
      if (w.resetsAt && w.resetsAt <= now) continue
      used = Math.max(used, w.percent)
      if (w.resetsAt && (resetsAt === null || w.resetsAt < resetsAt)) resetsAt = w.resetsAt
    }
    return { room: 100 - used, resetsAt }
  }
  // Pooled account (Antigravity): report the pool with the most room left.
  const byPool = new Map<string, { used: number; resetsAt: number | null }>()
  for (const w of counted) {
    const p = w.pool!
    const cur = byPool.get(p) ?? { used: 0, resetsAt: null }
    if (!w.resetsAt || w.resetsAt > now) {
      cur.used = Math.max(cur.used, w.percent)
      if (w.resetsAt && (cur.resetsAt === null || w.resetsAt < cur.resetsAt))
        cur.resetsAt = w.resetsAt
    }
    byPool.set(p, cur)
  }
  let best: { room: number; resetsAt: number | null } | null = null
  for (const cur of byPool.values()) {
    const candidate = { room: 100 - cur.used, resetsAt: cur.resetsAt }
    if (!best || candidate.room > best.room) best = candidate
  }
  return best
}

/**
 * Where a chat goes. Smart (the default): the account about to reset that still has plenty
 * left, soonest reset first; when none is near its reset, the one with the most room, the
 * list's order breaking ties. Manual: the preferred account (the user's default) while it has
 * room, else the one with the most headroom; a preferred account that is nearly full gives
 * way to one with clearly more room. An account that is out or signed out is never picked;
 * null when every account is out.
 */
export function bestAccount<T extends Pickable>(
  list: T[],
  exclude?: string,
  order: AccountOrder = policy,
  now = Date.now()
): T | null {
  const open = list.filter((a) => a.id !== exclude && canTake(a))
  if (!open.length) return null
  if (order === 'smart') {
    // Ties go to the user's default, then the list's order.
    const live = open.map((a, i) => ({ a, i: a.isDefault ? -1 : i, h: liveRoom(a.usage, now) }))
    const soon = live
      .filter(
        (x) => x.h && x.h.resetsAt && x.h.room >= PLENTY_ROOM && x.h.resetsAt - now <= NEAR_RESET_MS
      )
      .sort((x, y) => x.h!.resetsAt! - y.h!.resetsAt! || x.i - y.i)[0]
    if (soon) return soon.a
    return live.sort((x, y) => (y.h?.room ?? 50) - (x.h?.room ?? 50) || x.i - y.i)[0].a
  }
  const roomiest = open
    .map((a, i) => ({ a, i, room: headroom(a.usage) }))
    .sort((x, y) => y.room - x.room || x.i - y.i)[0]
  const preferred = open.find((a) => a.isDefault)
  if (!preferred) return roomiest.a
  const left = headroom(preferred.usage)
  if (left < NEARLY_FULL && roomiest.room - left >= CLEARLY_MORE) return roomiest.a
  return preferred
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
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second')
  )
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
  const what = window ? `hit its ${window}` : 'hit its limit'
  const when = until ? ` until ${formatReset(until, now, tz)}` : ''
  return `Switched to ${to} (${from} ${what}${when})`
}

/**
 * The one quiet line after an automatic switch. A chat the person pinned to an account
 * by hand is moved too, and the line says so.
 */
export function switchNote(
  n: {
    to: string
    from: string
    window?: string | null
    until?: number | null
    pinned?: boolean
    /** The account was refused as a whole: the CLI's words. */
    blocked?: string
  },
  now = Date.now(),
  tz?: string
): string {
  const base = n.blocked
    ? `Switched to ${n.to} (${n.from} can't be used: ${n.blocked.replace(/[.\s]+$/, '')})`
    : switchedText(n.to, n.from, n.window, n.until, now, tz)
  return n.pinned
    ? `${base}. This chat was set to ${n.from}; it moves back when you pick it again.`
    : base
}

/**
 * Sent to an agent whose turn a usage limit cut off, once it runs again (on another
 * account, or the same one after its reset). The conversation is resumed as it was, so
 * the agent continues its work in progress instead of starting the task over.
 */
export const LIMIT_CARRY_ON =
  '(Superagent: your last turn was cut off by a usage limit and this conversation now runs ' +
  'again, with everything said so far. Nothing the user said is missing. Do not start the ' +
  'task over and do not redo finished steps: check what you had already done, then carry on ' +
  'from exactly where you stopped. If a tool call was cut off, look at its result, or run it ' +
  'again if there is none, and go on. ' +
  NO_SELF_ANSWER +
  ')'

/** What to send a turn cut off by a limit when it runs again, and whether it is ours (quiet). */
export interface CarryOn {
  text: string
  images: { mediaType: string; data: string }[]
  /** Superagent's own words (a quiet notice), not the person's message sent again. */
  quiet: boolean
  /** The place of the work it carries (main/stop-place.ts): a later stop drops it. */
  place?: number
}

/**
 * The rule for resuming after a limit:
 * - the same conversation goes on (resumable: a session id, the same agent): a short
 *   carry-on, never the whole brief again. A message that arrived while the agent was
 *   working (`midTurn`) may not have been read before the cut, so it rides along.
 * - a fresh conversation (another agent, or nothing to resume): the message itself.
 * Null when nothing was cut off.
 */
export function limitCarryOn(
  again:
    | { text: string; images: { mediaType: string; data: string }[]; midTurn?: boolean; place?: number }
    | null
    | undefined,
  resumable: boolean
): CarryOn | null {
  const place = again?.place
  if (!again) return resumable ? { text: LIMIT_CARRY_ON, images: [], quiet: true } : null
  if (!resumable) return { text: again.text, images: again.images, quiet: false, place }
  if (again.midTurn && (again.text.trim() || again.images.length))
    return {
      text: `${LIMIT_CARRY_ON}\n\nThis message reached you while you were working, just before the cut; in case you had not read it yet:\n\n${again.text}`,
      images: again.images,
      quiet: true,
      place
    }
  return { text: LIMIT_CARRY_ON, images: [], quiet: true, place }
}

/** One line when there is nowhere to go. */
export function allOutText(
  resumeAt: number | null,
  now = Date.now(),
  tz?: string,
  blocked?: string
): string {
  if (blocked)
    return `No account can take this chat: ${blocked.replace(/[.\s]+$/, '')}. Add or fix an account under Settings → Agents; Superagent tries again ${resumeAt ? `at ${formatReset(resumeAt, now, tz)}` : 'in half an hour'}.`
  return resumeAt
    ? `Every account is out of allowance. Superagent carries on by itself at ${formatReset(resumeAt, now, tz)}, when the first one resets.`
    : 'Every account is out of allowance. Superagent carries on by itself when the first one resets.'
}
