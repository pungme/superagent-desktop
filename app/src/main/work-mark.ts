import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

/** It could not be read whole: never the same as anything, itself included. */
export class WorkUnread extends Error {}

/** `quiet`: git's own "there is none" (exit 1), as for a branch without a commit. */
const git = (cwd: string, quiet: boolean, ...args: string[]): Promise<string> =>
  new Promise((done, fail) =>
    execFile(
      'git',
      ['--no-optional-locks', ...args],
      { cwd, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 },
      (e, out) =>
        e && !(quiet && e.code === 1)
          ? fail(new WorkUnread(e.message.slice(0, 200)))
          : done(out)
    )
  )

/**
 * What an agent's folder holds, as one mark: every repository in it by its commit, its changed files and
 * their times. A question about that work ("discard it?") is about exactly this; nothing is written.
 * Throws `WorkUnread` when git fails or takes too long: two failures are not "unchanged".
 */
export async function workMark(cwd: string | null | undefined): Promise<string> {
  if (!cwd || !existsSync(cwd)) return 'none'
  const repos = [
    cwd,
    ...readdirSync(cwd, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(cwd, d.name))
  ].filter((d) => existsSync(join(d, '.git')))
  const h = createHash('sha256')
  const seen = await Promise.all(
    repos.map(async (repo) => {
      const [head, status] = await Promise.all([
        git(repo, true, 'symbolic-ref', '-q', 'HEAD'),
        git(repo, false, 'status', '--porcelain', '-z', '-uall')
      ])
      const sha = await git(repo, true, 'rev-parse', '--verify', '-q', 'HEAD')
      const files = status.split('\0').map((line) => {
        const st = statSync(join(repo, line.slice(3)), { throwIfNoEntry: false })
        return [line, st?.size, st?.mtimeMs]
      })
      return [repo, head, sha, files]
    })
  )
  return h.update(JSON.stringify(seen)).digest('hex')
}
