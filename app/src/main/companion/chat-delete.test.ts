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

import { createWorktreeSet, cutRepo, removeCopy } from '../chat-copy'
import { createWorktree } from '../files'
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
let onStop: () => void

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
    stop: () => onStop(),
    // What deleteChatFully does with the copy.
    remove: async (id) => {
      if (copy) await removeCopy(root, copy)
      deleted.push(id)
    }
  })

beforeEach(async () => {
  Object.assign(process.env, env)
  root = realpathSync(mkdtempSync(join(tmpdir(), 'sa-phone-del-')))
  deleted = []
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

  it('a base branch that is gone is "cannot tell", not "nothing"', async () => {
    git(copy, 'commit', '-q', '--allow-empty', '-m', 'x')
    git(root, 'checkout', '-q', '-b', 'other')
    git(root, 'branch', '-D', 'main')
    expect(await ask('ask')).toEqual({ deleted: false, unkept: { readable: false, repos: [] } })
  })

  it('a second answer while the first is at work is turned away', async () => {
    writeFileSync(join(copy, 'new.txt'), 'work\n')
    const [a, b] = await Promise.all([ask('keep'), ask('throw')])
    expect(a).toEqual({ deleted: true })
    expect(b).toHaveProperty('refused')
    expect(existsSync(join(root, 'new.txt'))).toBe(true)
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
