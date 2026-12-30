import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
  utimesSync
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

import { createWorktreeSet, cutRepo, renameCopy } from '../chat-copy'
import { ownWork, saveIgnoredFiles } from '../close-guard-core'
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
 * The re-review of #684 (cases N to T2, 2026-12-27): what each git command that resets, cleans, deletes or merges
 * takes for granted about the branch and the folder, tried where it is false. Each asserts the safe result.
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

const sha = (p: string, ref: string): string => git(p, 'rev-parse', ref)
const gitDir = (wt: string): string => git(wt, 'rev-parse', '--absolute-git-dir')
/** A copy from before the app noted which branch it was made with. */
const forget = (wt: string): void => rmSync(join(gitDir(wt), 'superagent-branch'), { force: true })
/** Everything a refusal must leave as it was. */
const state = (p: string, wt: string): string =>
  [
    git(p, 'for-each-ref', '--format=%(refname) %(objectname)'),
    git(wt, 'status', '--porcelain', '--untracked-files=all'),
    git(p, 'status', '--porcelain'),
    git(wt, 'symbolic-ref', '-q', 'HEAD')
  ].join('\n')

const both = async (wt: string): Promise<{ keep: string; thrown: string }> => {
  const k = await keepChanges('c', wt, 'title')
  const c = await chatChanges(wt)
  const t = await throwChanges('c', wt, c.rev)
  expect(k.kept).toBe(false)
  expect(t.thrown).toBe(false)
  return { keep: k.why ?? '', thrown: t.why ?? '' }
}

/** A project on `dev`, with work that is only on `main`. */
const onDev = (): string => {
  const p = repo(join(root, 'p'))
  git(p, 'branch', 'dev')
  commit(p, 'one-on-main.txt')
  commit(p, 'two-on-main.txt')
  git(p, 'checkout', '-q', 'dev')
  return p
}
/** A project on `main`, and the person's own branch with a week of work. */
const withFeature = (): string => {
  const p = repo(join(root, 'p'))
  git(p, 'checkout', '-q', '-b', 'feature-x')
  commit(p, 'week-1.txt')
  commit(p, 'week-2.txt')
  git(p, 'checkout', '-q', 'main')
  return p
}

