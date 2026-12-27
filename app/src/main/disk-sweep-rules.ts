import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, type Stats } from 'fs'
import { lstat, readdir } from 'fs/promises'
import { basename, dirname, join, sep } from 'path'

/**
 * What the disk sweep may delete, as plain functions over real directories
 * (tests point them at fake ones). Nothing here deletes: it only names
 * candidates, oldest first, so the rules can be tested without losing data.
 *
 * Everything on the list is regenerable: Xcode rebuilds DerivedData, npm
 * reinstalls node_modules, a build dir is rebuilt, a log is a log.
 */

const HOUR = 3_600_000
const DAY = 24 * HOUR

export const FREE_LOW = 40 * 1024 ** 3
/** A low-disk sweep stops once this much is free again. */
export const FREE_TARGET = 60 * 1024 ** 3
/** Also low when under this share of the volume is free (a big disk is "full" long before 40 GB). */
export const FREE_LOW_SHARE = 0.15
export const FREE_TARGET_SHARE = 0.2
/**
 * Critically low: agents are about to hit ENOSPC. Any DerivedData folder no build has written
 * to for DD_MIN_AGE_MS may go (Xcode rebuilds it), not only the ones idle for hours.
 */
export const FREE_CRITICAL = 20 * 1024 ** 3

export function diskCritical(free: number): boolean {
  return free < FREE_CRITICAL
}

/** Is the disk low? Either too few bytes, or under 15% of the volume. */
export function diskLow(free: number, total: number): boolean {
  return free < FREE_LOW || (total > 0 && free / total < FREE_LOW_SHARE)
}

/** A low-disk sweep may stop: there is room again by bytes AND by share. */
export function diskRoomy(free: number, total: number): boolean {
  return free >= FREE_TARGET && (total <= 0 || free / total >= FREE_TARGET_SHARE)
}

/**
 * May a cleaner run now? A busy Mac waits only while the disk has room: with agents building all day
 * the Mac is always "busy", and the temp and store-copy cleaners skipped every run while copies of the
 * data (1.4 GB each) filled 100 GB of the temp folder (2026-12-21).
 */
export function cleanerMayRun(busy: boolean, free: number, total: number): boolean {
  return !busy || diskLow(free, total)
}

export interface Candidate {
  path: string
  kind:
    | 'deriveddata'
    | 'sim-log'
    | 'tmp-shot'
    | 'tmp-copy'
    | 'worktree-build'
    | 'data-copy'
    | 'pkg-cache'
  /** Last time anything touched it. */
  mtimeMs: number
  /** DerivedData: the project (.xcodeproj / .xcworkspace) Xcode built it for. */
  workspace?: string
  /** DerivedData: that project is gone (its worktree was removed), so nothing can reuse it. */
  orphan?: boolean
  /** DerivedData: another copy for the same project was built more recently (one per worktree). */
  dup?: boolean
}

export interface SweepMode {
  /** Low disk, or "Clean now": reach for younger things too. */
  aggressive: boolean
  /** Under FREE_CRITICAL: any DerivedData idle for DD_MIN_AGE_MS. */
  critical?: boolean
}

/** A folder or file this young is never taken: something may be using it right now. */
export const MIN_AGE_MS = HOUR
/**
 * DerivedData no build wrote to for 20 minutes. A running build writes in it every few seconds
 * (`newest` looks where it writes), and a folder whose project a running process names is
 * skipped as well (`ddInUse`).
 */
export const DD_MIN_AGE_MS = 20 * 60_000

export function ageLimit(
  kind: Candidate['kind'],
  mode: SweepMode,
  c?: Pick<Candidate, 'orphan' | 'dup'>
): number {
  if (kind === 'deriveddata') {
    // A spare copy (its worktree is gone, or a newer copy of the same project exists) or a
    // critically low disk: rebuilt on demand, so 20 minutes idle is enough. Tonight's ENOSPC
    // came from 6-9 copies per project, each built within 3 hours, so none was ever "stale".
    if (mode.critical || (mode.aggressive && (c?.orphan || c?.dup))) return DD_MIN_AGE_MS
    if (c?.orphan || c?.dup) return DAY
  }
  const days = {
    // Low disk: a project not built in 3 hours is stale (agents leave one per worktree, 2-5 GB each).
    deriveddata: mode.aggressive ? 3 / 24 : 14,
    'sim-log': 7,
    'tmp-shot': 3,
    // Test copies of the app's stores and scratch folders agents leave in /tmp (1.4 GB each,
    // 17 GB on 2026-12-21). macOS drops them after 3 days anyway; low disk does it sooner.
    'tmp-copy': mode.aggressive ? 6 / 24 : 2,
    'worktree-build': mode.aggressive ? 3 : 7,
    // Test copies of the app's stores: a day is plenty.
    'data-copy': 1,
    // Package caches refill on demand; only when the disk is low.
    'pkg-cache': mode.aggressive ? 1 : Infinity
  }[kind]
  return Math.max(MIN_AGE_MS, days * DAY)
}

