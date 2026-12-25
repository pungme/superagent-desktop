/**
 * One simulator stays on for the next agent.
 *
 * Every boot of a simulator makes some 22 of its programs ask macOS's file service (fseventsd) for the
 * history of the whole disk; on 2026-12-24 a night of boots left it at a full CPU core and 11 GB. Agents
 * turned theirs off when they finished (123 of 128 shutdowns in two days) and in 92 of those the next agent
 * booted one within ten minutes. So a finished agent's simulator is let go but left on: "warm". The next
 * agent that wants one gets it as it is, and nobody wanting it for SIM_WARM_MS turns it off.
 *
 * Kept on disk (`sim.warm`): after a restart it is still known as ours, and never taken for the person's own
 * (sim-idle.ts never touches those). On a Mac short of memory none stays on, and a warm one goes within a
 * minute. One at a time: the next one left on takes its place. It does not count against the one-simulator cap
 * (sim-cleanup.ts roomOnce) unless the Mac is busy: agents take turns on the iPhone, iPad and Duo, and in a
 * replay of four days of their calls (108 boots) keeping it only while no other was on saved 3 boots, this 39.
 */
import { kvGet, kvSet } from './store'
import { TRIM_MIN_BYTES } from '../shared/sim-trim'
import { memoryTight } from '../shared/load-policy'
import type { MacMemory } from '../shared/mac-memory'

/** How long a simulator nobody uses stays on for the next agent. */
export const SIM_WARM_MS = 10 * 60 * 1000
/** One grown past this is turned off instead, so its previews and logs can be cleared (sim-trim.ts). */
export const WARM_MAX_BYTES = 2 * TRIM_MIN_BYTES
/** With less memory left than this none stays on: an idle one holds 1 to 2 GB. */
export const WARM_MIN_FREE_MB = 8192
/** The Mac cannot spare the memory of an idle simulator. Unknown counts as short. */
export const shortForWarm = (mem: MacMemory | null): boolean =>
  !mem || memoryTight(mem) || mem.availableMb < WARM_MIN_FREE_MB
/** Stands for the owner of a warm simulator where a rule asks whose it is. */
export const WARM_OWNER = 'warm:next-agent'
const KEY = 'sim.warm'

type Warm = { udid: string; since: number }

function read(): Warm | null {
  try {
    const w = JSON.parse(kvGet(KEY) ?? 'null') as Warm | null
    return w && typeof w.udid === 'string' && typeof w.since === 'number' ? w : null
  } catch {
    return null
  }
}

export const warmSimulator = (): Warm | null => read()
export const isWarm = (udid: string): boolean => read()?.udid === udid.toUpperCase()
export function markWarm(udid: string, now = Date.now()): void {
  kvSet(KEY, JSON.stringify({ udid: udid.toUpperCase(), since: now }))
}
export function forgetWarm(udid?: string): void {
  const w = read()
  if (w && (!udid || w.udid === udid.toUpperCase())) kvSet(KEY, 'null')
}

/** It may stay on: it is on and not overgrown. */
export function mayStayWarm(
  udid: string,
  devices: { udid: string; state: string; sizeBytes: number }[]
): boolean {
  const key = udid.toUpperCase()
  const d = devices.find((x) => x.udid.toUpperCase() === key)
  return d?.state === 'Booted' && d.sizeBytes < WARM_MAX_BYTES
}

/** What the once-a-minute look does with the warm one. */
export function warmStep(c: {
  warm: Warm
  booted: string[]
  /** An agent has it again. */
  owned: boolean
  /** A pane shows it or a command uses it. */
  inUse: boolean
  /** The Mac is short of memory: it goes now, not after the ten minutes. */
  short: boolean
  now: number
}): 'forget' | 'keep' | 'restart' | 'off' {
  if (c.owned || !c.booted.some((u) => u.toUpperCase() === c.warm.udid)) return 'forget'
  if (c.inUse) return 'restart'
  return c.short || c.now - c.warm.since >= SIM_WARM_MS ? 'off' : 'keep'
}
