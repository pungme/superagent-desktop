import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
  symlinkSync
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
import { realFolder, runsIn, sharesFolder } from './chat-folders'
import { createWorktree } from '../files'
import {
  branchLoss,
  chatChanges,
  deleteBranch,
  keepChanges,
  mergeBranch,
  throwChanges
} from './chat-changes'

/**
 * The cases of the independent review of #684 (A to M, 2026-12-27) and what it asked to look for beside them:
 * work that a delete, a merge or a throw away would have taken without a word. `chatInLike` is the review's own
 * plain comparison of text; the app's real one is chat-folders.ts, tested at the end.
 */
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

const mk = async (
  dir: string,
  opts?: Parameters<typeof createWorktree>[1]
): Promise<{ path: string; branch: string }> => (await createWorktree(dir, opts))!
const commit = (d: string, f: string, t = 'x\n'): void => {
  put(d, f, t)
  git(d, 'add', '-A')
  git(d, 'commit', '-q', '-m', 'add ' + f)
}
const chatInLike =
  (cwd: string) =>
  (p: string): { title: string } | undefined =>
    p.replace(/\/+$/, '') === cwd.replace(/\/+$/, '') ? { title: 'live chat' } : undefined

const branches = (p: string): string => git(p, 'branch', '--list', '--format=%(refname:short)')
/** Everything saved for the person in the project, by name. */
const savedIn = (p: string): string[] => {
  const at = join(p, '.superagent', 'from-agents')
  return existsSync(at) ? (readdirSync(at, { recursive: true }) as string[]) : []
}

