import { execFile } from 'child_process'
import { execGit } from './git-read'
import { statSync } from 'fs'
import { basename, dirname, join, resolve } from 'path'

/**
 * What git says about a session's worktree (branch, commits not in main, files changed), kept in a
 * cache and read in the background. The Conductor's list is asked for every few seconds by several
 * windows and views; with twenty sessions, asking git for each one on the main thread froze the
 * whole app for seconds at a time (measured: 1 to 5.5 s per list). Now the list answers at once
 * from the cache, and a read that finds something new tells the windows to look again.
 */
export interface GitFacts {
  branch?: string
  /** Commits on the branch that the up-to-date main branch lacks (see "the base" below). */
  unmerged?: number
  /** Files changed against that base's merge-base, committed or not. */
  files?: string[]
  /** What the count is against: "origin/main" (preferred) or "main". */
  base?: string
  /** When origin's refs were last refreshed (ms); only when the base is a remote ref. */
  baseAt?: number
  /** The base is a remote ref that is old or of unknown age: the count may be off ("~"). */
  approx?: boolean
  /** Local main is this many commits behind origin/main (absent when not behind). */
  behind?: number
  localBase?: string
  remoteBase?: string
  /** The repository's own checkout (where Pull acts); only set with `behind`. */
  repo?: string
}

const cache = new Map<string, { at: number; facts: GitFacts; gen: number }>()
/** How often each folder was touched (touchGit); a read remembers the count it started from. */
const touched = new Map<string, number>()
const inflight = new Map<string, Promise<GitFacts>>()
/** A fact this old is read again (in the background) the next time it is wanted. */
const DEFAULT_MAX_AGE = 8_000
/** No more than this many git processes at once, however many sessions there are. */
const MAX_PARALLEL = 4
let running = 0
const waiting: (() => void)[] = []
let onUpdate: ((cwds: string[] | null) => void) | null = null
let notifyTimer: ReturnType<typeof setTimeout> | null = null
/** The folders whose facts changed in this burst; null: anything may have (a fetch, a pull). */
let changedCwds: Set<string> | null = new Set()

/**
 * Called (once the burst is over) when a read found a session that changed, with the folders that did
 * (null when it cannot say). Only their Conductors look again: telling every project on every change
 * made all 8 re-read their whole state 1.3 times a second while one project's agents worked (2026-12-16).
 */
export function setGitUpdateHandler(fn: ((cwds: string[] | null) => void) | null): void {
  onUpdate = fn
}

function notifySoon(cwd?: string): void {
  if (!onUpdate) return
  if (cwd === undefined) changedCwds = null
  else changedCwds?.add(cwd)
  if (notifyTimer) return
  notifyTimer = setTimeout(() => {
    notifyTimer = null
    const cwds = changedCwds ? [...changedCwds] : null
    changedCwds = new Set()
    onUpdate?.(cwds)
  }, 200)
}

async function slot<T>(f: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL) await new Promise<void>((res) => waiting.push(res))
  running++
  try {
    return await f()
  } finally {
    running--
    waiting.shift()?.()
  }
}

/**
 * Reads never write: with optional locks off, `git status` does not refresh the index, so a look at an
 * agent's copy neither fights the agent's own git for index.lock nor touches a file (every write there
 * wakes fseventsd, Spotlight and Finder).
 */
const READ_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
/** Git processes started, for the perf budget and Settings → Advanced. */
let spawned = 0
export function gitSpawnCount(): number {
  return spawned
}

/** `cutOff` is told when git gave no answer of its own (out of time, could not start): worth another try. */
function git(cwd: string, args: string[], timeout = 8000, cutOff?: () => void): Promise<string | null> {
  spawned++
  return new Promise((resolve) => {
    execGit(
      'git',
      ['-C', cwd, ...args],
      { timeout, maxBuffer: 4 * 1024 * 1024, env: READ_ENV },
      (err, out) => {
        if (err && typeof err.code !== 'number') cutOff?.()
        resolve(err ? null : out)
      }
    )
  })
}

