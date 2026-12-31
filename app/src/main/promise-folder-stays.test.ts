/// <reference path="../preload/index.d.ts" />
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * "Its folder stays" is a promise (review of e97130e3, 2026-12-31): told so, only the conversation goes, even
 * if the other chat is gone by the yes. The real handlers, store, git and the window's own state.ts, on
 * made-up projects. The Conductor's dialog is in promise-folder-stays-bulk.test.ts.
 */
const h = vi.hoisted(() => ({
  dir: '',
  ipc: new Map<string, (...a: unknown[]) => unknown>(),
  asked: [] as string[],
  alerts: [] as string[],
  /** Runs while the person reads the question of app_delete_chat. */
  onAsk: () => {},
  /** Runs right before git is asked to remove a worktree. */
  onRemove: () => {},
}))
vi.mock('./files', async (actual) => {
  const files = await actual<typeof import('./files')>()
  return {
    ...files,
    removeWorktree: (...a: Parameters<typeof files.removeWorktree>) => {
      h.onRemove()
      return files.removeWorktree(...a)
    }
  }
})
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      getPath: () => h.dir,
      getVersion: () => '0.0.0',
      isPackaged: false,
      whenReady: () => new Promise(() => undefined)
    }),
    ipcMain: {
      handle: (c: string, f: (...a: unknown[]) => unknown) => void h.ipc.set(c, f),
      on: () => undefined
    },
    BrowserWindow: { getAllWindows: () => [] },
    nativeImage: {},
    shell: {},
    dialog: {},
    powerMonitor: new EventEmitter()
  }
})
// Its worker thread is a built file.
vi.mock('./transcripts', async (actual) => ({
  ...(await actual<object>()),
  initTranscripts: () => undefined,
  transcriptRequest: async () => undefined
}))
vi.mock('./hooks', async (actual) => ({
  ...(await actual<object>()),
  requestApproval: async (_ws: string, _s: string, _tool: string, words: string) => {
    h.asked.push(words)
    h.onAsk()
    return true
  }
}))

const store = await import('./store')
const { staysAfterMerge } = await import('../shared/folder-stays')
const { registerAppTools } = await import('./app-tools')
const { registerChatCopyIpc, createWorktreeSet, cutRepo, removeCopy } = await import('./chat-copy')

const env = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com'
}
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

type Store = typeof import('../renderer/src/state').useStore
let useStore: Store
let ws: string
let project: string
let copy: string
let n = 0

