import { execFile } from 'child_process'
import { readFile } from 'fs/promises'
import { isAbsolute, join } from 'path'
import { trackChild } from './cleanup-children'

/**
 * Did an agent make commits in its copy, or does the copy only stand on commits somebody else made?
 *
 * 2026-12-25 ("it all says problem found"): a reviewer's copy is cut on its author's branch, so the
 * author's commits are off main there too. Once the author's work was squashed into main they stayed off
 * main for good, and ten finished reviewers that had written nothing could never close.
 *
 * Read from git's own record of the copy (the reflog of its HEAD and of its branch): where it was cut,
 * every commit made in it, every place it was moved to. Whatever that record cannot show for certain (it
 * is missing, trimmed or has a gap, or it stands on commits no other branch holds) counts as own work:
 * the agent then stays open, as before. Reads only.
 */

const ZERO = /^0+$/

interface Entry {
  from: string
  to: string
  what: string
}

function git(cwd: string, args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((res) =>
    trackChild(
      execFile(
        'git',
        ['-C', cwd, ...args],
        {
          encoding: 'utf8',
          timeout: 30_000,
          maxBuffer: 16 * 1024 * 1024,
          env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
        },
        (err, out) =>
          res({ code: err ? (typeof err.code === 'number' ? err.code : null) : 0, out: (out ?? '').trim() })
      )
    )
  )
}

/** A reflog as written, oldest first; null when there is none, or it is not whole from its creation on. */
async function wholeLog(path: string, ref: string): Promise<Entry[] | null> {
  const where = await git(path, ['rev-parse', '--git-path', `logs/${ref}`])
  if (where.code !== 0 || !where.out) return null
  const raw = await readFile(isAbsolute(where.out) ? where.out : join(path, where.out), 'utf8').catch(
    () => null
  )
  const out: Entry[] = []
  for (const line of (raw ?? '').split('\n').filter(Boolean)) {
    const m = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) [^\t]*(?:\t(.*))?$/.exec(line)
    if (!m) return null
    out.push({ from: m[1], to: m[2], what: m[3] ?? '' })
  }
  if (!out.length || !ZERO.test(out[0].from)) return null
  // Trimmed in the middle (git expires old entries): what happened there is not known.
  return out.every((e, i) => i === 0 || e.from === out[i - 1].to) ? out : null
}

/** Moves to a commit that was there already. Anything else (commit, cherry-pick, rebase…) makes one. */
const MOVED =
  /^(?:checkout: moving from |reset: moving to |branch: (?:Created from|Reset to) |Branch: renamed |(?:merge|pull)\b.*: Fast-forward$)/i

/** true = it holds commits of its own, or that cannot be ruled out; `bases` are the main branches. */
export async function hasOwnCommits(path: string, bases: string[]): Promise<boolean> {
  const head = await git(path, ['rev-parse', 'HEAD'])
  const log = await wholeLog(path, 'HEAD')
  // The record has to end where the copy stands now, or something moved it unrecorded.
  if (head.code !== 0 || !log || log[log.length - 1].to !== head.out) return true
  const logs = [log]
  const branch = await git(path, ['symbolic-ref', '--quiet', 'HEAD'])
  if (branch.code === 0) {
    // The branch may be older than the copy (a copy made again for a reopened agent), and then its
    // record, not the copy's, says what was made on it.
    const b = await wholeLog(path, branch.out)
    if (!b || b[b.length - 1].to !== head.out) return true
    logs.push(b)
  }
  const isIn = async (sha: string, ref: string): Promise<boolean> =>
    sha === ref || (await git(path, ['merge-base', '--is-ancestor', sha, ref])).code === 0
  const inAny = async (sha: string, refs: string[]): Promise<boolean> => {
    for (const r of refs) if (await isIn(sha, r)) return true
    return false
  }

  // Commits it took back itself: moved off with `reset`, or replaced by an amend.
  const left = logs
    .flat()
    .filter((e) => /^(?:reset: |commit \(amend\))/.test(e.what))
    .map((e) => e.from)
  for (const l of logs) {
    const start = l[0].to
    const made = new Set(l.filter((e, i) => !MOVED.test(e.what) && (i > 0 || e.what)).map((e) => e.to))
    for (const sha of made) {
      if (await inAny(sha, [...bases, start])) continue
      if (await isIn(sha, head.out)) return true
      const held = await git(path, ['for-each-ref', '--count=1', '--contains', sha, '--format=%(refname)'])
      if (held.code !== 0) return true
      if (held.out || !(await inAny(sha, left))) return true
    }
  }

  // Commits it moved to later (the author's newer ones): another branch has to hold them.
  let moved = false
  for (const l of logs) {
    const later = await git(path, ['rev-list', '--max-count=1', 'HEAD', `^${l[0].to}`, ...bases.map((x) => `^${x}`)])
    if (later.code !== 0) return true
    if (later.out) moved = true
  }
  if (!moved) return false
  const refs = await git(path, ['for-each-ref', '--contains', 'HEAD', '--format=%(refname)'])
  return refs.code !== 0 || !refs.out.split('\n').some((r) => r && r !== branch.out)
}