describe('Keep and Throw away move only the branch the copy was made with', () => {
  for (const old of [false, true]) {
    const which = old ? ' (a copy from before the note)' : ''
    it('N, O the copy is on main: both refuse and name it, nothing moves' + which, async () => {
      const p = onDev()
      const wt = await mk(p)
      git(wt.path, 'checkout', '-q', 'main')
      put(wt.path, 'loose.txt', 'l')
      if (old) forget(wt.path)
      const was = state(p, wt.path)
      const shown = await chatChanges(wt.path)
      expect(shown).toMatchObject({ state: 'unknown' })
      expect(shown.why).toContain('“main”')
      const why = await both(wt.path)
      expect(why.keep).toContain('“main”')
      expect(why.keep).toContain('Nothing was changed.')
      expect(why.thrown).toContain('“main”')
      expect(state(p, wt.path)).toBe(was)
    })
    it("N2 the copy is on the person's branch: the same" + which, async () => {
      const p = withFeature()
      const wt = await mk(p)
      git(wt.path, 'checkout', '-q', 'feature-x')
      if (old) forget(wt.path)
      // A minute older than the copy, as a week of work is.
      const log = join(p, '.git', 'logs', 'refs', 'heads', 'feature-x')
      writeFileSync(
        log,
        readFileSync(log, 'utf8').replace(/> (\d+) /g, (_, n) => `> ${n - 60} `)
      )
      const was = state(p, wt.path)
      const why = await both(wt.path)
      expect(why.keep).toContain('“feature-x”')
      expect(why.thrown).toContain('“feature-x”')
      expect(state(p, wt.path)).toBe(was)
    })
    it('on its own branch both still work' + which, async () => {
      const p = repo(join(root, 'p'))
      const wt = await mk(p)
      if (old) forget(wt.path)
      commit(wt.path, 'kept.txt')
      expect(await keepChanges('c', wt.path, 't')).toMatchObject({ kept: true })
      expect(existsSync(join(p, 'kept.txt'))).toBe(true)
      expect(sha(p, wt.branch)).toBe(sha(p, 'main'))
      commit(wt.path, 'thrown.txt')
      const c = await chatChanges(wt.path)
      expect(await throwChanges('c', wt.path, c.rev)).toEqual({ thrown: true })
      expect(existsSync(join(wt.path, 'thrown.txt'))).toBe(false)
      expect(sha(p, wt.branch)).toBe(sha(p, 'main'))
    })
  }
  it('follows a rename, by the app and by git itself', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    expect(await renameCopy(wt.path, 'fix-header')).toMatchObject({ branch: 'fix-header' })
    commit(wt.path, 'one.txt')
    expect(await keepChanges('c', wt.path, 't')).toMatchObject({ kept: true })
    git(wt.path, 'branch', '-m', 'fix-footer')
    commit(wt.path, 'two.txt')
    expect(await keepChanges('c', wt.path, 't')).toMatchObject({ kept: true })
    expect(existsSync(join(p, 'two.txt'))).toBe(true)
  })
  it("a branch of the person's that took over the copy's name is still theirs", async () => {
    const p = withFeature()
    const log = join(p, '.git', 'logs', 'refs', 'heads', 'feature-x')
    writeFileSync(
      log,
      readFileSync(log, 'utf8').replace(/> (\d+) /g, (_, n) => `> ${n - 60} `)
    )
    const wt = await mk(p)
    git(wt.path, 'checkout', '-q', 'feature-x')
    git(wt.path, 'branch', '-M', 'feature-x', wt.branch)
    const was = state(p, wt.path)
    await both(wt.path)
    expect(state(p, wt.path)).toBe(was)
  })
  it('a copy made on a branch that was there, or started from other work', async () => {
    const p = withFeature()
    const on = await mk(p, { branch: 'feature-x', dir: join(p, '.worktrees', 'on') })
    const from = await mk(p, {
      newBranch: 'more',
      base: 'feature-x',
      dir: join(p, '.worktrees', 'from')
    })
    for (const wt of [on, from]) {
      put(wt.path, 'new.txt', 'n')
      const was = state(p, wt.path)
      await both(wt.path)
      expect(state(p, wt.path)).toBe(was)
    }
  })
  it('an old copy whose branch has no log in git: not sure, so no', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    commit(wt.path, 'w.txt')
    forget(wt.path)
    rmSync(join(p, '.git', 'logs', 'refs', 'heads', wt.branch))
    expect((await both(wt.path)).keep).toContain("can't tell whether that branch is its own")
    expect(git(p, 'log', '--format=%s', wt.branch)).toContain('add w.txt')
  })
  it('on no branch', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    git(wt.path, 'checkout', '-q', '--detach')
    commit(wt.path, 'w.txt')
    const at = sha(wt.path, 'HEAD')
    expect((await both(wt.path)).keep).toContain('on no branch')
    expect(sha(wt.path, 'HEAD')).toBe(at)
  })
  it('one repo of several on another branch: none of them lands or goes', async () => {
    const set = join(root, 'set')
    const [one, two] = [repo(join(set, 'one')), repo(join(set, 'two'))]
    git(two, 'branch', 'release')
    const made = (await createWorktreeSet(set))!
    for (const n of ['one', 'two']) await cutRepo(made.path, n)
    put(join(made.path, 'one'), 'new.txt', 'n')
    git(join(made.path, 'two'), 'checkout', '-q', 'release')
    commit(join(made.path, 'two'), 'late.txt')
    const was = [state(one, join(made.path, 'one')), state(two, join(made.path, 'two'))]
    const why = await both(made.path)
    expect(why.keep).toMatch(/^two: .*“release”/)
    expect([state(one, join(made.path, 'one')), state(two, join(made.path, 'two'))]).toEqual(was)
  })
})

