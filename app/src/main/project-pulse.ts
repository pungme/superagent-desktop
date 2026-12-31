import { execFile } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** A project's git repositories: itself, or the folders right in it. */
export function reposOf(path: string): string[] {
  if (existsSync(join(path, '.git'))) return [path]
  try {
    return readdirSync(path)
      .filter((d) => !d.startsWith('.') && d !== 'node_modules' && existsSync(join(path, d, '.git')))
      .slice(0, 12)
      .map((d) => join(path, d))
  } catch {
    return []
  }
}
const count = (repo: string): Promise<number> =>
  new Promise((done) =>
    execFile('git', ['-C', repo, 'rev-list', '--count', '--no-merges', '--since=7.days', 'HEAD'], { timeout: 4000 }, (e, out) => done(e ? 0 : Number(out) || 0))
  )

const kept = new Map<string, { at: number; n: Promise<number> }>()
/** How many changes were committed in each project in the last seven days: what an app offers it with. Reads git only. */
export async function changesThisWeek(paths: string[], now = Date.now()): Promise<Record<string, number>> {
  const all = await Promise.all(
    paths.slice(0, 40).map(async (p): Promise<[string, number]> => {
      let have = kept.get(p)
      if (!have || now - have.at > 60_000) {
        have = { at: now, n: Promise.all(reposOf(p).map(count)).then((ns) => ns.reduce((a, b) => a + b, 0)) }
        kept.set(p, have)
      }
      return [p, await have.n]
    })
  )
  return Object.fromEntries(all)
}