// ---- the base the count is against ---------------------------------------------------------------
//
// "Unmerged" is the number of commits on the agent's branch that the project's UP-TO-DATE integration
// branch lacks. That is origin/<default> when the remote-tracking branch exists and has anything the
// local branch lacks (a local main that fell behind origin must never inflate every count: 94 commits
// behind made every branch read 36 to 94 unmerged), otherwise the local branch. A commit counts only
// when it is on the branch and in neither of the two (so a local main that is ahead of origin counts
// too). Merge commits do not count (merging main into a branch is bookkeeping).
//
// Squash and rebase merges leave the branch's commits out of main under other ids:
//  - rebase: `git cherry` marks commits whose patch is already in the base; those do not count.
//  - squash: the branch reads 0 when every file it touched already has the branch's content in the
//    base, or when the base has a commit with the same patch as the whole branch (patch-id, last 200
//    base commits, zero-context so edits next to the lines do not matter).
// Limits: a squash whose conflict resolution changed the patch, followed by other edits to the same
// files, still reads as unmerged; the number then errs high, never low. A half-rebased branch counts
// the commits that have no equal in the base.
// Files are the branch's changes against the merge-base with that base; once something is known to
// be landed, only the paths that still differ from the base are listed (plus uncommitted work).

/** The remote refs are kept fresh by a background fetch at most this often per repository. */
export const FETCH_EVERY = 10 * 60_000
/** A remote-tracking ref older than this makes the number approximate ("~"). */
export const STALE_AFTER = 30 * 60_000
/** A copy that was written to is read again, but not more often than this. */
export const TOUCH_GAP = 10_000

/** On battery, no background fetch (the count reads "~" until the Mac is plugged in or Pull is pressed). */
let onBattery: () => boolean = () => false
export function setBatteryProbe(fn: () => boolean): void {
  onBattery = fn
}
const MAX_PATHS = 300
const PATCH_LOOKBACK = 200

let fetchEnabled = !process.env.VITEST && !process.env.COVE_NO_GIT_FETCH
/** Tests switch the background fetch on for their own repositories. */
export function setGitFetchEnabled(on: boolean): void {
  fetchEnabled = on
}
const fetched = new Map<string, number>() // common dir -> when we last fetched it (ms)
const fetchTried = new Map<string, number>() // common dir -> when we last tried (ms)
const fetching = new Map<string, Promise<boolean>>()

function gitRaw(cwd: string, args: string[]): Promise<string | null> {
  return git(cwd, args)
}
function gitInRaw(cwd: string, args: string[], input: string): Promise<string | null> {
  return gitIn(cwd, args, input)
}

function gitIn(cwd: string, args: string[], input: string): Promise<string | null> {
  spawned++
  return new Promise((resolve) => {
    execGit(
      'git',
      ['-C', cwd, ...args],
      { timeout: 15_000, maxBuffer: 64 * 1024 * 1024, env: READ_ENV },
      (err, out) => resolve(err ? null : out),
      input
    )
  })
}

/** Refresh origin's refs in the background (never awaited by a read); quiet when offline. */
function fetchSoon(commonDir: string, cwd: string, force = false): void {
  if (!force && (!fetchEnabled || onBattery())) return
  const last = fetchTried.get(commonDir) ?? 0
  if (fetching.has(commonDir) || Date.now() - last < FETCH_EVERY) return
  fetchTried.set(commonDir, Date.now())
  const p = slot(
    () =>
      new Promise<boolean>((resolve) => {
        execFile(
          'git',
          ['-C', cwd, 'fetch', '--quiet', '--no-tags', '--no-auto-gc', 'origin'],
          {
            timeout: 60_000,
            env: {
              ...process.env,
              GIT_TERMINAL_PROMPT: '0',
              GIT_SSH_COMMAND:
                process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes -o ConnectTimeout=10'
            }
          },
          (err) => resolve(!err)
        )
      })
  )
    .then((ok) => {
      if (ok) {
        fetched.set(commonDir, Date.now())
        // This repository's answers may have been counted against the old refs: read them again
        // (only its own copies; the counts are kept by commit, so an unchanged origin costs nothing).
        for (const cwd of cache.keys()) if (commonDirs.get(cwd) === commonDir) touchGit(cwd)
        notifySoon()
      }
      return ok
    })
    .finally(() => fetching.delete(commonDir))
  fetching.set(commonDir, p)
}