/**
 * Subfolders of Xcode's DerivedData (one per project and checkout). Skips the shared caches
 * (ModuleCache.noindex, CompilationCache.noindex, SDKExplicitPrecompiledModules, …). Marks orphans (the project is gone) and duplicates (an older
 * copy for a project of the same name: agents leave one per worktree, 2-5 GB each).
 */
export function derivedDataCandidates(
  root: string,
  exists: (p: string) => boolean = existsSync
): Candidate[] {
  const out: Candidate[] = []
  for (const name of safeList(root)) {
    // Xcode's shared caches, not a project's folder.
    if (
      name.startsWith('.') ||
      name.endsWith('.noindex') ||
      name === 'SDKExplicitPrecompiledModules'
    )
      continue
    const path = join(root, name)
    const st = safeLstat(path)
    if (!st?.isDirectory()) continue
    const workspace = workspaceOf(path)
    out.push({
      path,
      kind: 'deriveddata',
      mtimeMs: newest(path, st.mtimeMs),
      workspace: workspace ?? undefined,
      orphan: workspace ? !exists(workspace) : false
    })
  }
  // Group by project name (the folder name before the hash): all but the newest are spares.
  const groups = new Map<string, Candidate[]>()
  for (const c of out) {
    const name = basename(c.path)
    const key = (/^(.+)-[a-z]{28}$/.exec(name)?.[1] ?? name).toLowerCase()
    groups.set(key, [...(groups.get(key) ?? []), c])
  }
  for (const list of groups.values()) {
    const live = list.filter((c) => !c.orphan).sort((a, b) => b.mtimeMs - a.mtimeMs)
    for (const c of live.slice(1)) c.dup = true
  }
  return out
}

/** WorkspacePath from a DerivedData folder's info.plist (an XML plist). */
export function workspaceOf(ddFolder: string): string | null {
  try {
    const xml = readFileSync(join(ddFolder, 'info.plist'), 'utf8')
    const m = /<key>WorkspacePath<\/key>\s*<string>([^<]+)<\/string>/.exec(xml)
    return m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : null
  } catch {
    return null
  }
}

/** A running process names the folder this DerivedData was built for (xcodebuild -project …, a cwd in args). */
export function ddInUse(c: Candidate, processes: string): boolean {
  if (!c.workspace) return false
  const projectDir = dirname(c.workspace)
  return (
    processes.includes(c.workspace) ||
    processes.includes(projectDir + '/') ||
    processes.includes(projectDir + ' ') ||
    processes.includes(projectDir + '\n')
  )
}

/** CoreSimulator's own log files, any depth. */
export async function simLogCandidates(root: string): Promise<Candidate[]> {
  const out: Candidate[] = []
  // Async: hundreds of files, 0.28 s in one go on a busy Mac (2026-12-27).
  const walk = async (dir: string, depth: number): Promise<void> => {
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      const path = join(dir, name)
      const st = await lstat(path).catch(() => null)
      if (!st) continue
      if (st.isDirectory() && depth < 4) await walk(path, depth + 1)
      else if (st.isFile()) out.push({ path, kind: 'sim-log', mtimeMs: st.mtimeMs })
    }
  }
  await walk(root, 0)
  return out
}

/** Screenshots left directly in the temp folder. Never anything under a .superagent folder. */
export function tmpShotCandidates(tmp: string, uid: number | null): Candidate[] {
  const out: Candidate[] = []
  for (const name of safeList(tmp)) {
    if (!/\.(png|jpe?g)$/i.test(name)) continue
    const path = join(tmp, name)
    const st = safeLstat(path)
    if (!st?.isFile()) continue
    if (uid !== null && st.uid !== uid) continue
    out.push({ path, kind: 'tmp-shot', mtimeMs: st.mtimeMs })
  }
  return out
}

