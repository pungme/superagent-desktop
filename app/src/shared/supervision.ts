import { toolingNote } from './tooling-stuck'
import { isStoppedWhy, waitsOnPerson } from './conductor-state'
import { NOT_OURS } from './conductor-stall'

/**
 * Supervision of long-running work (2026-12-11, the person: "the conductor doesnt do its job").
 * #243 mailed 984 people, one mail every 2 to 3 minutes. The send died at 01:55 and the Conductor
 * said nothing until the person asked at 08:45, because every check it had was driven by an event:
 * a turn ending, a message, a state that changed. When nothing happens, nothing is checked.
 *
 * This is the check that does not need an event: an agent that is not working, holds unfinished
 * work, and has gone quiet for much longer than it normally reports. How long "much longer" is
 * comes from the agent's own rhythm (a send that reports every 3 minutes is late after 12, a
 * nightly job is not late after an hour), clamped so it is never a nuisance and never hours.
 * Pure rules; main/conductor-watches.ts runs them every tick, no LLM, and wakes Main once per level.
 */

/** Never earlier than this, whatever its rhythm. */
export const SILENT_MIN_MS = 10 * 60_000
/** Never later than this for the first notice. */
export const SILENT_MAX_MS = 45 * 60_000
/** No rhythm known (first turns): this long. */
export const SILENT_DEFAULT_MS = 20 * 60_000
/** A background task or Monitor alive: its own log may be quiet a little longer. */
export const SILENT_BACKGROUND_MIN_MS = 15 * 60_000
/** After the first levels, one more notice this often. */
export const SILENT_REPEAT_MS = 2 * 3_600_000
/** Silence older than this is the person's to drop, not a stall to chase. */
export const SUPERVISE_MAX_MS = 24 * 3_600_000
/** After the Mac woke, its own monitors get this long to report before Main is told. */
export const WAKE_GRACE_MS = 90_000
/** How many turn-end gaps are kept per agent. */
export const GAPS_KEPT = 8

export interface SuperviseFacts {
  now: number
  closed: boolean
  /** A turn runs now. */
  working: boolean
  state: string
  why?: string
  needsPerson: boolean
  handMarked: boolean
  /** Its spawn is held or it is queued for a build slot. */
  held: boolean
  /** When its last turn ended in this run of the app. */
  endedAt: number | null
  /** The gaps between its recent turn ends (ms), oldest first. */
  gaps: number[]
  /** Its last turn failed (an error, a cut, a network line). */
  lastFailed: boolean
  /** … and the failure was the network. */
  lastNetwork: boolean
  background: number
  /** A promise waits on it, or Superagent keeps an open wait for it. */
  tracked: boolean
  /** The Mac woke at this moment (ms): no notice before WAKE_GRACE_MS has passed. */
  wokeAt?: number | null
}