/** Fetch now and wait (Pull, and tests). Resolves false when it could not reach the remote. */
export async function fetchNow(cwd: string): Promise<boolean> {
  const dir = await commonDirOf(cwd)
  if (!dir) return false
  fetchTried.delete(dir)
  // The person asked (Pull) or a test: fetch whatever the switches say, without touching them.
  fetchSoon(dir, cwd, true)
  return (await fetching.get(dir)) ?? false
}

/** A copy's repository does not change: asked once per folder. */
const commonDirs = new Map<string, string>()
async function commonDirOf(cwd: string): Promise<string | null> {
  const known = commonDirs.get(cwd)
  if (known) return known
  const out = await git(cwd, ['rev-parse', '--git-common-dir'])
  if (!out) return null
  const dir = resolve(cwd, out.trim())
  commonDirs.set(cwd, dir)
  return dir
}

function remoteRefsAt(commonDir: string): number | undefined {
  const own = fetched.get(commonDir)
  let seen: number | undefined
  try {
    seen = statSync(join(commonDir, 'FETCH_HEAD')).mtimeMs
  } catch {
    // never fetched
  }
  const at = Math.max(own ?? 0, seen ?? 0)
  return at || undefined
}

interface Base {
  /** What the count is against, e.g. "origin/main" or "main". */
  ref: string
  /** The commits the local and remote refs point at: the key the counts are kept by. */
  key: string
  localRef?: string
  remoteRef?: string
  /** Local branch is this many commits behind the remote one. */
  behind?: number
  /** Branch name without the remote, e.g. "main". */
  name: string
  /**
   * The project's integration branch for a branch cut from it (origin/development: main is the
   * prod snapshot, work is cut from development). A commit on it is not the agent's own work, so
   * the count leaves it out: wepush-backend read "227 commits not on main" for a branch 0-4
   * commits off development (2026-12-15, #245 / #243 / #257 sat in Waiting and Stopped for it).
   */
  integrationRef?: string
  /** origin/development's commit when the repository has one (looked at with the other refs). */
  devOid?: string
}

const integrationFor = new Map<string, boolean>()

async function findBase(cwd: string, headOid?: string): Promise<Base | null> {
  const b = await findMainBase(cwd)
  if (!b || !b.devOid) return b
  // Only for a branch cut from development: it has far fewer commits of its own against it than
  // against main (main and development may have diverged, wepush-backend: 791 and 273 apart).
  const dk = `${headOid ?? ''}|${b.key}|${b.devOid}`
  let cut = headOid ? integrationFor.get(dk) : undefined
  if (cut === undefined) {
    const [vsMain, vsDev] = await Promise.all([
      git(cwd, ['rev-list', '--count', 'HEAD', '--not', b.ref]),
      git(cwd, ['rev-list', '--count', 'HEAD', '--not', 'origin/development'])
    ])
    if (vsMain === null || vsDev === null) return b
    cut = Number(vsDev) < Number(vsMain)
    if (headOid) keep(integrationFor, dk, cut)
  }
  return cut ? { ...b, integrationRef: 'origin/development', key: `${b.key}:${b.devOid}` } : b
}

