import { existsSync, lstatSync, readdirSync, rmdirSync, unlinkSync } from 'fs'
import { basename, dirname } from 'path'

/**
 * A chat's copy that holds nothing of its own: a folder directly inside a `.worktrees`, with no
 * `.git` and nothing in it but links back to the project (and Finder's .DS_Store).
 *
 * A copy of a folder of repos starts as exactly this (see repo-set.ts) and goes back to it when
 * its worktrees are removed or linked back. Its links point at the project's own files, so there
 * is no work in it to lose. Before 2026-11-30 nothing removed one once its chat was gone: a
 * user's superagent project had 142 of them.
 *
 * Fs only, no git, no Electron, no store: chat-copy, the store's chat delete and the sweep use it.
 */

/** The `<copy>.json` beside a copy (the branch its worktrees are cut on). */
export const metaOf = (path: string): string => `${path}.json`

const inWorktrees = (path: string): boolean => basename(dirname(path)) === '.worktrees'

/** Is this folder a copy with nothing in it but links? */
export function isShellFolder(path: string): boolean {
  try {
    if (!inWorktrees(path)) return false
    const st = lstatSync(path)
    if (st.isSymbolicLink() || !st.isDirectory()) return false
    for (const name of readdirSync(path)) {
      if (name === '.DS_Store') continue
      if (name === '.git') return false
      if (!lstatSync(`${path}/${name}`).isSymbolicLink()) return false
    }
    return true
  } catch {
    return false
  }
}

/**
 * Remove a shell copy and its `.json`. Every link is unlinked, never followed (what it points at
 * is the project's), and the folder itself goes with a plain rmdir: if anything that is not a
 * link appeared in it meanwhile, the rmdir fails and the folder stays. False when it was not a
 * shell or could not be removed.
 */
export function removeShellFolder(path: string): boolean {
  if (!isShellFolder(path)) return false
  try {
    for (const name of readdirSync(path)) {
      const p = `${path}/${name}`
      const st = lstatSync(p)
      if (st.isSymbolicLink() || (name === '.DS_Store' && st.isFile())) unlinkSync(p)
    }
    rmdirSync(path)
  } catch {
    return false
  }
  removeMetaOf(path)
  return true
}

/** The `.json` of a copy whose folder is gone. Only beside a `.worktrees` copy, never a link. */
export function removeMetaOf(path: string): void {
  if (!inWorktrees(path) || existsSync(path)) return
  try {
    const m = metaOf(path)
    if (lstatSync(m).isFile()) unlinkSync(m)
  } catch {
    // none
  }
}
