import { execFile } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { isAbsolute, join } from 'path'
import { fastForwardDecision } from '../shared/conductor-cleanup'
import { isRepoSet, setMembers } from './repo-set'
import { inWorktree } from '../shared/worktree-path'

/**
 * A chat keeps its copy (worktree) between messages: the folder cleanup no longer takes an open
 * Done agent's folder (`folderTakes`), so a follow-up lands in the same warm folder (dependencies
 * linked, caches and DerivedData built) instead of a fresh cold one. Kept for days, though, it falls
 * behind main. So before a message goes to it: when the copy is clean, on a branch, and every commit
 * of that branch is already in the up-to-date main, it is fast-forwarded to main (`git merge
 * --ff-only`, never a rebase, a merge commit or a force). Anything else is left exactly as it is.
 * Best-effort and bounded: a slow fetch or any git error only skips the step.
 */

const FETCH_TIMEOUT_MS = 5_000
/** One fetch per repo in this long at most (session-git fetches every few minutes as well). */
const FETCH_EVERY_MS = 2 * 60_000
const fetchedAt = new Map<string, number>()

function git(
  cwd: string,
  args: string[],
  timeout = 10_000
): Promise<{ code: number | null; out: string }> {
  return new Promise((res) =>
    execFile(
      'git',
      args,
      {
        cwd,
        timeout,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
      },
      (err, stdout) =>
        res({
          code: err
            ? typeof (err as { code?: unknown }).code === 'number'
              ? (err as { code: number }).code
              : null
            : 0,
          out: String(stdout ?? '')
        })
    )
  )
}

/** The up-to-date main for a worktree: origin's default branch when there is a remote, else the
 *  branch the copy was cut from (its recorded base), else main / master. */
async function mainRef(wt: string): Promise<string | null> {
  const head = await git(wt, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  const candidates = [
    head.code === 0 ? head.out.trim() : '',
    'origin/main',
    'origin/master'
  ].filter(Boolean)
  for (const r of candidates)
    if ((await git(wt, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`])).code === 0) return r
  const gd = await git(wt, ['rev-parse', '--git-dir'])
  if (gd.code === 0) {
    try {
      const dir = gd.out.trim()
      const base = readFileSync(
        join(isAbsolute(dir) ? dir : join(wt, dir), 'superagent-base'),
        'utf8'
      ).trim()
      if (
        base &&
        (await git(wt, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])).code === 0
      )
        return base
    } catch {
      // no recorded base
    }
  }
  for (const r of ['main', 'master'])
    if ((await git(wt, ['rev-parse', '--verify', '--quiet', `refs/heads/${r}`])).code === 0)
      return r
  return null
}

export type RefreshResult = { path: string; result: 'ff' | 'current' | 'keep'; to?: string }

/** Fast-forward one worktree to the up-to-date main when that loses nothing. */
export async function refreshWorktree(
  wt: string,
  opts: { fetch?: boolean; now?: number } = {}
): Promise<RefreshResult> {
  const keep: RefreshResult = { path: wt, result: 'keep' }
  const status = await git(wt, ['status', '--porcelain'])
  const dirty = status.code === 0 ? status.out.trim() !== '' : null
  const onBranch = (await git(wt, ['symbolic-ref', '--quiet', 'HEAD'])).code === 0
  if (dirty !== false || !onBranch) return keep
  const ref = await mainRef(wt)
  if (!ref) return keep
  if (opts.fetch !== false && ref.startsWith('origin/')) {
    const common = (await git(wt, ['rev-parse', '--git-common-dir'])).out.trim() || wt
    const now = opts.now ?? Date.now()
    if (now - (fetchedAt.get(common) ?? 0) >= FETCH_EVERY_MS) {
      fetchedAt.set(common, now)
      await git(wt, ['fetch', '--quiet', 'origin', ref.slice('origin/'.length)], FETCH_TIMEOUT_MS)
    }
  }
  const [head, main] = await Promise.all([
    git(wt, ['rev-parse', 'HEAD']),
    git(wt, ['rev-parse', `${ref}^{commit}`])
  ])
  if (head.code !== 0 || main.code !== 0) return keep
  const anc = await git(wt, ['merge-base', '--is-ancestor', 'HEAD', ref])
  const decision = fastForwardDecision({
    dirty,
    onBranch,
    headInMain: anc.code === 0 ? true : anc.code === 1 ? false : null,
    current: head.out.trim() === main.out.trim()
  })
  if (decision !== 'ff') return { path: wt, result: decision }
  const ff = await git(wt, ['merge', '--ff-only', '--quiet', ref])
  return ff.code === 0 ? { path: wt, result: 'ff', to: ref } : keep
}

/**
 * Before a message goes to a chat whose copy is kept: bring each of its worktrees up to date when
 * safe (a folder of repos: each repo it has cut). Never throws.
 */
export async function refreshKeptCopy(
  cwd: string | null | undefined,
  opts: { fetch?: boolean } = {}
): Promise<RefreshResult[]> {
  try {
    if (!cwd || !inWorktree(cwd) || !existsSync(cwd)) return []
    const targets = isRepoSet(cwd) ? setMembers(cwd).map((m) => m.path) : [cwd]
    // Side by side: the message waits for this, and one slow fetch after another took up to 43 s in a
    // folder of many repos (2026-12-14).
    return await Promise.all(targets.map((t) => refreshWorktree(t, opts)))
  } catch {
    return []
  }
}