async function findMainBase(cwd: string): Promise<Base | null> {
  const refs = await git(cwd, [
    'for-each-ref',
    '--format=%(refname) %(objectname) %(symref)',
    'refs/heads/main',
    'refs/heads/master',
    'refs/remotes/origin/main',
    'refs/remotes/origin/master',
    'refs/remotes/origin/HEAD',
    'refs/remotes/origin/development'
  ])
  if (refs === null) return null
  const have = new Set<string>()
  const oid = new Map<string, string>()
  let head: string | undefined
  for (const line of refs.split('\n')) {
    const [name, id, sym] = line.split(' ')
    if (!name) continue
    if (name === 'refs/remotes/origin/HEAD') {
      if (sym?.startsWith('refs/remotes/origin/')) head = sym.slice('refs/remotes/origin/'.length)
    } else {
      have.add(name)
      if (id) oid.set(name, id)
    }
  }
  const exists = (n: string): boolean =>
    have.has(`refs/heads/${n}`) || have.has(`refs/remotes/origin/${n}`)
  const devOid = oid.get('refs/remotes/origin/development')
  const name =
    head && exists(head) ? head : exists('main') ? 'main' : exists('master') ? 'master' : null
  if (!name) return null
  const localRef = have.has(`refs/heads/${name}`) ? name : undefined
  const remoteRef = have.has(`refs/remotes/origin/${name}`) ? `origin/${name}` : undefined
  const key = `${oid.get(`refs/heads/${name}`) ?? ''}:${oid.get(`refs/remotes/origin/${name}`) ?? ''}`
  if (localRef && remoteRef) {
    let lr = aheadBehind.get(key)
    if (lr === undefined) {
      const out = await git(cwd, [
        'rev-list',
        '--left-right',
        '--count',
        `${localRef}...${remoteRef}`
      ])
      lr = out ?? '0 0'
      if (out !== null) keep(aheadBehind, key, out)
    }
    const [ahead, behind] = lr.trim().split(/\s+/).map(Number)
    // Prefer the remote unless local main alone is ahead of it (unpushed work on main).
    const useRemote = (behind || 0) > 0 || !ahead
    return {
      ref: useRemote ? remoteRef : localRef,
      key,
      localRef,
      remoteRef,
      behind: behind || 0,
      name,
      devOid
    }
  }
  return { ref: (remoteRef ?? localRef)!, key, localRef, remoteRef, name, devOid }
}

/**
 * What was counted for a branch, by commit: the same HEAD against the same main gives the same answer,
 * so a look at an agent that did not commit (the usual case) costs two git processes, not a dozen.
 */
const counts = new Map<string, { committed: string[]; counted: Counted | null }>()
const aheadBehind = new Map<string, string>()
const KEEP = 2000
function keep<V>(m: Map<string, V>, k: string, v: V): void {
  m.set(k, v)
  if (m.size > KEEP) m.delete(m.keys().next().value as string)
}

interface Counted {
  unmerged: number
  /** Paths still to land, when the commit count was reduced by an equivalent in the base. */
  landedAdjusted?: string[]
}

/**
 * The count, and whether every git call answered. Only a complete count is kept by commit: one that
 * gave up (a timeout under load, too much output) would pin a wrong number to this commit for good.
 */
