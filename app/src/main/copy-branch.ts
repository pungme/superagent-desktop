import { readFileSync, statSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
import { execGit } from './git-read'
import { isHomeBranch } from '../shared/other-branches'

/**
 * The branch a chat's copy was made with, noted beside its base in the worktree's own gitdir. An agent can
 * switch its copy to any branch, `main` or the person's own included, and Keep and Throw away from the phone
 * move the branch the copy is on (2026-12-27, re-review of #684: they rewound `main`). So they ask here first,
 * and when it is not certain that the copy made the branch, the answer is no.
 */

interface MadeWith {
  /** null: the copy was made on a branch that was there already. */
  branch: string | null
  /** The commit it started at. */
  start: string
}

/** Its file name there; shrinkCopy (chat-copy.ts) has to know it is ours. */
export const NOTE = 'superagent-branch'

const git = (args: string[], cwd: string): Promise<{ code: number; out: string }> =>
  new Promise((done) =>
    execGit('git', args, { cwd, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) =>
      done({
        code: err ? Number((err as { code?: unknown }).code) || 1 : 0,
        out: String(stdout ?? '').trim()
      })
    )
  )

export function noteMadeWith(gitDir: string, made: MadeWith): void {
  writeFileSync(join(gitDir, NOTE), JSON.stringify(made))
}

/** undefined: a copy from before the note, or one that cannot be read. */
export function madeWith(gitDir: string): MadeWith | undefined {
  try {
    const v = JSON.parse(readFileSync(join(gitDir, NOTE), 'utf8')) as Partial<MadeWith>
    const branch = v.branch === null || (typeof v.branch === 'string' && v.branch) ? v.branch : ''
    return branch === '' || typeof v.start !== 'string'
      ? undefined
      : { branch: branch!, start: v.start }
  } catch {
    return undefined
  }
}

/** The app renamed the copy's branch: the note goes along, if it was the one it was made with. */
export async function noteRenamed(wt: string, from: string, to: string): Promise<void> {
  const dir = await git(['rev-parse', '--absolute-git-dir'], wt)
  const made = dir.code === 0 ? madeWith(dir.out) : undefined
  if (made?.branch !== from) return
  try {
    noteMadeWith(dir.out, { ...made, branch: to })
  } catch {
    // git's own log of the rename still says it (renamedFrom)
  }
}

interface Logged {
  at: number
  to: string
  what: string
}

/** What git noted of a branch, oldest first; empty when it keeps no log or it has run out. */
function logOf(commonDir: string, branch: string): Logged[] {
  try {
    return readFileSync(join(commonDir, 'logs', 'refs', 'heads', branch), 'utf8')
      .split('\n')
      .map((l) => /^\S+ (\S+) .*> (\d+) [+-]\d+\t(.*)$/.exec(l))
      .flatMap((m) => (m ? [{ to: m[1], at: Number(m[2]), what: m[3] }] : []))
  } catch {
    return []
  }
}

/** Whether `was` became `now` by `git branch -m`, as git's log of it says. */
function renamedFrom(log: Logged[], was: string, now: string): boolean {
  let name = was
  for (const l of log) {
    const m = /^Branch: renamed refs\/heads\/(.+) to refs\/heads\/(.+)$/.exec(l.what)
    if (m?.[1] === name) name = m[2]
  }
  return name === now
}

/** How far apart a copy and the branch made with it can be, in seconds. */
const TOGETHER = 10

/**
 * Why this copy's branch may not be moved, in words, or null when the copy made it and it may.
 * `base`: where it would be moved to.
 */
export async function notItsBranch(wt: string, base: string): Promise<string | null> {
  const [dir, common, head] = await Promise.all([
    git(['rev-parse', '--absolute-git-dir'], wt),
    git(['rev-parse', '--git-common-dir'], wt),
    git(['symbolic-ref', '--quiet', 'HEAD'], wt)
  ])
  if (dir.code !== 0 || common.code !== 0)
    return "The Mac couldn't read which branch this chat's copy is on."
  if (head.code !== 0 || !head.out.startsWith('refs/heads/'))
    return "This chat's copy is on no branch. Ask its agent to switch back to its own branch first."
  const on = head.out.slice('refs/heads/'.length)
  const made = madeWith(dir.out)
  const log = logOf(resolve(wt, common.out), on)
  const elsewhere = `This chat's copy is on “${on}”, `
  const home = made?.branch
    ? `not on “${made.branch}”, the branch it was made with`
    : 'which is not a branch of its own'
  const moves = `, so “${on}” itself would be moved back. Ask its agent to switch to the chat's own branch first.`
  if (isHomeBranch(on) || on === base) return `${elsewhere}${home}${moves}`

  let began: number
  try {
    // Written once, when git makes the copy.
    began = statSync(join(dir.out, 'commondir')).mtimeMs / 1000
  } catch {
    return `${elsewhere}and the Mac can't tell whether that branch is its own.`
  }
  const first = log[0]
  const created = !!first && /^branch: Created from /.test(first.what)
  const there = `${elsewhere}a branch that was there before the chat, so its earlier work could be lost.`
  if (made?.branch === null || (created && first.at < began - TOGETHER)) return there
  if (made && made.branch !== on && !renamedFrom(log, made.branch!, on))
    return `${elsewhere}${home}${moves}`
  // A copy from before the note: git's own log must say that the two were made together.
  if (!made && !(created && Math.abs(first.at - began) <= TOGETHER))
    return `${elsewhere}and the Mac can't tell whether that branch is its own.`

  const start = made ? made.start : first.to
  const from = await git(['merge-base', '--is-ancestor', start, base], wt)
  return from.code === 0
    ? null
    : `“${on}” was started from work that is not on ${base}, and that would go with it.`
}

/** The branch a copy without one belongs to: half way through a rebase or a bisect, or on a bare commit. */
export function branchAway(
  gitDir: string
): { branch: string; how: 'rebase' | 'bisect' | 'none' } | null {
  const line = (f: string): string => {
    try {
      return readFileSync(join(gitDir, f), 'utf8').trim()
    } catch {
      return ''
    }
  }
  const rebased = line('rebase-merge/head-name') || line('rebase-apply/head-name')
  if (rebased.startsWith('refs/heads/'))
    return { branch: rebased.slice('refs/heads/'.length), how: 'rebase' }
  const bisected = line('BISECT_START')
  if (bisected) return { branch: bisected, how: 'bisect' }
  if (!line('HEAD') || line('HEAD').startsWith('ref: ')) return null
  const left = [...line('logs/HEAD').matchAll(/\tcheckout: moving from (\S+) to /g)].pop()?.[1]
  const own = madeWith(gitDir)?.branch ?? left
  return own ? { branch: own, how: 'none' } : null
}
