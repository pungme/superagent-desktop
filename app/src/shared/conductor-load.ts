/**
 * The Conductor's picture of the Mac it runs on, pure (main/conductor-load.ts gathers the facts).
 *
 * Six agents each ran tsc, vitest, a Playwright run and an iOS build at the same moment, beside
 * another project's simulator: load 89 on 18 cores and every agent crawled, and the Conductor only
 * heard of it when the person complained. The heavy-job gate (governor.ts, heavy-gate.ts) makes heavy
 * commands take turns; this is the layer above it: what Main is told on each message, when a spawn
 * waits for the load to drop, what a worker is told while the Mac is busy, and the one line the
 * person sees.
 */

import { LOAD_POLICY, isWarmLoad, overBusyLine } from './load-policy'

/** The gate's kinds (shared/heavy-jobs.ts HeavyKind), plus a booted simulator. */
export type HeavyJobKind =
  'typecheck' | 'build' | 'test' | 'e2e' | 'install' | 'xcode' | 'simulator'

/** Words Main and the person read: "tests", "app build", "iOS build". */
export function jobWord(kind: string): string {
  switch (kind) {
    case 'typecheck':
      return 'typecheck'
    case 'test':
      return 'tests'
    case 'e2e':
      return 'e2e'
    case 'build':
      return 'app build'
    case 'xcode':
      return 'iOS build'
    case 'install':
      return 'install'
    case 'simulator':
      return 'simulator'
    case 'simboot':
      return 'simulator boot'
    default:
      return kind
  }
}

/**
 * Kinds that never run twice at once across the fleet: each one alone can fill the Mac. The gate
 * caps them (load-policy.ts kindCaps); the Conductor is told so too.
 */
export const EXCLUSIVE_KINDS: readonly string[] = Object.keys(LOAD_POLICY.kindCaps)

export interface LoadSample {
  /** One-minute load average. */
  load1: number
  cores: number
  /** Busy as main's latch says (on at 2.5 × cores, off below 1.5 ×); by the load alone when absent. */
  busy?: boolean
}

/** The same rule as the gate (load-policy.ts): busy from 2.5 × the cores until it falls below 1.5 ×. */
export function isBusy(s: LoadSample): boolean {
  return s.busy ?? overBusyLine(s)
}

/** Worth a line in Main's state block even when not busy yet: over three quarters of the cores. */
export function isWarm(s: LoadSample): boolean {
  return isWarmLoad(s)
}

/** One agent's heavy job, as the state block names it. */
export interface AgentJob {
  /** "#103" (or the title when it has no number). */
  who: string
  kind: string
  state: 'running' | 'waiting'
  since: number
}

/** Heavy work on the Mac that Superagent did not start (or another project's simulator). */
export interface OutsideJob {
  /** "xcodebuild (Xcode)", "Simulator: iPhone 17 Pro (another project)". */
  name: string
  /** % of one core, as Activity Monitor shows it. */
  cpu: number
}

/** "4m", "1h 5m", "<1m". */
export function shortAge(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000)
  if (m < 1) return '<1m'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
}

function list(items: string[], max: number): string {
  return items.length > max
    ? `${items.slice(0, max).join(', ')} and ${items.length - max} more`
    : items.join(', ')
}

/**
 * The Mac's lines for Main's state block: none while the Mac is calm and nothing heavy runs, else
 * one line for the load (with "busy" when high, and the queued spawns) and at most one more for who
 * is running or waiting for what, and what outside Superagent eats the CPU.
 */