/** Names in /tmp that belong to the system or to running tools, never swept. */
const TMP_KEEP =
  /^(claude-|tmux-|com\.apple|launchd|powerlog|\.|KSOutOfProcessFetcher|MozillaUpdateLock|boost_interprocess)/

/**
 * Whatever this user left directly in the temp folder (store copies, scratch checkouts, test
 * output), judged by the newest thing two levels down. Images are tmp-shot's. A name a running
 * process mentions is skipped by the caller (`namedByProcess`).
 */
export function tmpCopyCandidates(tmp: string, uid: number | null): Candidate[] {
  const out: Candidate[] = []
  for (const name of safeList(tmp)) {
    if (TMP_KEEP.test(name) || /\.(png|jpe?g)$/i.test(name)) continue
    const path = join(tmp, name)
    const st = safeLstat(path)
    if (!st || st.isSymbolicLink() || !(st.isDirectory() || st.isFile())) continue
    if (uid !== null && st.uid !== uid) continue
    out.push({
      path,
      kind: 'tmp-copy',
      mtimeMs: st.isDirectory() ? newest(path, st.mtimeMs) : st.mtimeMs
    })
  }
  return out
}

/** A log this big is runaway output, not a record anyone reads: a Firestore emulator in an error loop wrote 61 GB in an hour (2026-12-22). */
export const RUNAWAY_LOG_BYTES = 1024 ** 3

/**
 * `.log` files of at least RUNAWAY_LOG_BYTES in a folder and its subfolders (to `depth`), never
 * inside node_modules, .git or .superagent, never through a link. The caller asks git whether each is
 * ignored and then empties it (truncate, not delete: the writer keeps its handle and carries on).
 */
export async function runawayLogs(
  dir: string,
  depth = 2,
  min = RUNAWAY_LOG_BYTES
): Promise<string[]> {
  const out: string[] = []
  // Async, and only `.log` files are looked at: every ten minutes this reads every project and agent
  // folder (222 of them on the person's Mac), and a synchronous lstat of every file held main 0.5-0.9 s.
  const walk = async (d: string, left: number): Promise<void> => {
    const entries = await readdir(d, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      const name = e.name
      if (name === 'node_modules' || name === '.git' || name === '.superagent') continue
      const path = join(d, name)
      if (e.isDirectory()) {
        if (left > 0) await walk(path, left - 1)
      } else if (e.isFile() && /\.log$/i.test(name)) {
        const st = await lstat(path).catch(() => null)
        // Real bytes, not the apparent size: an emptied file still being written is sparse.
        if (st?.isFile() && st.blocks * 512 >= min) out.push(path)
      }
    }
  }
  await walk(dir, depth)
  return out
}