describe('where a merge lands', () => {
  it('the base is checked out in another folder too: neither Keep nor Merge moves it from under it', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    commit(wt.path, 'w.txt')
    git(p, 'checkout', '-q', '-b', 'dev')
    git(p, 'worktree', 'add', '-q', join(root, 'elsewhere'), 'main')
    const was = state(p, wt.path)
    expect((await keepChanges('c', wt.path, 't')).why).toContain('elsewhere')
    expect((await mergeBranch(p, wt.branch, nobody)).why).toContain('elsewhere')
    expect(state(p, wt.path)).toBe(was)
    expect(git(join(root, 'elsewhere'), 'status', '--porcelain')).toBe('')
  })
  it("the project folder is half way through the person's own merge: it stays theirs to finish", async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    commit(wt.path, 'w.txt')
    git(p, 'checkout', '-q', '-b', 'side')
    commit(p, 's.txt')
    git(p, 'checkout', '-q', 'main')
    git(p, 'merge', '-q', '--no-ff', '--no-commit', 'side')
    const was = state(p, wt.path)
    expect((await keepChanges('c', wt.path, 't')).why).toContain('half way through a merge')
    expect((await mergeBranch(p, wt.branch, nobody)).why).toContain('half way through a merge')
    expect(existsSync(join(p, '.git', 'MERGE_HEAD'))).toBe(true)
    expect(state(p, wt.path)).toBe(was)
  })
  it('R a .superagent git does not ignore stays out of the commit, and in the project', async () => {
    const p = repo(join(root, 'p'))
    for (const how of ['keep', 'merge']) {
      const wt = await mk(p, { newBranch: 'r-' + how, dir: join(p, '.worktrees', 'r-' + how) })
      for (const at of ['.superagent', 'app/.superagent']) {
        mkdirSync(join(wt.path, at), { recursive: true })
        put(wt.path, `${at}/${how}.png`, 'm')
      }
      put(wt.path, how + '.txt', 'work')
      // Not hidden by an earlier round's rule.
      writeFileSync(join(p, '.git', 'info', 'exclude'), '.worktrees/\n')
      const r =
        how === 'keep'
          ? await keepChanges('c', wt.path, 't')
          : await mergeBranch(p, wt.branch, nobody)
      expect(r).toMatchObject({ kept: true })
      const files = git(p, 'ls-tree', '-r', '--name-only', 'main')
      expect(files).toContain(how + '.txt')
      expect(files).not.toContain('.superagent')
      if (how === 'keep') expect(read(wt.path, 'app/.superagent/keep.png')).toBe('m')
      else {
        // git lists app/ as ignored as a whole, so that one is copied as well as moved.
        const saved = savedIn(p).filter((f) => f.endsWith('merge.png'))
        expect(saved).toContain('r-merge/files/merge.png')
        expect(saved).toContain('r-merge/app/merge.png')
      }
    }
  })
})

