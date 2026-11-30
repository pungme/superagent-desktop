/**
 * Superagent's small fixed simulator pool: one iPhone, one iPad Pro, one iPhone Duo. Agents reuse the
 * pool's devices instead of creating "iPhone (7)", "Fold Audit"…, which piled up at 2 to 14 GB each.
 * Pure (no simctl), so the rules are tested (sim-pool.test.ts). `created` is the set of UDIDs
 * Superagent itself created (kept by main/sim-created.ts): anything else is the person's, and is never
 * assigned over, shut down for this reason or deleted.
 */

export type PoolSlot = 'iphone' | 'ipad' | 'duo'

export const POOL_NAMES: Record<PoolSlot, string> = {
  iphone: 'Superagent iPhone',
  ipad: 'Superagent iPad Pro',
  duo: 'Superagent iPhone Duo'
}

export interface PoolDevice {
  udid: string
  name: string
  state: string
  runtime?: string
  deviceTypeIdentifier?: string
}

/** Which pool slot a device or device type belongs to. */
export function slotOf(d: { name: string; deviceTypeIdentifier?: string }): PoolSlot | null {
  const id = `${d.deviceTypeIdentifier ?? ''} ${d.name}`
  if (/duo/i.test(id)) return 'duo'
  if (/ipad/i.test(id)) return 'ipad'
  if (/iphone/i.test(id)) return 'iphone'
  return null
}

const up = (u: string): string => u.toUpperCase()

/** Pool devices of one slot that Superagent made, the exact pool name first, then oldest name order. */
function ofSlot(devices: PoolDevice[], created: ReadonlySet<string>, slot: PoolSlot): PoolDevice[] {
  return devices
    .filter((d) => created.has(up(d.udid)) && slotOf(d) === slot)
    .sort(
      (a, b) =>
        Number(b.name === POOL_NAMES[slot]) - Number(a.name === POOL_NAMES[slot]) ||
        a.name.localeCompare(b.name)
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
  created: ReadonlySet<string>,
  taken: ReadonlySet<string>,
  slot: PoolSlot,
  mine?: string
): PoolPick {
  const all = ofSlot(devices, created, slot)
  const own = mine ? all.find((d) => up(d.udid) === up(mine)) : undefined
  if (own) return { use: own }
  const free = all.find((d) => !taken.has(up(d.udid)))
  if (free) return { use: free }
  if (all.length) return { busy: all[0] }
  return { create: { name: POOL_NAMES[slot], slot } }
}

/**
 * Simulators Superagent made that are beyond the pool and unused: the pool keeps one per slot (the
 * exact pool name first); a created device of no slot, or a second of a slot, goes once it is shut
 * down and nobody owns or holds it. Devices Superagent did not create are never listed.
 */
export function extrasToDelete(
  devices: PoolDevice[],
  created: ReadonlySet<string>,
  inUse: ReadonlySet<string>
): PoolDevice[] {
  const keep = new Set<string>()
  for (const slot of Object.keys(POOL_NAMES) as PoolSlot[]) {
    const first = ofSlot(devices, created, slot)[0]
    if (first) keep.add(up(first.udid))
  }
  return devices.filter(
    (d) =>
      created.has(up(d.udid)) &&
      !keep.has(up(d.udid)) &&
      d.state === 'Shutdown' &&
      !inUse.has(up(d.udid))
  )
}
