import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { changesThisWeek, reposOf } from './project-pulse'

it('counts last week’s commits of a project, or of the repositories in it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sa-pulse-'))
  try {
    const old = { GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' }
    const git = (repo: string, args: string[], env = {}): void => void execFileSync('git', ['-C', repo, '-c', 'user.name=a', '-c', 'user.email=a@b.example', ...args], { env: { ...process.env, ...env }, stdio: 'ignore' })
    for (const r of ['one', 'two']) {
      mkdirSync(join(dir, r))
      git(join(dir, r), ['init', '-q'])
      git(join(dir, r), ['commit', '--allow-empty', '-qm', 'long ago'], old)
      git(join(dir, r), ['commit', '--allow-empty', '-qm', 'now'])
    }
    mkdirSync(join(dir, 'plain'))
    writeFileSync(join(dir, 'plain', 'a'), '')
    expect(reposOf(dir).map((r) => r.slice(dir.length + 1))).toEqual(['one', 'two'])
    expect(await changesThisWeek([dir, join(dir, 'one'), join(dir, 'plain'), '/no/such'])).toEqual({ [dir]: 2, [join(dir, 'one')]: 1, [join(dir, 'plain')]: 0, '/no/such': 0 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
