import { lstatSync, readdirSync, realpathSync, type Dirent, type Stats } from 'fs'
import { lstat, readdir } from 'fs/promises'
import { basename, dirname, join, sep } from 'path'
import { rescueName } from '../shared/conductor-triage'

/**
 * What agents leave behind INSIDE projects (2026-12-16: 37 GB of Xcode build folders in
 * `.superagent` folders and ~50 GB of `.superagent/from-agents` rescue copies, found by hand).
 * Plain functions over real directories; nothing here deletes. disk-sweep.ts does the deleting,
 * after `stillBuildOutput` / `safeLeftoverDelete` look again.
 *
 * Build output is recognised by what is INSIDE a folder, never by its name alone: on the person's
 * Mac `.superagent/wd231/build` held screenshots and `.superagent/…/app/build` held entitlements.
 */

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** Build output nobody touched for this long is left over (no build runs for 3 h straight). */
export const LEFTOVER_IDLE_MS = 3 * HOUR
/** A rescue copy is kept at least this long after its last change. */
export const RESCUE_KEEP_MS = 14 * DAY

export type BuildShape = 'xcode-deriveddata' | 'xcode-build' | 'swiftpm-build'

/** What an Xcode DerivedData folder (`-derivedDataPath dd`) holds, and nothing else. */
const DD_ENTRIES = new Set([
  'Build',
  'CompilationCache.noindex',
  'Index',
  'Index.noindex',
  'Logs',
  'ModuleCache.noindex',
  'SDKExplicitPrecompiledModules',
  'ExplicitPrecompiledModules',
  'SDKStatCaches.noindex',
  'SourcePackages',
  'SymbolCache.noindex',
  'TestResults',
  'TextBasedInstallAPI',
  'info.plist',
  '.DS_Store'
])
const DD_CORE = ['Build', 'ModuleCache.noindex', 'Index.noindex', 'CompilationCache.noindex']

/** Entries of an Xcode `build/` (SYMROOT) or a SwiftPM / xcodebuild package `.build`. */
const BUILD_ENTRY =
  /^(XCBuildData|Intermediates\.noindex|Products|EagerLinkingTBDs|SharedPrecompiledHeaders|ExplicitPrecompiledModules|PackageFrameworks|[^/]+\.build|(Debug|Release)(-[\w.]+)?|manifest\.pif|\.lock|out|workspace-state\.json|checkouts|repositories|artifacts|debug|release|plugins|build\.db|description\.json|index-build|(arm64|arm64e|x86_64)-apple-[\w.]+|[\w.-]+\.yaml|\.DS_Store)$/
/** At least one of these, so a folder of `debug/` and `out/` alone is not taken for one. */
const BUILD_STRONG =
  /^(XCBuildData|Intermediates\.noindex|manifest\.pif|workspace-state\.json|build\.db|[^/]+\.build|(Debug|Release)-[\w.]+)$/

/** Is this folder regenerable build output, judged by its contents? */
export function buildShape(dir: string): BuildShape | null {
  return shapeOf(dir, safeDirents(dir))
}

function shapeOf(dir: string, entries: Dirent[]): BuildShape | null {
  if (!entries.length) return null
  const names = entries.map((e) => e.name)
  // Xcode DerivedData, whatever the agent named it (dd, DD, dd-new, build535-dd).
  const plist = entries.find((e) => e.name === 'info.plist')
  if (
    plist?.isFile() &&
    entries.some((e) => e.isDirectory() && DD_CORE.includes(e.name)) &&
    names.every((n) => DD_ENTRIES.has(n) || n.endsWith('.noindex'))
  )
    return 'xcode-deriveddata'
  const name = basename(dir)
  if (name !== 'build' && name !== '.build') return null
  if (entries.some((e) => e.isSymbolicLink())) return null
  if (!names.every((n) => BUILD_ENTRY.test(n))) return null
  if (!names.some((n) => BUILD_STRONG.test(n))) return null
  return name === '.build' && !names.some((n) => /^(XCBuildData|Intermediates\.noindex)$/.test(n))
    ? 'swiftpm-build'
    : 'xcode-build'
}

export interface LeftoverBuild {
  path: string
  shape: BuildShape
  /** Newest change found in its top three levels (a running build writes there). */
  mtimeMs: number
}

