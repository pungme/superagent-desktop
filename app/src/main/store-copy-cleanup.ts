import { execFile } from 'child_process'
import { open, lstat, readdir, readFile, realpath, rm, rmdir } from 'fs/promises'
import { join, sep } from 'path'
import {
  COPY_NOTE,
  derivedOrphan,
  isStoreFile,
  judgeGroup,
  sizeWords,
  type CopyFile,
  type CopyGroup,
  type DerivedFolder
} from '../shared/store-copies'

/**
 * Removes the copies of Superagent's stores that agents leave under `.superagent/` (rules and the why in
 * shared/store-copies.ts). No Electron: the live data folders, the lookup of an agent's state and the
 * "who has it open" check come in as dependencies, so tests run on fake folders.
 *
 * Cheap: a walk of at most four levels in each `.superagent/` (never into node_modules, .git or links),
 * one `lsof` for the files found, stat calls. All async, so main never waits on the disk; the work is
 * done in the file system's own threads and the one child process.
 *
 * Never: a file in the live data folder (checked on real paths, so a link into it does not help), a
 * link, anything that is not named like a store file inside a folder with a SQLite header, a copy a
 * process has open or that could not be checked, a screenshot or any other file beside a copy.
 */

const MAX_DEPTH = 4
const SKIP_DIRS = new Set(['node_modules', '.git', 'DerivedData', 'Pods'])

export interface CleanupDeps {
  /** The `.superagent` folders to look in. */
  roots: () => string[] | Promise<string[]>
  /** Superagent's live data folder(s): nothing in them is ever touched. */
  liveDirs: string[]
  /** Which agent made the copy in `dir` (from its copy note, or the agent folder it sits in). */
  ownerOf?: (dir: string, owners: string[]) => 'closed' | 'open' | 'unknown'
  /** Paths among these that a process has open; null when it could not be found out. */
  openPaths?: (paths: string[]) => Promise<Set<string> | null>
  now?: () => number
  dryRun?: boolean
  log?: (line: string) => void
}

export interface RemovedCopy {
  dir: string
  files: string[]
  bytes: number
  why: string
}

export interface CleanupReport {
  at: number
  dryRun: boolean
  /** Copies removed (or, in a dry run, that would be). */
  copies: number
  files: number
  /** Size of the files (a clone shares disk blocks with its original, so the space given back can be less). */
  bytes: number
  dirsRemoved: number
  kept: Record<string, number>
  items: RemovedCopy[]
  failed: number
}

/** True for a path in, or equal to, a live data folder. Compares real paths. */
export async function refuseLive(path: string, liveDirs: string[]): Promise<boolean> {
  let real = path
  try {
    real = await realpath(path)
  } catch {
    // gone or unreadable: judge the path as written
  }
  for (const live of liveDirs) {
    let l = live
    try {
      l = await realpath(live)
    } catch {
      // not there: compare as written
    }
    if (real === l || real.startsWith(l + sep) || path === live || path.startsWith(live + sep))
      return true
  }
  return false
}

/** `lsof` for the paths: which of them a process has open. null if lsof could not run. */
export function lsofOpen(paths: string[]): Promise<Set<string> | null> {
  const open = new Set<string>()
  const chunks: string[][] = []
  for (let i = 0; i < paths.length; i += 100) chunks.push(paths.slice(i, i + 100))
  const one = (chunk: string[]): Promise<boolean> =>
    new Promise((resolve) => {
      execFile(
        '/usr/sbin/lsof',
        ['-nP', '-F', 'n', '--', ...chunk],
        { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout) => {
          // lsof exits 1 when nothing matches; anything else with no output is a failure.
          const code = (err as (Error & { code?: number | string }) | null)?.code
          if (err && code !== 1) return resolve(false)
          for (const line of String(stdout).split('\n'))
            if (line.startsWith('n') && line.length > 1) open.add(line.slice(1))
          resolve(true)
        }
      )
    })
  return (async () => {
    for (const c of chunks) if (!(await one(c))) return null
    return open
  })()
}

async function isSqlite(path: string): Promise<boolean> {
  let fh
  try {
    fh = await open(path, 'r')
    const buf = Buffer.alloc(16)
    await fh.read(buf, 0, 16, 0)
    return buf.toString('latin1') === 'SQLite format 3\0'
  } catch {
    return false
  } finally {
    await fh?.close().catch(() => undefined)
  }
}

interface Found {
  dir: string
  stores: string[]
  note: boolean
  foreign: number
}

