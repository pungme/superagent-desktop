/**
 * The TestFlight builds a repository's main has had (rules in shared/testflight-build.ts): the one
 * reader behind "not released yet" (release-overview.ts), "in TestFlight …" on cards (ship-facts.ts)
 * and agents waiting for a build (conductor-waits.ts).
 *
 * Xcode Cloud's results come from GitHub in one `gh` call for the last hundred commits, kept per
 * main tip: never asked again once the tip itself is built, every five minutes while something may
 * still change, else hourly. Only when a caller asks, only for a repository that looks like an Apple
 * app or names TestFlight in a title. Everything here runs in the background of its callers.
 */
import { execGit } from './git-read'
import { GH_CANDIDATES } from './pr-autofix'
import { isQueued, type ArchiveRun } from '../shared/builds'
import {
  archiveState,
  testflightBuilds,
  type ArchiveState,
  type CheckRun,
  type TestflightBuild,
  type TestflightBuilds,
  type TitledCommit
} from '../shared/testflight-build'

const READ_ENV = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
  GH_PROMPT_DISABLED: '1'
}
const SOON = 5 * 60_000
const LATER = 60 * 60_000
/** How long after first seeing a tip its check may still appear. */
const FRESH = 30 * 60_000
const PAGES = 3

type Out = { out: string } | { missing: boolean }
function run(cmd: string, args: string[]): Promise<Out> {
  return new Promise((resolve) => {
    execGit(cmd, args, { timeout: 8000, maxBuffer: 4 << 20, env: READ_ENV }, (err, out) =>
      resolve(err ? { missing: err.code === 'ENOENT' } : { out })
    )
  })
}
async function git(repo: string, args: string[]): Promise<string | null> {
  const r = await run('git', ['-C', repo, ...args])
  return 'out' in r ? r.out : null
}

/** `gh` with these arguments; null when it is missing, signed out, offline or refused. */
async function realGh(args: string[]): Promise<string | null> {
  for (const bin of GH_CANDIDATES) {
    const r = await run(bin, args)
    if ('out' in r) return r.out
    if (!r.missing) return null
  }
  return null
}
let gh = realGh
/** `gh` for the Builds page too (builds.ts), so a test's stand-in answers both. */
export const askGh = (args: string[]): Promise<string | null> => gh(args)

const QUERY = `query($owner:String!,$name:String!,$tip:GitObjectID!,$after:String){
  repository(owner:$owner,name:$name){object(oid:$tip){... on Commit{history(first:100,after:$after){
    pageInfo{hasNextPage endCursor}
    nodes{oid checkSuites(first:10){nodes{app{slug} checkRuns(first:20){nodes{name status conclusion startedAt completedAt detailsUrl}}}}}
  }}}}
}`

interface RunTimes {
  startedAt?: string | null
  completedAt?: string | null
  detailsUrl?: string | null
}

interface History {
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
  nodes: {
    oid: string
    checkSuites: {
      nodes: { app: { slug: string } | null; checkRuns: { nodes: (CheckRun & RunTimes)[] } }[]
    } | null
  }[]
}

const ms = (iso?: string | null): number | undefined => (iso && Date.parse(iso)) || undefined

/** When the archive behind `state` ran, and its page. */
function archiveRun(runs: (CheckRun & RunTimes)[], state: ArchiveState): ArchiveRun | null {
  const those = runs.filter((x) => archiveState([x]) === state)
  const r = those.find((x) => !isQueued(x.status)) ?? those[0]
  if (!r) return null
  return {
    startedAt: ms(r.startedAt),
    completedAt: ms(r.completedAt),
    url: r.detailsUrl ?? undefined,
    ...(isQueued(r.status) ? { queued: true as const } : {}),
    name: r.name.split('|').pop()?.trim()
  }
}

