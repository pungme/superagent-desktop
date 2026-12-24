import { dirname, join, sep } from 'path'

/**
 * Folders agents hold: nothing inside one is cleared by the clean-up agent or offered to the person (review of
 * 2026-12-24: a build folder written to a second ago in a working agent's copy was cleared). Pure.
 */
export interface HeldChat {
  cwd: string
  closed: boolean
  /** The Conductor's state for it ("done", "waiting", …); null for an ordinary chat. */
  state: string | null
  /** Its turn runs, or it waits on a task, an approval or a build slot. */
  active: boolean
}

const inCopy = (p: string): boolean => /\/\.worktrees\/[^/]+(\/|$)/.test(p)
const under = (p: string, dir: string): boolean => p === dir || p.startsWith(dir + sep)

/**
 * An agent's own copy is held until the agent is done or closed, working this minute or not: a waiting one comes
 * back to it. A chat in the project folder itself (a Conductor's Main is there for good) holds it while active.
 */
export function heldFolders(chats: HeldChat[]): string[] {
  return chats
    .filter((c) => c.active || (inCopy(c.cwd) && !c.closed && c.state !== 'done'))
    // Reports, builds and test pages of every agent of a project share the project's `.superagent`.
    .flatMap((c) => (c.active && inCopy(c.cwd) ? [c.cwd, join(c.cwd.slice(0, c.cwd.indexOf('/.worktrees/')), '.superagent')] : [c.cwd]))
}

/** Is `path` in (or around) one of them? The project folder does not hold the copies of other agents under it. */
export function heldBy(path: string, folders: string[]): boolean {
  return folders.some((f) => {
    if (under(f, path)) return true
    if (!under(path, f)) return false
    return inCopy(f) || !under(path, f + sep + '.worktrees')
  })
}

/** What build tools call their folder. A tag alone proves nothing: anybody can leave one anywhere. */
const BUILD_NAME = /^(?:\.build(?:-[\w.-]+)?|target|\.(?:pytest|ruff|mypy)_cache)$/
export function buildFolder(path: string): boolean {
  const name = path.slice(path.lastIndexOf(sep) + 1)
  // `.worktrees/target` is somebody's copy, whatever it is called.
  return BUILD_NAME.test(name) && !dirname(path).endsWith(sep + '.worktrees')
}
