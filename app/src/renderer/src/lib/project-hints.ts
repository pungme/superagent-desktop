export interface LoginProject {
  id: string
  name: string
  path: string
}

/**
 * For projects that share a name: the shortest thing that tells each apart. The end of the folder's
 * path ("work/api"), a browser project's website, "Browser project" for a blank one, a number when even that is the same.
 * Projects with a name of their own get none.
 */
export function projectHints(projects: LoginProject[]): Map<string, string> {
  const byName = new Map<string, LoginProject[]>()
  for (const p of projects) {
    const k = p.name.trim().toLocaleLowerCase()
    byName.set(k, [...(byName.get(k) ?? []), p])
  }
  const hints = new Map<string, string>()
  for (const same of byName.values()) {
    if (same.length < 2) continue
    const parts = same.map((p) => p.path.split('/').filter(Boolean))
    const deepest = Math.max(...parts.map((p) => p.length))
    // Two parts at least: the last one is usually the name again.
    const end = (i: number, n: number): string => parts[i].slice(-n).join('/')
    const said = new Map<string, number>()
    same.forEach((p, i) => {
      let n = 2
      while (n < deepest && parts.some((_, j) => j !== i && end(j, n) === end(i, n))) n++
      const hint = end(i, n) || 'Browser project'
      const nth = (said.get(hint) ?? 0) + 1
      said.set(hint, nth)
      hints.set(p.id, nth > 1 ? `${hint} (${nth})` : hint)
    })
  }
  return hints
}
