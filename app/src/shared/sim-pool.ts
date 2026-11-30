/**
 * Superagent's small fixed simulator pool: one iPhone 17, one iPad Pro 11, one iPhone Duo, reused by
 * every agent instead of "iPhone 17 (7)", "Fold Audit"… which piled up at 2 to 14 GB each (21 of them,
 * 31 GB more after one sim_delete, on 2026-11-30). Pure (no simctl): the rules are tested
 * (sim-pool.test.ts). `ours` says which devices Superagent or its agents made (and the pool's own
 * names): anything else is the person's and is never assigned, renamed or deleted.
 */

export type PoolSlot = 'iphone' | 'ipad' | 'duo'

export const POOL_NAMES: Record<PoolSlot, string> = {
  iphone: 'iPhone 17',
  ipad: 'iPad Pro 11-inch (M5)',
  duo: 'iPhone Duo'
}
const SLOTS = Object.keys(POOL_NAMES) as PoolSlot[]

export interface PoolDevice {
  udid: string
  name: string
  state: string
  runtime?: string
  deviceTypeIdentifier?: string
}

/** A set of UDIDs Superagent created, or a test for "made by Superagent or an agent". */
export type Ours = ReadonlySet<string> | ((d: PoolDevice) => boolean)
const up = (u: string): string => u.toUpperCase()
const isOurs = (o: Ours, d: PoolDevice): boolean => (typeof o === 'function' ? o(d) : o.has(up(d.udid)))

/** Which pool slot a device or device type belongs to. */
export function slotOf(d: { name: string; deviceTypeIdentifier?: string }): PoolSlot | null {
  const id = `${d.deviceTypeIdentifier ?? ''} ${d.name}`
  if (/duo/i.test(id)) return 'duo'
  if (/ipad/i.test(id)) return 'ipad'
  if (/iphone/i.test(id)) return 'iphone'
  return null
}

/**
 * Made by an agent rather than the person: in Superagent's own record, a numbered copy ("iPhone 17 (7)"),
 * the pool's own name, or a name that is no Apple device type ("Fold Audit"). `stock` holds Apple's
 * device-type names in lower case.
 */
export function madeByAgents(
  d: PoolDevice,
  created: ReadonlySet<string>,
  stock: ReadonlySet<string>
): boolean {
  const name = d.name.trim()
  return (
    created.has(up(d.udid)) ||
    /\(\d+\)$/.test(name) ||
    Object.values(POOL_NAMES).includes(name) ||
    // Only when Apple's names are known: otherwise a device is not called the agents' on its name alone.
    (stock.size > 0 && !stock.has(name.toLowerCase()))
  )
}

/**
 * The pool's device per slot: the exact pool name first, then the one used most recently, then name
 * order. `lastUsed` is ms (higher is newer).
 */
export function choosePool(
  devices: PoolDevice[],
  ours: Ours,
  lastUsed: (udid: string) => number = () => 0
): Partial<Record<PoolSlot, PoolDevice>> {
  const out: Partial<Record<PoolSlot, PoolDevice>> = {}
  for (const slot of SLOTS) {
    const all = ofSlot(devices, ours, slot, lastUsed)
    if (all[0]) out[slot] = all[0]
  }
  return out
}

function ofSlot(
  devices: PoolDevice[],
  ours: Ours,
  slot: PoolSlot,
  lastUsed: (udid: string) => number = () => 0
): PoolDevice[] {
  return devices
    .filter((d) => isOurs(ours, d) && slotOf(d) === slot)
    .sort(
      (a, b) =>
        Number(b.name === POOL_NAMES[slot]) - Number(a.name === POOL_NAMES[slot]) ||
        lastUsed(b.udid) - lastUsed(a.udid) ||
        a.name.localeCompare(b.name, undefined, { numeric: true })
    )
}

export type PoolPick =
  | { use: PoolDevice }
  /** No pool device of that kind exists yet: make the pool's one. */
  | { create: { name: string; slot: PoolSlot } }
  /** The pool's device of that kind is another agent's: wait for it, never make a second. */
  | { busy: PoolDevice }

/**
 * The pool device an agent gets for `slot`: its own if it holds one (`mine`), else a free one, else the
 * pool's is created (once), else it is busy. Never creates a second of a kind.
 */
export function assignFromPool(
  devices: PoolDevice[],
  ours: Ours,
  taken: ReadonlySet<string>,
  slot: PoolSlot,
  mine?: string
): PoolPick {
  const all = ofSlot(devices, ours, slot)
  const own = mine ? all.find((d) => up(d.udid) === up(mine)) : undefined
  if (own) return { use: own }
  const free = all.find((d) => !taken.has(up(d.udid)))
  if (free) return { use: free }
  if (all.length) return { busy: all[0] }
  return { create: { name: POOL_NAMES[slot], slot } }
}

/**
 * What a prune does: the devices to delete (made by agents, beyond the pool, shut down, unused) and the
 * pool devices to rename to the pool's name. A device that is booted, in use or `kept` stays, and then
 * its kind keeps it as well as the pool's.
 */
export function prunePlan(
  devices: PoolDevice[],
  ours: Ours,
  inUse: ReadonlySet<string>,
  lastUsed: (udid: string) => number = () => 0
): { remove: PoolDevice[]; rename: { udid: string; name: string }[] } {
  const pool = choosePool(devices, ours, lastUsed)
  const keep = new Set(Object.values(pool).map((d) => up(d!.udid)))
  const remove = devices.filter(
    (d) =>
      isOurs(ours, d) && !keep.has(up(d.udid)) && d.state === 'Shutdown' && !inUse.has(up(d.udid))
  )
  const rename: { udid: string; name: string }[] = []
  for (const slot of SLOTS) {
    const d = pool[slot]
    if (d && d.name !== POOL_NAMES[slot]) rename.push({ udid: d.udid, name: POOL_NAMES[slot] })
  }
  return { remove, rename }
}

/** Devices beyond the pool that nobody uses (kept for the callers that only delete). */
export function extrasToDelete(
  devices: PoolDevice[],
  ours: Ours,
  inUse: ReadonlySet<string>,
  lastUsed?: (udid: string) => number
): PoolDevice[] {
  return prunePlan(devices, ours, inUse, lastUsed).remove
}
