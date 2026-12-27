import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

const git = (cwd: string, ...args: string[]): Promise<string> =>
  new Promise((done) =>
    execFile(
      'git',
      ['--no-optional-locks', ...args],
      { cwd, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 },
      (e, out) => done(e ? `failed: ${e.message.slice(0, 200)}` : out)
    )
  )

/**
 * What an agent's folder holds, as one mark: every repository in it by its commit, its changed files and
 * their times. A question about that work ("discard it?") is about exactly this; nothing is written.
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
        git(repo, 'rev-parse', '--symbolic-full-name', 'HEAD', '@'),
        git(repo, 'status', '--porcelain', '-z', '-uall')
      ])
      const sha = await git(repo, 'rev-parse', 'HEAD')
      const files = status.split('\0').map((line) => {
        const st = statSync(join(repo, line.slice(3)), { throwIfNoEntry: false })
        return [line, st?.size, st?.mtimeMs]
      })
      return [repo, head, sha, files]
    })
  )
  return h.update(JSON.stringify(seen)).digest('hex')
}