describe('deleting or merging a branch', () => {
  it('A its base branch is gone: it says it cannot tell, and deletes nothing', async () => {
    const p = repo(join(root, 'p'))
    git(p, 'checkout', '-q', '-b', 'feature')
    const wt = await mk(p)
    commit(wt.path, 'precious.txt')
    git(p, 'checkout', '-q', 'main')
    git(p, 'branch', '-q', '-D', 'feature')
    const info = (await branchLoss(p, wt.branch, nobody))!
    expect(info.refused).toContain("the Mac can't tell what would be lost")
    expect(info.canMerge).toBeUndefined()
    expect(info.unknown).toBe(true)
    expect(await deleteBranch(p, wt.branch, info.rev, nobody)).toMatchObject({ thrown: false })
    expect(await mergeBranch(p, wt.branch, nobody)).toMatchObject({ kept: false })
    expect(existsSync(join(wt.path, 'precious.txt'))).toBe(true)
    expect(branches(p)).toContain(wt.branch)
  })
  it('git that does not answer at all is not "already gone"', async () => {
    const info = await branchLoss(join(root, 'no-repo-here'), 'x', nobody).catch(() => 'threw')
    expect(info).toMatchObject({ refused: expect.stringContaining("can't tell") })
    mkdirSync(join(root, 'plain'))
    expect(await deleteBranch(join(root, 'plain'), 'x', '', nobody)).toMatchObject({
      thrown: false
    })
  })
  it('a folder whose own .git is broken is not judged by the project around it', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    put(wt.path, 'work.txt', 'w')
    put(wt.path, '.git', 'gitdir: /nowhere')
    const info = (await branchLoss(p, wt.branch, nobody))!
    expect(info.refused).toBeTruthy()
    expect(await deleteBranch(p, wt.branch, info.rev, nobody)).toMatchObject({ thrown: false })
    expect(read(wt.path, 'work.txt')).toBe('w')
  })
  it('B a live chat in the project reached through a link', async () => {
    const real = repo(join(root, 'real'))
    const p = join(root, 'link')
    symlinkSync(real, p)
    const wt = await mk(p)
    put(wt.path, 'work.txt', 'agent work\n')
    const info = (await branchLoss(p, wt.branch, chatInLike(wt.path)))!
    expect(info.refused).toContain('live chat')
    expect(info.canMerge).toBeUndefined()
    expect(await deleteBranch(p, wt.branch, info.rev, chatInLike(wt.path))).toMatchObject({
      thrown: false
    })
    expect(await mergeBranch(p, wt.branch, chatInLike(wt.path))).toMatchObject({ kept: false })
    expect(read(wt.path, 'work.txt')).toBe('agent work\n')
  })
  it('C a repository of its own in the folder: named, and nothing is deleted', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    const inner = repo(join(wt.path, 'vendored'))
    commit(inner, 'months.txt')
    const info = (await branchLoss(p, wt.branch, nobody))!
    expect(info.refused).toContain('vendored')
    expect(await deleteBranch(p, wt.branch, info.rev, nobody)).toMatchObject({ thrown: false })
    expect(read(inner, 'months.txt')).toBe('x\n')
  })
  it('an ignored folder with a repository in it stops the delete too', async () => {
    const p = repo(join(root, 'p'))
    put(p, '.gitignore', 'local.env\nprivate/\n')
    git(p, 'commit', '-qam', 'ignore')
    const wt = await mk(p)
    commit(repo(join(wt.path, 'private')), 'months.txt')
    const info = (await branchLoss(p, wt.branch, nobody))!
    expect(await deleteBranch(p, wt.branch, info.rev, nobody)).toMatchObject({ thrown: false })
    expect(existsSync(join(wt.path, 'private', 'months.txt'))).toBe(true)
  })
  it.each(['delete', 'merge'])(
    'D %s saves ignored files and .superagent to the project first',
    async (how) => {
      const p = repo(join(root, 'p'))
      const ex = join(p, '.git', 'info', 'exclude')
      writeFileSync(ex, '.superagent/\n.worktrees/\n')
      const wt = await mk(p, { newBranch: 'b', dir: join(p, '.worktrees', 'w') })
      mkdirSync(join(wt.path, '.superagent'))
      put(wt.path, '.superagent/mockup.png', 'm')
      put(wt.path, 'local.env', 'SECRET')
      commit(wt.path, 'b.txt', 'changed\n')
      const info = (await branchLoss(p, wt.branch, nobody))!
      if (how === 'delete')
        expect(await deleteBranch(p, wt.branch, info.rev, nobody)).toEqual({ thrown: true })
      else expect(await mergeBranch(p, wt.branch, nobody)).toEqual({ kept: true })
      expect(existsSync(wt.path)).toBe(false)
      expect(branches(p)).toBe('main')
      const kept = savedIn(p)
      expect(kept.some((f) => f.endsWith('local.env'))).toBe(true)
      expect(kept.some((f) => f.endsWith('mockup.png'))).toBe(true)
      expect(read(p, 'b.txt')).toBe(how === 'merge' ? 'changed\n' : 'b\n')
    }
  )
  it('D a .superagent that git tracks does not stop the delete half way', async () => {
    const p = repo(join(root, 'p'))
    mkdirSync(join(p, '.superagent'))
    commit(p, '.superagent/notes.md')
    const wt = await mk(p)
    const info = (await branchLoss(p, wt.branch, nobody))!
    expect(await deleteBranch(p, wt.branch, info.rev, nobody)).toEqual({ thrown: true })
    expect(existsSync(wt.path)).toBe(false)
  })
  it('E a checkout the person made outside .worktrees is theirs, and stays', async () => {
    const p = repo(join(root, 'p'))
    const out = join(root, 'my-own-checkout')
    git(p, 'worktree', 'add', '-q', '-b', 'mine', out)
    put(out, 'local.env', 'SECRET')
    const info = (await branchLoss(p, 'mine', nobody))!
    expect(info.refused).toContain('my-own-checkout')
    expect(await deleteBranch(p, 'mine', info.rev, nobody)).toMatchObject({ thrown: false })
    expect(read(out, 'local.env')).toBe('SECRET')
    expect(branches(p)).toContain('mine')
  })
  it('I what was written since the person looked stops it', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    const info = (await branchLoss(p, wt.branch, nobody))!
    commit(wt.path, 'late.txt')
    expect(await deleteBranch(p, wt.branch, info.rev, nobody)).toMatchObject({ moved: true })
    const c = await chatChanges(wt.path)
    put(wt.path, 'later.txt', 'z')
    expect(await throwChanges('c1', wt.path, c.rev)).toMatchObject({ moved: true })
    expect(existsSync(join(wt.path, 'later.txt'))).toBe(true)
  })
  it('J a branch folder that is one repo of a chat in a folder of repos', async () => {
    const set = join(root, 'set')
    mkdirSync(set)
    const one = repo(join(set, 'one'))
    repo(join(set, 'two'))
    const made = (await createWorktreeSet(set))!
    await cutRepo(made.path, 'one')
    const member = join(made.path, 'one')
    put(member, 'work.txt', 'running agent\n')
    const branch = git(member, 'symbolic-ref', '--short', 'HEAD')
    const chat = chatInLike(made.path)
    const info = (await branchLoss(one, branch, chat))!
    expect(info.refused).toContain('live chat')
    expect(await deleteBranch(one, branch, info.rev, chat)).toMatchObject({ thrown: false })
    expect(await mergeBranch(one, branch, chat)).toMatchObject({ kept: false })
    expect(read(member, 'work.txt')).toBe('running agent\n')
  })
  it('L no note of its base: the branch it names is the one it lands on', async () => {
    const p = repo(join(root, 'p'))
    git(p, 'checkout', '-q', '-b', 'dev')
    const wtp = join(p, '.worktrees', 'by-hand')
    git(p, 'worktree', 'add', '-q', '-b', 'side', wtp, 'main')
    commit(wtp, 'side.txt')
    const info = (await branchLoss(p, 'side', nobody))!
    expect(info).toMatchObject({ base: 'dev', canMerge: true, commits: 1 })
    // The project went to another branch since the person looked: asked again, not landed there.
    git(p, 'checkout', '-q', 'main')
    expect(await mergeBranch(p, 'side', nobody, undefined, 'dev')).toMatchObject({ kept: false })
    git(p, 'checkout', '-q', 'dev')
    expect(await mergeBranch(p, 'side', nobody, undefined, 'dev')).toEqual({ kept: true })
    expect(git(p, 'ls-tree', '--name-only', 'dev')).toContain('side.txt')
    expect(git(p, 'ls-tree', '--name-only', 'main')).not.toContain('side.txt')
  })
  it('M a locked folder stays whole', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    put(wt.path, 'u.txt', 'u')
    git(p, 'worktree', 'lock', wt.path)
    const info = (await branchLoss(p, wt.branch, nobody))!
    expect(info.refused).toContain('locked')
    expect(await deleteBranch(p, wt.branch, info.rev, nobody)).toMatchObject({ thrown: false })
    expect(read(wt.path, 'u.txt')).toBe('u')
  })
  it('a program that still runs in the folder stops both, and so does not knowing', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    commit(wt.path, 'x.txt')
    const info = (await branchLoss(p, wt.branch, nobody))!
    for (const runs of [true, null]) {
      const r = async (): Promise<boolean | null> => runs
      expect(await deleteBranch(p, wt.branch, info.rev, nobody, r)).toMatchObject({ thrown: false })
      expect(await mergeBranch(p, wt.branch, nobody, r)).toMatchObject({ kept: false })
    }
    expect(existsSync(join(wt.path, 'x.txt'))).toBe(true)
    expect(git(p, 'log', '--format=%s', 'main')).toBe('first')
  })
  it('a commit without a message is counted', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    put(wt.path, 'x.txt', 'x')
    git(wt.path, 'add', '-A')
    git(wt.path, 'commit', '-q', '--allow-empty-message', '-m', '')
    expect(await branchLoss(p, wt.branch, nobody)).toMatchObject({ commits: 1 })
  })
  it('a merge that clashes leaves the branch as it was, loose files and all', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    put(wt.path, 'a.txt', 'chat\n')
    put(wt.path, 'new.txt', 'n\n')
    commit(p, 'a.txt', 'main side\n')
    const head = git(wt.path, 'rev-parse', 'HEAD')
    expect(await mergeBranch(p, wt.branch, nobody)).toMatchObject({ kept: false, clash: true })
    expect(git(wt.path, 'rev-parse', 'HEAD')).toBe(head)
    expect(read(wt.path, 'a.txt')).toBe('chat\n')
  })
})