describe('Throw away in a folder of repos', () => {
  const made = async (): Promise<string> => {
    const set = join(root, 'set')
    repo(join(set, 'one'))
    return (await createWorktreeSet(set))!.path
  }
  it('P a loose repository, at any depth: named, and nothing goes', async () => {
    const at = await made()
    for (const [n, dir] of ['tool', 'a/b/c/d/deep'].entries()) {
      const tool = repo(join(at, dir))
      commit(tool, 'months.txt')
      put(at, `note-${n}.txt`, 'n')
      const c = await chatChanges(at)
      const shown = c.files.map((f) => f.path)
      expect(shown).toContain(`${dir} (a git repository of its own)`)
      expect(shown).toContain(`${dir}/months.txt`)
      const r = await throwChanges('c', at, c.rev)
      expect(r.why).toContain(dir)
      expect(r.thrown).toBe(false)
      expect(existsSync(join(tool, '.git'))).toBe(true)
      expect(existsSync(join(at, `note-${n}.txt`))).toBe(true)
      rmSync(join(at, dir.split('/')[0]), { recursive: true })
    }
    execFileSync('git', ['init', '-q', '--bare', join(at, 'store.git')])
    const c = await chatChanges(at)
    expect((await throwChanges('c', at, c.rev)).why).toContain('store.git')
    expect(existsSync(join(at, 'store.git', 'HEAD'))).toBe(true)
  })
  it('P mockups deeper down go to the project first; every other file was named', async () => {
    const at = await made()
    mkdirSync(join(at, 'notes', 'x', 'y', 'z', '.superagent'), { recursive: true })
    mkdirSync(join(at, 'notes', '.superagent'))
    mkdirSync(join(at, '.superagent'))
    put(at, 'notes/.superagent/mockup.png', 'm')
    put(at, 'notes/x/y/z/.superagent/deep.png', 'd')
    put(at, '.superagent/top.png', 't')
    put(at, 'notes/plan.md', 'plan')
    const c = await chatChanges(at)
    expect(c.files.map((f) => f.path)).toEqual(['notes/plan.md'])
    expect(await throwChanges('c', at, c.rev)).toEqual({ thrown: true })
    expect(existsSync(join(at, 'notes'))).toBe(false)
    expect(read(at, '.superagent/top.png')).toBe('t')
    const saved = savedIn(join(root, 'set'))
    expect(saved.some((f) => f.endsWith('mockup.png'))).toBe(true)
    expect(saved.some((f) => f.endsWith('deep.png'))).toBe(true)
  })
  it('a file deep in a loose folder that changed since the look stops it', async () => {
    const at = await made()
    mkdirSync(join(at, 'notes'))
    put(at, 'notes/plan.md', 'plan')
    const c = await chatChanges(at)
    put(at, 'notes/plan.md', 'a longer plan')
    // The folder itself does not look changed.
    utimesSync(join(at, 'notes'), 1, 1)
    expect(await throwChanges('c', at, c.rev)).toMatchObject({ thrown: false, moved: true })
    expect(read(at, 'notes/plan.md')).toBe('a longer plan')
  })
})

describe('what goes with a branch folder', () => {
  const sub = async (): Promise<{ p: string; wt: { path: string; branch: string } }> => {
    const lib = repo(join(root, 'lib'))
    const p = repo(join(root, 'p'))
    git(p, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, 'lib')
    git(p, 'commit', '-q', '-m', 'sub')
    const wt = await mk(p)
    git(wt.path, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init')
    put(join(wt.path, 'lib'), 'local.env', 'ONLY-HERE')
    return { p, wt }
  }
  const envIn = (p: string): string[] =>
    savedIn(p)
      .filter((f) => f.endsWith('local.env'))
      .map((f) => read(join(p, '.superagent', 'from-agents'), f))

  it('Q an ignored file inside a submodule is saved before a delete', async () => {
    const { p, wt } = await sub()
    const info = (await branchLoss(p, wt.branch, nobody))!
    expect(await deleteBranch(p, wt.branch, info.rev, nobody)).toEqual({ thrown: true })
    expect(existsSync(wt.path)).toBe(false)
    expect(envIn(p)).toEqual(['ONLY-HERE'])
  })
  it('Q and before a merge', async () => {
    const { p, wt } = await sub()
    put(wt.path, 'w.txt', 'w')
    expect(await mergeBranch(p, wt.branch, nobody)).toEqual({ kept: true })
    expect(envIn(p)).toEqual(['ONLY-HERE'])
  })
  it("the Mac's close sees it too, once: saved is saved", async () => {
    const { p, wt } = await sub()
    expect((await ownWork(wt.path)).files).toBe(1)
    expect(await saveIgnoredFiles({ cwd: wt.path, projectPath: p, title: 't' })).toBe(true)
    expect((await ownWork(wt.path)).files).toBe(0)
  })
  it('a .superagent deeper than the usual look moves to the project', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    mkdirSync(join(wt.path, 'a/b/c/d/.superagent'), { recursive: true })
    put(wt.path, 'a/b/c/d/.superagent/shot.png', 's')
    const info = (await branchLoss(p, wt.branch, nobody))!
    expect(await deleteBranch(p, wt.branch, info.rev, nobody)).toEqual({ thrown: true })
    expect(savedIn(p).some((f) => f.endsWith('shot.png'))).toBe(true)
  })
  it('a program that starts while the files are saved stops both', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    const late = (): (() => Promise<boolean>) => {
      let n = 0
      return async () => n++ > 0
    }
    const info = (await branchLoss(p, wt.branch, nobody))!
    expect((await deleteBranch(p, wt.branch, info.rev, nobody, late())).why).toContain('still runs')
    expect(existsSync(wt.path)).toBe(true)
    commit(wt.path, 'w.txt')
    const r = await mergeBranch(p, wt.branch, nobody, late())
    expect(r).toMatchObject({ kept: false })
    expect(r.why).toContain('Its changes are on main.')
    expect(existsSync(wt.path)).toBe(true)
  })
  it("the folder moved to the person's branch during a merge: that branch and the folder stay", async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    commit(wt.path, 'w.txt')
    let n = 0
    const switches = async (): Promise<boolean> => {
      if (n++) git(wt.path, 'checkout', '-q', '-b', 'mine')
      return false
    }
    expect(await mergeBranch(p, wt.branch, nobody, switches)).toMatchObject({ kept: false })
    expect(branches(p)).toContain('mine')
    expect(existsSync(wt.path)).toBe(true)
  })
})