/**
 * Build-output folders under `root` (a project's `.superagent`, or an agent's worktree), at most
 * `depth` levels down. Never follows a link, never enters `.git` or `node_modules`, never looks
 * inside a folder it already took. Stops after `maxDirs` folders, so a huge tree costs little.
 */
export async function buildOutputIn(
  root: string,
  depth = 6,
  maxDirs = 20_000
): Promise<LeftoverBuild[]> {
  const out: LeftoverBuild[] = []
  let seen = 0
  // Async reads, so a 35 GB `.superagent` (about a second of reading) never holds the main process.
  // Each folder is read once, for its shape and for the way down.
  const read = (dir: string): Promise<Dirent[]> =>
    readdir(dir, { withFileTypes: true }).catch(() => [])
  const walk = async (dir: string, entries: Dirent[], left: number): Promise<void> => {
    for (const e of entries) {
      if (seen >= maxDirs) return
      if (!e.isDirectory() || e.isSymbolicLink()) continue
      if (e.name === '.git' || e.name === 'node_modules') continue
      seen++
      const path = join(dir, e.name)
      const inside = await read(path)
      const shape = shapeOf(path, inside)
      if (shape) {
        out.push({ path, shape, mtimeMs: await recentTouchAsync(path) })
        continue
      }
      if (left > 1) await walk(path, inside, left - 1)
    }
  }
  await walk(root, await read(root), depth)
  return out
}

/** The newest mtime in a folder's top `depth` levels, looking at no more than `cap` entries. */
export function recentTouch(dir: string, depth = 3, cap = 4_000): number {
  let m = safeLstat(dir)?.mtimeMs ?? 0
  let looked = 0
  const walk = (d: string, left: number): void => {
    for (const e of safeDirents(d)) {
      if (++looked > cap) return
      const p = join(d, e.name)
      const st = safeLstat(p)
      if (!st) continue
      if (st.mtimeMs > m) m = st.mtimeMs
      if (left > 1 && st.isDirectory() && !st.isSymbolicLink()) walk(p, left - 1)
    }
  }
  walk(dir, depth)
  return m
}

/** `recentTouch` without holding the main process: what the timed sweep uses for whole folders. */
export async function recentTouchAsync(dir: string, depth = 3, cap = 4_000): Promise<number> {
  let m = (await lstat(dir).catch(() => null))?.mtimeMs ?? 0
  let looked = 0
  const walk = async (d: string, left: number): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (++looked > cap) return
      const p = join(d, e.name)
      const st = await lstat(p).catch(() => null)
      if (!st) continue
      if (st.mtimeMs > m) m = st.mtimeMs
      if (left > 1 && st.isDirectory()) await walk(p, left - 1)
    }
  }
  await walk(dir, depth)
  return m
}

/**
 * Does a running process name this folder? Its absolute path anywhere in the process list, or a
 * relative `-derivedDataPath` / `--scratch-path` / `--build-path` / `SYMROOT=` that ends it.
 */
export function usedByProcess(path: string, processes: string): boolean {
  if (processes.includes(path)) return true
  const re =
    /(?:-derivedDataPath|--scratch-path|--build-path|SYMROOT=|OBJROOT=)[\s=]?("?)([^\s"]+)\1/g
  for (const m of processes.matchAll(re)) {
    const rel = m[2].replace(/^\.\//, '').replace(/\/+$/, '')
    if (!rel || rel.startsWith('/')) continue
    if (path === rel || path.endsWith(sep + rel)) return true
  }
  return false
}

/** Left over: untouched for 3 h and no process names it. */
export function leftoverStale(b: LeftoverBuild, processes: string, now: number): boolean {
  return now - b.mtimeMs >= LEFTOVER_IDLE_MS && !usedByProcess(b.path, processes)
}

// --- Rescue copies: <project>/.superagent/from-agents/<copy> ------------------------------------

export interface RescueCopy {
  path: string
  name: string
  /** The worktree it came from: `wt-mx27np9s` for `wt-mx27np9s-unsaved` or `wt-mx27np9s-2`. */
  base: string
  mtimeMs: number
}