const repo = (dir: string): void => {
  mkdirSync(join(dir, 'app'), { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'app', 'a.txt'), 'one\n')
  writeFileSync(join(dir, '.gitignore'), '.worktrees/\n.superagent/\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'first')
}
const chat = (cwd: string | null, title: string): string => {
  const id = store.createChat(ws, cwd ?? undefined)
  store.setChatTitle(id, title)
  return id
}
const ipc = async (channel: string, ...args: unknown[]): Promise<unknown> =>
  h.ipc.get(channel)!({}, ...args)
const appTool = async (name: string, args: object): Promise<string> => {
  type Tool = (a: object) => Promise<{ content: { text: string }[] }>
  const tools = new Map<string, Tool>()
  registerAppTools(
    { registerTool: (t: string, _s: unknown, f: never) => void tools.set(t, f) } as never,
    { workspaceId: ws, sessionId: 's', chatId: 'caller' }
  )
  return (await tools.get(name)!(args)).content[0].text
}

const secret = (): string => join(copy, 'unsaved.txt')
const untouched = (): void => {
  expect(readFileSync(secret(), 'utf8')).toBe('only here\n')
  expect(git(project, 'branch', '--list', 'work')).toContain('work')
}

beforeAll(async () => {
  Object.assign(process.env, env)
  h.dir = realpathSync(mkdtempSync(join(tmpdir(), 'shared-copy-')))
  await store.registerStoreIpc()
  registerChatCopyIpc()
  store.ensureDesktopWorkspace()
  const cove: Record<string, unknown> = {
    browserDestroy: () => undefined,
    chatList: async (w: string) =>
      store.getDb().prepare('SELECT * FROM chats WHERE workspaceId = ?').all(w),
    worktreeStays: (...a: unknown[]) => ipc('worktree:stays', ...a),
    worktreeStatus: (...a: unknown[]) => ipc('worktree:status', ...a),
    worktreeRemove: (...a: unknown[]) => ipc('worktree:remove', ...a),
    worktreeMerge: (...a: unknown[]) => ipc('worktree:merge', ...a),
    chatDelete: (...a: unknown[]) => ipc('chat:delete', ...a)
  }
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  vi.stubGlobal('window', {
    cove: new Proxy(cove, { get: (t, k) => t[k as string] ?? (async () => undefined) }),
    addEventListener: () => {},
    dispatchEvent: () => true,
    alert: (words: string) => void h.alerts.push(words),
    confirm: (words: string) => {
      h.asked.push(words)
      h.onAsk()
      return true
    }
  })
  useStore = (await import('../renderer/src/state')).useStore
})
afterAll(() => {
  vi.unstubAllGlobals()
  store.getDb().close()
  rmSync(h.dir, { recursive: true, force: true })
})
beforeEach(() => {
  h.asked = []
  h.alerts = []
  h.onAsk = () => {}
  h.onRemove = () => {}
  project = join(h.dir, `proj-${++n}`)
  repo(project)
  ws = `ws-${n}`
  const group = (store.getDb().prepare('SELECT groupId FROM workspaces').get() as { groupId: string })
    .groupId
  store
    .getDb()
    .prepare('INSERT INTO workspaces (id, groupId, name, path, position) VALUES (?, ?, ?, ?, ?)')
    .run(ws, group, 'Made up', project, n)
  copy = join(project, '.worktrees', 'work')
  git(project, 'worktree', 'add', '-q', '-b', 'work', copy)
  writeFileSync(secret(), 'only here\n')
})

/** The window has read the project's chats, as it has when one of them is deleted there. */
const inWindow = (): ReturnType<Store['getState']> => {
  const list = store.getDb().prepare('SELECT * FROM chats WHERE workspaceId = ?').all(ws)
  useStore.setState({ chats: { [ws]: list } } as never)
  return useStore.getState()
}

describe('finding 2: told that the folder stays, and the other chat goes before the yes', () => {
  let going: string
  let other: string
  beforeEach(() => {
    going = chat(copy, 'Going')
    other = chat(copy, 'Other')
    h.onAsk = () => store.deleteChat(other)
  })
  const only = (): void => {
    expect(store.getChat(going)).toBeUndefined()
    expect(store.getChat(other)).toBeUndefined()
    untouched()
  }

  it('app_delete_chat', async () => {
    const said = await appTool('app_delete_chat', { chatId: going })
    expect(h.asked[0]).toContain('Its folder stays')
    only()
    expect(said).toBe('Deleted "Going". Its folder stays, with everything in it.')
  })

  it("the window's delete", async () => {
    await inWindow().removeChat(ws, going)
    expect(h.asked[0]).toContain('Its folder stays')
    only()
  })

  it('the Throw away dialog, which said "Delete the chat only?"', async () => {
    h.onAsk()
    await inWindow().removeChat(ws, going, true, true)
    only()
  })

  it('the Keep dialog: its work lands, the folder stays', async () => {
    h.onAsk()
    const r = await inWindow().keepWorktreeChat(ws, going, true)
    expect(r).toMatchObject({ ok: true })
    expect(existsSync(join(project, 'unsaved.txt'))).toBe(true)
    only()
  })
})

it('nobody was told so: the window takes the folder of a last chat, as before', async () => {
  const id = chat(copy, 'Only one')
  await inWindow().removeChat(ws, id, true)
  expect(store.getChat(id)).toBeUndefined()
  expect(existsSync(copy)).toBe(false)
})

describe('minor 6: a copy of several repos, one of them locked in git', () => {
  it('that repo stays with its work, and the answer is that nothing was removed', async () => {
    const many = join(h.dir, `many-${n}`)
    for (const r of ['api', 'web']) repo(join(many, r))
    const set = (await createWorktreeSet(many, { newBranch: 'both' }))!.path
    for (const r of ['api', 'web']) await cutRepo(set, r)
    writeFileSync(join(set, 'api', 'unsaved.txt'), 'only here\n')
    git(join(many, 'api'), 'worktree', 'lock', join(set, 'api'))
    expect(await removeCopy(many, set)).toBe(false)
    expect(existsSync(join(set, 'api')) && readFileSync(join(set, 'api', 'unsaved.txt'), 'utf8')).toBe(
      'only here\n'
    )
    // The one that went is the project's own again, as a link …
    expect(lstatSync(join(set, 'web')).isSymbolicLink()).toBe(true)
    expect(realpathSync(join(set, 'web'))).toBe(join(many, 'web'))
    // Unlocked, it goes whole.
    git(join(many, 'api'), 'worktree', 'unlock', join(set, 'api'))
    expect(await removeCopy(many, set)).toBe(true)
    expect(existsSync(set)).toBe(false)
    // … and the second removal takes the link, never what it points at.
    for (const r of ['api', 'web']) {
      expect(readFileSync(join(many, r, 'app', 'a.txt'), 'utf8')).toBe('one\n')
      expect(git(join(many, r), 'status', '--porcelain')).toBe('')
      expect(git(join(many, r), 'log', '--format=%s')).toBe('first')
    }
  })
})

describe('git would not remove the folder, and nobody else is in it: the person hears that it stays', () => {
  const WORDS = 'Its folder stays: git would not remove it.'
  let id: string
  beforeEach(() => {
    git(project, 'worktree', 'lock', copy)
    id = chat(copy, 'Going')
  })

  it('app_delete_chat', async () => {
    expect(await appTool('app_delete_chat', { chatId: id })).toBe(`Deleted "Going". ${WORDS}`)
    untouched()
  })

  it("the window's delete", async () => {
    rmSync(secret())
    await inWindow().removeChat(ws, id)
    expect(h.alerts).toEqual([`"Going" is deleted. ${WORDS}`])
    expect(existsSync(copy)).toBe(true)
  })

  it('Keep: its changes land, and it is said', async () => {
    inWindow()
    await (await import('../renderer/src/state')).keepChatChanges(ws, id)
    expect(existsSync(join(project, 'unsaved.txt'))).toBe(true)
    expect(h.alerts).toEqual([`Its changes are kept and the chat is closed. ${WORDS}`])
    expect(existsSync(copy)).toBe(true)
  })

  it('Keep with nothing to add: said too', async () => {
    rmSync(secret())
    inWindow()
    await (await import('../renderer/src/state')).keepChatChanges(ws, id)
    expect(store.getChat(id)).toBeUndefined()
    expect(h.alerts).toEqual([`Its changes are kept and the chat is closed. ${WORDS}`])
    expect(existsSync(copy)).toBe(true)
  })

  it('a branch merged from the phone: once, not twice', async () => {
    store.deleteChat(id)
    git(project, 'worktree', 'unlock', copy)
    // A lock it finds beforehand is refused before the merge; this one comes in between.
    h.onRemove = () => void git(project, 'worktree', 'lock', copy)
    const { mergeBranch } = await import('./companion/chat-changes')
    expect(await mergeBranch(project, 'work', () => undefined)).toEqual({
      kept: false,
      why: `Its changes are on main. ${WORDS} The branch stays too.`
    })
    expect(existsSync(copy)).toBe(true)
  })

  it('a Conductor merge names no other chat when only git refused', () => {
    expect(staysAfterMerge(WORDS)).toBe(WORDS)
    expect(staysAfterMerge(`${WORDS} Its copy of web is gone.`)).toBe(`${WORDS} Its copy of web is gone.`)
    const other = 'Its folder stays, with everything in it: “Other” works there too.'
    expect(staysAfterMerge(other)).toBe(`${other} Everything changed there was added, whichever chat did it.`)
  })

  it('a copy of several repos: which of them went', async () => {
    const many = join(h.dir, `some-${n}`)
    for (const r of ['api', 'web']) repo(join(many, r))
    const set = (await createWorktreeSet(many, { newBranch: 'both' }))!.path
    for (const r of ['api', 'web']) await cutRepo(set, r)
    git(join(many, 'api'), 'worktree', 'lock', join(set, 'api'))
    expect(await ipc('worktree:remove', many, set)).toEqual({
      removed: false,
      stays: `${WORDS} Its copy of web is gone.`
    })
  })
})
