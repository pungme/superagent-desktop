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
  /** The others, oldest first, by id. `seen`: the app's store had it. `gone`: removed there, and of it only the id is left here. */
  checks: Record<string, { check: Row; seen?: true; gone?: true } & Record<(typeof LISTS)[number], Record<string, Row>>>
}
const blank = (): ShipRecord['checks'][string] => ({ check: {}, screens: {}, problems: {}, skipped: {} })

/** Takes in what main puts into the app. `have`: the checks that are there already when the first one is noted. */
export function noted(r: ShipRecord | undefined, put: Put, have: () => string[]): ShipRecord {
  const now: ShipRecord = r ?? { old: have().filter((id) => !put.checks?.some((c) => c.id === id && 'began' in c)), checks: {} }
  for (const c of put.checks ?? []) {
    const id = String(c.id)
    // Only its beginning makes a check known.
    if (!Object.hasOwn(now.checks, id)) {
      if (!('began' in c)) continue
      // A removed one is named only while it is the newest.
      for (const x of Object.keys(now.checks)) if (now.checks[x].gone) delete now.checks[x]
      now.checks[id] = blank()
    }
    if (now.checks[id].gone) continue
    for (const k of MAINS) if (k in c) now.checks[id].check[k] = c[k]
  }
  for (const list of LISTS)
    for (const x of put[list] ?? []) {
      const of = MEASURED.exec(String(x.id))?.[1]
      if (!of || !Object.hasOwn(now.checks, of) || now.checks[of].gone) continue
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
 * as main saw it. A check that is missing was removed, which is the person's to do; one that nobody began, or that was
 * removed for good (`dropped`), is none, also when a page writes it back.
 */
export function sure(rows: (list: string) => Row[], r: ShipRecord | undefined): (list: string) => Row[] {
  if (!r) return rows
  const begun = Object.keys(r.checks)
  const known = (id: unknown): boolean => Object.hasOwn(r.checks, String(id))
  const place = (c: Row): number => begun.indexOf(String(c.id))
  const checks = rows('checks')
    .filter((c) => (known(c.id) ? !r.checks[String(c.id)].gone : r.old.includes(String(c.id))))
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

/** Without what was measured in a removed check. The newest keeps its id, so that the line above the app goes on saying that it was removed. */
export function dropped(r: ShipRecord, id: string): ShipRecord {
  if (Object.keys(r.checks).at(-1) === id) r.checks[id] = { ...blank(), gone: true }
  else delete r.checks[id]
  return r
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
  keep(appId, noted(before, put, have))
}
function keep(appId: string, r: ShipRecord): void {
  cache.set(appId, r)
  try {
    kvSet(keyOf(appId), JSON.stringify(r))
  } catch {
    // Kept until Superagent is quit, then.
  }
}
/** The page offers Undo for eight seconds (`toast` in catalog/shared.js), longer when it sleeps behind another; then what is still removed is removed here too. */
export const UNDO_MS = 120_000
const leaving = new Map<string, ReturnType<typeof setTimeout>>()
/**
 * After "Remove this check" its names go from here as well, once Undo is over. All main sees of that is a store without the
 * check, and a changed page can write such a one itself: so the line above goes on saying that the newest was removed
 * (`dropped`), and no check comes back from it. `there`: the ids in the store and on their way to it, asked again at the end.
 */
export function lookForRemoved(appId: string, there: () => string[]): void {
  const r = shipRecord(appId)
  if (!r) return
  const ids = new Set(there())
  let news = false
  for (const [id, x] of Object.entries(r.checks)) {
    const key = `${appId} ${id}`
    if (ids.has(id)) {
      clearTimeout(leaving.get(key))
      leaving.delete(key)
      if (!x.seen && !x.gone) news = x.seen = true
    } else if (x.seen && !x.gone && !leaving.has(key)) {
      const t = setTimeout(() => {
        leaving.delete(key)
        const now = shipRecord(appId)
        try {
          if (now && Object.hasOwn(now.checks, id) && !there().includes(id)) keep(appId, dropped(now, id))
        } catch {
          // The store cannot be read: looked at again with the next change.
        }
      }, UNDO_MS)
      t.unref?.()
      leaving.set(key, t)
    }
  }
  if (news) keep(appId, r)
}
/** With the app goes what was kept of its checks. */
export function forgetShip(appId: string): void {
  for (const [key, t] of leaving)
    if (key.startsWith(`${appId} `)) {
      clearTimeout(t)
      leaving.delete(key)
    }
  cache.delete(appId)
  kvDel(keyOf(appId))
}
