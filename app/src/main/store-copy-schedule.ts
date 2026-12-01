import { lstatSync, readdirSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { cleanDerivedOrphans, cleanStoreCopies, type CleanupReport } from './store-copy-cleanup'

/**
 * When the store-copy cleanup runs (store-copy-cleanup.ts has the rules and the work): a few minutes after
 * launch, then every four hours; a run that finds the Mac busy tries again in half an hour. Never in a test
 * run. What it did is kept (kv `storeCopies.last`, and the total freed) for the one quiet line in Settings.
 */

export const LAST_KEY = 'storeCopies.last'
export const TOTAL_KEY = 'storeCopies.total'
const FIRST_MS = 3 * 60_000
const EVERY_MS = 4 * 3_600_000
const BUSY_RETRY_MS = 30 * 60_000

export interface StoreCopyLast {
  at: number
  copies: number
  bytes: number
  derivedFolders: number
  derivedBytes: number
}

export interface ScheduleDeps {
  /** Every project folder Superagent knows. */
  projects: () => string[]
  liveDirs: string[]
  /** More folders to look in besides the projects' (the copy helper's own folder). */
  extraRoots?: string[]
  ownerOf: (dir: string, owners: string[]) => 'closed' | 'open' | 'unknown'
  busy: () => boolean
  kv: { get: (k: string) => string | undefined; set: (k: string, v: string) => void }
  log: (line: string) => void
}

/** The `.superagent` folders of a project and of its agents' copies (real folders only, never links). */
export function superagentFolders(project: string): string[] {
  const out: string[] = []
  const real = (p: string): boolean => {
    try {
      const st = lstatSync(p)
      return st.isDirectory() && !st.isSymbolicLink()
    } catch {
      return false
    }
  }
  if (real(join(project, '.superagent'))) out.push(join(project, '.superagent'))
  const wts = join(project, '.worktrees')
  let names: string[] = []
  try {
    names = readdirSync(wts)
  } catch {
    return out
  }
  for (const n of names) {
    if (real(join(wts, n, '.superagent'))) out.push(join(wts, n, '.superagent'))
    // A copy of a set of repos holds one folder per repo.
    let inner: string[] = []
    try {
      if (real(join(wts, n))) inner = readdirSync(join(wts, n))
    } catch {
      inner = []
    }
    for (const r of inner)
      if (real(join(wts, n, r, '.superagent'))) out.push(join(wts, n, r, '.superagent'))
  }
  return out
}

export function lastStoreCopies(kv: ScheduleDeps['kv']): {
  last: StoreCopyLast | null
  total: number
} {
  let last: StoreCopyLast | null = null
  try {
    last = JSON.parse(kv.get(LAST_KEY) ?? 'null') as StoreCopyLast | null
  } catch {
    last = null
  }
  return { last, total: Number(kv.get(TOTAL_KEY) ?? '0') || 0 }
}

export async function runStoreCopyCleanup(
  deps: ScheduleDeps,
  dryRun = false
): Promise<StoreCopyLast> {
  const report: CleanupReport = await cleanStoreCopies({
    roots: () => [...deps.projects().flatMap(superagentFolders), ...(deps.extraRoots ?? [])],
    liveDirs: deps.liveDirs,
    ownerOf: deps.ownerOf,
    dryRun,
    log: deps.log
  })
  const derived = await cleanDerivedOrphans({
    dir: join(homedir(), 'Library', 'Developer', 'Xcode', 'DerivedData'),
    dryRun,
    log: deps.log
  })
  const last: StoreCopyLast = {
    at: Date.now(),
    copies: report.copies,
    bytes: report.bytes,
    derivedFolders: derived.removed,
    derivedBytes: derived.bytes
  }
  if (!dryRun) {
    const { total } = lastStoreCopies(deps.kv)
    // A run that found nothing keeps the line of the last run that did.
    if (last.copies || last.derivedFolders) {
      deps.kv.set(LAST_KEY, JSON.stringify(last))
      deps.kv.set(TOTAL_KEY, String(total + last.bytes + last.derivedBytes))
    }
  }
  return last
}

let timer: NodeJS.Timeout | null = null

export function startStoreCopyCleanup(deps: ScheduleDeps): void {
  if (timer) return
  if (process.env.VITEST || process.env.COVE_USER_DATA || process.env.COVE_PERF_DATA) return
  const run = (): void => {
    if (deps.busy()) {
      timer = setTimeout(run, BUSY_RETRY_MS)
    } else {
      runStoreCopyCleanup(deps).catch((e) =>
        deps.log(`store copies: failed: ${(e as Error)?.message ?? e}`)
      )
      timer = setTimeout(run, EVERY_MS)
    }
    timer.unref()
  }
  timer = setTimeout(run, FIRST_MS)
  timer.unref()
}

/** The copy's agent, from the chats the app knows: closed (or gone), still open, or not known. */
export interface ChatLookup {
  /** Rows (conductorClosedAt or null) of the chat with this id; empty if none. */
  byId: (id: string) => { closedAt: number | null }[]
  /** Rows of the chats whose folder is this agent copy (cwd in it). */
  byCopy: (copyName: string) => { closedAt: number | null }[]
}

export function ownerLookup(db: ChatLookup): ScheduleDeps['ownerOf'] {
  const verdict = (rows: { closedAt: number | null }[]): 'closed' | 'open' | 'unknown' =>
    !rows.length ? 'unknown' : rows.every((r) => !!r.closedAt) ? 'closed' : 'open'
  return (dir, owners) => {
    if (owners.length) {
      // A chat that is gone counts as closed; one that is open keeps the copy.
      const states = owners.map((id) => {
        const rows = db.byId(id)
        return rows.length ? verdict(rows) : 'closed'
      })
      return states.includes('open') ? 'open' : 'closed'
    }
    const m =
      /\/\.worktrees\/([\w.-]+)(?:\/|$)/.exec(dir) ?? /\/from-agents\/([\w.-]+)(?:\/|$)/.exec(dir)
    return m ? verdict(db.byCopy(m[1])) : 'unknown'
  }
}
