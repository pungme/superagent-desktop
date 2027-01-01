import { NO_SELF_ANSWER } from './awaits-person'
import { waitsOnPerson } from './conductor-state'
import type { PrWatchCond } from './pr-autofix'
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
  /** A GitHub PR whose CI is fixed by an agent (shared/pr-autofix.ts); decided by the tick itself, not by `evaluate`. */
  | PrWatchCond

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
    case 'pr-needs-fix':
      // Decided by the tick (main/conductor-watches.ts, prStep): it needs a gh call.
      return false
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
    case 'pr-needs-fix':
      return `PR #${cond.pr}`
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
    case 'pr-needs-fix':
      return `PR #${cond.pr} needs a fix`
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
  /** Agents in Ready to check: what each left for the person (its own words), to pick up what an agent can do. */
  ready?: { ticket: number | null; title: string; why: string }[]
  load1: number
  /** Main's own turn is running. */
  mainBusy: boolean
  /** The person is typing to Main. */
  typing: boolean
  /** The signature of the last heartbeat sent, if any (kept across sleeps and restarts). */
  lastSig: string | null
  /** Agents the watchdog carried on by itself, or gave up on, in the last hours (listed in the heartbeat). */
  revived?: { ticket: number | null; title: string; note: string; gaveUp: boolean }[]
  /** Test builds only: quiet time before a heartbeat (default HEARTBEAT_AFTER_MS). */
  afterMs?: number
  /** What Superagent tidied by itself just before (finished reviewers closed…), said in one line. */
  tidied?: string
}

/**
 * A wait's words without the parts that only say how late it is ("wakes in ~29 min", "it is 23:43Z
 * now", "silent for 13 min"): a countdown is not a change, and made the same list look new.
 */
