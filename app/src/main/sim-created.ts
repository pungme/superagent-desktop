import { kvGet, kvSet } from './store'

/**
 * The simulators Superagent itself created (the pool, sim-pool.ts). Only these are ever assigned as
 * pool devices or deleted as extras: a device the person made is theirs. Kept in the store (`sim.`
 * keys are main-owned).
 */
const KEY = 'sim.created'
let cache: Set<string> | null = null

export function createdSims(): Set<string> {
  if (!cache) {
    try {
      cache = new Set((JSON.parse(kvGet(KEY) || '[]') as string[]).map((u) => u.toUpperCase()))
    } catch {
      cache = new Set()
    }
  }
  return cache
}

export function noteCreated(udid: string): void {
  const s = createdSims()
  s.add(udid.toUpperCase())
  try {
    kvSet(KEY, JSON.stringify([...s]))
  } catch {
    // kept for this run
  }
}

export function forgetCreated(udids: string[]): void {
  const s = createdSims()
  let changed = false
  for (const u of udids) changed = s.delete(u.toUpperCase()) || changed
  if (changed)
    try {
      kvSet(KEY, JSON.stringify([...s]))
    } catch {
      // kept for this run
    }
}

/** Apple's own device-type names, lower case (set by sim-cleanup once it has asked simctl). */
let stock = new Set<string>()
export function setStockNames(names: Iterable<string>): void {
  stock = new Set([...names].map((n) => n.trim().toLowerCase()))
}
export function stockNames(): ReadonlySet<string> {
  return stock
}
