import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * The sweep of `.worktrees` against real folders and real git: a project that is a folder of repos
 * (copies of links, worktrees cut into them) and one that is a single repo, each with an origin
 * remote so "on the remote main" means what it does on a real Mac.
 */
vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, on: () => undefined },
  shell: {},
  nativeImage: {},
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('./store', () => ({
  // No other chat anywhere: whether one holds a copy is shared-copy-delete.test.ts.
  getDb: () => ({ prepare: () => ({ all: () => [] }) }),
  chatIdByCwd: () => null,
  getChat: () => undefined,
  setChatCwd: () => undefined,
  takePendingBranch: () => true
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))

import { createWorktreeSet, cutRepo, removeCopy } from './chat-copy'
import { MIN_AGE_MS, keptSig, sweepAll, sweepLine, type SweepDeps } from './folder-sweep-core'
import { isShellFolder, removeShellFolder } from './leftover-folder'

const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com'
}
const saved = { ...process.env }
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()

let tmp: string
/** A folder of repos (the superagent / wepush shape). */
let project: string

/** A repo with one commit on main, pushed to its own bare origin. */
function repo(dir: string): string {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'README.md'), 'hi\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'first')
  const origin = join(tmp, 'origins', dir.split('/').slice(-2).join('-') + '.git')
  mkdirSync(origin, { recursive: true })
  git(origin, 'init', '-q', '--bare', '-b', 'main')
  git(dir, 'remote', 'add', 'origin', origin)
  git(dir, 'push', '-q', '-u', 'origin', 'main')
  git(dir, 'remote', 'set-head', 'origin', 'main')
  return dir
}

/** Make a folder (and its .json) look two hours old. */
function age(path: string): void {
  const t = new Date(Date.now() - 2 * 3_600_000)
  if (existsSync(path)) utimesSync(path, t, t)
  if (existsSync(`${path}.json`)) utimesSync(`${path}.json`, t, t)
}

/** A copy of the folder-of-repos project with a worktree of `api`, nobody's any more. */
async function copyWithWorktree(branch: string): Promise<string> {
  const set = (await createWorktreeSet(project, { newBranch: branch, autoName: true }))!.path
  expect(await cutRepo(set, 'api')).toMatchObject({ ok: true })
  return set
}

function deps(over: Partial<SweepDeps> = {}): SweepDeps & { removed: string[] } {
  const removed: string[] = []
  return {
    now: () => Date.now(),
    projects: () => [{ workspaceId: 'ws', path: project }],
    chatCwds: () => [],
    free: () => true,
    cwdsInUse: async () => [],
    removeCopy: async (p, wt, o) => {
      removed.push(wt)
      return removeCopy(p, wt, o)
    },
    worktrees: true,
    removed,
    ...over
  }
}

const branches = (dir: string): string[] =>
  git(dir, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n')

beforeEach(() => {
  Object.assign(process.env, env)
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'sa-sweep-')))
  project = join(tmp, 'proj')
  mkdirSync(project)
  repo(join(project, 'api'))
  repo(join(project, 'web'))
  writeFileSync(join(project, 'notes.md'), 'the project’s own notes\n')
})
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  for (const k of Object.keys(env)) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

describe('folders of links', () => {
  it('removes one no chat uses, with its .json, never following a link', async () => {
    const set = (await createWorktreeSet(project))!.path
    expect(isShellFolder(set)).toBe(true)
    age(set)
    const [r] = await sweepAll(deps())
    expect(r.shells).toEqual([set])
    expect(existsSync(set)).toBe(false)
    expect(existsSync(`${set}.json`)).toBe(false)
    // What the links pointed at is the project's, and is all still there.
    expect(readFileSync(join(project, 'notes.md'), 'utf8')).toBe('the project’s own notes\n')
    expect(readFileSync(join(project, 'api', 'README.md'), 'utf8')).toBe('hi\n')
    expect(existsSync(join(project, 'web', '.git'))).toBe(true)
  })

  it('removes them even while worktree cleanup is off (there is no work in them)', async () => {
    const set = (await createWorktreeSet(project))!.path
    age(set)
    const [r] = await sweepAll(deps({ worktrees: false }))
    expect(r.shells).toEqual([set])
  })

  it('removes a lone wt-*.json whose folder is gone', async () => {
    const lone = join(project, '.worktrees', 'wt-gone')
    mkdirSync(join(project, '.worktrees'), { recursive: true })
    writeFileSync(`${lone}.json`, '{"branch":"x","autoName":true}\n')
    age(lone)
    const [r] = await sweepAll(deps())
    expect(r.metas).toBe(1)
    expect(existsSync(`${lone}.json`)).toBe(false)
  })

  it('keeps one a chat still uses, a young one, and one a process works in', async () => {
    const used = (await createWorktreeSet(project))!.path
    const young = (await createWorktreeSet(project))!.path
    const busy = (await createWorktreeSet(project))!.path
    age(used)
    age(busy)
    const [r] = await sweepAll(
      deps({ chatCwds: () => [used], cwdsInUse: async () => [join(busy, 'web')] })
    )
    expect(r.shells).toEqual([])
    for (const p of [used, young, busy]) expect(existsSync(p)).toBe(true)
  })

  it('does nothing at all when it cannot read which folders processes work in', async () => {
    const set = (await createWorktreeSet(project))!.path
    age(set)
    expect(await sweepAll(deps({ cwdsInUse: async () => null }))).toEqual([])
    expect(existsSync(set)).toBe(true)
  })

  it('moves a real .superagent to the project before removing the folder', async () => {
    const set = (await createWorktreeSet(project))!.path
    mkdirSync(join(set, '.superagent'))
    writeFileSync(join(set, '.superagent', 'shot.png'), 'png')
    age(set)
    const [r] = await sweepAll(deps())
    expect(r.shells).toEqual([set])
    const moved = join(project, '.superagent', 'from-agents', set.split('/').pop()!, 'files')
    expect(readFileSync(join(moved, 'shot.png'), 'utf8')).toBe('png')
  })

  it('keeps a copy with files of its own', async () => {
    const set = (await createWorktreeSet(project))!.path
    writeFileSync(join(set, 'plan.md'), 'mine')
    age(set)
    const [r] = await sweepAll(deps())
    expect(r.kept).toEqual([{ path: set, branch: null, reason: 'unsaved' }])
    expect(readFileSync(join(set, 'plan.md'), 'utf8')).toBe('mine')
  })
})