export function loadStateLines(input: {
  sample: LoadSample
  agents: AgentJob[]
  outside: OutsideJob[]
  /** Spawns held for the load, oldest first ("#107"). */
  queued: string[]
  /** "Hold back agents when the Mac is busy" is off: say busy, but nothing is held. */
  holdBack: boolean
  now: number
}): string[] {
  const { sample, agents, outside, queued, now } = input
  const busy = isBusy(sample)
  if (!busy && !isWarm(sample) && !agents.length && !queued.length && !outside.length) return []
  const ratio = sample.cores > 0 ? sample.load1 / sample.cores : 0
  let first = `Mac load ${sample.load1.toFixed(1)} on ${sample.cores} cores (${ratio.toFixed(1)}×)`
  if (busy) first += input.holdBack ? ' — busy: hold new spawns' : ' — busy (holding back is off)'
  if (queued.length) first += `; queued until it drops: ${list(queued, 6)}`
  const lines = [`${first}.`]
  const parts: string[] = []
  const running = agents.filter((a) => a.state === 'running')
  const waiting = agents.filter((a) => a.state === 'waiting')
  if (running.length)
    parts.push(
      `running ${list(
        running.map((a) => `${a.who} ${jobWord(a.kind)} ${shortAge(now - a.since)}`),
        6
      )}`
    )
  if (waiting.length)
    parts.push(
      `waiting for a build slot ${list(
        waiting.map((a) => `${a.who} ${jobWord(a.kind)} ${shortAge(now - a.since)}`),
        6
      )}`
    )
  if (outside.length)
    parts.push(
      `outside Superagent ${list(
        outside.map((o) => `${o.name} ${Math.round(o.cpu)}% CPU`),
        3
      )} (tell the person if it is in the way)`
    )
  if (parts.length) {
    const s = parts.join('; ')
    lines.push(`Heavy now: ${s}.`)
  }
  return lines
}

/** A spawn while the Mac is busy: start it, or hold it until the load drops. */
export function spawnDecision(input: {
  sample: LoadSample
  holdBack: boolean
  /** The person asked for it now ("start it anyway"): Main passes now: true. */
  now?: boolean
  /** Spawns already held: a new one goes behind them, whatever the load. */
  queuedAhead: number
}): 'start' | 'queue' {
  if (input.now || !input.holdBack) return 'start'
  if (input.queuedAhead > 0) return 'queue'
  return isBusy(input.sample) ? 'queue' : 'start'
}

/** At most one held spawn starts per this much time: the one-minute load lags what just started. */
export const QUEUE_GAP_MS = 60_000
/** A held spawn starts anyway after this long: the queue slows work, it never loses it. */
export const QUEUE_MAX_WAIT_MS = 20 * 60_000
/** A spawn or send held only for room (the ceiling or memory) starts anyway after this. */
export const QUEUE_ROOM_MAX_WAIT_MS = 45 * 60_000

/**
 * Which held spawn starts now, if any: the oldest, once the Mac is not busy (or holding back is off)
 * and the last one started a while ago; or any that waited too long.
 */
export function nextFromQueue<T extends { since: number }>(input: {
  queue: T[]
  sample: LoadSample
  holdBack: boolean
  lastStartAt: number
  now: number
  /** Fewer agents are working than the Conductor allows (conductor-capacity.ts); default yes. */
  room?: boolean
}): T | null {
  const { queue, now } = input
  if (!queue.length) return null
  const oldest = queue.reduce((a, b) => (b.since < a.since ? b : a))
  // No room (ceiling reached or memory short): the cap is real for longer than the load's 20 min, but an
  // agent that never finishes (a Monitor watching CI) must not hold the queue for ever.
  if (input.room === false) return now - oldest.since >= QUEUE_ROOM_MAX_WAIT_MS ? oldest : null
  if (now - oldest.since >= QUEUE_MAX_WAIT_MS) return oldest
  if (input.holdBack && isBusy(input.sample)) return null
  if (now - input.lastStartAt < QUEUE_GAP_MS) return null
  return oldest
}

/** The receipt Main gets back from a held spawn. */
export function queuedReceipt(label: string, sample: LoadSample, ahead: number): string {
  if (!isBusy(sample))
    return (
      `Queued: ${ahead} held agent${ahead === 1 ? '' : 's'} go first (load ${sample.load1.toFixed(1)} on ${sample.cores} cores). ` +
      `${label} is created and its brief is held; it starts by itself in turn. ` +
      'Tell the person in one short line; start it anyway only if they want it now.'
    )
  return (
    `Queued: Mac busy: load ${sample.load1.toFixed(1)} on ${sample.cores} cores${ahead ? `, ${ahead} ahead of it` : ''}. ${label} is created and its brief is held. ` +
    'It starts by itself when the load drops. Tell the person in one short line; start it anyway only if they want it now.'
  )
}

