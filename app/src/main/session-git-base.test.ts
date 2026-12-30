import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, utimesSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { forgetGit, freshGit, setGitFetchEnabled, fetchNow, pullMain, STALE_AFTER } from './session-git'

// A bare "origin", the user's clone (whose local main we let fall behind) and a worker clone that
// plays the part of the person who merges on GitHub.
let root: string, origin: string, me: string, other: string
const run = (cwd: string, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' })
const commit = (cwd: string, file: string, text: string, msg = file): void => {
  writeFileSync(join(cwd, file), text)
  run(cwd, 'add', '.')
  run(cwd, 'commit', '-qm', msg)
}
/** Land `branch` of `other` on origin/main by the given method, as a host would. */
const landOnOrigin = (method: 'merge' | 'squash' | 'rebase', branch: string): void => {
  run(other, 'checkout', '-q', 'main')
  run(other, 'pull', '-q', '--ff-only', 'origin', 'main')
  if (method === 'merge') run(other, 'merge', '-q', '--no-ff', '-m', 'merge', branch)
  if (method === 'squash') {
    run(other, 'merge', '-q', '--squash', branch)
    run(other, 'commit', '-qm', 'squashed')
  }
  if (method === 'rebase') run(other, 'cherry-pick', `main..${branch}`)
  run(other, 'push', '-q', 'origin', 'main')
}
const refresh = (): void => void run(me, 'fetch', '-q', 'origin')

beforeEach(() => {
  forgetGit()
  setGitFetchEnabled(false)
  root = mkdtempSync(join(tmpdir(), 'cove-base-'))
  origin = join(root, 'origin.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
  other = join(root, 'other')
  execFileSync('git', ['clone', '-q', origin, other])
  run(other, 'checkout', '-q', '-b', 'main')
  commit(other, 'a.txt', 'a\n', 'init')
  run(other, 'push', '-q', '-u', 'origin', 'main')
  me = join(root, 'me')
  execFileSync('git', ['clone', '-q', origin, me])
  run(me, 'checkout', '-q', '-b', 'work')
})
afterEach(() => {
  setGitFetchEnabled(false)
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

/** The agent adds two commits on `work` (files w1, w2) while origin moves on with 5 other commits. */
function agentWorks(): void {
  commit(me, 'w1.txt', '1\n')
  commit(me, 'w2.txt', '2\n')
  for (let i = 0; i < 5; i++) commit(other, `o${i}.txt`, `${i}\n`)
  run(other, 'push', '-q', 'origin', 'main')
  refresh()
}

describe('unmerged is counted against the up-to-date main', () => {
  it('real unmerged commits count, and local main behind origin does not inflate them', async () => {
    agentWorks()
    // old way: against the stale local main the 5 origin commits would not matter for HEAD..main,
    // but a branch cut from the NEW origin/main shows them all
    run(me, 'checkout', '-q', '-b', 'fresh', 'origin/main')
    commit(me, 'f.txt', 'f\n')
    const stale = Number(run(me, 'rev-list', '--count', 'main..HEAD').trim())
    expect(stale).toBe(6) // what the app used to say
    const f = await freshGit(me)
    expect(f.unmerged).toBe(1)
    expect(f.base).toBe('origin/main')
    expect(f.behind).toBe(5)
    expect(f.localBase).toBe('main')
    expect(f.files).toEqual(['f.txt']) // not the 5 landed files
  })
  it('a regular merge on origin reads 0', async () => {
    commit(me, 'w1.txt', '1\n')
    run(me, 'push', '-q', 'origin', 'work')
    run(other, 'fetch', '-q', 'origin')
    landOnOrigin('merge', 'origin/work')
    refresh()
    const f = await freshGit(me)
    expect(f.unmerged).toBe(0)
    expect(f.files).toEqual([])
  })
  it('a squash merge reads 0, even after main edited the same files', async () => {
    commit(me, 'w1.txt', 'one\ntwo\nthree\n')
    commit(me, 'w2.txt', '2\n')
    run(me, 'push', '-q', 'origin', 'work')
    run(other, 'fetch', '-q', 'origin')
    landOnOrigin('squash', 'origin/work')
    refresh()
    expect((await freshGit(me)).unmerged).toBe(0)
    forgetGit()
    commit(other, 'w1.txt', 'one\ntwo\nthree\nfour\n') // main moves on: tree no longer equal
    run(other, 'push', '-q', 'origin', 'main')
    refresh()
    const f = await freshGit(me)
    expect(f.unmerged).toBe(0) // found by the patch id of the whole branch
    expect(f.files).toEqual([])
  })
  it('a rebase merge reads 0; a half-landed branch counts the rest', async () => {
    commit(me, 'w1.txt', '1\n')
    commit(me, 'w2.txt', '2\n')
    run(me, 'push', '-q', 'origin', 'work')
    run(other, 'fetch', '-q', 'origin')
    commit(other, 'o.txt', 'o\n') // so the rebased copies get new ids
    run(other, 'push', '-q', 'origin', 'main')
    landOnOrigin('rebase', 'origin/work')
    refresh()
    expect((await freshGit(me)).unmerged).toBe(0)
    commit(me, 'w3.txt', '3\n')
    forgetGit()
    const f = await freshGit(me)
    expect(f.unmerged).toBe(1)
    expect(f.files).toEqual(['w3.txt'])
  })
  it('local main ahead of origin (unpushed) counts against local main', async () => {
    run(me, 'checkout', '-q', 'main')
    commit(me, 'm.txt', 'm\n')
    run(me, 'checkout', '-q', 'work')
    run(me, 'merge', '-q', '--ff-only', 'main')
    commit(me, 'w.txt', 'w\n')
    const f = await freshGit(me)
    expect(f.base).toBe('main')
    expect(f.unmerged).toBe(1)
    expect(f.approx).toBeUndefined()
  })
  it('no remote: counts against local main, not approximate', async () => {
    run(me, 'remote', 'remove', 'origin')
    commit(me, 'w.txt', 'w\n')
    const f = await freshGit(me)
    expect(f).toMatchObject({ base: 'main', unmerged: 1 })
    expect(f.approx).toBeUndefined()
    expect(f.behind).toBeUndefined()
  })
  it('detached HEAD still counts', async () => {
    commit(me, 'w.txt', 'w\n')
    run(me, 'checkout', '-q', '--detach')
    const f = await freshGit(me)
    expect(f.branch).toBeUndefined()
    expect(f.unmerged).toBe(1)
  })
  it('no main at all: no count, no wrong number', async () => {
    const lone = mkdtempSync(join(tmpdir(), 'cove-lone-'))
    run(lone, 'init', '-q', '-b', 'trunk')
    commit(lone, 'a', 'a')
    const f = await freshGit(lone)
    expect(f.unmerged).toBeUndefined()
    rmSync(lone, { recursive: true, force: true })
  })
})

describe('the remote ref is fresh, or the number says so', () => {
  it('marks a count approximate when origin was last seen long ago, offline or not', async () => {
    commit(me, 'w.txt', 'w\n')
    refresh()
    expect((await freshGit(me)).approx).toBeUndefined()
    const old = new Date(Date.now() - STALE_AFTER - 60_000)
    utimesSync(join(me, '.git', 'FETCH_HEAD'), old, old)
    forgetGit()
    const f = await freshGit(me)
    expect(f.approx).toBe(true)
    expect(f.unmerged).toBe(1) // still a number: the caller shows "~1"
  })
  it('a repository never fetched is approximate', async () => {
    rmSync(join(me, '.git', 'FETCH_HEAD'), { force: true })
    forgetGit()
    expect((await freshGit(me)).approx).toBe(true)
  })
  it('fetches in the background, never on a read when disabled, and fails quietly offline', async () => {
    agentWorks()
    forgetGit()
    // disabled (as in every test run): the read must not touch the network and must not wait for it
    const origUrl = run(me, 'remote', 'get-url', 'origin').trim()
    run(me, 'remote', 'set-url', 'origin', join(root, 'nowhere.git'))
    expect(await fetchNow(me)).toBe(false) // offline: false, no throw
    const f = await freshGit(me)
    expect(f.unmerged).toBe(2)
    run(me, 'remote', 'set-url', 'origin', origUrl)
    commit(other, 'late.txt', 'l\n')
    run(other, 'push', '-q', 'origin', 'main')
    expect(await fetchNow(me)).toBe(true)
    forgetGit()
    expect((await freshGit(me)).behind).toBe(6)
  })
  it('Pull fast-forwards local main (never by itself) and refuses a diverged one', async () => {
    agentWorks()
    const f0 = await freshGit(me)
    expect(f0.behind).toBe(5)
    expect(f0.repo).toBeTruthy()
    expect(await pullMain(f0.repo!, 'main')).toEqual({ ok: true })
    expect(run(me, 'rev-parse', 'main').trim()).toBe(run(me, 'rev-parse', 'origin/main').trim())
    expect((await freshGit(me)).behind).toBeUndefined()
    expect(existsSync(me)).toBe(true)
    // diverged
    run(me, 'checkout', '-q', 'main')
    commit(me, 'mine.txt', 'x\n')
    commit(other, 'theirs.txt', 'y\n')
    run(other, 'push', '-q', 'origin', 'main')
    const r = await pullMain(me, 'main')
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/^main on this Mac has commits of its own.*Nothing was changed/) })
    // The same when main is not the branch on screen.
    const mine = run(me, 'rev-parse', 'main').trim()
    run(me, 'checkout', '-q', '-b', 'side')
    expect(await pullMain(me, 'main')).toEqual({ ok: false, error: expect.stringMatching(/commits of its own/) })
    expect(run(me, 'rev-parse', 'main').trim()).toBe(mine)
  })
  it.each([
    ['a change that is not committed', 'a.txt', /not committed.*Nothing was changed/],
    ['a new file git was never told of', 'late.txt', /does not keep there \(late\.txt\)\. Nothing was changed/]
  ])('Pull leaves %s alone, and says so', async (_w, file, words) => {
    commit(other, file, 'theirs\n')
    run(other, 'push', '-q', 'origin', 'main')
    run(me, 'checkout', '-q', 'main')
    writeFileSync(join(me, file), 'mine, not committed\n')
    const was = run(me, 'rev-parse', 'main').trim()
    expect(await pullMain(me, 'main')).toEqual({ ok: false, error: expect.stringMatching(words) })
    expect(run(me, 'rev-parse', 'main').trim()).toBe(was)
    expect(readFileSync(join(me, file), 'utf8')).toBe('mine, not committed\n')
  })
  it('Pull never replaces a file git ignores here, and names it', async () => {
    run(me, 'checkout', '-q', 'main')
    writeFileSync(join(me, '.gitignore'), 'secret.env\n')
    run(me, 'add', '.gitignore')
    run(me, 'commit', '-qm', 'ignore')
    run(me, 'push', '-q', 'origin', 'main')
    run(other, 'pull', '-q', '--ff-only', 'origin', 'main')
    writeFileSync(join(other, 'secret.env'), 'theirs\n')
    run(other, 'add', '-f', 'secret.env')
    run(other, 'commit', '-qm', 'keep it')
    run(other, 'push', '-q', 'origin', 'main')
    writeFileSync(join(me, 'secret.env'), 'mine\n')
    const was = run(me, 'rev-parse', 'main').trim()
    expect(await pullMain(me, 'main')).toEqual({ ok: false, error: expect.stringMatching(/does not keep there \(secret\.env\)\. Nothing was changed/) })
    expect(readFileSync(join(me, 'secret.env'), 'utf8')).toBe('mine\n')
    expect(run(me, 'rev-parse', 'main').trim()).toBe(was)
  })
  it('Pull asks whether it may once the fetch is in, before anything changes', async () => {
    run(me, 'checkout', '-q', 'main')
    commit(other, 'late.txt', 'theirs\n')
    run(other, 'push', '-q', 'origin', 'main')
    const was = run(me, 'rev-parse', 'main').trim()
    const r = await pullMain(me, 'main', () => (expect(run(me, 'rev-parse', 'origin/main').trim()).not.toBe(was), 'busy'))
    expect(r).toEqual({ ok: false, error: 'busy' })
    expect(run(me, 'rev-parse', 'main').trim()).toBe(was)
    expect(await pullMain(me, 'main', () => null)).toEqual({ ok: true })
  })
})
