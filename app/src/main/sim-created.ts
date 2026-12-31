import { kvGet, kvSet } from './store'

/**
 * The simulators Superagent keeps for the agents (`sim.` keys are main-owned):
 *
 *  - `sim.created`: the pool's devices (sim-pool.ts), made by Superagent or adopted (an existing one renamed to the
 *    pool's name). Only these are ever assigned as pool devices or deleted as extras.
 *  - `sim.made`: only those Superagent made itself. Removing leftover apps needs this one: an adopted device may
 *    have been the person's, with their apps on it. Recorded from 2026-12-31; older devices are not in it.
 */
class UdidRecord {
  private cache: Set<string> | null = null
  constructor(private key: string) {}
  all(): Set<string> {
    if (!this.cache) {
      try {
        this.cache = new Set((JSON.parse(kvGet(this.key) || '[]') as string[]).map((u) => u.toUpperCase()))
      } catch {
        this.cache = new Set()
      }
    }
    return this.cache
  }
  change(udids: string[], how: 'add' | 'delete'): void {
    const s = this.all()
    const before = s.size
    for (const u of udids) s[how](u.toUpperCase())
    if (s.size === before) return
    try {
      kvSet(this.key, JSON.stringify([...s]))
    } catch {
      // kept for this run
    }
  }
}
const created = new UdidRecord('sim.created')
const made = new UdidRecord('sim.made')

export const createdSims = (): Set<string> => created.all()
/**
 * Made before `sim.made` existed, each proven one by one: on 2026-12-07 Superagent's own tool answered an agent
 * "newly created, so nothing is installed on it yet" for these two, minutes after their folders appeared. Never add
 * one on its name, and only what `sim.created` holds as well counts (docs/agent-notes/simulator-leftover-apps.md).
 */
const PROVEN_MADE = [
  'D3ACAEA0-8250-470C-AE50-432B0C6E4EE2', // iPad Pro 11-inch (M5)
  'D1FB28F1-6B22-40FD-94A5-9EFFBB98E976' // iPhone 17
]
export const madeSims = (): ReadonlySet<string> =>
  new Set([...made.all(), ...PROVEN_MADE.filter((u) => created.all().has(u))])

/** Superagent made this device just now. */
export function noteCreated(udid: string): void {
  created.change([udid], 'add')
  made.change([udid], 'add')
}

/** An existing device became the pool's: used like the others, but never treated as Superagent's own making. */
export function noteAdopted(udid: string): void {
  created.change([udid], 'add')
}

export function forgetCreated(udids: string[]): void {
  created.change(udids, 'delete')
  made.change(udids, 'delete')
}

/** Apple's own device-type names, lower case (set by sim-cleanup once it has asked simctl). */
let stock = new Set<string>()
export function setStockNames(names: Iterable<string>): void {
  stock = new Set([...names].map((n) => n.trim().toLowerCase()))
}
export function stockNames(): ReadonlySet<string> {
  return stock
}
