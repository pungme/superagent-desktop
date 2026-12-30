/**
 * Where an agent's work stands in git, for strict Done (shared/conductor-state.ts) and its label
 * (shared/ship-label.ts): is every repository it changed on the up-to-date main, and which release
 * holds it. No Electron and no store: the caller hands in the folders and the report, and reads the
 * answer back synchronously from the cache (`shipOf`); a refresh runs in the background.
 *
 * Its repositories: its own folder when that is a git checkout, else the checkouts inside its folder
 * (a multi-repo project's copy: one worktree per repository it changed). Its commits: the HEAD of
 * each of those, plus the commit ids its report names, looked up in the project's repositories (an
 * agent whose folder was cleaned up after landing still says "pushed as dc922103").
 */
import { execGit } from './git-read'
import { existsSync, lstatSync, readdirSync } from 'fs'
import { basename, dirname, join, resolve } from 'path'
import { buildWord } from '../shared/testflight-build'
import { buildHolding, readTestflightBuilds } from './testflight-builds'
import { commitIdsIn, shipWords, type RepoShip } from '../shared/ship-label'

const READ_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }

function git(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execGit(
      'git',
      ['-C', cwd, ...args],
      { timeout: 8000, maxBuffer: 2 << 20, env: READ_ENV },
      (err, out) => resolve(err ? null : out)
    )
  })
}

export interface ShipFacts {
  /** Commits of its own checkouts not on main (squash-aware count from session-git, summed). */
  unmerged: number
  /** What keeps it off main, by repo and commit: "iOS: 1 commit off main (a1b2c3d Bump build 243)". */
  offMain?: string
  /** "in beta.87", "ships next beta", "live"; absent when unknown. */
  words?: string
  at: number
}

export interface ShipInput {
  /** Its folder (null: none, e.g. cleaned up after landing). */
  cwd: string | null
  /** The project's folder: its repositories are where report commit ids are looked up. */
  projectPath: string | null
  /** Its latest report. */
  reply: string
  /** Squash-aware unmerged count of one checkout (session-git's cache); undefined when unknown. */
  unmergedOf: (repo: string) => number | undefined
}

function isRepo(dir: string): boolean {
  return existsSync(join(dir, '.git'))
}

/** The checkouts an agent works in: its folder, or its folder's own (not linked) checkouts. */
export function ownRepos(cwd: string | null): string[] {
  if (!cwd || !existsSync(cwd)) return []
  if (isRepo(cwd)) return [cwd]
  try {
    return readdirSync(cwd)
      .map((n) => join(cwd, n))
      .filter((p) => {
        try {
          return !lstatSync(p).isSymbolicLink() && lstatSync(p).isDirectory() && isRepo(p)
        } catch {
          return false
        }
      })
  } catch {
    return []
  }
}

/** The project's repositories (links followed): where a commit id from a report may live. */
export function projectRepos(projectPath: string | null): string[] {
  if (!projectPath || !existsSync(projectPath)) return []
  if (isRepo(projectPath)) return [projectPath]
  try {
    return readdirSync(projectPath)
      .map((n) => join(projectPath, n))
      .filter((p) => {
        try {
          return isRepo(p)
        } catch {
          return false
        }
      })
  } catch {
    return []
  }
}

async function baseOf(repo: string): Promise<string | null> {
  for (const b of ['origin/main', 'origin/master', 'main', 'master'])
    if ((await git(repo, ['rev-parse', '--verify', '-q', b])) !== null) return b
  return null
}

const ancestor = async (repo: string, a: string, b: string): Promise<boolean> =>
  (await git(repo, ['merge-base', '--is-ancestor', a, b])) !== null

/** Where one commit of one repository stands. */
async function repoShip(repo: string, sha: string, knownOnMain?: boolean): Promise<RepoShip> {
  const base = await baseOf(repo)
  const onMain = knownOnMain ?? (base ? await ancestor(repo, sha, base) : null)
  if (onMain !== true) return { onMain }
  const tags =
    (await git(repo, ['tag', '--list', '--sort=-creatordate']))
      ?.split('\n')
      .filter((t) => /^v?\d+\.\d+/.test(t)) ?? []
  const latestTag = tags[0] ?? null
  let tag: string | null = null
  if (latestTag && (await ancestor(repo, sha, latestTag))) tag = latestTag
  let testflight: string | null = null
  let testflightRepo = false
  if (!tag && base) {
    const builds = await readTestflightBuilds(repo, base)
    testflightRepo = builds.shipped.length > 0
    const held = await buildHolding(repo, builds, sha)
    if (held) testflight = buildWord(held)
  }
  // The website: every file it touched is under a GitHub Pages docs/ folder (docs/CNAME).
  let webOnly = false
  if (existsSync(join(repo, 'docs', 'CNAME'))) {
    const files =
      (await git(repo, ['show', '--name-only', '--format=', sha]))?.split('\n').filter(Boolean) ??
      []
    webOnly = files.length > 0 && files.every((f) => f.startsWith('docs/'))
  }
  return { onMain, tag, latestTag, testflight, testflightRepo, webOnly }
}