export function steadyWhy(why: string): string {
  return why
    .replace(/\bit is \d{1,2}:\d{2}Z? now\b/gi, '')
    .replace(/\b(in|for|after) ~?\d+(\.\d+)?\s*(s|sec|seconds?|m|min|mins|minutes?|h|hrs?|hours?)\b/gi, '$1 N')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * What the heartbeat is about: the waits, what is left for the person, the promises and the
 * watchdog's revivals. Load and quiet time are left out on purpose. A heartbeat goes only when this
 * changed since the last one sent: an identical list wakes Main for nothing (token audit 2026-12-18:
 * 308 of 1,218 heartbeats in 7 days repeated the one before word for word, 171 of them answered with
 * silence). A list that does not change but whose agent died is supervision's to report
 * (shared/supervision.ts, #243), not the heartbeat's.
 */
export function heartbeatSig(i: Pick<HeartbeatInput, 'promises' | 'waiting' | 'ready' | 'revived'>): string {
  return JSON.stringify([
    (i.revived ?? []).map((w) => `${w.ticket ?? w.title}:${w.gaveUp ? 'gave up' : 'revived'}`).sort(),
    [...i.promises].sort(),
    i.waiting.map((w) => `${w.ticket ?? w.title}:${steadyWhy(w.why)}`).sort(),
    (i.ready ?? []).map((w) => `${w.ticket ?? w.title}`).sort()
  ])
}

/**
 * 2026-12-13 ("like the conductor should pick up stuff for the user"): whatever an agent left for the person
 * and an agent can do is the Conductor's to start or send, not the person's to read. Also in Main's prompt.
 */
export const PICK_UP_RULE =
  'Pick up what the agents left for the person, now, without asking: for each agent in Ready to check or Stopped, decide if the gap is something an agent can do ' +
  '(finished work not committed or pushed, a review not started, a check you can run yourself: git, the live URL, the release feed, screenshots; a follow-up the agent suggested; ' +
  'a "ready to check" whose only gap is such a thing). If so, start or send that work yourself (send the agent on, call conductor_review, spawn an agent) and do not list it for the person. ' +
  'Sweep ALL agents now: every Ready to check or Done agent whose work is on main with nothing open is marked done and closed by you (conductor_close_session), including one whose only gap is a real-device check (that stays a to-do for the person). Never close one with commits off main, an open ask or running work. ' +
  'Every Ready to check agent is YOURS to check, never the person\'s queue: look at its screenshots, run the done check and git, the live URL, or start a reviewer, then record it with conductor_check_result (pass = Done or the one thing left for the person; fail = back to the agent). ' +
  'Only a real device, a release / merge / deploy go, credentials or payments stay with the person: tell them those in one line. '

export function heartbeatDecision(
  i: HeartbeatInput
): { send: false } | { send: true; sig: string; text: string } {
  if (!i.promises.length && !i.waiting.length && !(i.ready ?? []).length && !(i.revived ?? []).some((r) => r.gaveUp))
    return { send: false }
  if (i.mainBusy || i.typing) return { send: false }
  if (i.now - i.lastActivity < (i.afterMs ?? HEARTBEAT_AFTER_MS)) return { send: false }
  const sig = heartbeatSig(i)
  if (sig === i.lastSig) return { send: false }
  const quiet = Math.round((i.now - i.lastActivity) / 60_000)
  const agents = i.waiting.length
    ? i.waiting
        .map((w) => `${w.ticket != null ? `#${w.ticket} ` : ''}"${w.title}" waits on ${w.why}`)
        .join('; ')
    : 'no agent is waiting'
  const ready = (i.ready ?? []).length
    ? ` Ready to check (yours to check, not the person's): ${(i.ready ?? [])
        .slice(0, 12)
        .map(
          (r) =>
            `${r.ticket != null ? `#${r.ticket} ` : ''}"${r.title}": ${r.why.replace(/\s+/g, ' ').slice(0, 140)}`
        )
        .join('; ')}.`
    : ''
  const revived = (i.revived ?? []).length
    ? ` Superagent's watchdog carried on by itself: ${(i.revived ?? [])
        .slice(0, 12)
        .map(
          (r) =>
            `${r.ticket != null ? `#${r.ticket} ` : ''}"${r.title}": ${r.note.replace(/\s+/g, ' ').slice(0, 140)}${r.gaveUp ? ' (it gave up: yours to settle)' : ''}`
        )
        .join('; ')}.`
    : ''
  const promises = i.promises.length
    ? ` Open promises: ${i.promises.map((p) => `"${p}"`).join('; ')}.`
    : ''
  return {
    send: true,
    sig,
    text:
      `[Superagent] heartbeat: nothing happened for ${quiet} min. ${agents}. The load is ${i.load1.toFixed(1)}.${ready}${revived}${promises} ` +
      (i.tidied ? `Superagent already tidied: ${i.tidied} ` : '') +
      PICK_UP_RULE +
      'Waiting means a real wait; an agent that only stopped sits in Stopped, and if the person asks about clutter you call conductor_tidy and act, never just explain. ' +
      'Check whether what they wait on is true now and send them on with that fact if it is (a stale wait is settled by sending the agent on, never by [quiet]); if it is not, set a conductor_watch for it. ' +
      'If nothing changed for the person, reply with exactly [quiet] and nothing else (the app hides it).'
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
  return `[Superagent] The Mac is free now (load ${load1.toFixed(1)}): go ahead with your run. Superagent's gate schedules heavy jobs from here, so do not wait for the load again; finish the run, then report. ${NO_SELF_ANSWER}`
}

// ── Stale reminders ───────────────────────────────────────────────────────────────────────────

/**
 * Watches and promise reminders that fired after their work was over (2026-11-30: the promise
 * "TestFlight build 229 …" was closed at 11:21, then "#146 idle 10 min → report 229 and close the
 * 229 promise" fired at 11:31 and "#168, #171, #172, #173 idle or done → tell #146 to build and
 * upload TestFlight 229" at 11:40, and Main answered "That reminder is out of date"). A watch is
 * dropped silently, without waking Main, once it is superseded: every agent it names is closed or
 * gone, the promise it serves was closed, or a newer watch on the same agents replaced it.
 */

const STOP = new Set(
  'the and then that this with for from into when once all any are was were have has had will would should could you your its it they them their our not but out now one two only also just more some what which who how why where there here been being each every both else after before about over under than other into onto upon via per are can may tell send say ask check read report do done does did make made get got let set put see show give take keep need must still yet off way new old run use'.split(
    ' '
  )
)

/** The words that carry a reminder's subject: numbers, #tickets, tracker keys, versions, nouns. */
export function subjectWords(text: string): Set<string> {
  const out = new Set<string>()
  const t = text.toLowerCase()
  for (const m of t.matchAll(
    /#\d+|[a-z][a-z0-9]{1,9}-\d+|\d+(?:\.\d+)+(?:-[\w.]+)?|beta\.?\d+|\d+|[a-z][a-z'-]{2,}/g
  )) {
    const w = m[0].replace(/'s$/, '')
    if (!STOP.has(w)) out.add(w)
  }
  return out
}

export interface PromiseRef {
  key: string
  what: string
  doneWhen?: string
  open: boolean
}

/**
 * The promise a reminder's words are about: the one sharing most of its subject words (at least a
 * third of them, and two words or a number). Null when none fits.
 */
export function promiseOf(
  text: string,
  promises: PromiseRef[]
): (PromiseRef & { score: number }) | null {
  const mine = subjectWords(text)
  if (!mine.size) return null
  let best: (PromiseRef & { score: number }) | null = null
  for (const p of promises) {
    const theirs = subjectWords(`${p.what} ${p.doneWhen ?? ''}`)
    const shared = [...mine].filter((w) => theirs.has(w))
    const strong = shared.some((w) => /\d/.test(w)) || shared.length >= 2
    const score = shared.length / mine.size
    if (strong && score >= 0.3 && (!best || score > best.score)) best = { ...p, score }
  }
  return best
}

/** The agents a condition names. */
export function condTickets(cond: WatchCond): number[] {
  if (cond.kind === 'idle' || cond.kind === 'on-main') return [cond.ticket]
  if (cond.kind === 'all-idle') return cond.tickets
  return []
}

/**
 * Why a watch no longer matters, or null. `agent(t)` is undefined for an agent that is closed or
 * gone (the list holds open agents).
 */
export function staleWatch(
  w: Watch,
  f: { agent: (ticket: number) => AgentFacts | undefined; promises: PromiseRef[] }
): string | null {
  const tickets = condTickets(w.cond)
  if (tickets.length && tickets.every((t) => !f.agent(t) || f.agent(t)?.closed))
    return `${tickets.map((t) => `#${t}`).join(', ')} ${tickets.length === 1 ? 'is' : 'are'} closed`
  const p = promiseOf(w.then, f.promises)
  if (p && !p.open) return `its promise "${p.what}" was closed`
  return null
}

/** Watches the new one replaces: the same kind of condition on the same agents (idle 5 → idle 10 min). */
export function supersededBy(list: Watch[], next: Watch): Watch[] {
  const key = (w: Watch): string =>
    `${w.cond.kind}:${[...condTickets(w.cond)].sort((a, b) => a - b).join(',')}`
  if (!condTickets(next.cond).length) return []
  return list.filter((w) => w.id !== next.id && key(w) === key(next))
}

/**
 * A promise superseded: every agent it waits on (by number, nothing else named) is closed or gone.
 * Its work was handled when they were closed, so it is closed silently instead of reminding.
 */
export function promiseSuperseded(
  waitingOn: string,
  agent: (ticket: number) => AgentFacts | undefined
): boolean {
  const nums = [...waitingOn.matchAll(/#(\d+)/g)].map((m) => Number(m[1]))
  if (!nums.length) return false
  // Free words beside the numbers ("#104, #107 merges", "both agents") may be more than the agents.
  const rest = waitingOn.replace(/#\d+/g, '').replace(/[\s,;&+/-]|\band\b|\bor\b/gi, '')
  if (rest.length > 0) return false
  return nums.every((t) => !agent(t) || agent(t)?.closed)
}

/**
 * Whether to remind Main of the promises waiting on an agent after this turn: only when the turn
 * says where it stands (done, needs the person, a status line), never mid-work, and only once per
 * promise and state. 2026-11-30: one agent re-running its tests sent Main the same promise 20 times.
 */
export function promiseReminderDue(
  turn: { state: string; why?: string; marked?: boolean },
  promiseKey: string,
  lastSig: string | undefined
): { due: boolean; sig: string } {
  const sig = `${promiseKey}|${turn.state}|${turn.why ?? ''}`
  const standing =
    turn.state === 'done' ||
    turn.state === 'needs-you' ||
    (turn.state === 'waiting' && !!turn.marked)
  return { due: standing && sig !== lastSig, sig }
}

/**
 * One thing a notice tells a Main: `key` what it is about, `sig` how it stands. 2026-12: 1,801 automatic turns in two
 * weeks ended in [quiet], many on a wait nobody here can move, told again. So a
 * notice is its facts: it wakes Main when one of them is new, never because one is gone.
 */
export interface WakeFact {
  key: string
  sig: string
}
export type WakeTold = Record<string, { sig: string; at: number }>

/** The slow check for what never changes: told again after this long, in case it is stuck. */
export const NOTICE_SAFETY_MS = 6 * 60 * 60_000

/** The facts Main does not know yet, or was told so long ago that it looks again. */
export function newFacts(facts: WakeFact[], told: WakeTold, now: number): WakeFact[] {
  return facts.filter((f) => {
    const t = told[f.key]
    return !t || t.sig !== f.sig || now < t.at || now - t.at >= NOTICE_SAFETY_MS
  })
}

/** What Main knows after a notice reached it. What has not been true for a day is forgotten. */
export function withTold(facts: WakeFact[], told: WakeTold, now: number): WakeTold {
  const out: WakeTold = {}
  for (const [k, v] of Object.entries(told)) if (now - v.at < 24 * 3600_000) out[k] = v
  for (const f of facts) out[f.key] = { sig: f.sig, at: now }
  return out
}

type Named = { ticket: number | null; title: string }
const nameOf = (a: Named): string => (a.ticket != null ? `#${a.ticket}` : a.title)

/** The day and hour a wait names ("2027-01-01 10:00", "past 11:00 on 2026-12-26"), the Mac's own time unless it says UTC. */
function waitsUntil(why: string): number | null {
  const d = /\b(\d{4})-(\d{2})-(\d{2})/.exec(why)
  if (!d) return null
  const t = /\b(\d{2}):(\d{2})(?::\d{2})?(Z|\s?UTC)?/.exec(why)
  const at: [number, number, number, number, number] = [+d[1], +d[2] - 1, +d[3], +(t?.[1] ?? 0), +(t?.[2] ?? 0)]
  return t?.[3] ? Date.UTC(...at) : new Date(...at).getTime()
}

/**
 * A wait nobody here can move: the person, Apple, an hour that has not come. Said again it is no news. A
 * simulator, a review, commits off main, an agent that stopped are not: those are Main's to move, so they
 * are told as often as before (in two weeks replayed, Main acted on many of those repeats).
 */
export function outsideWait(why: string, now: number): boolean {
  const w = why.trim()
  // "the person's go; agent: 34 to take its copy down": half of it is Main's.
  if (/\bagents?\s*:/i.test(w)) return false
  // Something has to run meanwhile: an hourly check that stopped is exactly what the notice is for.
  if (/\b(?:hourly|every \w+|watch|monitor\w*)\b/i.test(w)) return false
  const until = waitsUntil(w)
  if (until != null && until <= now) return false
  return (
    waitsOnPerson(w) ||
    /^(?:time|person[ _]?action)\s*:/i.test(w) ||
    /^your (?:go|part|answer)\b/i.test(w) ||
    /\b(?:Apple|App Store|TestFlight)\b[^.;]*\breview\b|\breview\b[^.;]*\b(?:Apple|App Store)\b/i.test(w)
  )
}

/** An agent gone quiet: on an outside wait it is that wait; else this stop, at this level of silence, as before. */
export function silentFacts(
  list: (Named & { chatId?: string; waitsOn?: string; endedAt: number; failed: boolean; level: number })[],
  now: number
): WakeFact[] {
  // By its number or its chat, never its title: two agents may share one ("New chat").
  return list.map((a, i) => ({
    key: `quiet:${a.ticket != null ? nameOf(a) : (a.chatId ?? `${a.title}~${i}`)}`,
    sig: a.waitsOn && !a.failed && outsideWait(a.waitsOn, now) ? steadyWhy(a.waitsOn) : `${a.endedAt}:${a.level}`
  }))
}

/**
 * Agents that changed the same files: another agent, another file or another commit in them is new. An agent
 * that left the list, or one that finished without touching them, is not. `commits`: the ones that did.
 */
export function overlapFacts(titles: string[], shared: string[], commits: string[]): WakeFact[] {
  return [
    ...titles.map((t) => ({ key: `overlap agent:${t}`, sig: '' })),
    ...shared.map((f) => ({ key: `overlap file:${f}`, sig: '' })),
    ...commits.map((c) => ({ key: `overlap commit:${c}`, sig: '' }))
  ]
}
