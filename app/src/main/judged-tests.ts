import { createHash } from 'crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { changedJudged, cleanJudged, isJudged } from '../shared/judged-tests'

/**
 * Keeps each agent's judged tests (shared/judged-tests.ts has the rules): the entries and a content
 * hash of every file under them, taken when the Conductor named them. kv `judged.tests:<chatId>`
 * (main-owned). No Electron: the store is handed in.
 */

export const JUDGED_KEY = 'judged.tests:'

export interface JudgedRecord {
  entries: string[]
  /** relative path → sha256 of its content, as named. */
  hashes: Record<string, string>
  at: number
}

export interface KvLike {
  get: (key: string) => string | undefined
  set: (key: string, value: string) => void
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.superagent'])
const MAX_FILES = 500

const sha = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex')

/** Hash every file the entries cover, relative to `root`. A missing file is simply absent. */
export function hashJudged(root: string, entries: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {}
  let count = 0
  const walk = (rel: string): void => {
    if (count >= MAX_FILES) return
    const abs = join(root, rel)
    let st
    try {
      st = statSync(abs)
    } catch {
      return
    }
    if (st.isDirectory()) {
      let names: string[] = []
      try {
        names = readdirSync(abs).sort()
      } catch {
        return
      }
      for (const n of names) if (!SKIP_DIRS.has(n)) walk(`${rel}/${n}`)
      return
    }
    if (!st.isFile()) return
    try {
      out[rel] = sha(readFileSync(abs))
      count++
    } catch {
      // unreadable: left out, and a later read that works counts as a change
    }
  }
  for (const e of entries) walk(e.replace(/\/+$/, ''))
  return out
}

export function readJudged(kv: KvLike, chatId: string): JudgedRecord | null {
  try {
    const raw = kv.get(JUDGED_KEY + chatId)
    if (!raw) return null
    const r = JSON.parse(raw) as JudgedRecord
    return Array.isArray(r.entries) && r.entries.length && r.hashes ? r : null
  } catch {
    return null
  }
}

/**
 * Name the tests an agent is judged by (adds to the ones already named; entries named before keep
 * their first hash, so naming them again cannot bless an edit). Returns the cleaned entries added.
 */
export function setJudged(
  kv: KvLike,
  chatId: string,
  root: string,
  paths: readonly string[],
  now = Date.now()
): string[] {
  const add = cleanJudged(paths, root)
  if (!add.length) return []
  const prev = readJudged(kv, chatId)
  const fresh = add.filter((e) => !prev?.entries.includes(e))
  const hashes = { ...hashJudged(root, fresh), ...(prev?.hashes ?? {}) }
  const entries = [...(prev?.entries ?? []), ...fresh]
  kv.set(JUDGED_KEY + chatId, JSON.stringify({ entries, hashes, at: now } satisfies JudgedRecord))
  return add
}

/** Judged files that differ now from when they were named, read in `root` (the agent's folder). */
export function judgedChanges(
  kv: KvLike,
  chatId: string,
  root: string | null | undefined
): string[] {
  const r = readJudged(kv, chatId)
  if (!r || !root || !existsSync(root)) return []
  return changedJudged(r.hashes, hashJudged(root, r.entries))
}

/** For the PreToolUse refusal: is this file (absolute or relative to `root`) judged for the chat? */
export function judgedFile(
  kv: KvLike,
  chatId: string,
  root: string | null | undefined,
  file: string
): string | null {
  const r = readJudged(kv, chatId)
  if (!r) return null
  const rel = cleanJudged([file], root ?? undefined)[0]
  return rel && isJudged(rel, r.entries) ? rel : null
}