async function countUnmerged(
  cwd: string,
  b: Base,
  touched: string[],
  seen: { gaveUp: boolean }
): Promise<Counted | null> {
  const git = async (c: string, args: string[]): Promise<string | null> => {
    const out = await gitRaw(c, args)
    if (out === null) seen.gaveUp = true
    return out
  }
  const gitIn = async (c: string, args: string[], input: string): Promise<string | null> => {
    const out = await gitInRaw(c, args, input)
    if (out === null) seen.gaveUp = true
    return out
  }
  const not = [b.localRef, b.remoteRef, b.integrationRef].filter((x): x is string => !!x)
  const listed = await git(cwd, ['rev-list', '--no-merges', 'HEAD', '--not', ...not])
  if (listed === null) return null
  const unmerged = new Set(listed.split('\n').filter(Boolean))
  if (!unmerged.size) return { unmerged: 0 }
  // Rebase merges: a commit whose patch the base already has does not count.
  const cherry = await git(cwd, ['cherry', b.ref, 'HEAD'])
  let remaining = unmerged
  if (cherry !== null) {
    remaining = new Set<string>()
    for (const line of cherry.split('\n'))
      if (line.startsWith('+ ') && unmerged.has(line.slice(2).trim()))
        remaining.add(line.slice(2).trim())
  }
  const rebased = remaining.size < unmerged.size
  if (!remaining.size) return { unmerged: 0, landedAdjusted: [] }
  // Squash merges: the whole branch is in the base as one commit, or its content is.
  const mb = (await git(cwd, ['merge-base', b.ref, 'HEAD']))?.trim()
  if (mb) {
    // Only screenshots and notes in .preview/ and .superagent/ are off main: no work of its own.
    const names = await git(cwd, ['diff', '--name-only', '-z', mb, 'HEAD'])
    const files = names?.split('\0').filter(Boolean) ?? []
    if (files.length > 0 && files.every((f) => /^(?:\.preview|\.superagent)\//.test(f)))
      return { unmerged: 0, landedAdjusted: [] }
    if (touched.length && touched.length <= MAX_PATHS) {
      const differs = await git(cwd, ['diff', '--name-only', b.ref, 'HEAD', '--', ...touched])
      if (differs !== null) {
        const still = differs.split('\n').filter(Boolean)
        if (!still.length) return { unmerged: 0, landedAdjusted: [] }
        if (rebased) return { unmerged: remaining.size, landedAdjusted: still }
      }
    } else if (!touched.length) return { unmerged: 0, landedAdjusted: [] }
    const mine = await git(cwd, ['diff', '-U0', mb, 'HEAD'])
    if (mine && mine.trim()) {
      const id = (await gitIn(cwd, ['patch-id', '--stable'], mine))?.split(' ')[0]
      const log = await git(cwd, [
        'log',
        '-p',
        '-U0',
        '--no-merges',
        '--format=commit %H',
        `-n${PATCH_LOOKBACK}`,
        `${mb}..${b.ref}`
      ])
      if (id && log) {
        const ids = await gitIn(cwd, ['patch-id', '--stable'], log)
        if (ids?.split('\n').some((l) => l.startsWith(id + ' ')))
          return { unmerged: 0, landedAdjusted: [] }
      }
    }
  }
  return { unmerged: remaining.size }
}

async function read(cwd: string): Promise<GitFacts> {
  const look = ['status', '--porcelain=v2', '--branch']
  let late = false
  let head = await git(cwd, look, 8000, () => (late = true))
  // A busy Mac: once more with more time. A folder git has refused gets no second look.
  if (head === null && late) head = await git(cwd, look, 30_000)
  if (head === null) return {}
  let branch: string | undefined
  let headOid = ''
  const dirty: string[] = []
  for (const line of head.split('\n')) {
    if (line.startsWith('# branch.oid ')) headOid = line.slice('# branch.oid '.length).trim()
    else if (line.startsWith('# branch.head ')) {
      const b = line.slice('# branch.head '.length).trim()
      branch = b && b !== '(detached)' ? b : undefined
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      // "1 XY sub mH mI mW hH hI path" / "2 XY … path\torig"
      const parts = line.split(' ')
      const path = parts.slice(line.startsWith('2 ') ? 9 : 8).join(' ')
      dirty.push(path.split('\t')[0])
    } else if (line.startsWith('? ')) dirty.push(line.slice(2))
  }
  const [base, commonDir] = await Promise.all([findBase(cwd, headOid && headOid !== '(initial)' ? headOid : undefined), commonDirOf(cwd)])
  if (!base) return { branch }
  if (base.remoteRef && commonDir) fetchSoon(commonDir, cwd)
  const countKey =
    headOid && headOid !== '(initial)' ? `${commonDir}|${headOid}|${base.ref}|${base.key}` : ''
  let known = countKey ? counts.get(countKey) : undefined
  if (!known) {
    const diff = await git(cwd, ['diff', '--name-only', `${base.integrationRef ?? base.ref}...HEAD`])
    const committedNow = (diff ?? '').split('\n').filter(Boolean)
    const seen = { gaveUp: false }
    known = {
      committed: committedNow,
      counted: diff === null ? null : await countUnmerged(cwd, base, committedNow, seen)
    }
    if (countKey && diff !== null && !seen.gaveUp) keep(counts, countKey, known)
  }
  const { committed, counted } = known
  const files = counted?.landedAdjusted ?? committed
  const baseAt = base.remoteRef && commonDir ? remoteRefsAt(commonDir) : undefined
  const usesRemote = base.ref === base.remoteRef
  const facts: GitFacts = {
    branch,
    unmerged: counted ? counted.unmerged : undefined,
    files: [...new Set([...files, ...dirty])].sort(),
    base: base.ref
  }
  if (usesRemote) {
    facts.baseAt = baseAt
    if (!baseAt || Date.now() - baseAt > STALE_AFTER) facts.approx = true
  }
  if (base.behind && base.localRef && base.remoteRef) {
    facts.behind = base.behind
    facts.localBase = base.localRef
    facts.remoteBase = base.remoteRef
    if (commonDir && basename(commonDir) === '.git') facts.repo = dirname(commonDir)
  }
  return facts
}

/**
 * Whether a read says anything new. `baseAt` is FETCH_HEAD's time: any agent's `git fetch` in the shared
 * repository moves it, and counting that as a change woke every Conductor on every fetch.
 */
const same = (a: GitFacts, b: GitFacts): boolean =>
  JSON.stringify({ ...a, baseAt: undefined }) === JSON.stringify({ ...b, baseAt: undefined })

/** Read now (waiting for git), cache the answer, and say so if it differs from what was cached. */
export function freshGit(cwd: string): Promise<GitFacts> {
  const running = inflight.get(cwd)
  if (running) return running
  // What it was touched up to when the read began: a touch during the read is still pending after.
  const gen = touched.get(cwd) ?? 0
  const p = slot(() => read(cwd))
    .then((facts) => {
      const before = cache.get(cwd)?.facts
      cache.set(cwd, { at: Date.now(), facts, gen })
      if (!before || !same(before, facts)) notifySoon(cwd)
      return facts
    })
    .finally(() => inflight.delete(cwd))
  inflight.set(cwd, p)
  return p
}

/** What is known right now, at once. A missing or stale entry is read in the background. */
export function cachedGit(cwd: string | null, maxAge = DEFAULT_MAX_AGE): GitFacts {
  if (!cwd) return {}
  const hit = cache.get(cwd)
  const age = hit ? Date.now() - hit.at : Infinity
  const pending = hit ? (touched.get(cwd) ?? 0) > hit.gen : false
  if (!hit || age > maxAge || (pending && age > TOUCH_GAP)) void freshGit(cwd)
  return hit?.facts ?? {}
}

/**
 * Something in this copy changed (its agent wrote a file, ran a command or ended a turn): the next
 * look reads it again, at most every TOUCH_GAP. Nothing is read now; nobody may be looking.
 */
export function touchGit(cwd: string | null | undefined): void {
  if (!cwd) return
  touched.set(cwd, (touched.get(cwd) ?? 0) + 1)
}

/** Forget what is cached (a session closed, or its folder went). */
export function forgetGit(cwd?: string): void {
  if (cwd) {
    cache.delete(cwd)
    commonDirs.delete(cwd)
    touched.delete(cwd)
  } else {
    cache.clear()
    commonDirs.clear()
    touched.clear()
    counts.clear()
    aheadBehind.clear()
    integrationFor.clear()
  }
}

/**
 * Bring the local main up to origin/main, only when it can be a fast-forward. Fetches first. Never
 * called by itself: the person asks (the "main is N behind" note's Pull button).
 */
/** Why git would not move main forward, in words. Nothing was changed: it is a fast-forward or nothing. */
export function pullProblem(said: string, name: string): string {
  if (/non-fast-forward|not possible to fast-forward|diverg/i.test(said))
    return `${name} on this Mac has commits of its own, so it cannot simply move forward. Nothing was changed. Ask an agent to merge the two.`
  const untracked = /untracked working tree files would be overwritten[^\n]*\n((?:\t[^\n]*\n?)+)/i.exec(said)
  if (untracked) {
    const files = untracked[1].split('\n').map((l) => l.trim()).filter(Boolean)
    const named = files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '')
    return `The pull would replace files in the project folder that git does not keep there (${named}). Nothing was changed. Move or rename them first.`
  }
  if (/would be overwritten|unmerged files|not concluded your merge|you have unstaged/i.test(said))
    return `Files in the project folder have changes that are not committed, and the pull would touch them. Nothing was changed. Commit them first.`
  if (/refusing to fetch into|checked out at/i.test(said))
    return `${name} is open in another folder, so it cannot be moved from here. Nothing was changed.`
  if (/index\.lock|another git process/i.test(said))
    return 'Another git command is working in this project. Try again in a moment.'
  return said.split('\n').find((l) => /^(error|fatal):/.test(l)) ?? said.split('\n')[0]
}

export async function pullMain(
  repo: string,
  name: string,
  /** Why not now, in words; asked once the fetch is in, right before any file changes. */
  notNow: () => string | null = () => null
): Promise<{ ok: true } | { ok: false; error: string }> {
  await fetchNow(repo)
  const upstream = `origin/${name}`
  const cur = (await git(repo, ['symbolic-ref', '--short', '-q', 'HEAD']))?.trim()
  const held = notNow()
  if (held) return { ok: false, error: held }
  const out = await new Promise<string | null>((res) =>
    execFile(
      'git',
      [
        '-C',
        repo,
        // An ignored file here that main keeps now (a local .env) is refused, never replaced.
        ...(cur === name ? ['merge', '--ff-only', '--no-overwrite-ignore', upstream] : ['fetch', '.', `${upstream}:${name}`])
      ],
      { timeout: 30_000, encoding: 'utf8' },
      (err, _o, e) => res(err ? pullProblem(String(e || err.message), name) : null)
    )
  )
  if (out !== null) return { ok: false, error: out }
  forgetGit()
  notifySoon()
  return { ok: true }
}

/**
 * The newest `n` commits on a folder's branch that `base` lacks (merges left out), for an expanded
 * agent card: what is not on main yet, in words. Read on demand only; [] when git says nothing.
 */
export async function unmergedCommits(
  cwd: string,
  base: string,
  n: number
): Promise<{ sha: string; subject: string; at: number }[]> {
  const out = await git(cwd, [
    'log',
    '--no-merges',
    `-n${Math.max(1, Math.min(n, 20))}`,
    '--format=%h%x09%ct%x09%s',
    'HEAD',
    '--not',
    base
  ])
  if (!out) return []
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [sha, ct, ...rest] = l.split('\t')
      return { sha, at: Number(ct) * 1000, subject: rest.join('\t') }
    })
}

