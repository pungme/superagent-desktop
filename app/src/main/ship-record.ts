/**
 * What Superagent measured in each Ship check, kept beside the app's own store and out of reach of its page. The page
 * writes that store, and a page can be changed after the person's yes: the line above the app and the Apps page go by
 * this for all that was measured (`sure`), and by the store for the rest. No pictures, no words of the agent.
 */
import { kvDel, kvGet, kvSet } from './store'
import type { Put } from './user-app-hand'

type Row = Record<string, unknown>
/** Of a check, main's alone. `ended` is noted when the hand-in that ends it was taken. */
const MAINS = ['looked', 'whole', 'opened', 'pressed', 'filled', 'over', 'began', 'ended'] as const
const LISTS = ['screens', 'problems', 'skipped'] as const
const MEASURED = /^(c-[0-9a-f]{8})-(s|m|x)\d/
/** Checks that are kept here in full; older ones are read from the store, as before. */
const MOST = 20

export interface ShipRecord {
  /** Checks from before there was a record, or too old for it: nothing is known of them here. */
  old: string[]
  /** The others, oldest first, by id. */
  checks: Record<string, { check: Row } & Record<(typeof LISTS)[number], Record<string, Row>>>
}

/** Takes in what main puts into the app. `have`: the checks that are there already when the first one is noted. */
export function noted(r: ShipRecord | undefined, put: Put, have: () => string[]): ShipRecord {
  const now: ShipRecord = r ?? { old: have().filter((id) => !put.checks?.some((c) => c.id === id && 'began' in c)), checks: {} }
  for (const c of put.checks ?? []) {
    const id = String(c.id)
    // Only its beginning makes a check known.
    if (!Object.hasOwn(now.checks, id)) {
      if (!('began' in c)) continue
      now.checks[id] = { check: {}, screens: {}, problems: {}, skipped: {} }
    }
    for (const k of MAINS) if (k in c) now.checks[id].check[k] = c[k]
  }
  for (const list of LISTS)
    for (const x of put[list] ?? []) {
      const of = MEASURED.exec(String(x.id))?.[1]
      if (!of || !Object.hasOwn(now.checks, of)) continue
      const { picture: _, after: _a, gone: _g, goneIn: _i, ...rest } = x
      now.checks[of][list][String(x.id)] = { ...now.checks[of][list][String(x.id)], ...rest }
    }
  for (const id of Object.keys(now.checks).slice(0, -MOST)) {
    delete now.checks[id]
    now.old = [...now.old, id].slice(-200)
  }
  return now
}

/**
 * The store's rows with what was measured put right: a measured entry that is missing, changed or made up there counts
 * as main saw it. A check that is missing was removed, which is the person's to do; one that nobody began is none.
 */
export function sure(rows: (list: string) => Row[], r: ShipRecord | undefined): (list: string) => Row[] {
  if (!r) return rows
  const begun = Object.keys(r.checks)
  const known = (id: unknown): boolean => Object.hasOwn(r.checks, String(id))
  const place = (c: Row): number => begun.indexOf(String(c.id))
  const checks = rows('checks')
    .filter((c) => known(c.id) || r.old.includes(String(c.id)))
    .sort((a, b) => place(a) - place(b))
    .map((c) => (known(c.id) ? { ...c, ...Object.fromEntries(MAINS.map((k) => [k, r.checks[String(c.id)].check[k]])) } : c))
  const there = new Set(checks.map((c) => c.id))
  return (list) => {
    if (list === 'checks') return checks
    const all = rows(list)
    if (!(LISTS as readonly string[]).includes(list)) return all
    const l = list as (typeof LISTS)[number]
    // The agent's own: the marks that take a gap out of the result are main's to give.
    const others = all.filter((x) => !known(x.check) || !MEASURED.test(String(x.id))).map((x) => (known(x.check) && list === 'skipped' ? { ...x, aside: undefined, maybe: undefined } : x))
    return [...begun.filter((id) => there.has(id)).flatMap((id) => Object.values(r.checks[id][l])), ...others.filter((x) => !MEASURED.test(String(x.id)) || !known(MEASURED.exec(String(x.id))![1]))]
  }
}

const cache = new Map<string, ShipRecord>()
const keyOf = (appId: string): string => `shipKept.${appId}`
export function shipRecord(appId: string): ShipRecord | undefined {
  if (!cache.has(appId)) {
    try {
      const r = JSON.parse(kvGet(keyOf(appId)) ?? 'null') as ShipRecord | null
      if (r?.checks && Array.isArray(r.old)) cache.set(appId, r)
    } catch {
      // Then the store is all there is.
    }
  }
  return cache.get(appId)
}
export function noteShip(appId: string, put: Put, have: () => string[]): void {
  const before = shipRecord(appId)
  // An app with checks from before gets a record with its next check, not in the middle of one.
  if (!before && !put.checks?.some((c) => 'began' in c)) return
  const r = noted(before, put, have)
  cache.set(appId, r)
  try {
    kvSet(keyOf(appId), JSON.stringify(r))
  } catch {
    // Kept until Superagent is quit, then.
  }
}
/**
 * With the app goes what was kept of its checks. Not with "Remove this check": all main sees of that is a store without the
 * check, and a changed page can write such a one itself, or put its own button under the person's pointer.
 */
export function forgetShip(appId: string): void {
  cache.delete(appId)
  kvDel(keyOf(appId))
}
