import { execFile } from 'child_process'
import { existsSync, mkdirSync, readdirSync, statSync } from 'fs'
import { dirname, join } from 'path'

/**
 * A new agent worktree starts from cold caches. What can be shared safely, and how:
 *
 *  - TypeScript's incremental state (`.cache/tsc/*.tsbuildinfo`, written by the `typecheck` scripts):
 *    it stores paths RELATIVE to its own folder and a hash per file, so a clone of a sibling's file placed
 *    at the same relative place is valid in the new copy and the first typecheck only re-checks what
 *    differs (measured: 5.0 s → 1.4 s wall, 8.7 s → 2.5 s CPU for the node project). Each copy has its
 *    own file (seeded by a copy-on-write clone, then written by that copy only), so concurrent runs in
 *    different copies never touch one file.
 *  - iOS DerivedData: see `derivedDataFor` (keyed per copy, seeded by clone).
 *  - node_modules/.vite (the dependency pre-bundle cache) already is shared: a copy's node_modules is a
 *    link to the main checkout's (files.ts), vite keys it by lockfile and config hash.
 *
 * Every step is best-effort: a failure leaves the copy exactly as cold as before.
 */

export const CACHE_DIR = '.cache'

const run = (cmd: string, args: string[], timeout = 60_000): Promise<boolean> =>
  new Promise((res) => execFile(cmd, args, { timeout }, (err) => res(!err)))

export type Clone = (from: string, to: string) => Promise<boolean>
export const cloneDir: Clone = (from, to) => run('/bin/cp', ['-cR', from, to])

/** The project folders of a repo that keep a `.cache` (the root and one level down: `app/`). */
export function cacheHomes(root: string): string[] {
  const out: string[] = []
  const has = (d: string): boolean => {
    try {
      return statSync(join(d, CACHE_DIR, 'tsc')).isDirectory()
    } catch {
      return false
    }
  }
  if (has(root)) out.push(root)
  try {
    for (const e of readdirSync(root, { withFileTypes: true }))
      if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules' && has(join(root, e.name)))
        out.push(join(root, e.name))
  } catch {
    // unreadable: nothing to seed
  }
  return out
}

/**
 * Seed a new copy's caches from the main checkout's (same relative places). Never overwrites what the
 * copy already has. Returns the folders seeded.
 */
export async function seedBuildCaches(
  mainRoot: string,
  copyRoot: string,
  clone: Clone = cloneDir
): Promise<string[]> {
  const seeded: string[] = []
  for (const home of cacheHomes(mainRoot)) {
    const rel = home.slice(mainRoot.length)
    const to = join(copyRoot + rel, CACHE_DIR, 'tsc')
    if (existsSync(to)) continue
    try {
      mkdirSync(dirname(to), { recursive: true })
    } catch {
      continue
    }
    if (await clone(join(home, CACHE_DIR, 'tsc'), to)) seeded.push(to)
  }
  return seeded
}
