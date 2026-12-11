/**
 * Where an agent's own copy sits: <project>/.worktrees/<slug>. Paths use `/` on the Mac and `\` on
 * Windows, so every check for "is this a copy, and of which project" goes through here.
 */
const SEP = /[\\/]\.worktrees[\\/]/

/** True for a path inside some project's `.worktrees` folder. */
export const inWorktree = (p: string | null | undefined): boolean => !!p && SEP.test(p)

/** The project a copy belongs to (the part before `.worktrees`); the path itself when it is no copy. */
export function worktreeProject(p: string): string {
  const m = SEP.exec(p)
  return m ? p.slice(0, m.index) : p
}

/** What follows `.worktrees/` (the copy's slug and anything below it); undefined when it is no copy. */
export function worktreeRest(p: string): string | undefined {
  const m = SEP.exec(p)
  return m ? p.slice(m.index + m[0].length) : undefined
}

/** The copy's own folder, <project>/.worktrees/<slug>, for any path inside it; null when it is no copy. */
export function worktreeRoot(p: string): string | null {
  const m = SEP.exec(p)
  if (!m) return null
  const rest = p.slice(m.index + m[0].length).split(/[\\/]/)[0]
  return p.slice(0, m.index + m[0].length) + rest
}
