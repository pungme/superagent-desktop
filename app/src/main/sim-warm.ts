/**
 * One simulator stays on for the next agent.
 *
 * Every boot is minutes of heavy work for the Mac, and makes some 22 programs ask macOS's file service for the
 * history of the whole disk. Agents turned theirs off when they finished (123 of 128 shutdowns in two days),
 * and after 92 of the 128 another agent wanted one within ten minutes. So a finished agent's simulator is let go but left on: "warm". The next
 * agent that wants one gets it as it is, and nobody wanting it for SIM_WARM_MS turns it off.
 *
 * Kept on disk (`sim.warm`): after a restart it is still known as ours, and never taken for the person's own
 * (sim-idle.ts never touches those). On a Mac short of memory none stays on, and a warm one goes within a
 * minute. Two at most, the second only with memory to spare (`warmRoom`): past that the oldest makes room. They do
 * not count against the one-simulator cap (sim-cleanup.ts roomOnce) unless the Mac is busy: agents take turns on the iPhone, iPad and Duo, and in a
 * replay of four days of their calls (108 boots) keeping it only while no other was on saved 3 boots, this 39.
 *
 * Two since 2026-12-27: of 33 shutdowns that day 17 were "another one was left on after it", and 8 of those devices
 * were wanted again within ten minutes. One that is calm costs under 1 % of a core; a boot costs minutes of all of them.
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
/** The second one stays on only with this much left. */
export const WARM_TWO_FREE_MB = 16384
/** How many may stay on now. */
export const warmRoom = (mem: MacMemory | null): number =>
  shortForWarm(mem) ? 0 : mem!.availableMb >= WARM_TWO_FREE_MB ? 2 : 1
/** Stands for the owner of a warm simulator where a rule asks whose it is. */
export const WARM_OWNER = 'warm:next-agent'
const KEY = 'sim.warm'

type Warm = { udid: string; since: number }

const isOne = (w: unknown): w is Warm =>
  !!w && typeof (w as Warm).udid === 'string' && typeof (w as Warm).since === 'number'

/** Oldest first. Up to 2.1.37 one was kept, not a list. */
export function warmSimulators(): Warm[] {
  try {
    const v = JSON.parse(kvGet(KEY) ?? 'null') as unknown
    return (Array.isArray(v) ? v : [v]).filter(isOne).sort((a, b) => a.since - b.since)
  } catch {
    return []
  }
}
const save = (list: Warm[]): void => kvSet(KEY, JSON.stringify(list))

export const isWarm = (udid: string): boolean =>
  warmSimulators().some((w) => w.udid === udid.toUpperCase())
export function markWarm(udid: string, now = Date.now()): void {
  const key = udid.toUpperCase()
  save([...warmSimulators().filter((w) => w.udid !== key), { udid: key, since: now }])
}
/** This one, or all of them. */
export function forgetWarm(udid?: string): void {
  const all = warmSimulators()
  const left = udid ? all.filter((w) => w.udid !== udid.toUpperCase()) : []
  if (left.length !== all.length) save(left)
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
