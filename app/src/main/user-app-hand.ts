import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FROM_AGENT } from '../shared/app-catalog'
import { readData, type AppPaths } from './user-app-files'

/**
 * What an app's agent hands in, waiting in one file until the person's own page has taken it. Only
 * main writes it, whole or not at all, and drops a hand-in only once its id is among those the page
 * kept with the entries (`taken`, catalog/shared.js). So a second one never replaces the first, and
 * a look at a copy (apps_check) changes nothing here. No Electron, so the tests use real folders.
 */
export type Put = Record<string, Record<string, unknown>[]>
export interface HandIn {
  id: string
  say: string
  put: Put
  /** What the person typed themselves: it comes in without a note that their agent did it. */
  mine?: true
}
const ONE = 1024 * 1024
const ALL = 2 * ONE

/** The ids the person's page has taken in, as they are on disk. */
export function takenIn(p: AppPaths): string[] {
  try {
    const t = JSON.parse(readData(p)['d:taken'] ?? '[]') as unknown
    return Array.isArray(t) ? t.map(String) : []
  } catch {
    return []
  }
}

/** What the person's page has not taken in yet. */
export function waiting(p: AppPaths): HandIn[] {
  let q: unknown
  try {
    q = JSON.parse(readFileSync(join(p.files, FROM_AGENT), 'utf8'))
  } catch {
    return []
  }
  const taken = takenIn(p)
  return (Array.isArray(q) ? (q as HandIn[]) : []).filter((b) => b?.id && b.put && !taken.includes(b.id))
}

/** Texts the page put aside while the person types in them, of one hand-in or of all. The page's own word: only ever a number. */
export function setAside(p: AppPaths, id?: string): number {
  try {
    const a = JSON.parse(readData(p)['d:aside'] ?? '[]') as unknown
    let n = 0
    for (const b of (Array.isArray(a) ? a : []) as (HandIn | null)[])
      if (b && (id === undefined || b.id === id))
        for (const l of Object.values(b.put ?? {})) if (Array.isArray(l)) n += l.length
    return n
  } catch {
    return 0
  }
}

export function handIn(
  p: AppPaths,
  o: { say: string; put: Put; mine?: true }
): { ok: true; id: string } | { ok: false; why: string } {
  const b: HandIn = { id: randomBytes(6).toString('hex'), say: o.say, put: o.put, ...(o.mine ? { mine: true } : {}) }
  if (Buffer.byteLength(JSON.stringify(b)) > ONE)
    return { ok: false, why: 'That is too much at once (1 MB): hand it in in parts.' }
  const text = JSON.stringify([...waiting(p), b])
  if (Buffer.byteLength(text) > ALL)
    return {
      ok: false,
      why: 'Too much is waiting already: the person has to open the agent’s page first, so that it takes in what came before.'
    }
  // Written beside the app's files, then put in place: the page never reads half of it.
  const tmp = join(p.dir, `.${FROM_AGENT}.tmp`)
  try {
    if (!existsSync(p.files)) return { ok: false, why: 'That agent is gone.' }
    writeFileSync(tmp, text, { mode: 0o600 })
    renameSync(tmp, join(p.files, FROM_AGENT))
  } catch {
    rmSync(tmp, { force: true })
    return { ok: false, why: 'It could not be written to this Mac’s disk, so nothing was handed in.' }
  }
  return { ok: true, id: b.id }
}