/** Xcode Cloud's archives on the commits behind `tip`; null when GitHub could not say. */
async function askGithub(
  slug: string,
  tip: string
): Promise<{ found: Map<string, ArchiveState>; runs: Map<string, ArchiveRun> } | null> {
  const [owner, name] = slug.split('/')
  const found = new Map<string, ArchiveState>()
  const seen = new Map<string, ArchiveRun>()
  let after: string | null = null
  for (let page = 0; page < PAGES; page++) {
    const out = await gh([
      'api',
      'graphql',
      '-f',
      `query=${QUERY}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `name=${name}`,
      '-f',
      `tip=${tip}`,
      ...(after ? ['-f', `after=${after}`] : [])
    ])
    let h: History | undefined
    try {
      h = out ? JSON.parse(out).data.repository.object.history : undefined
    } catch {
      // Not the answer asked for: an unpushed tip, no access, an error page.
    }
    if (!h) return null
    for (const c of h.nodes) {
      const runs = (c.checkSuites?.nodes ?? [])
        .filter((s) => s.app?.slug === 'xcode-cloud')
        .flatMap((s) => s.checkRuns.nodes)
      const state = archiveState(runs)
      if (!state) continue
      found.set(c.oid, state)
      const run = archiveRun(runs, state)
      if (run) seen.set(c.oid, run)
    }
    // Further back only where Xcode Cloud builds and none of these came out.
    if (!found.size || [...found.values()].includes('success') || !h.pageInfo.hasNextPage) break
    after = h.pageInfo.endCursor
  }
  return { found, runs: seen }
}

export interface Asked {
  tip: string
  /** First look at this tip, and the last one. */
  since: number
  at: number
  ok: boolean
  /** What the last good answer said; kept when a later look fails, so a failed build stays failed. */
  archives: Map<string, ArchiveState>
  runs: Map<string, ArchiveRun>
}
const asked = new Map<string, Asked>()
const asking = new Map<string, Promise<Asked>>()

function stillGood(a: Asked, tip: string, now: number): boolean {
  if (!a.ok) return now - a.at < SOON
  if (a.tip !== tip) return false
  if (a.archives.get(tip) === 'success') return true
  const moving = now - a.since < FRESH || [...a.archives.values()].includes('running')
  return now - a.at < (moving ? SOON : LATER)
}

export function archivesOf(slug: string, tip: string, now: number): Promise<Asked> {
  const had = asked.get(slug)
  if (had && stillGood(had, tip, now)) return Promise.resolve(had)
  const key = `${slug}@${tip}`
  const going = asking.get(key)
  if (going) return going
  const p = askGithub(slug, tip)
    .then((said) => {
      const a: Asked = {
        tip,
        since: had?.tip === tip ? had.since : now,
        at: now,
        ok: said !== null,
        archives: said?.found ?? had?.archives ?? new Map(),
        runs: said?.runs ?? had?.runs ?? new Map()
      }
      asked.set(slug, a)
      return a
    })
    .finally(() => asking.delete(key))
  asking.set(key, p)
  return p
}

export async function githubSlug(repo: string): Promise<string | null> {
  const url = (await git(repo, ['config', '--get', 'remote.origin.url']))?.trim() ?? ''
  const m = /github\.com[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url)
  return m ? `${m[1]}/${m[2]}` : null
}

/** An Apple project at the root of the tree: the only kind Xcode Cloud builds. */
export async function looksApple(repo: string, base: string): Promise<boolean> {
  const names = (await git(repo, ['ls-tree', '--name-only', base]))?.split('\n') ?? []
  return names.some(
    (n) => n === 'ci_scripts' || n === 'project.yml' || /\.xc(?:odeproj|workspace)$/.test(n)
  )
}

export async function titledCommits(repo: string, base: string): Promise<TitledCommit[]> {
  const out = await git(repo, [
    'log',
    base,
    '-200',
    '-i',
    '-E',
    '--grep=for (TestFlight|App Store)',
    '--format=%H%x1f%ct%x1f%s%x1f%b%x1e'
  ])
  return (out ?? '').split('\x1e').flatMap((row) => {
    const [sha, ct, subject, body] = row.trim().split('\x1f')
    // The search reads whole messages; only a title names a build.
    return sha && /for (?:TestFlight|App Store)/i.test(subject ?? '')
      ? [{ sha, at: Number(ct) * 1000, subject, body }]
      : []
  })
}

/** The builds of `base` ("origin/main"), newest first; `shipped` is empty for a repository without any. */
export async function readTestflightBuilds(
  repo: string,
  base: string,
  now = Date.now()
): Promise<TestflightBuilds> {
  const titled = await titledCommits(repo, base)
  if (!titled.length && !(await looksApple(repo, base))) return { shipped: [] }
  const commits = ((await git(repo, ['log', base, '-1000', '--format=%H%x09%ct'])) ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [sha, ct] = l.split('\t')
      return { sha, at: Number(ct) * 1000 }
    })
  const slug = commits.length ? await githubSlug(repo) : null
  const a = slug ? await archivesOf(slug, commits[0].sha, now) : null
  return testflightBuilds({
    commits,
    titled,
    archives: a?.archives ?? new Map(),
    asked: a?.ok ?? false,
    now
  })
}

/** `--not` arguments that leave only what no build holds (a build on a merged side counts too). */
export function notShipped(b: TestflightBuilds): string[] {
  return b.shipped.length ? ['--not', ...b.shipped.slice(0, 50).map((s) => s.sha)] : []
}

/** The newest build that holds a commit, or null. */
export async function buildHolding(
  repo: string,
  b: TestflightBuilds,
  sha: string
): Promise<TestflightBuild | null> {
  if (!b.shipped.length) return null
  // One look settles the common "not yet"; only a commit some build holds is searched for.
  if ((await git(repo, ['rev-list', '-1', sha, ...notShipped(b)]))?.trim() !== '') return null
  for (const s of b.shipped.slice(0, 50))
    if ((await git(repo, ['merge-base', '--is-ancestor', sha, s.sha])) !== null) return s
  return null
}

/** Tests: another `gh`. */
export function setGh(fake?: (args: string[]) => Promise<string | null>): void {
  gh = fake ?? realGh
}

/** Tests: another `gh`, and nothing remembered. */
export function resetTestflightBuilds(fake?: (args: string[]) => Promise<string | null>): void {
  setGh(fake)
  asked.clear()
  asking.clear()
}
