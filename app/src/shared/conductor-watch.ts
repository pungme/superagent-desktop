/**
 * Watches: what the Conductor waits for, checked by Superagent itself (no LLM) so Main is woken
 * the moment it comes true instead of when the person asks "status?". Pure rules shared by main
 * and tests: the conditions, how they read, when one fires, the heartbeat and the build-slot queue.
 *
 * Found on 2026-11-29: four agents said "waiting for the load to drop below 30", the load fell to
 * 13 and nothing moved them, because the Conductor only runs when a message arrives.
 */

export type WatchCond =
  /** The Mac's 1-minute load average is below `n`. */
  | { kind: 'load-below'; n: number }
  /** Agent #ticket has had no turn running for `minutes`. */
  | { kind: 'idle'; ticket: number; minutes: number }
  /** Agent #ticket's commits are all on main (and it has a branch with work). */
  | { kind: 'on-main'; ticket: number }
  /** Every one of these agents is idle (no turn running) or done. */
  | { kind: 'all-idle'; tickets: number[] }
  /** A moment in time (ms). */
  | { kind: 'time'; at: number }

export interface Watch {
  id: string
  cond: WatchCond
  /** What Main said it will do when it fires. */
  then: string
  createdAt: number
  /** Fires every time it becomes true again, instead of once. */
  repeat?: boolean
  /** Last time it fired (a repeating watch fires again only after it was false in between). */
  firedAt?: number
  /** It was false at the last check (for repeating watches). */
  armed?: boolean
}

export interface AgentFacts {
  /** Its turn runs now. */
  working: boolean
  /** When its last turn ended (ms), or null if unknown. */
  idleSince: number | null
  /** Its honest state (shared/conductor-state.ts). */
  state?: string
  /** Commits not yet on main, when known. */
  unmerged?: number
  /** It has a branch of its own (a worktree), so "on main" means something. */
  branch?: string
  closed?: boolean
}

export interface WatchFacts {
  now: number
  load1: number
  agent: (ticket: number) => AgentFacts | undefined
}

export const WATCH_KEY = 'watch: '
/** A watch nobody needed for this long goes away by itself (and Main is told). */
export const WATCH_MAX_AGE_MS = 24 * 3_600_000

/** Whether the condition holds now. Unknown agents never satisfy a condition. */
export function evaluate(cond: WatchCond, f: WatchFacts): boolean {
  switch (cond.kind) {
    case 'load-below':
      return Number.isFinite(f.load1) && f.load1 < cond.n
    case 'time':
      return f.now >= cond.at
    case 'idle': {
      const a = f.agent(cond.ticket)
      if (!a || a.working) return false
      if (a.closed) return true
      return a.idleSince != null && f.now - a.idleSince >= cond.minutes * 60_000
    }
    case 'on-main': {
      const a = f.agent(cond.ticket)
      return !!a && !!a.branch && a.unmerged === 0 && !a.working
    }
    case 'all-idle': {
      if (!cond.tickets.length) return false
      return cond.tickets.every((t) => {
        const a = f.agent(t)
        return !!a && (a.closed || a.state === 'done' || !a.working)
      })
    }
  }
}