describe('worktrees whose agent is gone', () => {
  it('removes a clean one whose HEAD is on the remote main; its branch stays', async () => {
    const set = await copyWithWorktree('beta-50')
    age(set)
    const [r] = await sweepAll(deps())
    expect(r.worktrees).toEqual([{ path: set, branch: 'beta-50' }])
    expect(existsSync(set)).toBe(false)
    expect(existsSync(`${set}.json`)).toBe(false)
    expect(branches(join(project, 'api'))).toEqual(['beta-50', 'main'])
    expect(git(join(project, 'api'), 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  it('keeps one with uncommitted changes', async () => {
    const set = await copyWithWorktree('dirty')
    writeFileSync(join(set, 'api', 'README.md'), 'changed\n')
    age(set)
    const [r] = await sweepAll(deps())
    expect(r.kept).toEqual([{ path: set, branch: 'dirty', reason: 'unsaved' }])
    expect(r.worktrees).toEqual([])
    expect(readFileSync(join(set, 'api', 'README.md'), 'utf8')).toBe('changed\n')
  })

  it('keeps one with an untracked file', async () => {
    const set = await copyWithWorktree('untracked')
    writeFileSync(join(set, 'api', 'new.ts'), 'x')
    age(set)
    const [r] = await sweepAll(deps())
    expect(r.kept[0]).toMatchObject({ path: set, reason: 'unsaved' })
    expect(existsSync(join(set, 'api', 'new.ts'))).toBe(true)
  })

  it('keeps one with commits that are only on the local main, not the remote one', async () => {
    const set = await copyWithWorktree('unmerged')
    const wt = join(set, 'api')
    writeFileSync(join(wt, 'feature.ts'), 'x')
    git(wt, 'add', '-A')
    git(wt, 'commit', '-q', '-m', 'feature')
    // Merged locally, never pushed: not on the remote main.
    git(join(project, 'api'), 'merge', '-q', '--ff-only', 'unmerged')
    age(set)
    const [r] = await sweepAll(deps())
    expect(r.kept).toEqual([{ path: set, branch: 'unmerged', reason: 'unmerged' }])
    expect(existsSync(set)).toBe(true)
    expect(branches(join(project, 'api'))).toContain('unmerged')
  })

  it('removes one whose commits are pushed to its own remote branch (not on main); the branch stays', async () => {
    const set = await copyWithWorktree('pushed-only')
    const wt = join(set, 'api')
    writeFileSync(join(wt, 'feature.ts'), 'x')
    git(wt, 'add', '-A')
    git(wt, 'commit', '-q', '-m', 'feature')
    git(wt, 'push', '-q', 'origin', 'HEAD:pushed-only')
    age(set)
    const [r] = await sweepAll(deps())
    expect(r.worktrees).toEqual([{ path: set, branch: 'pushed-only' }])
    expect(r.kept).toEqual([])
    expect(branches(join(project, 'api'))).toContain('pushed-only')
    expect(git(join(project, 'api'), 'log', '-1', '--format=%s', 'pushed-only')).toBe('feature')
  })

  it('removes one whose commits were pushed to the remote main', async () => {
    const set = await copyWithWorktree('landed')
    const wt = join(set, 'api')
    writeFileSync(join(wt, 'feature.ts'), 'x')
    git(wt, 'add', '-A')
    git(wt, 'commit', '-q', '-m', 'feature')
    git(wt, 'push', '-q', 'origin', 'HEAD:main')
    git(join(project, 'api'), 'fetch', '-q', 'origin')
    age(set)
    const [r] = await sweepAll(deps())
    expect(r.worktrees).toEqual([{ path: set, branch: 'landed' }])
  })

  it('keeps one a chat still uses, and leaves worktrees alone while cleanup is off', async () => {
    const used = await copyWithWorktree('used')
    const off = await copyWithWorktree('off')
    age(used)
    age(off)
    const [a] = await sweepAll(deps({ chatCwds: () => [used], worktrees: false }))
    expect(a.worktrees).toEqual([])
    expect(existsSync(used) && existsSync(off)).toBe(true)
  })

  it('works in a project that is one repo too', async () => {
    const single = repo(join(tmp, 'single'))
    mkdirSync(join(single, '.worktrees'))
    const wt = join(single, '.worktrees', 'wt-old')
    git(single, 'worktree', 'add', '-q', '-b', 'old', wt)
    const dirty = join(single, '.worktrees', 'wt-dirty')
    git(single, 'worktree', 'add', '-q', '-b', 'wip', dirty)
    writeFileSync(join(dirty, 'wip.txt'), 'wip')
    age(wt)
    age(dirty)
    const [r] = await sweepAll(deps({ projects: () => [{ workspaceId: 'one', path: single }] }))
    expect(r.worktrees).toEqual([{ path: wt, branch: 'old' }])
    expect(r.kept).toEqual([{ path: dirty, branch: 'wip', reason: 'unsaved' }])
    expect(existsSync(wt)).toBe(false)
    expect(branches(single)).toEqual(['main', 'old', 'wip'])
  })

  it("prunes git's records of worktrees whose folder is already gone, in every repo of the project", async () => {
    const api = join(project, 'api')
    const gone = join(tmp, 'gone-wt')
    git(api, 'worktree', 'add', '-q', '-b', 'gone', gone)
    rmSync(gone, { recursive: true, force: true })
    expect(git(api, 'worktree', 'list').split('\n')).toHaveLength(2)
    const [r] = await sweepAll(deps())
    expect(r.pruned).toBe(1)
    expect(git(api, 'worktree', 'list').split('\n')).toHaveLength(1)
    // The branch and its commits stay.
    expect(branches(api)).toContain('gone')
  })
})

describe('the Conductor line', () => {
  it('says what was freed in one line, and names kept work only when that list changed', async () => {
    const shell = (await createWorktreeSet(project))!.path
    const old = await copyWithWorktree('beta-50')
    const dirty = await copyWithWorktree('wip')
    writeFileSync(join(dirty, 'api', 'x.ts'), 'x')
    for (const p of [shell, old, dirty]) age(p)
    const [r] = await sweepAll(deps())
    const line = sweepLine(r, true)!
    expect(line).toContain('1 empty agent folder (links only)')
    expect(line).toContain(`1 old worktree already on main (${old.split('/').pop()}, beta-50)`)
    expect(line).toContain(
      `Kept 1 folder no agent uses, with work not on main: ${dirty.split('/').pop()} (wip): uncommitted changes.`
    )
    expect(line.split('\n')).toHaveLength(1)
    expect(sweepLine({ ...r, shells: [], worktrees: [] }, false)).toBeNull()
    expect(keptSig(r)).toBe(`${dirty}:unsaved`)
  })
})

describe('removeCopy and removeShellFolder', () => {
  it('leave nothing of a copy behind: no folder of links, no .json', async () => {
    const set = await copyWithWorktree('gone')
    expect(await removeCopy(project, set)).toBe(true)
    expect(existsSync(set)).toBe(false)
    expect(existsSync(`${set}.json`)).toBe(false)
  })

  it('a folder of links in a one-repo project goes too', async () => {
    const single = repo(join(tmp, 'single'))
    const shell = join(single, '.worktrees', 'wt-shell')
    mkdirSync(shell, { recursive: true })
    symlinkSync(join(single, 'README.md'), join(shell, 'README.md'))
    writeFileSync(`${shell}.json`, '{}')
    expect(await removeCopy(single, shell)).toBe(true)
    expect(existsSync(shell) || existsSync(`${shell}.json`)).toBe(false)
    expect(readFileSync(join(single, 'README.md'), 'utf8')).toBe('hi\n')
  })

  it('removeShellFolder refuses a folder with anything real in it, or outside .worktrees', () => {
    const holder = join(project, '.worktrees')
    const real = join(holder, 'wt-real')
    mkdirSync(real, { recursive: true })
    symlinkSync(join(project, 'notes.md'), join(real, 'notes.md'))
    writeFileSync(join(real, 'mine.txt'), 'mine')
    expect(removeShellFolder(real)).toBe(false)
    expect(existsSync(join(real, 'mine.txt'))).toBe(true)
    const outside = join(tmp, 'wt-outside')
    mkdirSync(outside)
    expect(removeShellFolder(outside)).toBe(false)
    expect(existsSync(outside)).toBe(true)
  })

  it('MIN_AGE_MS is an hour', () => expect(MIN_AGE_MS).toBe(3_600_000))
})

// 2026-12-28: a folder is never removed while any chat works in it (folder-use.ts).
it('a chat that comes to work in a folder while the sweep looks at it keeps it', async () => {
  const set = (await createWorktreeSet(project))!.path
  age(set)
  const [r] = await sweepAll(deps({ free: () => false }))
  expect(r.shells).toEqual([])
  expect(existsSync(set)).toBe(true)
})