/** The middle of its recent gaps, ignoring a pause of the person's own (over 3 h). */
export function typicalGap(gaps: number[]): number | null {
  const g = gaps.filter((x) => x > 0 && x < 3 * 3_600_000).slice(-6)
  if (g.length < 2) return null
  const s = [...g].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

/** How long it may be quiet before it is late. */
export function silenceLimit(f: Pick<SuperviseFacts, 'gaps' | 'background'>): number {
  const typ = typicalGap(f.gaps)
  let limit =
    typ == null ? SILENT_DEFAULT_MS : Math.min(SILENT_MAX_MS, Math.max(SILENT_MIN_MS, typ * 4))
  if (f.background > 0) limit = Math.max(limit, SILENT_BACKGROUND_MIN_MS)
  return limit
}

/** Why Superagent keeps an eye on it, or null when it is nobody's to chase. */
export function supervisedBecause(f: SuperviseFacts): string | null {
  if (f.closed || f.working || f.needsPerson || f.handMarked || f.held) return null
  if (f.state !== 'waiting' && f.state !== 'idle') return null
  if (f.state === 'waiting' && f.why && (NOT_OURS.has(f.why) || waitsOnPerson(f.why))) {
    // Someone else's wait is theirs, unless the agent stopped on a failure while it waited.
    if (!f.lastFailed) return null
  }
  if (f.lastFailed)
    return f.lastNetwork ? 'its last turn failed on the network' : 'its last turn failed'
  if (f.tracked) return 'work is waiting on it'
  // 2026-12-17 ("agent just stop working and conductor doesnt do anything"): an agent that only
  // stopped, with no report, no promise and no real wait, is the Conductor's to send on too.
  if (f.state === 'idle' || (f.state === 'waiting' && isStoppedWhy(f.why))) return STOPPED_BECAUSE
  return null
}

/** The reason for an agent that simply stopped: no rhythm to learn, so it is chased sooner. */
export const STOPPED_BECAUSE = 'it stopped without finishing'

export interface Silence {
  /** 1 = first notice, 2 = twice the limit, 3 = four times, then one more every SILENT_REPEAT_MS. */
  level: number
  silentMs: number
  limitMs: number
  because: string
  network: boolean
}

/** The level its silence has reached now (0: nothing to say). */
export function silenceOf(f: SuperviseFacts): Silence | null {
  const because = supervisedBecause(f)
  if (!because || f.endedAt == null) return null
  if (f.wokeAt != null && f.now - f.wokeAt < WAKE_GRACE_MS) return null
  const silentMs = f.now - f.endedAt
  if (silentMs > SUPERVISE_MAX_MS) return null
  const limitMs = because === STOPPED_BECAUSE ? SILENT_MIN_MS : silenceLimit(f)
  let level = 0
  if (silentMs >= limitMs) level = 1
  if (silentMs >= 2 * limitMs) level = 2
  if (silentMs >= 4 * limitMs) level = 3 + Math.floor((silentMs - 4 * limitMs) / SILENT_REPEAT_MS)
  if (!level) return null
  return { level, silentMs, limitMs, because, network: f.lastNetwork }
}

/** Notice Main only when the level went up since the last one for this agent. */
export function shouldTell(s: Silence | null, lastLevel: number): boolean {
  return !!s && s.level > lastLevel
}

const mins = (ms: number): string => {
  const m = Math.round(ms / 60_000)
  return m >= 120 ? `${Math.round(m / 60)} h` : `${m} min`
}

export interface SilentAgent {
  ticket: number | null
  title: string
  silence: Silence
  /** What it waits on, in its own words. */
  waitsOn?: string
  /** Its last words (cut). */
  last?: string
  /** Superagent retries it itself (network outage). */
  retrying: boolean
}

/** The [Superagent] message that wakes Main. Opens "stalled: " (system-notice.ts reads it). */
export function silentMessage(list: SilentAgent[]): string {
  const lines = list.map((a) => {
    const name = `${a.ticket != null ? `#${a.ticket} ` : ''}"${a.title}"`
    const usual = a.silence.limitMs / 4
    const rhythm =
      usual >= SILENT_MIN_MS / 4 && a.silence.limitMs !== SILENT_DEFAULT_MS
        ? ` (it normally reports about every ${mins(usual)})`
        : ''
    const wait = a.waitsOn ? `; it says it waits on: ${a.waitsOn}` : ''
    const net = a.silence.network
      ? a.retrying
        ? '; its last turns failed because the Mac could not reach the network, and Superagent is retrying it every few minutes'
        : '; its last turns failed because the Mac could not reach the network'
      : ''
    const last = a.last ? `; its last words: "${a.last}"` : ''
    const tool = toolingNote(a.last)
    return `- ${name}: silent for ${mins(a.silence.silentMs)}${rhythm}${wait}${net}${last}.${tool}`
  })
  return (
    `[Superagent] stalled: ${list.length === 1 ? 'work' : `${list.length} pieces of work`} went quiet with something unfinished.\n${lines.join('\n')}\n` +
    'Look now, do not wait for the person to ask: call conductor_inspect_session, read what it ran (its log, the process or the page behind the work) and whether it is still making progress. ' +
    'If the work stopped, restart it or send the agent on with conductor_send_to_session (a standing go from the person covers the restart), then tell the person in one short line what stopped and that it runs again. ' +
    'If a wait it names is already settled (what it waited for happened, or its question has a checkable answer), send it on with that fact now: [quiet] is only for after you acted, or when it truly runs fine or a network outage is still on (then set a conductor_watch if one helps and reply with exactly [quiet] and nothing else; the app hides it).'
  )
}
