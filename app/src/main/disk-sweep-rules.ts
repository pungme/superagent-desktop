import { lstatSync, readdirSync, realpathSync, type Stats } from 'fs'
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

/** Is the disk low? Either too few bytes, or under 15% of the volume. */
export function diskLow(free: number, total: number): boolean {
  return free < FREE_LOW || (total > 0 && free / total < FREE_LOW_SHARE)
}

/** A low-disk sweep may stop: there is room again by bytes AND by share. */
export function diskRoomy(free: number, total: number): boolean {
  return free >= FREE_TARGET && (total <= 0 || free / total >= FREE_TARGET_SHARE)
}

export interface Candidate {
  path: string
  kind: 'deriveddata' | 'sim-log' | 'tmp-shot' | 'worktree-build' | 'data-copy' | 'pkg-cache'
  /** Last time anything touched it. */
  mtimeMs: number
}

export interface SweepMode {
  /** Low disk, or "Clean now": reach for younger things too. */
  aggressive: boolean
}

/** A folder or file this young is never taken: something may be using it right now. */
export const MIN_AGE_MS = HOUR

export function ageLimit(kind: Candidate['kind'], mode: SweepMode): number {
  const days = {
    // Low disk: a project not built in 3 hours is stale (agents leave one per worktree, 2-5 GB each).
    deriveddata: mode.aggressive ? 3 / 24 : 14,
    'sim-log': 7,
    'tmp-shot': 3,
    'worktree-build': mode.aggressive ? 3 : 7,
    // Test copies of the app's stores: a day is plenty.
    'data-copy': 1,
    // Package caches refill on demand; only when the disk is low.
    'pkg-cache': mode.aggressive ? 1 : Infinity
  }[kind]
  return Math.max(MIN_AGE_MS, days * DAY)
}

/** Subfolders of Xcode's DerivedData (one per project). Skips ModuleCache and the like. */
export function derivedDataCandidates(root: string): Candidate[] {
  const out: Candidate[] = []
  for (const name of safeList(root)) {
    if (name.startsWith('.') || name === 'ModuleCache.noindex' || name === 'SDKStatCaches.noindex')
      continue
    const path = join(root, name)
    const st = safeLstat(path)
    if (st?.isDirectory())
      out.push({ path, kind: 'deriveddata', mtimeMs: newest(path, st.mtimeMs) })
  }
  return out
}

/** CoreSimulator's own log files, any depth. */
export function simLogCandidates(root: string): Candidate[] {
  const out: Candidate[] = []
  const walk = (dir: string, depth: number): void => {
    for (const name of safeList(dir)) {
      const path = join(dir, name)
      const st = safeLstat(path)
      if (!st) continue
      if (st.isDirectory() && depth < 4) walk(path, depth + 1)
      else if (st.isFile()) out.push({ path, kind: 'sim-log', mtimeMs: st.mtimeMs })
    }
  }
  walk(root, 0)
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

/** Old enough for this mode, oldest first. */
export function pickStale(list: Candidate[], mode: SweepMode, now: number): Candidate[] {
  return list
    .filter((c) => now - c.mtimeMs >= ageLimit(c.kind, mode))
    .sort((a, b) => a.mtimeMs - b.mtimeMs)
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
