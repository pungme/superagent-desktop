import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { refreshKeptCopy, refreshWorktree } from './warm-copy'

let tmp: string
let origin: string
let proj: string
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    cwd,
    encoding: 'utf8'
  })
const commit = (cwd: string, file: string, msg: string): void => {
  writeFileSync(join(cwd, file), msg)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-q', '-m', msg)
}
const head = (cwd: string): string => git(cwd, 'rev-parse', 'HEAD').trim()

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'warm-copy-')))
  origin = join(tmp, 'origin.git')
  proj = join(tmp, 'proj')
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin)
  git(tmp, 'clone', '-q', origin, proj)
  git(proj, 'checkout', '-q', '-b', 'main')
  commit(proj, 'a.txt', 'one')
  git(proj, 'push', '-q', '-u', 'origin', 'main')
})
afterEach(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

/** An agent copy on its own branch, cut from main now. */
function copy(name: string): string {
  const wt = join(proj, '.worktrees', name)
  git(proj, 'worktree', 'add', '-q', '-b', name, wt)
  return wt
}
/** Someone else lands work on origin/main. */
function landElsewhere(msg: string): string {
  const other = join(tmp, `other-${msg}`)
  git(tmp, 'clone', '-q', origin, other)
  commit(other, `${msg}.txt`, msg)
  git(other, 'push', '-q', 'origin', 'main')
  return head(other)
}

describe('refreshWorktree: a kept copy is brought up to date only when nothing can be lost', () => {
  it('fast-forwards a clean copy whose branch is all in main to the up-to-date origin/main', async () => {
    const wt = copy('done-agent')
    const tip = landElsewhere('later')
    const r = await refreshWorktree(wt)
    expect(r.result).toBe('ff')
    expect(head(wt)).toBe(tip)
    // Still on its own branch.
    expect(git(wt, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('done-agent')
    expect((await refreshWorktree(wt)).result).toBe('current')
  })

  it('its own commits merged into main (fast-forward merge) still count', async () => {
    const wt = copy('merged-agent')
    commit(wt, 'b.txt', 'mine')
    git(wt, 'push', '-q', 'origin', 'merged-agent:main')
    landElsewhere('after')
    expect((await refreshWorktree(wt)).result).toBe('ff')
  })

  it('keeps: unsaved changes, untracked files, unmerged commits, a detached HEAD', async () => {
    landElsewhere('x')
    const dirty = copy('dirty')
    writeFileSync(join(dirty, 'a.txt'), 'edited')
    const untracked = copy('untracked')
    writeFileSync(join(untracked, 'new.txt'), 'new')
    const ahead = copy('ahead')
    commit(ahead, 'c.txt', 'not merged')
    const detached = copy('detached')
    git(detached, 'checkout', '-q', '--detach')
    for (const wt of [dirty, untracked, ahead, detached]) {
      const before = head(wt)
      expect((await refreshWorktree(wt)).result).toBe('keep')
      expect(head(wt)).toBe(before)
    }
  })

  it('a copy with no remote follows its local base branch', async () => {
    const local = join(tmp, 'local')
    git(tmp, 'init', '-q', '-b', 'main', local)
    commit(local, 'a.txt', 'one')
    const wt = join(local, '.worktrees', 'w')
    git(local, 'worktree', 'add', '-q', '-b', 'w', wt)
    commit(local, 'b.txt', 'two')
    expect((await refreshWorktree(wt)).result).toBe('ff')
    expect(head(wt)).toBe(head(local))
  })
})

describe('refreshKeptCopy', () => {
  it('does nothing for the project folder or a missing folder', async () => {
    expect(await refreshKeptCopy(proj)).toEqual([])
    expect(await refreshKeptCopy(join(proj, '.worktrees', 'gone'))).toEqual([])
    expect(await refreshKeptCopy(null)).toEqual([])
  })
})

it('the repos of one folder are brought up to date side by side: a message waits for this', async () => {
  const set = join(tmp, 'set', '.worktrees', 'agent')
  mkdirSync(set, { recursive: true })
  for (const n of ['a', 'b', 'c', 'd']) {
    const repo = join(tmp, 'set', n)
    git(tmp, 'clone', '-q', origin, repo)
    git(repo, 'worktree', 'add', '-q', '-b', 'agent', join(set, n))
    // A remote that takes a second and a half to say no.
    git(repo, 'config', 'protocol.ext.allow', 'always')
    git(repo, 'config', 'remote.origin.url', 'ext::sleep 1.5')
  }
  const at = Date.now()
  const out = await refreshKeptCopy(set)
  expect(out).toHaveLength(4)
  expect(Date.now() - at).toBeGreaterThan(1400)
  expect(Date.now() - at).toBeLessThan(4500)
}, 20_000)