describe("a chat's own copy", () => {
  it('F Keep that clashes changes nothing, in the copy either', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    put(wt.path, 'a.txt', 'chat\n')
    put(wt.path, 'new.txt', 'n\n')
    commit(p, 'a.txt', 'main side\n')
    const now = (): string[] => [
      git(wt.path, 'rev-parse', 'HEAD'),
      git(wt.path, 'status', '--porcelain'),
      git(p, 'rev-parse', 'HEAD')
    ]
    const before = now()
    expect(await keepChanges('c1', wt.path, 't')).toMatchObject({ kept: false, clash: true })
    expect(now()).toEqual(before)
  })
  it('G Throw away leaves the mockups, ignored or not', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    mkdirSync(join(wt.path, '.superagent'))
    put(wt.path, '.superagent/mockup.png', 'm')
    put(wt.path, 'x.txt', 'x')
    const c = await chatChanges(wt.path)
    expect(c.files.map((f) => f.path)).toEqual(['x.txt'])
    expect(await throwChanges('c1', wt.path, c.rev)).toEqual({ thrown: true })
    expect(existsSync(join(wt.path, 'x.txt'))).toBe(false)
    expect(read(wt.path, '.superagent/mockup.png')).toBe('m')
    expect((await chatChanges(wt.path)).state).toBe('none')
  })
  it('H Keep half way through a merge puts no conflict markers in the project', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    commit(wt.path, 'a.txt', 'chat\n')
    commit(p, 'a.txt', 'main side\n')
    expect(() => git(wt.path, 'merge', 'main')).toThrow()
    const r = await keepChanges('c1', wt.path, 't')
    expect(r).toMatchObject({ kept: false, why: expect.stringContaining('half way') })
    expect(read(p, 'a.txt')).toBe('main side\n')
  })
  it('K folder of repos with only mockups: nothing to keep or throw away, and they stay', async () => {
    const set = join(root, 'set')
    mkdirSync(set)
    repo(join(set, 'one'))
    repo(join(set, 'two'))
    const made = (await createWorktreeSet(set))!
    mkdirSync(join(made.path, '.superagent'))
    put(made.path, '.superagent/m.png', 'm')
    const c = await chatChanges(made.path)
    expect(c).toMatchObject({ state: 'none', files: [] })
    await throwChanges('c', made.path, c.rev)
    expect(read(made.path, '.superagent/m.png')).toBe('m')
  })
  it('a base with no history in common: it cannot tell, and throws nothing away', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    commit(wt.path, 'precious.txt')
    git(p, 'checkout', '-q', '--orphan', 'fresh')
    git(p, 'commit', '-qm', 'again')
    git(p, 'branch', '-f', 'main', 'fresh')
    const c = await chatChanges(wt.path)
    expect(c.state).toBe('unknown')
    expect(await throwChanges('c1', wt.path, c.rev)).toMatchObject({ thrown: false })
    expect(existsSync(join(wt.path, 'precious.txt'))).toBe(true)
  })
})