/**
 * The note in front of a worker's message while the Mac is busy (none otherwise). Short: it rides on
 * every message for as long as the Mac stays busy.
 */
export function workerLoadNote(sample: LoadSample): string {
  if (!isBusy(sample)) return ''
  return (
    `[Superagent: the Mac is busy (load ${sample.load1.toFixed(1)} on ${sample.cores} cores). ` +
    'Keep working: typechecks and targeted tests (the files you changed) run at once. A full suite, e2e or a build ' +
    'may wait for a build slot (up to ten minutes while the Mac is busy); just run it when you need it and Superagent schedules it. Do not ' +
    'wait for the load yourself.]\n\n'
  )
}

/** The status the person sees for an agent: a waiting build is not "working". */
export function slotPill(s: {
  slot?: { state: string }
  queued?: boolean
  queuedShort?: string
}): string | null {
  if (s.queued) return `Queued: ${s.queuedShort ?? 'Mac busy'}`
  if (s.slot?.state === 'waiting') return 'Waiting for a build slot'
  return null
}

/** "Mac busy · 3 agents waiting for a build slot", for the fleet strip and the Conductor's header. */
export function busyLine(input: { busy: boolean; waiting: number; queued: number }): string | null {
  const bits: string[] = []
  if (input.busy) bits.push('Mac busy')
  if (input.waiting)
    bits.push(
      `${input.waiting} ${input.waiting === 1 ? 'agent' : 'agents'} waiting for a build slot`
    )
  if (input.queued) bits.push(`${input.queued} queued`)
  if (!bits.length) return null
  // Only waiting or queued, on a Mac that is no longer busy: still worth saying.
  return bits.join(' · ')
}

/** What the Conductor view gets with its state: the line, and the counts behind it. */
export interface ConductorLoad {
  /** Why held agents wait right now, with the numbers ("Mac busy: load 23 on 18 cores"). */
  why?: string
  busy: boolean
  waiting: number
  queued: number
  line: string
  load1: number
  cores: number
}

/**
 * The Conductor header's one status line: "Mac busy · 1 queued · 1 build waiting · 1/1 build slots".
 * Null when the Mac is calm and nobody waits (the header then shows only a small neutral dot).
 * Held starts ("queued", the list's Queued group) and builds waiting for a slot (a Working card's
 * "Build slot") are named apart, so each number matches what the list shows (2026-12-21, "the
 * queue doesnt show up here?": "2 agents waiting" matched no group). The slots part only appears
 * next to something worth saying, and only when there is a limit.
 */
export function statusLine(input: {
  busy: boolean
  waiting: number
  queued: number
  running?: number
  slots?: number | null
}): string | null {
  const n = input.waiting + input.queued
  if (!input.busy && !n) return null
  const bits: string[] = []
  if (input.busy) bits.push('Mac busy')
  if (input.queued) bits.push(`${input.queued} queued`)
  if (input.waiting) bits.push(`${input.waiting} ${input.waiting === 1 ? 'build' : 'builds'} waiting`)
  if (input.running && input.slots != null) bits.push(`${input.running}/${input.slots} build slots`)
  return bits.join(' · ')
}

/** The same status for a narrow header: "Busy · 1 queued · 1 waiting". Null when statusLine is. */
export function shortStatusLine(input: {
  busy: boolean
  waiting: number
  queued: number
}): string | null {
  const n = input.waiting + input.queued
  if (!input.busy && !n) return null
  return [
    input.busy ? 'Busy' : '',
    input.queued ? `${input.queued} queued` : '',
    input.waiting ? `${input.waiting} waiting` : ''
  ]
    .filter(Boolean)
    .join(' · ')
}