/** `wt-abc-unsaved-2` → `wt-abc`: the copy's worktree name, without the rescue suffixes. */
export function copyBase(name: string): string {
  let b = name
  for (let i = 0; i < 3; i++) b = b.replace(/-\d+$/, '').replace(/-unsaved$/, '')
  return b
}

export async function rescueCopies(projectPath: string): Promise<RescueCopy[]> {
  const holder = join(projectPath, '.superagent', 'from-agents')
  const out: RescueCopy[] = []
  for (const e of safeDirents(holder)) {
    if (!e.isDirectory() || e.isSymbolicLink()) continue
    const path = join(holder, e.name)
    out.push({ path, name: e.name, base: copyBase(e.name), mtimeMs: await recentTouchAsync(path) })
  }
  return out
}

export interface RescueFacts {
  /** The chat that worked in `.worktrees/<base>`; null when no chat ever did (or it was deleted). */
  owner: { closed: boolean; live: boolean; ticket: number | null; title: string } | null
  /** `<project>/.worktrees/<base>` still exists. */
  worktreeExists: boolean
  /** Every `rescue/…` branch in the project's repo(s). */
  rescueBranches: string[]
  /** A git repo inside the copy has commits on no remote; null = could not tell. */
  unpushed: boolean | null
}

export type RescueKeep = 'young' | 'worktree' | 'open' | 'unknown-agent' | 'unmerged' | 'unpushed'

/**
 * A rescue copy goes only when its agent is closed, its work is on main, nothing in it is
 * unpushed, and it has not changed for 14 days. Every doubt keeps it.
 * - "Work on main": the worktree is gone (removed only once clean and on main, or after its
 *   commits went to a `rescue/…` branch) and no `rescue/…` branch is the agent's.
 */
export function rescueVerdict(
  copy: RescueCopy,
  f: RescueFacts,
  now: number
): { remove: true } | { remove: false; why: RescueKeep } {
  if (now - copy.mtimeMs < RESCUE_KEEP_MS) return { remove: false, why: 'young' }
  if (f.worktreeExists) return { remove: false, why: 'worktree' }
  if (!f.owner) return { remove: false, why: 'unknown-agent' }
  if (f.owner.live || !f.owner.closed) return { remove: false, why: 'open' }
  const mine = rescueName(f.owner.ticket, f.owner.title)
  const byTicket = f.owner.ticket != null ? `rescue/${f.owner.ticket}-` : null
  if (
    f.rescueBranches.some(
      (b) => b === mine || b.startsWith(mine + '-') || (byTicket && b.startsWith(byTicket))
    )
  )
    return { remove: false, why: 'unmerged' }
  if (f.unpushed !== false) return { remove: false, why: 'unpushed' }
  return { remove: true }
}

/** Git repos (or worktree links) inside a copy, at most `depth` down. */
export function reposIn(dir: string, depth = 4): string[] {
  const out: string[] = []
  const walk = (d: string, left: number): void => {
    for (const e of safeDirents(d)) {
      if (e.name === '.git') {
        out.push(d)
        continue
      }
      if (!e.isDirectory() || e.isSymbolicLink() || e.name === 'node_modules') continue
      if (left > 1) walk(join(d, e.name), left - 1)
    }
  }
  walk(dir, depth)
  return out
}

/**
 * The last guard before a leftover goes: a real folder (not a link), strictly inside one of the
 * roots after resolving links, never inside a `.git`, never the app's data.
 */
export function safeLeftoverDelete(path: string, roots: string[]): boolean {
  const st = safeLstat(path)
  if (!st?.isDirectory() || st.isSymbolicLink()) return false
  let real: string
  try {
    real = join(realpathSync(dirname(path)), basename(path))
  } catch {
    return false
  }
  if (real.split(sep).includes('.git')) return false
  if (/\/Library\/(Keychains|Application Support|Preferences)(\/|$)/.test(real)) return false
  return roots.some((root) => {
    let r: string
    try {
      r = realpathSync(root)
    } catch {
      return false
    }
    return real !== r && real.startsWith(r + sep)
  })
}

function safeDirents(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

function safeLstat(p: string): Stats | null {
  try {
    return lstatSync(p)
  } catch {
    return null
  }
}
