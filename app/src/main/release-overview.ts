/**
 * Reads, from git, what each of a project's repositories has on main that no release holds yet
 * (shared/release-overview.ts says it). Desktop-style repos release by version tag; the iOS repo by
 * its "build N for TestFlight" commit. A repo with neither is not reported. Read-only, in the
 * background, cached: it runs in front of every message to Main and must never hold one up.
 */
import { execFile } from 'child_process'
import { isBookkeeping, sinceWord, type RepoUnreleased } from '../shared/release-overview'
import { projectRepos } from './ship-facts'

const READ_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }

function git(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      { encoding: 'utf8', timeout: 8000, maxBuffer: 2 << 20, env: READ_ENV },
      (err, out) => resolve(err ? null : out)
    )
  })
}

async function baseOf(repo: string): Promise<string | null> {
  for (const b of ['origin/main', 'origin/master', 'main', 'master'])
    if ((await git(repo, ['rev-parse', '--verify', '-q', b])) !== null) return b
  return null
}

/** `<sha>\t<unix time>\t<subject>` lines → rows, bookkeeping dropped. */
export function parseLog(out: string): { subjects: string[]; newestAt?: number } {
  const subjects: string[] = []
  let newestAt: number | undefined
  for (const line of out.split('\n')) {
    if (!line.trim()) continue
    const [, ct, ...rest] = line.split('\t')
    const subject = rest.join('\t')
    if (!subject || isBookkeeping(subject)) continue
    subjects.push(subject)
    const t = Number(ct) * 1000
    if (Number.isFinite(t) && (newestAt === undefined || t > newestAt)) newestAt = t
  }
  return { subjects, newestAt }
}

/** One repository: what main holds past its last release. Null when it has no release marker. */
export async function readRepoUnreleased(repo: string, name: string): Promise<RepoUnreleased | null> {
  const base = await baseOf(repo)
  if (!base) return null
  const fmt = ['log', '--no-merges', '--format=%H%x09%ct%x09%s']
  // iOS: the newest TestFlight build commit.
  const tf = await git(repo, ['log', base, '-1', '--format=%H%x09%s', '-E', '--grep=build [0-9]+ for (TestFlight|App Store)'])
  const m = tf ? /^(\w+)\t.*\bbuild (\d+) for (?:TestFlight|App Store)/i.exec(tf.trim()) : null
  if (m) {
    const out = await git(repo, [...fmt, `${m[1]}..${base}`])
    if (out === null) return null
    const { subjects, newestAt } = parseLog(out)
    return { repo: name, since: `TestFlight ${m[2]}`, kind: 'testflight', count: subjects.length, subjects, newestAt }
  }
  // Desktop and others: the newest version tag that is on main.
  const tags =
    (await git(repo, ['tag', '--list', '--merged', base, '--sort=-creatordate']))
      ?.split('\n')
      .filter((t) => /^v?\d+\.\d+/.test(t)) ?? []
  if (!tags.length) return null
  const out = await git(repo, [...fmt, `${tags[0]}..${base}`])
  if (out === null) return null
  const { subjects, newestAt } = parseLog(out)
  return { repo: name, since: sinceWord(tags[0]), kind: 'tag', count: subjects.length, subjects, newestAt }
}

const cache = new Map<string, { at: number; rows: RepoUnreleased[] }>()
const running = new Set<string>()
const MAX_AGE = 5 * 60_000

/** The last answer for a project (empty until the first read finishes). */
export function unreleasedOf(projectPath: string): RepoUnreleased[] {
  return cache.get(projectPath)?.rows ?? []
}

/** Refresh in the background when missing or older than five minutes. */
export function refreshUnreleased(projectPath: string | null | undefined, force = false): void {
  if (!projectPath || running.has(projectPath)) return
  const c = cache.get(projectPath)
  if (!force && c && Date.now() - c.at < MAX_AGE) return
  running.add(projectPath)
  void (async () => {
    const rows: RepoUnreleased[] = []
    for (const repo of projectRepos(projectPath)) {
      const r = await readRepoUnreleased(repo, repo.split('/').pop() ?? repo)
      if (r && r.count > 0) rows.push(r)
    }
    cache.set(projectPath, { at: Date.now(), rows })
  })()
    .catch(() => undefined)
    .finally(() => running.delete(projectPath))
}

/** Tests. */
export function resetUnreleasedCache(): void {
  cache.clear()
  running.clear()
}
