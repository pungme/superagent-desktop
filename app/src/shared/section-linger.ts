/**
 * A card that changes section in the agents list (Needs you → Working, Working → Waiting / Ready /
 * Done…) does not pop. It LINGERS in its old section for LINGER_MS, dimmed with a quiet "→ Working"
 * tag, then the list lets go and the card glides (lib/card-motion.ts) to its new place, where it
 * flashes a soft highlight for ARRIVE_MS. Only the card's PLACE is held: its own status, pill and
 * the Conductor's data are the real, current ones. Cards that change in the same moment are
 * released together. The iPhone/iPad list uses the same numbers (SectionLinger.swift).
 *
 * Pure: no React, no clock of its own (`now` is handed in).
 */
import type { AgentState } from './conductor-state'
import type { ConductorSession } from './conductor'

export const LINGER_MS = 1000
export const ARRIVE_MS = 1100
/** Lingers that end within this of the first one to end are released together. */
export const BATCH_MS = 200

export interface Placed {
  chatId: string
  state?: AgentState
  status: ConductorSession['status']
}
export interface Linger {
  chatId: string
  /** Where the card was listed: the state and status it had. */
  from: { state?: AgentState; status: ConductorSession['status'] }
  fromGroup: AgentState
  /** Where it goes (shown in the tag). */
  to: AgentState
  until: number
}
export interface LingerState {
  /** The group each card was in at the last step. */
  seen: Map<string, { group: AgentState; state?: AgentState; status: ConductorSession['status'] }>
  lingers: Map<string, Linger>
  /** Cards that just arrived: chatId → until. */
  arrived: Map<string, number>
}
export const emptyLinger = (): LingerState => ({
  seen: new Map(),
  lingers: new Map(),
  arrived: new Map()
})

/**
 * One step: the sessions as they are now (their real groups). `first` = the first list of a
 * project (nothing lingers); `reduced` = reduce motion (nothing lingers, the card fades instead).
 * Returns a new state; `prev` is not changed.
 */
export function stepLinger(
  prev: LingerState,
  sessions: readonly Placed[],
  groupOf: (s: Placed) => AgentState,
  now: number,
  opts: { first?: boolean; reduced?: boolean } = {}
): LingerState {
  const seen: LingerState['seen'] = new Map()
  const lingers = new Map(prev.lingers)
  const arrived = new Map([...prev.arrived].filter(([, until]) => until > now))
  const live = new Set(sessions.map((s) => s.chatId))
  for (const id of lingers.keys()) if (!live.has(id)) lingers.delete(id)

  // The lingers that are due go together, with any that end a moment after.
  let first = Infinity
  for (const l of lingers.values()) first = Math.min(first, l.until)
  if (first <= now) {
    for (const [id, l] of [...lingers]) {
      if (l.until <= now + BATCH_MS) {
        lingers.delete(id)
        arrived.set(id, now + ARRIVE_MS)
      }
    }
  }

  for (const s of sessions) {
    const g = groupOf(s)
    const was = prev.seen.get(s.chatId)
    seen.set(s.chatId, { group: g, state: s.state, status: s.status })
    if (opts.first || opts.reduced || !was) continue
    const held = lingers.get(s.chatId)
    if (was.group === g) continue
    // A closed card leaves or returns with its own animation; no linger.
    if (s.status === 'closed' || was.status === 'closed') {
      lingers.delete(s.chatId)
      continue
    }
    if (held) {
      // Moved again while lingering: still held where it was first listed.
      if (held.fromGroup === g) lingers.delete(s.chatId)
      else lingers.set(s.chatId, { ...held, to: g })
      continue
    }
    lingers.set(s.chatId, {
      chatId: s.chatId,
      from: { state: was.state, status: was.status },
      fromGroup: was.group,
      to: g,
      until: now + LINGER_MS
    })
    arrived.delete(s.chatId)
  }
  return { seen, lingers, arrived }
}

/** The sessions with each lingering card placed where it was (only the place; see holdPlace). */
export function lingerPlace<T extends Placed>(
  sessions: T[],
  lingers: ReadonlyMap<string, Linger>
): T[] {
  if (lingers.size === 0) return sessions
  return sessions.map((s) => {
    const l = lingers.get(s.chatId)
    return l ? { ...s, state: l.from.state, status: l.from.status } : s
  })
}

/** When the next linger ends (for the timer), or null. */
export function nextLingerEnd(st: LingerState): number | null {
  let t: number | null = null
  for (const l of st.lingers.values()) t = t === null ? l.until : Math.min(t, l.until)
  for (const u of st.arrived.values()) t = t === null ? u : Math.min(t, u)
  return t
}
