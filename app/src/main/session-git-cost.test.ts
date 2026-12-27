import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { cachedGit, forgetGit, freshGit, gitSpawnCount, touchGit, TOUCH_GAP } from './session-git'

// What a look at an agent's copy costs, in git processes: the counts are kept by commit, so looking
// again at a copy whose HEAD and main did not move must not count again.
let repo: string
const git = (...a: string[]): string =>
  execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' })
const commit = (f: string): void => {
  writeFileSync(join(repo, f), f + '\n')
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', f)
}

beforeEach(() => {
  forgetGit()
  repo = mkdtempSync(join(tmpdir(), 'cove-sgc-'))
  git('init', '-q', '-b', 'main')
  commit('a.txt')
  git('checkout', '-q', '-b', 'work')
  commit('b.txt')
})
afterEach(() => rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

describe('session git cost', () => {
  it('a second look at an unchanged copy is two git processes, and still right', async () => {
    const a = gitSpawnCount()
    const first = await freshGit(repo)
    const firstCost = gitSpawnCount() - a
    const b = gitSpawnCount()
    const again = await freshGit(repo)
    const secondCost = gitSpawnCount() - b
    expect(again).toEqual(first)
    expect(first.unmerged).toBe(1)
    expect(firstCost).toBeGreaterThan(secondCost)
    expect(secondCost).toBeLessThanOrEqual(2)
  })

  it('a new commit is counted (the key is the commit)', async () => {
    await freshGit(repo)
    commit('c.txt')
    const f = await freshGit(repo)
    expect(f.unmerged).toBe(2)
    expect(f.files).toEqual(['b.txt', 'c.txt'])
  })

  it('never writes the index: a look leaves .git/index as it was', async () => {
    writeFileSync(join(repo, 'b.txt'), 'changed\n') // stat info out of date
    const before = statSync(join(repo, '.git', 'index')).mtimeMs
    await freshGit(repo)
    await freshGit(repo)
    expect(statSync(join(repo, '.git', 'index')).mtimeMs).toBe(before)
  })

  it('a touched copy is read again on the next look, not at once and not more than every TOUCH_GAP', async () => {
    await freshGit(repo)
    const n = gitSpawnCount()
    touchGit(repo)
    expect(gitSpawnCount()).toBe(n) // nothing read until someone looks
    cachedGit(repo, Infinity) // just read: inside the gap
    expect(gitSpawnCount()).toBe(n)
    expect(TOUCH_GAP).toBeGreaterThanOrEqual(5_000)
  })
})

describe('session git: a touch is never lost', () => {
  const later = <T>(ms: number, f: () => T): T => {
    const realNow = Date.now
    Date.now = () => realNow() + ms
    try {
      return f()
    } finally {
      Date.now = realNow
    }
  }
  it('a touch that arrives while a read is running is still pending after it', async () => {
    await freshGit(repo)
    const reading = freshGit(repo) // in flight
    touchGit(repo) // the agent wrote, mid-read
    await reading
    const n = gitSpawnCount()
    later(TOUCH_GAP + 1, () => cachedGit(repo, Infinity))
    expect(gitSpawnCount()).toBeGreaterThan(n) // the look read again
  })
  it('without a touch, a look inside its max age reads nothing', async () => {
    await freshGit(repo)
    const n = gitSpawnCount()
    later(TOUCH_GAP + 1, () => cachedGit(repo, Infinity))
    expect(gitSpawnCount()).toBe(n)
  })
})