/**
 * Its newest commit and whether it is on `base` (the up-to-date main): what the Conductor checks
 * before it says something is done (conductor_verify). Null when git says nothing.
 */
export async function headOnBase(
  cwd: string,
  base: string
): Promise<{ sha: string; subject: string; at: number; onBase: boolean } | null> {
  const out = await git(cwd, ['log', '-1', '--format=%h%x09%ct%x09%s', 'HEAD'])
  if (!out) return null
  const [sha, ct, ...rest] = out.trim().split('\t')
  // Exit 0 (an empty answer) when HEAD is in base; a squash or rebase merge is caught by the
  // caller's unmerged count, which reads those as 0.
  const onBase = (await git(cwd, ['merge-base', '--is-ancestor', 'HEAD', base])) !== null
  return { sha, at: Number(ct) * 1000, subject: rest.join('\t'), onBase }
}

/**
 * What a session's own branch changed, commit by commit (merges left out), plus its uncommitted
 * files. A commit is keyed by author time and subject, so the same commit in two branches (both
 * merged origin/screener, a rebase, a cherry-pick) has one key: the combined check uses that to
 * tell "both agents wrote it" from "both carry somebody else's commit" (MOFF 2026-12-02).
 */
export interface OwnEdits {
  commits: { key: string; files: string[] }[]
  dirty: string[]
}

export async function ownEdits(cwd: string): Promise<OwnEdits | null> {
  const status = await git(cwd, ['status', '--porcelain=v2'])
  if (status === null) return null
  const dirty: string[] = []
  for (const line of status.split('\n')) {
    if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const parts = line.split(' ')
      dirty.push(
        parts
          .slice(line.startsWith('2 ') ? 9 : 8)
          .join(' ')
          .split('\t')[0]
      )
    } else if (line.startsWith('? ')) dirty.push(line.slice(2))
  }
  const base = await findBase(cwd)
  if (!base) return { commits: [], dirty }
  const log = await git(cwd, [
    'log',
    '--no-merges',
    '--format=%x01%at %ae %s',
    '--name-only',
    `${base.ref}..HEAD`
  ])
  const commits: OwnEdits['commits'] = []
  for (const block of (log ?? '').split('\x01')) {
    const [key, ...rest] = block.split('\n')
    if (!key?.trim()) continue
    commits.push({ key: key.trim(), files: rest.map((l) => l.trim()).filter(Boolean) })
  }
  return { commits, dirty }
}