describe('who works in a folder', () => {
  it('through a link, in other capitals, above it and below it', () => {
    const real = join(root, 'Real', '.worktrees', 'a')
    mkdirSync(join(real, 'web'), { recursive: true })
    symlinkSync(join(root, 'Real'), join(root, 'link'))
    expect(sharesFolder(join(root, 'link', '.worktrees', 'a') + '/', real)).toBe(true)
    // A disk that tells capitals apart has no such second spelling.
    if (existsSync(join(root, 'real')))
      expect(sharesFolder(join(root, 'real', '.worktrees', 'A'), real)).toBe(true)
    expect(sharesFolder(real, join(real, 'web'))).toBe(true)
    expect(sharesFolder(join(real, 'web'), real)).toBe(true)
  })
  it("not a chat in the project's own folder, nor a neighbour whose name starts the same", () => {
    const real = join(root, '.worktrees', 'a')
    mkdirSync(real, { recursive: true })
    mkdirSync(`${real}-2`)
    expect(sharesFolder(root, real)).toBe(false)
    expect(sharesFolder(`${real}-2`, real)).toBe(false)
    expect(sharesFolder(join(root, 'gone'), real)).toBe(false)
  })
  it('a folder that is not there keeps its name', () => {
    expect(realFolder(join(root, 'no', 'such'))).toBe(join(root, 'no', 'such'))
  })
  it.skipIf(process.platform === 'win32')(
    'a program below it, until it ends',
    async () => {
      const at = join(root, 'Ünder', 'deep')
      mkdirSync(at, { recursive: true })
      expect(await runsIn(join(root, 'Ünder'))).toBe(false)
      const child = spawn('sleep', ['60'], { cwd: at })
      try {
        await vi.waitFor(async () => expect(await runsIn(join(root, 'Ünder'))).toBe(true), 20_000)
      } finally {
        child.kill('SIGKILL')
      }
    },
    60_000
  )
})
