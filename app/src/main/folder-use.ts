import type Database from 'better-sqlite3'
import { realpathSync } from 'fs'
import { basename, dirname, parse } from 'path'
import { inWorktree } from '../shared/worktree-path'
import type { FolderUse } from '../shared/folder-stays'
import { within } from './companion/chat-folders'

/**
 * The one answer to "may this folder be removed?": not while any other chat works in it, in a folder
 * inside it or in one above it. Every chat counts, open, closed, archived or incognito. Asked right before
 * each removal (chat-copy.ts removeCopy) and by whoever has to say beforehand what a delete will do.
 * When it cannot tell, the answer is 'unknown' and the folder stays.
 */

/** The folder as the disk spells it (links, capitals, slashes). Throws when the Mac may not look. */
function onDisk(path: string, seen?: Map<string, string>): string {
  const known = seen?.get(path)
  if (known !== undefined) return known
  let out: string
  try {
    out = realpathSync.native(path)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    const up = dirname(path)
    // Not there (any more): its nearest folder that is. Anything else is not an answer.
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e
    // Not even its root (a Windows drive or share that is gone): as written, it is no folder that is there.
    out = up === path ? path : onDisk(up, seen) + path.slice(up.length).replace(/[\\/]+$/, '')
  }
  seen?.set(path, out)
  return out
}

/** One line in the log for each chat and path: one of these keeps every folder, and nobody would know why. */
const logged = new Set<string>()
function logUnsure(who: string, path: string, e: unknown): void {
  const key = `${who} ${path}`
  if (logged.has(key)) return
  logged.add(key)
  const why = (e as NodeJS.ErrnoException)?.code ?? String(e)
  console.log(`[folder-use] folders are kept, cannot read ${path} (${who}): ${why}`)
}

/**
 * A path on a drive that is gone (a Windows letter or share, a Mac's /Volumes/<name>) may be another name of this folder: a drive letter mapped to a
 * share that is still there. When it names a folder like this copy's, that is not "nobody works here".
 */
function mayBeSame(at: string, target: string): boolean {
  const name = /[\\/]\.worktrees[\\/]([^\\/]+)/i.exec(target)?.[1] ?? basename(target)
  if (!at.toLowerCase().split(/[\\/]/).includes(name.toLowerCase())) return false
  try {
    // A Mac's root is always there: its drives are the folders in /Volumes.
    realpathSync.native(/^\/Volumes\/[^/]+/i.exec(at)?.[0] ?? parse(at).root)
    return false
  } catch {
    return true
  }
}

interface Row {
  title: string | null
  incognito: number | null
  cwd: string | null
  project: string | null
}

export function folderUse(
  db: Database.Database,
  folder: string,
  /** The chats being deleted (or whose folder this is): they do not hold it. */
  leaving: readonly string[] = [],
  /** Paths looked up before, for one pass over many folders. Never for the look right before a removal. */
  seen?: Map<string, string>
): FolderUse {
  try {
    const target = onDisk(folder, seen)
    const rows = db
      .prepare(
        `SELECT c.id, c.title, c.incognito, c.cwd, w.path AS project
           FROM chats c LEFT JOIN workspaces w ON w.id = c.workspaceId`
      )
      .all() as (Row & { id: string })[]
    const paths = seen ?? new Map<string, string>()
    let unsure = false
    for (const r of rows) {
      const own = r.cwd || null
      // Without a folder of its own a chat works in the project's.
      const at = own ?? r.project
      if (!at || leaving.includes(r.id)) continue
      let here: string
      try {
        here = onDisk(at, paths)
      } catch (e) {
        logUnsure(`chat ${r.id}`, at, e)
        unsure = true
        continue
      }
      // The project's own folder is above all its copies, and apart from them.
      const above = own ? within(here, target) : null
      if (
        within(target, here) !== null ||
        (above !== null && !inWorktree(`/${above}/`.replace(/\\/g, '/')))
      )
        return {
          state: 'used',
          title: r.incognito === 1 ? 'An incognito chat' : r.title || 'New chat'
        }
      if (mayBeSame(at, target)) {
        logUnsure(`chat ${r.id}`, at, 'its drive is gone, and it may be the same folder')
        unsure = true
      }
    }
    return unsure ? { state: 'unknown' } : { state: 'free' }
  } catch (e) {
    logUnsure('the folder itself', folder, e)
    return { state: 'unknown' }
  }
}
