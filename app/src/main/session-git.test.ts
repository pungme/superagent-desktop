import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { cachedGit, forgetGit, freshGit, ownEdits, setGitUpdateHandler } from './session-git'

let repo: string
const git = (...a: string[]): string =>
  execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' })

beforeEach(() => {
  forgetGit()
  repo = mkdtempSync(join(tmpdir(), 'cove-sg-'))
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init')
  git('checkout', '-q', '-b', 'work')
})
afterEach(() => {
  setGitUpdateHandler(null)
  rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe('session git cache', () => {
  it('answers at once from the cache and fills it in the background', async () => {
    expect(cachedGit(repo)).toEqual({}) // nothing yet, and it did not wait for git
    const f = await freshGit(repo)
    expect(f.branch).toBe('work')
    expect(f.unmerged).toBe(0)
    expect(cachedGit(repo).branch).toBe('work')
  })
  it('counts commits and files against main, committed or not', async () => {
    writeFileSync(join(repo, 'b.txt'), 'b\n')
    git('add', '.')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'b')
    writeFileSync(join(repo, 'c.txt'), 'c\n') // uncommitted
    const f = await freshGit(repo)
    expect(f.unmerged).toBe(1)
    expect(f.files).toEqual(['b.txt', 'c.txt'])
  })
  it('commits that only hold .preview/ pictures are not unmerged work (WD-534, 2026-12-15)', async () => {
    mkdirSync(join(repo, '.preview'))
    writeFileSync(join(repo, '.preview', 'SUMMARY.md'), 's\n')
    git('add', '.')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'preview')
    expect((await freshGit(repo)).unmerged).toBe(0)
    writeFileSync(join(repo, 'b.txt'), 'b\n')
    git('add', '.')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'b')
    forgetGit()
    expect((await freshGit(repo)).unmerged).toBe(2)
  })
  it('counts against origin/development when main is only the prod snapshot behind it (wepush-backend, 2026-12-15)', async () => {
    const c = (m: string): string =>
      git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', m)
    const init = git('rev-parse', 'main').trim()
    git('checkout', '-q', '-b', 'dev', 'main')
    for (const f of ['d1.txt', 'd2.txt', 'd3.txt']) {
      writeFileSync(join(repo, f), f)
      git('add', '.')
      c(f)
    }
    git('update-ref', 'refs/remotes/origin/development', 'HEAD')
    git('branch', '-q', '-f', 'main', init)
    git('checkout', '-q', '-B', 'work', 'refs/remotes/origin/development')
    expect((await freshGit(repo)).unmerged).toBe(0) // all of it is development's, nothing of its own
    writeFileSync(join(repo, 'own.txt'), 'own\n')
    git('add', '.')
    c('own')
    forgetGit()
    const f = await freshGit(repo)
    expect(f.unmerged).toBe(1)
    expect(f.files).toEqual(['own.txt'])
  })
  it('tells the windows only when something changed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const seen = vi.fn()
    setGitUpdateHandler(seen)
    await freshGit(repo)
    vi.advanceTimersByTime(300)
    expect(seen).toHaveBeenCalledTimes(1)
    await freshGit(repo) // the same answer
    vi.advanceTimersByTime(300)
    expect(seen).toHaveBeenCalledTimes(1)
    writeFileSync(join(repo, 'd.txt'), 'd\n')
    await freshGit(repo)
    vi.advanceTimersByTime(300)
    expect(seen).toHaveBeenCalledTimes(2)
    // It names the folder that changed, so only that project's Conductor looks again.
    expect(seen).toHaveBeenLastCalledWith([repo])
    vi.useRealTimers()
  })
  it('a fetch by any agent (FETCH_HEAD moved) is not a change', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const seen = vi.fn()
    setGitUpdateHandler(seen)
    await freshGit(repo)
    vi.advanceTimersByTime(300)
    writeFileSync(join(repo, '.git', 'FETCH_HEAD'), '')
    await freshGit(repo)
    vi.advanceTimersByTime(300)
    expect(seen).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
  it('is empty for a folder that is not a repository, and does not throw', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'cove-sg-plain-'))
    expect(await freshGit(plain)).toEqual({})
    rmSync(plain, { recursive: true, force: true })
  })
  it('reads many sessions at once without more than a few git processes', async () => {
    const t0 = Date.now()
    await Promise.all(Array.from({ length: 20 }, () => freshGit(repo)))
    // 20 asks for one folder share one read
    expect(Date.now() - t0).toBeLessThan(3000)
  })
})

describe('ownEdits (the combined check, MOFF 2026-12-02)', () => {
  const commit = (file: string, msg: string): void => {
    writeFileSync(join(repo, file), msg + '\n')
    git('add', '.')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg)
  }
  it('two branches that merged the same third branch carry one key for its commit', async () => {
    git('checkout', '-q', '-b', 'screener', 'main')
    commit('remote.html', 'Spots on the remote')
    git('checkout', '-q', '-b', 'wheel', 'main')
    commit('wheel.mjs', 'Wheel')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'screener')
    const wheel = (await ownEdits(repo))!
    git('checkout', '-q', '-b', 'quiz', 'main')
    commit('quiz.json', 'Quiz')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'screener')
    writeFileSync(join(repo, 'notes.md'), 'x\n') // uncommitted
    const quiz = (await ownEdits(repo))!
    const keyOf = (e: typeof wheel, f: string): string | undefined =>
      e.commits.find((c) => c.files.includes(f))?.key
    expect(keyOf(wheel, 'remote.html')).toBeDefined()
    expect(keyOf(wheel, 'remote.html')).toBe(keyOf(quiz, 'remote.html'))
    expect(wheel.commits).toHaveLength(2) // merges left out
    expect(quiz.dirty).toEqual(['notes.md'])
  })
  it('a branch with no commits and a clean tree has nothing', async () => {
    expect(await ownEdits(repo)).toEqual({ commits: [], dirty: [] })
  })
})