/** A repository's own name (not its worktree folder's): "superagent-ios", "wepush-backend". */
async function repoName(repo: string): Promise<string> {
  const common = (await git(repo, ['rev-parse', '--git-common-dir']))?.trim()
  if (common) {
    const abs = resolve(repo, common)
    if (basename(abs) === '.git') return basename(dirname(abs))
  }
  return basename(repo)
}

/** "iOS: 1 commit off main (a1b2c3d Bump build 243)": the repo and the commits that keep it off main. */
export async function offMainWords(repo: string, n: number): Promise<string> {
  const name = await repoName(repo)
  const base = await baseOf(repo)
  const log = base
    ? ((await git(repo, ['log', '--no-merges', '--format=%h %s', '-n2', `${base}..HEAD`])) ?? '')
        .split('\n')
        .filter(Boolean)
        .map((l) => (l.length > 60 ? l.slice(0, 59) + '…' : l))
    : []
  return `${name}: ${n} commit${n === 1 ? '' : 's'} off main${log.length ? ` (${log.join('; ')}${n > log.length ? '; …' : ''})` : ''}`
}

/** Read the facts for one agent now. */
export async function readShipFacts(i: ShipInput, now = Date.now()): Promise<ShipFacts> {
  const own = ownRepos(i.cwd)
  let unmerged = 0
  const parts: RepoShip[] = []
  const off: string[] = []
  for (const repo of own) {
    const u = i.unmergedOf(repo)
    if (u != null && u > 0) {
      unmerged += u
      off.push(await offMainWords(repo, u))
      parts.push({ onMain: false })
      continue
    }
    // A checkout of its own exists only for a repository it changed (links are not checkouts), so
    // its HEAD is its work, also when the branch was fast-forwarded into main (HEAD == main).
    const head = (await git(repo, ['rev-parse', 'HEAD']))?.trim()
    if (!head) continue
    parts.push(await repoShip(repo, head, u === 0 ? true : undefined))
  }
  // Commits its report names, in the project's repositories (newest per repository).
  const ids = commitIdsIn(i.reply)
  if (ids.length) {
    const seen = new Set(own.map((r) => r))
    for (const repo of projectRepos(i.projectPath)) {
      let best: { sha: string; at: number } | null = null
      for (const id of ids) {
        const out = await git(repo, ['log', '-1', '--format=%H%x09%ct', `${id}^{commit}`, '--'])
        if (!out) continue
        const [sha, ct] = out.trim().split('\t')
        if (!best || Number(ct) > best.at) best = { sha, at: Number(ct) }
      }
      if (!best || seen.has(repo)) continue
      const r = await repoShip(repo, best.sha)
      // A named commit not on main may have landed squashed: say nothing rather than "not on main".
      if (r.onMain === true) parts.push(r)
    }
  }
  const words = unmerged > 0 ? null : shipWords(parts)
  return {
    unmerged,
    ...(off.length ? { offMain: off.join('; ') } : {}),
    ...(words ? { words } : {}),
    at: now
  }
}

/** The cache the state reads (per agent), and its background refresh. */
const cache = new Map<string, ShipFacts & { key: string }>()
const running = new Set<string>()
const MAX_AGE = 5 * 60_000

export function shipOf(chatId: string): ShipFacts | undefined {
  return cache.get(chatId)
}

/** No answer yet, or an old one. */
export function shipStale(chatId: string, now = Date.now()): boolean {
  const c = cache.get(chatId)
  return !c || now - c.at >= MAX_AGE
}

/**
 * Refresh one agent's facts in the background when they are missing, older than five minutes, or
 * its folder or report changed; `changed` is called when the answer differs.
 */
export function refreshShip(
  chatId: string,
  i: ShipInput,
  changed: () => void,
  force = false
): void {
  const key = `${i.cwd ?? ''}\n${i.reply.slice(-2000)}`
  const old = cache.get(chatId)
  if (!force && old && old.key === key && Date.now() - old.at < MAX_AGE) return
  if (running.has(chatId)) return
  running.add(chatId)
  void readShipFacts(i)
    .then((f) => {
      const before = old ? `${old.unmerged} ${old.words ?? ''} ${old.offMain ?? ''}` : null
      cache.set(chatId, { ...f, key })
      if (before !== `${f.unmerged} ${f.words ?? ''} ${f.offMain ?? ''}`) changed()
    })
    .catch(() => undefined)
    .finally(() => running.delete(chatId))
}

/** Tests: how many agents are being read right now. */
export function shipsBeingRead(): number {
  return running.size
}

/** Tests. */
export function resetShipCache(): void {
  cache.clear()
  running.clear()
}