/** Every folder with store files in it, under `root`, without following links. */
async function walk(root: string, out: Found[], depth = 0): Promise<void> {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return
  }
  const here: Found = { dir: root, stores: [], note: false, foreign: 0 }
  const subdirs: string[] = []
  for (const e of entries) {
    if (e.isSymbolicLink()) {
      here.foreign++
      continue
    }
    if (e.isDirectory()) {
      here.foreign++
      if (depth < MAX_DEPTH && !SKIP_DIRS.has(e.name)) subdirs.push(join(root, e.name))
    } else if (e.isFile() && isStoreFile(e.name)) here.stores.push(e.name)
    else if (e.isFile() && e.name === COPY_NOTE) here.note = true
    else here.foreign++
  }
  if (here.stores.length) {
    out.push(here)
  }
  for (const d of subdirs) await walk(d, out, depth + 1)
}

async function readOwners(dir: string): Promise<string[]> {
  try {
    const note = JSON.parse(await readFile(join(dir, COPY_NOTE), 'utf8')) as { owners?: unknown }
    return Array.isArray(note.owners)
      ? note.owners.filter((o): o is string => typeof o === 'string')
      : []
  } catch {
    return []
  }
}

export async function cleanStoreCopies(deps: CleanupDeps): Promise<CleanupReport> {
  const now = (deps.now ?? Date.now)()
  const report: CleanupReport = {
    at: now,
    dryRun: !!deps.dryRun,
    copies: 0,
    files: 0,
    bytes: 0,
    dirsRemoved: 0,
    kept: {},
    items: [],
    failed: 0
  }
  const keepNote = (why: string): void => {
    report.kept[why] = (report.kept[why] ?? 0) + 1
  }
  const found: Found[] = []
  const seen = new Set<string>()
  for (const root of await deps.roots()) {
    let real: string
    try {
      const st = await lstat(root)
      if (st.isSymbolicLink() || !st.isDirectory()) continue
      real = await realpath(root)
    } catch {
      continue
    }
    if (seen.has(real) || (await refuseLive(real, deps.liveDirs))) continue
    seen.add(real)
    await walk(real, found)
  }

  // Which of every file found a process has open: one question.
  const all: string[] = []
  for (const f of found) {
    for (const s of f.stores) all.push(join(f.dir, s))
  }
  const openSet = all.length ? await (deps.openPaths ?? lsofOpen)(all) : new Set<string>()

  for (const f of found) {
    if (await refuseLive(f.dir, deps.liveDirs)) {
      keepNote('the live data folder')
      continue
    }
    const files: CopyFile[] = []
    const sqliteOk: Record<string, boolean> = {}
    for (const name of [...f.stores, ...(f.note ? [COPY_NOTE] : [])]) {
      try {
        const st = await lstat(join(f.dir, name))
        if (!st.isFile()) continue
        const newest = Math.max(st.mtimeMs, st.ctimeMs, st.birthtimeMs)
        files.push({ name, bytes: st.size, ageMs: now - newest })
        if (/^(cove\.db|transcripts\.sqlite)$/.test(name))
          sqliteOk[name] = await isSqlite(join(f.dir, name))
      } catch {
        // gone meanwhile
      }
    }
    const owners = await readOwners(f.dir)
    const group: CopyGroup = {
      dir: f.dir,
      files,
      sqliteOk,
      foreign: f.foreign,
      open: openSet === null ? 'unknown' : f.stores.some((s) => openSet.has(join(f.dir, s))),
      owner: deps.ownerOf?.(f.dir, owners) ?? 'unknown'
    }
    const v = judgeGroup(group)
    if (v.keep) {
      keepNote(v.why)
      continue
    }
    const done: string[] = []
    let bytes = 0
    for (const name of v.remove) {
      const path = join(f.dir, name)
      try {
        // Judged again at the moment of removal: still a plain file, not touched since.
        const st = await lstat(path)
        const was = files.find((x) => x.name === name)
        if (!st.isFile() || !was || st.size !== was.bytes) continue
        if (now - Math.max(st.mtimeMs, st.ctimeMs, st.birthtimeMs) < was.ageMs - 1000) continue
        if (!deps.dryRun) await rm(path, { force: true })
        done.push(name)
        bytes += st.size
      } catch {
        report.failed++
      }
    }
    if (!done.length) continue
    if (v.removeDir && !deps.dryRun) {
      try {
        await rmdir(f.dir) // only when empty
        report.dirsRemoved++
      } catch {
        // something else arrived: the folder stays
      }
    } else if (v.removeDir) report.dirsRemoved++
    report.copies++
    report.files += done.length
    report.bytes += bytes
    if (report.items.length < 200) report.items.push({ dir: f.dir, files: done, bytes, why: v.why })
    deps.log?.(
      `store copies: ${deps.dryRun ? 'would remove' : 'removed'} ${done.join(', ')} from ${f.dir} (${sizeWords(bytes)}; ${v.why})`
    )
  }
  deps.log?.(
    `store copies: ${deps.dryRun ? 'dry run: would free' : 'freed'} ${sizeWords(report.bytes)} in ${report.copies} copies; kept ${JSON.stringify(report.kept)}${report.failed ? `; ${report.failed} failed` : ''}`
  )
  return report
}

