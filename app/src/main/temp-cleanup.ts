import { lstat, readdir, realpath, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  KEPT_DIRS,
  kindOf,
  referencedNames,
  tempCounts,
  tempToRemove,
  type TempEntry
} from '../shared/temp-cleanup'

/**
 * Superagent cleans up after itself in $TMPDIR (rules in shared/temp-cleanup.ts): one run's scratch after
 * three hours, pasted images / phone uploads / prompt files after a week, never what the Conductor's memory still
 * names, never another app's entry, never through a link. No Electron here (tested with a fake folder).
 * Off in any test run (it would race the test's own temp folders) unless the caller passes `dir`.
 */

export interface TempReport {
  before: { ours: number; others: number }
  removed: number
  after: { ours: number; others: number }
  failed: number
}

async function list(dir: string): Promise<TempEntry[]> {
  const out: TempEntry[] = []
  for (const name of await readdir(dir)) {
    try {
      const st = await lstat(join(dir, name))
      out.push({ name, mtimeMs: st.mtimeMs, isDir: st.isDirectory(), isLink: st.isSymbolicLink() })
      if (st.isDirectory() && (KEPT_DIRS as readonly string[]).includes(name)) {
        for (const f of await readdir(join(dir, name))) {
          const fs = await lstat(join(dir, name, f))
          out.push({
            name: `${name}/${f}`,
            mtimeMs: fs.mtimeMs,
            isDir: fs.isDirectory(),
            isLink: fs.isSymbolicLink()
          })
        }
      }
    } catch {
      // gone meanwhile
    }
  }
  return out
}

export async function cleanTemp(opts: {
  dir?: string
  /** Texts that may name temp files to keep (the Conductor's memory). */
  memory?: () => string[]
  now?: number
  dryRun?: boolean
  log?: (line: string) => void
}): Promise<TempReport> {
  const dir = await realpath(opts.dir ?? tmpdir())
  const entries = await list(dir)
  const before = tempCounts(entries)
  let refs = new Set<string>()
  try {
    refs = referencedNames(opts.memory?.() ?? [])
  } catch {
    // no memory to read: nothing extra kept, the age rules still apply
  }
  const gone = tempToRemove(entries, opts.now ?? Date.now(), refs)
  let removed = 0
  let failed = 0
  for (const e of gone) {
    // Re-checked at the moment of removal: a direct child (or a kept folder's file), Superagent's, not a link.
    const path = join(dir, e.name)
    if (!kindOf(e.name) || !path.startsWith(dir + '/')) continue
    try {
      const st = await lstat(path)
      if (st.isSymbolicLink()) continue
      if (!opts.dryRun) await rm(path, { recursive: true, force: true, maxRetries: 1 })
      removed++
    } catch {
      failed++
    }
  }
  const after = opts.dryRun
    ? { ours: before.ours - removed, others: before.others }
    : tempCounts(await list(dir))
  opts.log?.(
    `temp cleanup: Superagent's ${before.ours} -> ${after.ours} (removed ${removed}, failed ${failed}); other apps' ${before.others} untouched`
  )
  return { before, removed, after, failed }
}

let timer: NodeJS.Timeout | null = null

/**
 * Every hour from 15 minutes after launch (listing one folder is cheap), skipped while the Mac is busy
 * unless the disk is low (the caller's `busy`). Never in a test run.
 */
export function startTempCleanup(deps: {
  memory: () => string[]
  busy: () => boolean
  log: (line: string) => void
}): void {
  if (timer) return
  if (process.env.VITEST || process.env.COVE_USER_DATA || process.env.COVE_PERF_DATA) return
  const run = (): void => {
    if (!deps.busy()) void cleanTemp({ memory: deps.memory, log: deps.log }).catch(() => undefined)
    timer = setTimeout(run, 3_600_000)
    timer.unref()
  }
  timer = setTimeout(run, 15 * 60_000)
  timer.unref()
}