const two = (n: number): string => String(n).padStart(2, '0')
const clock = (ms: number): string => {
  const d = new Date(ms)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

/** A few words: "load < 30", "#135 idle 10 min", "#136 on main", "#135, #138 idle or done", "21:00". */
export function describeCond(cond: WatchCond): string {
  switch (cond.kind) {
    case 'load-below':
      return `load < ${cond.n}`
    case 'idle':
      return `#${cond.ticket} idle ${cond.minutes} min`
    case 'on-main':
      return `#${cond.ticket} on main`
    case 'all-idle':
      return `${cond.tickets.map((t) => `#${t}`).join(', ')} idle or done`
    case 'time':
      return clock(cond.at)
  }
}

/**
 * "21:00" (today, or tomorrow when it has passed), "in 20 min", "in 2 h", "in 90 s". Null when it
 * cannot be read.
 */
export function parseTime(text: string, now: number): number | null {
  const t = text.trim().toLowerCase()
  let m = /^(?:at\s+)?(\d{1,2})[:.](\d{2})$/.exec(t)
  if (m) {
    const h = Number(m[1])
    const min = Number(m[2])
    if (h > 23 || min > 59) return null
    const d = new Date(now)
    d.setHours(h, min, 0, 0)
    if (d.getTime() <= now) d.setDate(d.getDate() + 1)
    return d.getTime()
  }
  m = /^in\s+(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?)$/.exec(t)
  if (m) {
    const n = Number(m[1])
    const unit = m[2][0]
    const ms = unit === 's' ? 1000 : unit === 'm' ? 60_000 : 3_600_000
    return now + Math.round(n * ms)
  }
  return null
}

/** A watch's memory key, unique per condition. */
export function watchKey(cond: WatchCond): string {
  return `${WATCH_KEY}${describeCond(cond)}`
}

/**
 * One check of every watch: which fire now, and the watches as they are after it (one-shot ones
 * that fired are gone, repeating ones are disarmed until the condition is false again, expired
 * ones are dropped and reported).
 */
export function checkWatches(
  list: Watch[],
  f: WatchFacts
): { fired: Watch[]; expired: Watch[]; keep: Watch[]; changed: boolean } {
  const fired: Watch[] = []
  const expired: Watch[] = []
  const keep: Watch[] = []
  let changed = false
  for (const w of list) {
    const hit = evaluate(w.cond, f)
    if (hit && (!w.repeat || w.armed !== false)) {
      fired.push(w)
      changed = true
      if (w.repeat) keep.push({ ...w, firedAt: f.now, armed: false })
      continue
    }
    if (!hit && w.repeat && w.armed === false) {
      keep.push({ ...w, armed: true })
      changed = true
      continue
    }
    if (w.cond.kind !== 'time' && f.now - w.createdAt > WATCH_MAX_AGE_MS) {
      expired.push(w)
      changed = true
      continue
    }
    keep.push(w)
  }
  return { fired, expired, keep, changed }
}

/** The facts behind a condition right now, for the wake-up message. */
function factsLine(cond: WatchCond, f: WatchFacts): string {
  switch (cond.kind) {
    case 'load-below':
      return `the load is ${f.load1.toFixed(1)}`
    case 'time':
      return `it is ${clock(f.now)}`
    case 'idle': {
      const a = f.agent(cond.ticket)
      const min = a?.idleSince != null ? Math.round((f.now - a.idleSince) / 60_000) : cond.minutes
      return a?.closed ? `#${cond.ticket} is closed` : `#${cond.ticket} has been idle ${min} min`
    }
    case 'on-main':
      return `#${cond.ticket}'s commits are on main`
    case 'all-idle':
      return `${cond.tickets.map((t) => `#${t}`).join(', ')} are all idle or done`
  }
}

/** The [Superagent] message that wakes Main when a watch fires. Keep the opening shape: system-notice.ts reads it. */
export function watchMessage(w: Watch, f: WatchFacts): string {
  return (
    `[Superagent] Watch "${describeCond(w.cond)}" fired: ${factsLine(w.cond, f)}. ` +
    `You said you would: ${w.then.trim()}. Do it now (send the agents on, start the run), tell the person in one line, ` +
    `and close the matching promise if this fulfils it.${w.repeat ? ' The watch stays on and fires again the next time it becomes true.' : ''}`
  )
}

export function expiredMessage(list: Watch[]): string {
  return `[Superagent] Watch${list.length === 1 ? '' : 'es'} ${list
    .map((w) => `"${describeCond(w.cond)}"`)
    .join(
      ', '
    )} never came true in 24 h and ${list.length === 1 ? 'was' : 'were'} removed. Tell the person in one line what is still waiting, and set a new watch if it still matters.`
}

// ── Heartbeat ──────────────────────────────────────────────────────────────────────────────────

/** Quiet this long with something waiting: Main gets one heartbeat. */
export const HEARTBEAT_AFTER_MS = 10 * 60_000

export interface HeartbeatInput {
  now: number
  /** Last time anything happened in this project: an agent's turn ended, a message, a wake-up. */
  lastActivity: number
  /** Open promises (their `what`). */
  promises: string[]
  /** Agents in Waiting, with what each says it waits on. */
  waiting: { ticket: number | null; title: string; why: string }[]
  load1: number
  /** Main's own turn is running. */
  mainBusy: boolean
  /** The person is typing to Main. */
  typing: boolean
  /** The signature of the last heartbeat sent, if any. */
  lastSig: string | null
}

/** What the heartbeat is about; one is sent again only when this changed. Load is left out on purpose. */
export function heartbeatSig(i: Pick<HeartbeatInput, 'promises' | 'waiting'>): string {
  return JSON.stringify([
    [...i.promises].sort(),
    i.waiting.map((w) => `${w.ticket ?? w.title}:${w.why}`).sort()
  ])
}

export function heartbeatDecision(
  i: HeartbeatInput
): { send: false } | { send: true; sig: string; text: string } {
  if (!i.promises.length && !i.waiting.length) return { send: false }
  if (i.mainBusy || i.typing) return { send: false }
  if (i.now - i.lastActivity < HEARTBEAT_AFTER_MS) return { send: false }
  const sig = heartbeatSig(i)
  if (sig === i.lastSig) return { send: false }
  const quiet = Math.round((i.now - i.lastActivity) / 60_000)
  const agents = i.waiting.length
    ? i.waiting
        .map((w) => `${w.ticket != null ? `#${w.ticket} ` : ''}"${w.title}" waits on ${w.why}`)
        .join('; ')
    : 'no agent is waiting'
  const promises = i.promises.length
    ? ` Open promises: ${i.promises.map((p) => `"${p}"`).join('; ')}.`
    : ''
  return {
    send: true,
    sig,
    text:
      `[Superagent] heartbeat: nothing happened for ${quiet} min. ${agents}. The load is ${i.load1.toFixed(1)}.${promises} ` +
      'Check whether what they wait on is true now and send them on if it is; if it is not, set a conductor_watch for it. ' +
      'Say nothing to the person unless something changed for them.'
  }
}

// ── Build-slot queue (agents waiting on the load) ─────────────────────────────────────────────

/**
 * Fallback only (the app passes slotOpen: the Mac is not busy, shared/load-policy.ts): the load a
 * waiting agent is sent on under when nothing better is known.
 */
export const SLOT_LOAD_BELOW = 30
/** A resumed agent holds its place at most this long if its turn never ends. */
export const SLOT_HOLD_MS = 30 * 60_000

/** Its reply says it waits for the load or a build slot. */
export function waitsOnLoad(
  state: string | undefined,
  why: string | undefined,
  reply?: string
): boolean {
  if (state !== 'waiting' && state !== 'idle') return false
  if (why === 'build slot' || why === 'CPU') return true
  return (
    !!reply &&
    /\b(?:load (?:average )?(?:to )?(?:fall|drop|go(?:es)? down|is|below|under)|build slot|load gate|cpu (?:to )?(?:free|calm|settle))\b/i.test(
      reply.slice(-600)
    )
  )
}

export interface SlotHolder {
  chatId: string
  since: number
  started: boolean
}

export interface SlotQueue {
  /** chat id → when it joined, oldest first. */
  waiting: { chatId: string; since: number }[]
  /** The agents sent on and still at it (at most `max`). */
  holders: SlotHolder[]
}

/**
 * One step of the queue. `waitingNow` are the agents whose last turn says they wait on the load
 * (not working). Returns the new queue and, when a place is free and the load is low, the agent to
 * send on: oldest first, at most one per step (a tick, 30 s: the load lags what just started), and
 * at most `max` at a time (the gate's slots; it schedules their heavy jobs from there).
 */
export function stepSlotQueue(
  q: SlotQueue,
  input: {
    now: number
    load1: number
    waitingNow: string[]
    working: (chatId: string) => boolean
    /** A turn of this agent ended after this moment (catches a run shorter than one tick). */
    endedAfter?: (chatId: string, t: number) => boolean
    below?: number
    /** Agents sent on at once (default 1). */
    max?: number
  }
): { queue: SlotQueue; resume: string | null } {
  const below = input.below ?? SLOT_LOAD_BELOW
  const max = Math.max(1, input.max ?? 1)
  const now = input.now
  const held = (id: string): boolean => q.holders.some((h) => h.chatId === id)
  // Keep the order: those already queued stay where they are, newcomers go to the back.
  const still = q.waiting.filter((w) => input.waitingNow.includes(w.chatId))
  for (const id of input.waitingNow)
    if (!still.some((w) => w.chatId === id) && !held(id)) still.push({ chatId: id, since: now })
  const holders: SlotHolder[] = []
  for (const h0 of q.holders) {
    const working = input.working(h0.chatId)
    const h = working && !h0.started ? { ...h0, started: true } : h0
    // Its turn ran and ended, or it never took the slot, or it held it too long: the place is free.
    const done = (h.started && !working) || (!working && !!input.endedAfter?.(h.chatId, h.since))
    const stale = now - h.since > SLOT_HOLD_MS
    const neverStarted = !h.started && now - h.since > 3 * 60_000
    if (!(done || stale || neverStarted)) holders.push(h)
  }
  const waiting = still.filter((w) => !holders.some((h) => h.chatId === w.chatId))
  if (
    holders.length < max &&
    waiting.length &&
    Number.isFinite(input.load1) &&
    input.load1 < below
  ) {
    const next = waiting[0]
    return {
      queue: {
        waiting: waiting.slice(1),
        holders: [...holders, { chatId: next.chatId, since: now, started: false }]
      },
      resume: next.chatId
    }
  }
  return { queue: { waiting, holders }, resume: null }
}

/** What a resumed agent is told. Keep the opening: system-notice.ts reads it. */
export function resumeMessage(load1: number): string {
  return `[Superagent] The Mac is free now (load ${load1.toFixed(1)}): go ahead with your run. Superagent's gate schedules heavy jobs from here, so do not wait for the load again; finish the run, then report.`
}
