import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, on: () => undefined },
  shell: {},
  nativeImage: {},
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('../store', () => ({
  // No other chat anywhere: whether one holds a copy is shared-copy-delete.test.ts.
  getDb: () => ({ prepare: () => ({ all: () => [] }) }),
  chatIdByCwd: () => null,
  getChat: () => undefined,
  setChatCwd: () => undefined,
  takePendingBranch: () => true,
  getWorkspace: () => undefined,
  kvGet: () => undefined,
  kvSet: () => undefined,
  kvDel: () => undefined
}))
vi.mock('../util', () => ({ broadcastToWindows: () => undefined }))

import { createWorktreeSet, cutRepo } from '../chat-copy'
import { createWorktree } from '../files'
import {
  branchLoss,
  chatChanges,
  deleteBranch,
  keepChanges,
  mergeBranch,
  throwChanges
} from './chat-changes'

// Real git in a throwaway folder: what matters is what is still on disk afterwards.
const env = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com'
}
const saved = { ...process.env }
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const put = (dir: string, name: string, text: string): void => writeFileSync(join(dir, name), text)
const read = (dir: string, name: string): string => readFileSync(join(dir, name), 'utf8')
const nobody = (): undefined => undefined

let root: string
let copy: string

const repo = (dir: string): string => {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  put(dir, 'a.txt', 'one\n')
  put(dir, 'b.txt', 'b\n')
  put(dir, '.gitignore', 'local.env\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'first')
  return dir
}

beforeEach(() => {
  Object.assign(process.env, env)
  root = realpathSync(mkdtempSync(join(tmpdir(), 'sa-phone-lists-')))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  for (const k of Object.keys(env)) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

describe("a chat's changes", () => {
  beforeEach(async () => {
    repo(root)
    copy = ((await createWorktree(root, { newBranch: 'superagent/footer' })) as { path: string })
      .path
  })

  it('an unchanged copy has none', async () => {
    expect(await chatChanges(copy)).toMatchObject({
      state: 'none',
      base: 'main',
      total: 0,
      commits: 0
    })
  })

  it('names every file, committed or not', async () => {
    put(copy, 'a.txt', 'two\n')
    git(copy, 'commit', '-qam', 'edit')
    put(copy, 'new.txt', 'new\n')
    rmSync(join(copy, 'b.txt'))
    const c = await chatChanges(copy)
    expect(c).toMatchObject({ state: 'changes', commits: 1, total: 3 })
    expect(Object.fromEntries(c.files.map((f) => [f.path, f.how]))).toEqual({
      'a.txt': 'changed',
      'b.txt': 'deleted',
      'new.txt': 'added'
    })
  })

  it('Keep lands them as one change, and the chat goes on from there', async () => {
    put(copy, 'a.txt', 'two\n')
    git(copy, 'commit', '-qam', 'edit')
    put(copy, 'new.txt', 'new\n')
    expect(await keepChanges('c', copy, 'Darken the footer')).toEqual({ kept: true })
    expect(read(root, 'a.txt')).toBe('two\n')
    expect(git(root, 'log', '-1', '--format=%s')).toBe('Darken the footer')
    expect(git(copy, 'branch', '--show-current')).toBe('superagent/footer')
    expect(await chatChanges(copy)).toMatchObject({ state: 'none', total: 0 })
    // The same lines again: without starting from the project this would clash with its own Keep.
    put(copy, 'a.txt', 'three\n')
    expect(await keepChanges('c', copy, 'Again')).toEqual({ kept: true })
    expect(read(root, 'a.txt')).toBe('three\n')
  })

  it('a clash is explained, and nothing changes on either side', async () => {
    put(copy, 'a.txt', 'theirs\n')
    put(root, 'a.txt', 'mine\n')
    git(root, 'commit', '-qam', 'mine')
    const head = git(root, 'rev-parse', 'HEAD')
    const r = await keepChanges('c', copy, 'x')
    expect(r).toMatchObject({ kept: false, clash: true })
    expect(r.why).toContain('clash with the project')
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(root, 'status', '--porcelain')).toBe('')
    expect(read(copy, 'a.txt')).toBe('theirs\n')
    expect((await chatChanges(copy)).state).toBe('changes')
  })

  it('Throw away takes exactly what was shown, and leaves ignored files', async () => {
    put(copy, 'a.txt', 'two\n')
    git(copy, 'commit', '-qam', 'edit')
    put(copy, 'new.txt', 'new\n')
    put(copy, 'local.env', 'x\n')
    const { rev } = await chatChanges(copy)
    expect(await throwChanges('c', copy, rev)).toEqual({ thrown: true })
    expect(read(copy, 'a.txt')).toBe('one\n')
    expect(existsSync(join(copy, 'new.txt'))).toBe(false)
    expect(read(copy, 'local.env')).toBe('x\n')
    expect(await chatChanges(copy)).toMatchObject({ state: 'none' })
    expect(read(root, 'a.txt')).toBe('one\n')
  })

  it('Throw away refuses when more was written since', async () => {
    put(copy, 'new.txt', 'new\n')
    const { rev } = await chatChanges(copy)
    put(copy, 'new.txt', 'newer, longer\n')
    expect(await throwChanges('c', copy, rev)).toMatchObject({ thrown: false, moved: true })
    expect(read(copy, 'new.txt')).toBe('newer, longer\n')
  })

  it('Throw away stops at a repository of its own inside', async () => {
    repo(join(copy, 'inner'))
    const { rev } = await chatChanges(copy)
    expect(await throwChanges('c', copy, rev)).toMatchObject({ thrown: false })
    expect(existsSync(join(copy, 'inner', 'a.txt'))).toBe(true)
  })

  it('says why when the branch it came from is gone, and touches nothing', async () => {
    put(copy, 'new.txt', 'new\n')
    git(root, 'checkout', '-qb', 'other')
    git(root, 'branch', '-D', 'main')
    const c = await chatChanges(copy)
    expect(c).toMatchObject({ state: 'unknown' })
    expect(c.why).toContain('"main"')
    expect(await throwChanges('c', copy, c.rev)).toMatchObject({ thrown: false })
    expect(existsSync(join(copy, 'new.txt'))).toBe(true)
  })
})

describe('a folder of repos', () => {
  beforeEach(async () => {
    repo(join(root, 'web'))
    repo(join(root, 'api'))
    copy = ((await createWorktreeSet(root, { newBranch: 'superagent/x' })) as { path: string }).path
    await cutRepo(copy, 'web')
    await cutRepo(copy, 'api')
  })

  it('a clash in one repo keeps none of them', async () => {
    put(join(copy, 'web'), 'a.txt', 'chat\n')
    put(join(copy, 'api'), 'a.txt', 'chat\n')
    put(join(root, 'web'), 'a.txt', 'mine\n')
    git(join(root, 'web'), 'commit', '-qam', 'mine')
    expect(await keepChanges('c', copy, 'x')).toMatchObject({
      kept: false,
      clash: true,
      repo: 'web'
    })
    expect(read(join(root, 'api'), 'a.txt')).toBe('one\n')
  })

  it('names files by repo; Keep and Throw away reach each', async () => {
    put(join(copy, 'web'), 'a.txt', 'chat\n')
    expect((await chatChanges(copy)).files).toEqual([{ path: 'web/a.txt', how: 'changed' }])
    expect(await keepChanges('c', copy, 'x')).toMatchObject({ kept: true, repos: ['web'] })
    expect(read(join(root, 'web'), 'a.txt')).toBe('chat\n')
    put(join(copy, 'api'), 'a.txt', 'no\n')
    put(copy, 'notes.md', 'loose\n')
    const { rev, total } = await chatChanges(copy)
    expect(total).toBe(2)
    expect(await throwChanges('c', copy, rev)).toEqual({ thrown: true })
    expect(read(join(copy, 'api'), 'a.txt')).toBe('one\n')
    expect(existsSync(join(copy, 'notes.md'))).toBe(false)
  })
})

describe('branches', () => {
  beforeEach(() => void repo(root))

  it('says what goes, then deletes exactly that', async () => {
    git(root, 'branch', 'old')
    git(root, 'checkout', '-q', 'old')
    put(root, 'c.txt', 'c\n')
    git(root, 'add', '-A')
    git(root, 'commit', '-qm', 'Only here')
    git(root, 'checkout', '-q', 'main')
    const loss = (await branchLoss(root, 'old', nobody))!
    expect(loss).toMatchObject({ base: 'main', commits: 1, subjects: ['Only here'], folder: null })
    expect(loss.refused).toBeUndefined()
    expect(await deleteBranch(root, 'old', 'stale', nobody)).toMatchObject({
      thrown: false,
      moved: true
    })
    expect(await deleteBranch(root, 'old', loss.rev, nobody)).toEqual({ thrown: true })
    expect(git(root, 'branch', '--list', 'old')).toBe('')
  })

  it('a branch squashed in already loses nothing', async () => {
    git(root, 'checkout', '-qb', 'done')
    put(root, 'a.txt', 'two\n')
    git(root, 'commit', '-qam', 'edit')
    git(root, 'checkout', '-q', 'main')
    git(root, 'merge', '-q', '--squash', 'done')
    git(root, 'commit', '-qm', 'squashed')
    expect(await branchLoss(root, 'done', nobody)).toMatchObject({ commits: 0 })
  })

  it('never the main line, the branch the folder is on, or one a chat works on', async () => {
    git(root, 'checkout', '-qb', 'here')
    const main = (await branchLoss(root, 'main', nobody))!
    expect(main.refused).toContain('main line')
    expect(await deleteBranch(root, 'main', main.rev, nobody)).toMatchObject({ thrown: false })
    expect((await branchLoss(root, 'here', nobody))!.refused).toContain('is on here')
    const wt = ((await createWorktree(root, { newBranch: 'superagent/x' })) as { path: string })
      .path
    const chat = (p: string): { title: string } | undefined =>
      p === wt ? { title: 'Footer' } : undefined
    const loss = (await branchLoss(root, 'superagent/x', chat))!
    expect(loss.refused).toContain('“Footer”')
    expect(loss.canMerge).toBeUndefined()
    expect(await deleteBranch(root, 'superagent/x', loss.rev, chat)).toMatchObject({
      thrown: false
    })
    expect(existsSync(wt)).toBe(true)
  })

  it('a left-behind branch with a folder: its unsaved files are counted, and it merges or goes whole', async () => {
    const a = ((await createWorktree(root, { newBranch: 'superagent/a' })) as { path: string }).path
    put(a, 'new.txt', 'new\n')
    expect(await branchLoss(root, 'superagent/a', nobody)).toMatchObject({
      unsaved: 1,
      canMerge: true
    })
    expect(await mergeBranch(root, 'superagent/a', nobody)).toEqual({ kept: true })
    expect(read(root, 'new.txt')).toBe('new\n')
    expect(existsSync(a)).toBe(false)

    const b = ((await createWorktree(root, { newBranch: 'superagent/b' })) as { path: string }).path
    put(b, 'a.txt', 'b\n')
    const loss = (await branchLoss(root, 'superagent/b', nobody))!
    expect(await deleteBranch(root, 'superagent/b', loss.rev, nobody)).toEqual({ thrown: true })
    expect(existsSync(b)).toBe(false)
    expect(git(root, 'branch', '--list', 'superagent/b')).toBe('')
  })
})