/** A running process names this path (as an argument or inside one). */
export function namedByProcess(path: string, processes: string): boolean {
  const bare = path.replace(/^\/private\/tmp\//, '/tmp/')
  // Nearly always it is nowhere in the list (megabytes long): one look instead of eight.
  if (!processes.includes(bare)) return false
  return [path, bare].some(
    (p) =>
      processes.includes(p + '/') ||
      processes.includes(p + ' ') ||
      processes.includes(p + '\n') ||
      processes.endsWith(p)
  )
}

/** Dated folders of store copies agents made for testing (`<cache>/data-copies/<stamp>`). */
export function dataCopyCandidates(root: string): Candidate[] {
  const out: Candidate[] = []
  for (const name of safeList(root)) {
    const path = join(root, name)
    const st = safeLstat(path)
    if (st?.isDirectory()) out.push({ path, kind: 'data-copy', mtimeMs: newest(path, st.mtimeMs) })
  }
  return out
}

/** Package-manager caches (npm, pip, SwiftPM): the folders themselves, refilled on demand. */
export function pkgCacheCandidates(home: string): Candidate[] {
  const out: Candidate[] = []
  for (const rel of [
    ['.npm', '_cacache'],
    ['.cache', 'pip'],
    ['Library', 'Caches', 'pip'],
    ['Library', 'Caches', 'org.swift.swiftpm'],
    ['Library', 'Caches', 'Homebrew']
  ]) {
    const path = join(home, ...rel)
    const st = safeLstat(path)
    if (st?.isDirectory()) out.push({ path, kind: 'pkg-cache', mtimeMs: st.mtimeMs })
  }
  return out
}

/** Folders in a worktree that are rebuilt on demand. */
export const REGENERABLE = ['node_modules', 'out', 'dist', 'build', '.vite', '.next', 'DerivedData']

/**
 * The regenerable folders of one worktree. A symlink is skipped (it points at a
 * cache shared with other worktrees), and `isIgnored` must vouch for each folder
 * (git says it is ignored, so it is not work).
 */
export function worktreeBuildCandidates(
  worktree: string,
  isIgnored: (relative: string) => boolean
): Candidate[] {
  const out: Candidate[] = []
  for (const name of REGENERABLE) {
    const path = join(worktree, name)
    const st = safeLstat(path)
    if (!st?.isDirectory() || st.isSymbolicLink()) continue
    if (!isIgnored(name)) continue
    out.push({ path, kind: 'worktree-build', mtimeMs: st.mtimeMs })
  }
  return out
}

/** Old enough for this mode: spare DerivedData copies first, then oldest first. */
export function pickStale(list: Candidate[], mode: SweepMode, now: number): Candidate[] {
  const spare = (c: Candidate): number => (c.orphan || c.dup ? 0 : 1)
  return list
    .filter((c) => now - c.mtimeMs >= ageLimit(c.kind, mode, c))
    .sort((a, b) => spare(a) - spare(b) || a.mtimeMs - b.mtimeMs)
}

/**
 * The last guard before a delete. The path must sit under one of the allowed
 * roots (after resolving links), must not be a root itself, and must never be
 * inside a `.superagent` folder (kept screenshots) or the app's own data.
 */
export function safeToDelete(path: string, allowedRoots: string[]): boolean {
  let real: string
  try {
    real = realpathSync(dirname(path))
    real = join(real, basename(path))
  } catch {
    return false
  }
  const parts = real.split(sep)
  if (parts.includes('.superagent') || parts.includes('.git')) return false
  if (/(^|\/)cove\.db(-wal|-shm)?$|transcripts\.sqlite/.test(real)) return false
  if (/\/Library\/(Keychains|Application Support|Preferences)(\/|$)/.test(real)) return false
  return allowedRoots.some((root) => {
    let r = root
    try {
      r = realpathSync(root)
    } catch {
      return false
    }
    return real !== r && real.startsWith(r + sep)
  })
}

/**
 * A worktree may be touched once nobody works in it: no live session there, and
 * its chat (if any) idle for the age limit. `chatIdleMs` is null when no chat
 * points at it.
 */
export function worktreeIdle(
  hasLiveSession: boolean,
  chatUpdatedAt: number | null,
  dirMtimeMs: number,
  mode: SweepMode,
  now: number
): boolean {
  if (hasLiveSession) return false
  const limit = ageLimit('worktree-build', mode)
  const last = Math.max(chatUpdatedAt ?? 0, dirMtimeMs)
  return now - last >= limit
}

/** Does a process list show a build or test that may be using DerivedData or a simulator? */
export function buildRunning(processes: string): boolean {
  return /\b(xcodebuild|xctest|XCTRunner|swift-build|swift-frontend|SourceKitService)\b/.test(
    processes
  )
}

function newest(dir: string, own: number): number {
  // A project's build folder changes inside Build/ and Logs/, not at its top.
  let m = own
  // Where a running build writes all the time, deeper than the walk below reaches.
  for (const rel of [
    ['Build', 'Intermediates.noindex', 'XCBuildData'],
    ['Logs', 'Build'],
    ['Logs', 'Test']
  ]) {
    const st = safeLstat(join(dir, ...rel))
    if (st && st.mtimeMs > m) m = st.mtimeMs
  }
  for (const name of safeList(dir)) {
    const sub = join(dir, name)
    const st = safeLstat(sub)
    if (!st) continue
    if (st.mtimeMs > m) m = st.mtimeMs
    // A running build writes in Build/Products/… and Logs/Build, one level down.
    if (st.isDirectory())
      for (const inner of safeList(sub)) {
        const is = safeLstat(join(sub, inner))
        if (is && is.mtimeMs > m) m = is.mtimeMs
      }
  }
  return m
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function safeLstat(p: string): Stats | null {
  try {
    return lstatSync(p, { bigint: false })
  } catch {
    return null
  }
}