describe('T2 a branch whose folder is away from it', () => {
  it('half way through a rebase: the live chat is named, and without one the rebase is', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    commit(wt.path, 'a.txt', 'chat\n')
    commit(p, 'a.txt', 'main side\n')
    try {
      execFileSync('git', ['rebase', 'main'], { cwd: wt.path, stdio: 'ignore' })
    } catch {
      // stops at the clash
    }
    const tip = sha(p, wt.branch)
    for (const [chat, word] of [
      [chatInLike(wt.path), '“live chat”'],
      [nobody, 'half way through a rebase']
    ] as const) {
      const info = (await branchLoss(p, wt.branch, chat))!
      expect(info.refused).toContain(word)
      expect(info.canMerge).toBeUndefined()
      expect((await deleteBranch(p, wt.branch, info.rev, chat)).why).toContain(word)
    }
    expect(sha(p, wt.branch)).toBe(tip)
  })
  it('on a bare commit, or bisecting', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    commit(wt.path, 'w.txt')
    for (const old of [false, true]) {
      if (old) forget(wt.path)
      git(wt.path, 'checkout', '-q', '--detach')
      const info = (await branchLoss(p, wt.branch, chatInLike(wt.path)))!
      expect(info.refused).toContain('“live chat”')
      expect(await deleteBranch(p, wt.branch, info.rev, chatInLike(wt.path))).toMatchObject({
        thrown: false
      })
      git(wt.path, 'checkout', '-q', wt.branch)
    }
    git(wt.path, 'bisect', 'start')
    git(wt.path, 'checkout', '-q', '--detach')
    expect((await branchLoss(p, wt.branch, nobody))!.refused).toContain('half way through a bisect')
    expect(branches(p)).toContain(wt.branch)
  })
  it('its chat is on another branch for now', async () => {
    const p = repo(join(root, 'p'))
    const wt = await mk(p)
    commit(wt.path, 'w.txt')
    git(wt.path, 'checkout', '-q', '-b', 'aside')
    const info = (await branchLoss(p, wt.branch, chatInLike(wt.path)))!
    expect(info.refused).toContain('“live chat”')
    // With nobody there any more it is a branch like others: shown, then deleted.
    const free = (await branchLoss(p, wt.branch, nobody))!
    expect(free).toMatchObject({ commits: 1 })
    expect(free.refused).toBeUndefined()
    expect(await deleteBranch(p, wt.branch, free.rev, nobody)).toEqual({ thrown: true })
    expect(existsSync(wt.path)).toBe(true)
  })
})
