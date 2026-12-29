import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { basename, dirname, join } from 'path'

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

import { createWorktreeSet, cutRepo, mergeCopy, removeCopy } from '../chat-copy'
import { createWorktree, mergeWorktree, worktreeStatus } from '../files'
import { deleteChatFromPhone, UNKEPT_OLD_PHONE, type ChangesAnswer } from './chat-delete'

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

let root: string
let copy: string
let deleted: string[]
let onStop: () => void | boolean | Promise<void | boolean>
let removals: number

const repo = (dir: string): string => {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'first')
  return dir
}
const ask = (answer?: ChangesAnswer): ReturnType<typeof deleteChatFromPhone> =>
  deleteChatFromPhone('c1', answer, {
    chat: () => ({ cwd: copy, title: 'Darken the footer' }),
    shared: () => false,
    // Like the real one: true once the agent has exited.
    stop: async () => (await onStop()) !== false,
    // What deleteChatFully does with the copy.
    remove: async (id) => {
      removals++
      if (copy) await removeCopy(root, copy)
      deleted.push(id)
      return {}
    }
  })

beforeEach(async () => {
  Object.assign(process.env, env)
  root = realpathSync(mkdtempSync(join(tmpdir(), 'sa-phone-del-')))
  deleted = []
  removals = 0
  onStop = () => {}
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  for (const k of Object.keys(env)) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

describe('a chat with its own worktree', () => {
  beforeEach(async () => {
    repo(root)
    const made = await createWorktree(root, { newBranch: 'superagent/footer' })
    copy = (made as { path: string }).path
    expect(existsSync(join(copy, 'a.txt'))).toBe(true)
  })

  it('goes at once when there is nothing to lose', async () => {
    expect(await ask('ask')).toEqual({ deleted: true })
    expect(existsSync(copy)).toBe(false)
  })

  it('an older phone deletes a clean chat as before', async () => {
    expect(await ask()).toEqual({ deleted: true })
  })

  it('an older phone is refused, uncommitted or committed, and nothing is touched', async () => {
    writeFileSync(join(copy, 'new.txt'), 'work\n')
    expect(await ask()).toEqual({ refused: UNKEPT_OLD_PHONE })
    git(copy, 'add', '-A')
    git(copy, 'commit', '-q', '-m', 'work')
    expect(await ask()).toEqual({ refused: UNKEPT_OLD_PHONE })
    expect(deleted).toEqual([])
    expect(readFileSync(join(copy, 'new.txt'), 'utf8')).toBe('work\n')
  })

  it('asks, then Keep lands it as one change named after the chat', async () => {
    writeFileSync(join(copy, 'new.txt'), 'work\n')
    expect(await ask('ask')).toEqual({ deleted: false, unkept: { readable: true, repos: [] } })
    expect(existsSync(copy)).toBe(true)
    expect(await ask('keep')).toEqual({ deleted: true })
    expect(readFileSync(join(root, 'new.txt'), 'utf8')).toBe('work\n')
    expect(git(root, 'log', '-1', '--format=%s')).toBe('Darken the footer')
    expect(existsSync(copy)).toBe(false)
  })

  it('Throw away deletes it and leaves the project alone', async () => {
    writeFileSync(join(copy, 'new.txt'), 'work\n')
    expect(await ask('throw')).toEqual({ deleted: true })
    expect(existsSync(copy)).toBe(false)
    expect(existsSync(join(root, 'new.txt'))).toBe(false)
  })

  it('a Keep that clashes says so and deletes nothing', async () => {
    writeFileSync(join(copy, 'a.txt'), 'theirs\n')
    writeFileSync(join(root, 'a.txt'), 'mine\n')
    git(root, 'commit', '-qam', 'mine')
    const r = await ask('keep')
    expect(r).toMatchObject({ deleted: false, notKept: expect.stringContaining('clash') })
    expect(deleted).toEqual([])
    expect(readFileSync(join(copy, 'a.txt'), 'utf8')).toBe('theirs\n')
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('mine\n')
  })

  it('work written while it was being decided still asks', async () => {
    onStop = () => writeFileSync(join(copy, 'late.txt'), 'late\n')
    expect(await ask('ask')).toMatchObject({ deleted: false, unkept: { readable: true } })
    expect(existsSync(join(copy, 'late.txt'))).toBe(true)
  })

  it('a copy git cannot read is never taken for clean, nor merged from', async () => {
    writeFileSync(join(copy, 'new.txt'), 'work\n')
    rmSync(join(copy, '.git'))
    writeFileSync(join(root, 'a.txt'), 'my own unsaved edit\n')
    expect(await ask()).toEqual({ refused: UNKEPT_OLD_PHONE })
    expect(await ask('ask')).toEqual({ deleted: false, unkept: { readable: false, repos: [] } })
    expect(await ask('keep')).toMatchObject({ deleted: false, notKept: expect.any(String) })
    expect(deleted).toEqual([])
    // The project around it was not committed to in its place.
    expect(git(root, 'log', '--format=%s')).toBe('first')
    expect(existsSync(join(copy, 'new.txt'))).toBe(true)
  })

  it('a base branch that is gone is "cannot tell", not "nothing", and is named', async () => {
    git(copy, 'commit', '-q', '--allow-empty', '-m', 'x')
    git(root, 'checkout', '-q', '-b', 'other')
    git(root, 'branch', '-D', 'main')
    const says = expect.stringMatching(/started from, "main", no longer exists/)
    expect(await ask('ask')).toEqual({
      deleted: false,
      unkept: { readable: false, repos: [], why: says }
    })
    expect(await ask('keep')).toEqual({ deleted: false, notKept: says })
    expect(removals).toBe(0)
  })

  it('Keep refuses a repository inside the copy, names it, and commits nothing', async () => {
    writeFileSync(join(copy, 'new.txt'), 'work\n')
    repo(join(copy, 'tool'))
    writeFileSync(join(copy, 'tool', 'work.txt'), 'only here\n')
    const head = git(copy, 'rev-parse', 'HEAD')
    expect(await ask('ask')).toMatchObject({ deleted: false, unkept: { readable: true } })
    expect(await ask('keep')).toEqual({
      deleted: false,
      notKept: expect.stringMatching(/^tool in this chat is a git repository of its own/)
    })
    expect(readFileSync(join(copy, 'tool', 'work.txt'), 'utf8')).toBe('only here\n')
    expect(git(copy, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(copy, 'diff', '--cached', '--name-only')).toBe('')
    expect(git(root, 'log', '--format=%s')).toBe('first')
  })

  it('also when the agent committed the pointer itself', async () => {
    repo(join(copy, 'tool'))
    git(copy, 'add', '-A')
    git(copy, 'commit', '-q', '-m', 'tool')
    expect(await ask('keep')).toMatchObject({ notKept: expect.stringContaining('tool') })
    expect(existsSync(join(copy, 'tool', 'a.txt'))).toBe(true)
  })

  it("the window's Keep refuses it too", async () => {
    repo(join(copy, 'tool'))
    expect(await mergeCopy(root, copy, 'x')).toMatchObject({
      ok: false,
      reason: 'nested',
      detail: 'tool'
    })
    expect(await mergeWorktree(root, copy, 'x', { dryRun: true })).toMatchObject({
      reason: 'nested'
    })
    expect(existsSync(join(copy, 'tool', 'a.txt'))).toBe(true)
    expect(git(copy, 'log', '--format=%s')).toBe('first')
  })

  it('work written while Keep commits survives, and the next Keep takes it', async () => {
    writeFileSync(join(copy, 'a.txt'), 'changed\n')
    const hook = join(root, '.git', 'hooks', 'pre-commit')
    // Only for the commit in the project, as a process still running in the copy would.
    writeFileSync(
      hook,
      `#!/bin/sh\n[ "$(pwd -P)" = "${root}" ] || exit 0\n[ -e "${root}/.git/did" ] && exit 0\ntouch "${root}/.git/did"\necho late > "${copy}/late.txt"\n`
    )
    chmodSync(hook, 0o755)
    expect(await ask('keep')).toEqual({
      deleted: false,
      notKept: expect.stringContaining('More was written')
    })
    expect(removals).toBe(0)
    expect(readFileSync(join(copy, 'late.txt'), 'utf8')).toBe('late\n')
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('changed\n')
    expect(await ask('keep')).toEqual({ deleted: true })
    expect(readFileSync(join(root, 'late.txt'), 'utf8')).toBe('late\n')
  })

  it('the same lines written again meanwhile: the next Keep says an earlier Keep can be why', async () => {
    writeFileSync(join(copy, 'a.txt'), 'changed\n')
    // Its own words: made in the same second with the same ones, both commits would be one and the same.
    git(copy, 'commit', '-qam', 'by the agent')
    const hook = join(root, '.git', 'hooks', 'pre-commit')
    writeFileSync(hook, `#!/bin/sh\n[ "$(pwd -P)" = "${root}" ] && echo more >> "${copy}/a.txt"\nexit 0\n`)
    chmodSync(hook, 0o755)
    expect(await ask('keep')).toMatchObject({ notKept: expect.stringContaining('More was written') })
    expect(await ask('keep')).toEqual({
      deleted: false,
      notKept: expect.stringContaining('or by an earlier Keep from this chat')
    })
    expect(readFileSync(join(copy, 'a.txt'), 'utf8')).toBe('changed\nmore\n')
  })

  it("the window's Keep leaves a copy that was written to meanwhile", async () => {
    writeFileSync(join(copy, 'a.txt'), 'changed\n')
    const hook = join(root, '.git', 'hooks', 'pre-commit')
    writeFileSync(
      hook,
      `#!/bin/sh\n[ "$(pwd -P)" = "${root}" ] || exit 0\necho more >> "${copy}/a.txt"\n`
    )
    chmodSync(hook, 0o755)
    expect(await mergeCopy(root, copy, 'x')).toMatchObject({ ok: false, reason: 'late' })
    expect(readFileSync(join(copy, 'a.txt'), 'utf8')).toBe('changed\nmore\n')
  })

  it('a stop that takes its time: no merge before it, and what it wrote last is kept', async () => {
    writeFileSync(join(copy, 'new.txt'), 'work\n')
    let merged = 'not looked'
    onStop = async () => {
      await new Promise((r) => setTimeout(r, 400))
      merged = git(root, 'log', '--format=%s')
      writeFileSync(join(copy, 'last.txt'), 'last words\n')
    }
    expect(await ask('keep')).toEqual({ deleted: true })
    expect(merged).toBe('first')
    expect(readFileSync(join(root, 'last.txt'), 'utf8')).toBe('last words\n')
  })

  it('a slow stop on the way with nothing to lose: what it wrote last is asked about', async () => {
    onStop = async () => {
      await new Promise((r) => setTimeout(r, 400))
      writeFileSync(join(copy, 'last.txt'), 'last words\n')
    }
    expect(await ask('ask')).toMatchObject({ deleted: false, unkept: { readable: true } })
    expect(readFileSync(join(copy, 'last.txt'), 'utf8')).toBe('last words\n')
  })

  it('an agent that will not stop: nothing is merged or deleted, and it says so', async () => {
    onStop = () => false
    expect(await ask('ask')).toEqual({
      deleted: false,
      notKept: expect.stringContaining('not stopped')
    })
    expect(await ask()).toEqual({ refused: expect.stringContaining('not stopped') })
    writeFileSync(join(copy, 'new.txt'), 'work\n')
    expect(await ask('keep')).toEqual({
      deleted: false,
      notKept: expect.stringContaining('not stopped')
    })
    expect(git(root, 'log', '--format=%s')).toBe('first')
    expect(removals).toBe(0)
  })

  it('new files are seen where git is set to hide them', async () => {
    git(root, 'config', 'status.showUntrackedFiles', 'no')
    writeFileSync(join(copy, 'new.txt'), 'work\n')
    expect((await worktreeStatus(root, copy)).dirty).toBe(true)
    expect(await ask('ask')).toMatchObject({ deleted: false, unkept: { readable: true } })
    expect(await ask('keep')).toEqual({ deleted: true })
    expect(readFileSync(join(root, 'new.txt'), 'utf8')).toBe('work\n')
  })

  const ignoredWork = (): void => {
    writeFileSync(join(root, '.git', 'info', 'exclude'), '.superagent/\n.env\nnode_modules/\n')
    for (const d of ['.superagent', 'node_modules']) mkdirSync(join(copy, d))
    writeFileSync(join(copy, '.superagent', 'mockup.html'), 'mockup\n')
    writeFileSync(join(copy, '.env'), 'A=1\n')
    writeFileSync(join(copy, 'node_modules', 'x.js'), 'x\n')
  }
  const from = (): string => join(root, '.superagent', 'from-agents')

  it.each(['ask', 'keep'] as const)(
    'ignored files are saved to the project first (%s)',
    async (how) => {
      ignoredWork()
      if (how === 'keep') writeFileSync(join(copy, 'new.txt'), 'work\n')
      expect(await ask(how)).toEqual({ deleted: true })
      const slug = basename(copy)
      expect(readFileSync(join(from(), slug, 'files', 'mockup.html'), 'utf8')).toBe('mockup\n')
      expect(readFileSync(join(from(), `${slug}-unsaved`, '.env'), 'utf8')).toBe('A=1\n')
      expect(existsSync(join(from(), `${slug}-unsaved`, 'node_modules'))).toBe(false)
      expect(git(root, 'status', '--porcelain')).toBe('')
    }
  )

  // `/.env` is ignored at the top only, so the saved one, deeper down, needs a rule of its own.
  it.each(['a linked worktree', 'without info/exclude'])(
    'what was saved is not a new file for git (project folder: %s)',
    async (kind) => {
      writeFileSync(join(root, '.gitignore'), '/.env\n/.worktrees/\n')
      git(root, 'add', '-A')
      git(root, 'commit', '-q', '-m', 'ignore')
      let project = root
      if (kind === 'a linked worktree') {
        project = join(root, 'linked')
        git(root, 'worktree', 'add', '-q', '-b', 'linked', project)
        expect(lstatSync(join(project, '.git')).isFile()).toBe(true)
      } else rmSync(join(root, '.git', 'info', 'exclude'), { force: true })
      const made = await createWorktree(project, { newBranch: 'superagent/env' })
      copy = (made as { path: string }).path
      // As a project whose .superagent git was never told to ignore.
      if (kind !== 'a linked worktree')
        rmSync(join(root, '.git', 'info', 'exclude'), { force: true })
      writeFileSync(join(copy, '.env'), 'SECRET=1\n')
      expect(await ask('ask')).toEqual({ deleted: true })
      const held = join(project, '.superagent', 'from-agents', `${basename(copy)}-unsaved`, '.env')
      expect(readFileSync(held, 'utf8')).toBe('SECRET=1\n')
      expect(git(project, 'status', '--porcelain', '-uall')).not.toContain('.superagent')
      git(project, 'add', '-A')
      expect(git(project, 'diff', '--cached', '--name-only')).not.toContain('.env')
    }
  )

  it('over the limit nothing is deleted, and no half copy is left, however often', async () => {
    writeFileSync(join(root, '.git', 'info', 'exclude'), '.superagent/\ndata/\n')
    mkdirSync(join(copy, 'data'))
    for (let i = 0; i <= 5000; i++) writeFileSync(join(copy, 'data', `${i}.txt`), '')
    // Somebody else's, with the name this try would have used.
    const other = join(from(), `${basename(copy)}-unsaved`)
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, 'theirs'), 'x')
    for (let i = 0; i < 2; i++)
      expect(await ask('ask')).toMatchObject({ deleted: false, unkept: { readable: false } })
    expect(readdirSync(from())).toEqual([basename(other)])
    expect(readdirSync(other)).toEqual(['theirs'])
    expect(readdirSync(join(copy, 'data'))).toHaveLength(5001)
  })

  it.each(['ask', 'keep'] as const)(
    'and nothing is deleted when they cannot be (%s)',
    async (how) => {
      ignoredWork()
      if (how === 'keep') writeFileSync(join(copy, 'new.txt'), 'work\n')
      // A file where the folder has to go.
      mkdirSync(join(root, '.superagent'))
      writeFileSync(from(), 'in the way')
      const says = expect.stringContaining('files that git ignores')
      expect(await ask(how)).toMatchObject(
        how === 'keep'
          ? { deleted: false, notKept: says }
          : { deleted: false, unkept: { readable: false, why: says } }
      )
      expect(removals).toBe(0)
      expect(
        existsSync(join(copy, '.env')) && existsSync(join(copy, '.superagent', 'mockup.html'))
      ).toBe(true)
    }
  )

  it('a second answer while the first is at work is turned away', async () => {
    writeFileSync(join(copy, 'new.txt'), 'work\n')
    const [a, b] = await Promise.all([ask('keep'), ask('throw')])
    expect(a).toEqual({ deleted: true })
    expect(b).toHaveProperty('refused')
    expect(existsSync(join(root, 'new.txt'))).toBe(true)
  })
})

describe('a chat in a project with a submodule', () => {
  let remote: string
  const gitDirOfLib = (): string => inSub('rev-parse', '--absolute-git-dir')
  const inSub = (...a: string[]): string => git(join(copy, 'lib'), ...a)

  beforeEach(async () => {
    process.env.GIT_CONFIG_COUNT = '1'
    process.env.GIT_CONFIG_KEY_0 = 'protocol.file.allow'
    process.env.GIT_CONFIG_VALUE_0 = 'always'
    remote = repo(join(root, 'remote'))
    const project = root
    root = repo(join(project, 'app'))
    git(root, 'submodule', '--quiet', 'add', remote, 'lib')
    git(root, 'commit', '-q', '-m', 'with lib')
    copy = ((await createWorktree(root, { newBranch: 'superagent/lib' })) as { path: string }).path
    git(copy, 'submodule', '--quiet', 'update', '--init')
    expect(existsSync(join(copy, 'lib', 'a.txt'))).toBe(true)
  })
  afterEach(() => {
    for (const k of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'])
      delete process.env[k]
    // The folder this suite made, one up from the project.
    rmSync(dirname(root), { recursive: true, force: true })
  })

  it('goes at once when nothing is new in it', async () => {
    expect(await ask('ask')).toEqual({ deleted: true })
  })

  it('its ignored files are saved before it goes, with nothing else new', async () => {
    // Ignored by the submodule itself: the project's own git does not list it at all.
    writeFileSync(join(gitDirOfLib(), 'info', 'exclude'), 'local.env\n')
    writeFileSync(join(copy, 'lib', 'local.env'), 'ONLY-HERE')
    expect(await ask('ask')).toEqual({ deleted: true })
    const at = join(root, '.superagent', 'from-agents')
    const saved = (readdirSync(at, { recursive: true }) as string[]).filter((f) =>
      f.endsWith('local.env')
    )
    expect(saved.map((f) => readFileSync(join(at, f), 'utf8'))).toEqual(['ONLY-HERE'])
  })

  it('Keep works with it there, also with a new commit of it that is pushed', async () => {
    writeFileSync(join(copy, 'new.txt'), 'work\n')
    git(remote, 'checkout', '-q', '-b', 'aside')
    inSub('checkout', '-q', '-b', 'fix')
    writeFileSync(join(copy, 'lib', 'a.txt'), 'two\n')
    inSub('commit', '-qam', 'fix')
    inSub('push', '-q', 'origin', 'fix')
    const sha = inSub('rev-parse', 'HEAD')
    expect(await ask('keep')).toEqual({ deleted: true })
    expect(git(root, 'rev-parse', 'HEAD:lib')).toBe(sha)
    expect(existsSync(join(root, 'new.txt'))).toBe(true)
  })

  it('a commit in it that was never pushed is not lost', async () => {
    writeFileSync(join(copy, 'lib', 'a.txt'), 'two\n')
    inSub('commit', '-qam', 'only here')
    expect(await ask('keep')).toMatchObject({
      deleted: false,
      notKept: expect.stringMatching(/^lib in/)
    })
    expect(inSub('log', '-1', '--format=%s')).toBe('only here')
  })

  it('nor edits in it, nor a branch it is not on', async () => {
    writeFileSync(join(copy, 'new.txt'), 'work\n')
    writeFileSync(join(copy, 'lib', 'a.txt'), 'edited\n')
    expect(await ask('keep')).toMatchObject({
      deleted: false,
      notKept: expect.stringMatching(/^lib in/)
    })
    inSub('checkout', '-q', '-b', 'side')
    inSub('commit', '-qam', 'aside')
    inSub('checkout', '-q', '--detach', 'origin/main')
    rmSync(join(copy, 'new.txt'))
    expect(git(copy, 'status', '--porcelain')).toBe('')
    expect(await ask('ask')).toMatchObject({ deleted: false, unkept: { readable: true } })
    expect(inSub('log', '-1', '--format=%s', 'side')).toBe('aside')
  })
})

describe('a chat in a folder of repos', () => {
  beforeEach(async () => {
    repo(join(root, 'api'))
    repo(join(root, 'web'))
    const made = await createWorktreeSet(root, { newBranch: 'superagent/footer' })
    copy = (made as { path: string }).path
  })

  it('names the changed repos, and Keep lands each', async () => {
    expect(await cutRepo(copy, 'web')).toMatchObject({ ok: true })
    writeFileSync(join(copy, 'web', 'new.txt'), 'work\n')
    expect(await ask()).toEqual({ refused: UNKEPT_OLD_PHONE })
    expect(await ask('ask')).toEqual({ deleted: false, unkept: { readable: true, repos: ['web'] } })
    expect(await ask('keep')).toEqual({ deleted: true })
    expect(existsSync(join(root, 'web', 'new.txt'))).toBe(true)
  })

  it('a repository inside one of them stops all of them, before any is written to', async () => {
    for (const n of ['api', 'web']) {
      expect(await cutRepo(copy, n)).toMatchObject({ ok: true })
      writeFileSync(join(copy, n, 'new.txt'), 'work\n')
    }
    repo(join(copy, 'web', 'tool'))
    expect(await ask('keep')).toMatchObject({ notKept: expect.stringMatching(/^tool in web is/) })
    for (const n of ['api', 'web']) {
      expect(git(join(root, n), 'log', '--format=%s')).toBe('first')
      expect(git(join(copy, n), 'log', '--format=%s')).toBe('first')
    }
    expect(existsSync(join(copy, 'web', 'tool', 'a.txt'))).toBe(true)
  })

  it('what is written in either while the second lands stays', async () => {
    for (const n of ['api', 'web']) {
      await cutRepo(copy, n)
      writeFileSync(join(copy, n, 'new.txt'), 'work\n')
    }
    const hook = join(root, 'web', '.git', 'hooks', 'pre-commit')
    writeFileSync(
      hook,
      `#!/bin/sh\n[ "$(pwd -P)" = "${join(root, 'web')}" ] && echo late > "${join(copy, 'api', 'late.txt')}"\nexit 0\n`
    )
    chmodSync(hook, 0o755)
    expect(await ask('keep')).toMatchObject({
      notKept: expect.stringContaining('More was written')
    })
    expect(readFileSync(join(copy, 'api', 'late.txt'), 'utf8')).toBe('late\n')
  })

  it('one of them over the limit: nothing of the others is copied either', async () => {
    for (const n of ['api', 'web']) await cutRepo(copy, n)
    const [first, second] = ['api', 'web'].map((n) => join(copy, n))
    for (const n of ['api', 'web'])
      writeFileSync(join(root, n, '.git', 'info', 'exclude'), '.env\ndata/\n')
    writeFileSync(join(first, '.env'), 'A=1\n')
    mkdirSync(join(second, 'data'))
    for (let i = 0; i <= 5000; i++) writeFileSync(join(second, 'data', `${i}.txt`), '')
    expect(await ask('ask')).toMatchObject({ deleted: false })
    expect(existsSync(join(root, '.superagent', 'from-agents'))).toBe(false)
    expect(readFileSync(join(first, '.env'), 'utf8')).toBe('A=1\n')
  })

  it('a file beside the repos counts too', async () => {
    writeFileSync(join(copy, 'notes.md'), 'work\n')
    expect(await ask('ask')).toEqual({ deleted: false, unkept: { readable: true, repos: [] } })
    expect(await ask('keep')).toEqual({ deleted: true })
    expect(readFileSync(join(root, 'notes.md'), 'utf8')).toBe('work\n')
  })
})

it('a chat in the project folder has no copy to lose', async () => {
  copy = ''
  expect(await ask()).toEqual({ deleted: true })
})
