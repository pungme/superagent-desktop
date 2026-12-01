/**
 * Agents copy Superagent's stores (cove.db, transcripts.sqlite, with their -wal / -shm) for real-data
 * tests and leave the copies behind: 25 GB in 19 folders under one project's `.superagent/` on one Mac
 * (2026-12-01). The rules for removing them live here, pure; main/store-copy-cleanup.ts does the work.
 *
 * Only the store files themselves (and the copy helper's `copy.json`) are ever removed, never a
 * screenshot, video, report or anything else in the same folder. A folder goes only when that leaves
 * it empty. When in doubt, keep.
 */

/** The live stores' files, with the suffixes SQLite adds. */
export const STORE_FILE = /^(cove\.db|transcripts\.sqlite)(-wal|-shm|-journal)?$/
/** The copy helper's note about a copy (when, and for which agents). Removed with its copy. */
export const COPY_NOTE = 'copy.json'

/** An unused copy of unknown owner goes after this long. */
export const COPY_MAX_AGE_MS = 24 * 60 * 60_000
/** A copy whose agent is closed goes after this long (a moment, so a copy just made is never taken). */
export const CLOSED_MIN_AGE_MS = 30 * 60_000

export const isStoreFile = (name: string): boolean => STORE_FILE.test(name)
export const isBaseStore = (name: string): boolean => /^(cove\.db|transcripts\.sqlite)$/.test(name)

export interface CopyFile {
  name: string
  bytes: number
  /** Time since it was last written, changed or made, whichever is newest. */
  ageMs: number
}

export interface CopyGroup {
  dir: string
  files: CopyFile[]
  /** Base files (cove.db, transcripts.sqlite) whose first bytes say SQLite. */
  sqliteOk: Record<string, boolean>
  /** Files and folders in the folder that are not ours: pictures, videos, reports… */
  foreign: number
  /** false = no process has any of them open; 'unknown' = could not tell. */
  open: boolean | 'unknown'
  /** The agent that made the copy: closed, still open, or not known. */
  owner: 'closed' | 'open' | 'unknown'
}

export interface GroupVerdict {
  dir: string
  /** File names to remove (store files and the note). */
  remove: string[]
  /** The folder is empty afterwards and goes too. */
  removeDir: boolean
  bytes: number
  /** Why it goes, or why it stays. */
  why: string
  keep: boolean
}

const keep = (g: CopyGroup, why: string): GroupVerdict => ({
  dir: g.dir,
  remove: [],
  removeDir: false,
  bytes: 0,
  why,
  keep: true
})

export function judgeGroup(g: CopyGroup): GroupVerdict {
  const stores = g.files.filter((f) => isStoreFile(f.name))
  if (!stores.length) return keep(g, 'no store files')
  // A file named like a store that is not a database is not ours to remove.
  for (const f of stores)
    if (isBaseStore(f.name) && g.sqliteOk[f.name] !== true)
      return keep(g, `${f.name} is not a SQLite file`)
  if (g.open === 'unknown') return keep(g, 'could not tell whether it is in use')
  if (g.open) return keep(g, 'a process has it open')
  if (g.owner === 'open') return keep(g, 'its agent is still open')
  const youngest = Math.min(...g.files.map((f) => f.ageMs))
  let why: string
  if (g.owner === 'closed' && youngest >= CLOSED_MIN_AGE_MS) why = 'its agent is closed'
  else if (youngest >= COPY_MAX_AGE_MS) why = 'older than a day and not in use'
  else return keep(g, 'recent')
  return {
    dir: g.dir,
    remove: g.files.map((f) => f.name),
    removeDir: g.foreign === 0,
    bytes: g.files.reduce((n, f) => n + f.bytes, 0),
    why,
    keep: false
  }
}

/** "12.3 GB", "840 MB". */
export function sizeWords(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`
  return `${bytes} B`
}

/* ---- Xcode DerivedData of agent folders that are gone ---- */

/** `<Project>-<28 letters>`: Xcode's own folder names. Anything else is not ours to touch. */
export const DERIVED_NAME = /^[A-Za-z0-9_.-]+-[a-z]{28}$/

export interface DerivedFolder {
  name: string
  /** The workspace or project Xcode built (info.plist), or null when unreadable. */
  workspace: string | null
  /** Does that path still exist? */
  exists: boolean
  ageMs: number
  bytes: number
  /** A running process names this folder (xcodebuild, a build tool). */
  inUse: boolean
}

/** Only builds of an agent's own copy (`…/.worktrees/<copy>/…`) whose copy is gone, untouched for a day. */
export function derivedOrphan(d: DerivedFolder): { remove: boolean; why: string } {
  if (!DERIVED_NAME.test(d.name)) return { remove: false, why: 'not an Xcode folder name' }
  if (!d.workspace) return { remove: false, why: 'cannot tell what it built' }
  if (!/\/\.worktrees\/[^/]+\//.test(d.workspace))
    return { remove: false, why: 'not an agent copy' }
  if (d.exists) return { remove: false, why: 'its folder still exists' }
  if (d.inUse) return { remove: false, why: 'in use' }
  if (d.ageMs < COPY_MAX_AGE_MS) return { remove: false, why: 'recent' }
  return { remove: true, why: 'the agent copy it built is gone' }
}