/* ---- Xcode DerivedData of agent folders that are gone ---- */

/** WorkspacePath / ProjectPath from a DerivedData folder's info.plist, through the system's plutil. */
export function plistPath(folder: string): Promise<string | null> {
  const key = (k: string): Promise<string | null> =>
    new Promise((resolve) =>
      execFile(
        '/usr/bin/plutil',
        ['-extract', k, 'raw', '-o', '-', join(folder, 'info.plist')],
        { timeout: 5000 },
        (err, out) => resolve(err ? null : String(out).trim() || null)
      )
    )
  return key('WorkspacePath').then((p) => p ?? key('ProjectPath'))
}

export interface DerivedDeps {
  /** ~/Library/Developer/Xcode/DerivedData */
  dir: string
  now?: () => number
  dryRun?: boolean
  workspaceOf?: (folder: string) => Promise<string | null>
  /** The command lines of every running process (default: `ps`); null when it could not be read. */
  processes?: () => Promise<string | null>
  log?: (line: string) => void
}

function psArgs(): Promise<string | null> {
  return new Promise((resolve) =>
    execFile(
      '/bin/ps',
      ['-axww', '-o', 'args='],
      { timeout: 10_000, maxBuffer: 32 * 1024 * 1024 },
      (err, out) => resolve(err ? null : String(out))
    )
  )
}

async function sizeOf(path: string): Promise<number> {
  return new Promise((resolve) =>
    execFile('/usr/bin/du', ['-sk', path], { timeout: 60_000 }, (err, out) =>
      resolve(err ? 0 : Number(String(out).split(/\s/)[0]) * 1024)
    )
  )
}

/** Build folders Xcode keeps for agent copies that no longer exist; Xcode makes them again if needed. */
export async function cleanDerivedOrphans(
  deps: DerivedDeps
): Promise<{ removed: number; bytes: number; names: string[] }> {
  const now = (deps.now ?? Date.now)()
  const out = { removed: 0, bytes: 0, names: [] as string[] }
  let names: string[]
  try {
    names = await readdir(deps.dir)
  } catch {
    return out
  }
  const procs = await (deps.processes ?? psArgs)().catch(() => null)
  if (procs === null) return out // cannot tell what runs: touch nothing
  for (const name of names) {
    const folder = join(deps.dir, name)
    try {
      const st = await lstat(folder)
      if (!st.isDirectory() || st.isSymbolicLink()) continue
      const workspace = await (deps.workspaceOf ?? plistPath)(folder)
      let exists = true
      if (workspace)
        exists = await lstat(workspace).then(
          () => true,
          () => false
        )
      // The newest write inside the folder's top two levels, not the folder's own time.
      let newest = st.mtimeMs
      for (const sub of await readdir(folder).catch(() => [] as string[])) {
        const s = await lstat(join(folder, sub)).catch(() => null)
        if (s) newest = Math.max(newest, s.mtimeMs)
      }
      const d: DerivedFolder = {
        name,
        workspace,
        exists,
        ageMs: now - newest,
        bytes: 0,
        inUse: procs.includes(name)
      }
      if (!derivedOrphan(d).remove) continue
      const bytes = await sizeOf(folder)
      if (!deps.dryRun) await rm(folder, { recursive: true, force: true })
      out.removed++
      out.bytes += bytes
      out.names.push(name)
      deps.log?.(
        `derived data: ${deps.dryRun ? 'would remove' : 'removed'} ${name} (${sizeWords(bytes)}; built ${workspace})`
      )
    } catch {
      // left alone
    }
  }
  deps.log?.(
    `derived data: ${deps.dryRun ? 'dry run: would free' : 'freed'} ${sizeWords(out.bytes)} in ${out.removed} folders`
  )
  return out
}
