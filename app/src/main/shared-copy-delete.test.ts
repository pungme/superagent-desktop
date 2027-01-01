import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Deleting a chat never takes a folder another chat works in (2026-12-28: it did, with that chat's unsaved
 * work), through every way a chat or a branch goes: the real handlers, store and git, made-up projects.
 * The clean-up's paths are in conductor-cleanup-core.test.ts and conductor-bulk-delete-core.test.ts.
 */
const h = vi.hoisted(() => ({
  dir: '',
  ipc: new Map<string, (...a: unknown[]) => unknown>(),
  asked: [] as string[],
  /** Runs while the person reads the question of app_delete_chat. */
  onAsk: () => {},
  /** Runs before one repo's worktree goes. */
  onRemove: (async () => {}) as (wt: string) => Promise<void>
}))
vi.mock('./files', async (actual) => {
  const files = await actual<typeof import('./files')>()
  return {
    ...files,
    removeWorktree: async (...a: Parameters<typeof files.removeWorktree>) => {
      await h.onRemove(a[1])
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
const { handleRpc } = await import('./companion/rpc')
const { registerAppTools } = await import('./app-tools')
const { registerChatCopyIpc, createWorktreeSet, cutRepo } = await import('./chat-copy')
const { shrinkAfter } = await import('./copy-shrink')
const { branchLoss, deleteBranch, mergeBranch } = await import('./companion/chat-changes')

const env = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com'
}
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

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

/** Every way one chat is deleted. */
const phone =
  (changes?: 'ask' | 'keep' | 'throw') =>
  (id: string): Promise<unknown> =>
    handleRpc('chat.delete', { chatId: id, ...(changes ? { changes } : {}) })
const ways: [string, (id: string) => Promise<unknown>][] = [
  ['the phone, asking first', phone('ask')],
  ['the phone, Keep', phone('keep')],
  ['the phone, Throw away', phone('throw')],
  ['an older phone', phone()],
  ['app_delete_chat', (id) => appTool('app_delete_chat', { chatId: id })],
  [
    'the window',
    async (id) => {
      await ipc('worktree:remove', project, store.getChat(id)!.cwd, id)
      await ipc('chat:delete', id)
    }
  ],
  [
    'the window, Keep changes',
    async (id) => {
      await ipc('worktree:merge', project, store.getChat(id)!.cwd, 'Kept', id)
      await ipc('worktree:remove', project, store.getChat(id)!.cwd, id)
      await ipc('chat:delete', id)
    }
  ]
]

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
})
afterAll(() => {
  store.getDb().close()
  rmSync(h.dir, { recursive: true, force: true })
})
beforeEach(() => {
  h.asked = []
  h.onAsk = () => {}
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

describe.each(ways)('deleted from %s', (_name, remove) => {
  const goes = async (id: string): Promise<void> => {
    await remove(id)
    expect(store.getChat(id)).toBeUndefined()
    untouched()
  }

  it('the folder stays for another chat in it', async () => {
    const a = chat(copy, 'Going')
    chat(copy, 'Staying')
    await goes(a)
  })

  it('… for an archived one', async () => {
    const a = chat(copy, 'Going')
    store.archiveChats([chat(copy, 'Archived')], true)
    await goes(a)
  })

  it('… for one in a folder inside it', async () => {
    const a = chat(copy, 'Going')
    chat(join(copy, 'app'), 'Inside')
    await goes(a)
  })

  it('… for one that spells the folder another way', async () => {
    const link = join(h.dir, `link-${n}`)
    symlinkSync(project, link)
    const a = chat(copy, 'Going')
    chat(`${join(link, '.worktrees', 'work')}/`, 'Through a link')
    await goes(a)
    // A case the disk does not tell apart (the Mac's usual one).
    const other = join(project, '.worktrees', 'WORK')
    if (!existsSync(other)) return
    store.getDb().prepare('DELETE FROM chats WHERE workspaceId = ?').run(ws)
    const b = chat(copy, 'Going too')
    chat(other, 'In capitals')
    await goes(b)
  })
})

describe('the last chat in it', () => {
  it.each(ways.filter(([w]) => /Throw|app_delete|the window$/.test(w)))(
    'deleted from %s takes the folder, as before',
    async (_n, remove) => {
      const a = chat(copy, 'Only one')
      chat(null, 'In the project folder')
      chat(project, 'In the project folder, said out loud')
      await remove(a)
      expect(store.getChat(a)).toBeUndefined()
      expect(existsSync(copy)).toBe(false)
      expect(git(project, 'branch', '--list', 'work')).toBe('')
    }
  )
})

describe('a folder git cannot read (review #912, B)', () => {
  const index = (): string => join(git(copy, 'rev-parse', '--absolute-git-dir').trim(), 'index')
  const UNREAD = 'Its folder could not be read, so the folder and its branch stay as they are.'
  it.each(ways)('deleted from %s: it stays with its only copy of an edit', async (_n, remove) => {
    const a = chat(copy, 'Broken')
    writeFileSync(index(), 'garbage')
    await remove(a)
    untouched()
  })
  it('is never clean, and the person is told before and after', async () => {
    const a = chat(copy, 'Broken')
    writeFileSync(index(), 'garbage')
    expect(await ipc('worktree:status', project, copy)).toMatchObject({ dirty: true, unread: true })
    expect(await ipc('worktree:stays', copy, a)).toBe(UNREAD)
    expect(await ipc('worktree:remove', project, copy, a)).toEqual({ removed: false, stays: UNREAD })
    expect(await appTool('app_delete_chat', { chatId: a })).toContain(UNREAD)
    expect(h.asked.join()).toContain(UNREAD)
    expect(h.asked.join()).not.toContain('not kept')
    untouched()
  })
  it('one that breaks between the question and the yes stays as well', async () => {
    const a = chat(copy, 'Breaks')
    h.onAsk = () => writeFileSync(index(), 'garbage')
    expect(await appTool('app_delete_chat', { chatId: a })).toContain(UNREAD)
    untouched()
  })
  it('a readable one says nothing of it', async () => {
    const a = chat(copy, 'Fine')
    expect(await ipc('worktree:stays', copy, a)).toBeUndefined()
    expect(await ipc('worktree:status', project, copy)).toEqual({ dirty: true, ahead: 0 })
  })
})

describe('a chat that starts between the question and the yes', () => {
  it('phone: asked about the changes, then Throw away', async () => {
    const a = chat(copy, 'Going')
    expect(await phone('ask')(a)).toMatchObject({ result: { deleted: false, unkept: {} } })
    chat(copy, 'Started since')
    expect(await phone('throw')(a)).toMatchObject({ result: { deleted: true } })
    untouched()
  })

  it('app_delete_chat: the answer says the folder stayed', async () => {
    const a = chat(copy, 'Going')
    h.onAsk = () => void chat(copy, 'Started since')
    const said = await appTool('app_delete_chat', { chatId: a })
    expect(h.asked[0]).toContain('any changes in its own copy of the project')
    expect(said).toBe(
      'Deleted "Going". Its folder stays, with everything in it: “Started since” works there too.'
    )
    untouched()
  })

  it('the window: told it goes, then told why it stayed', async () => {
    const a = chat(copy, 'Going')
    expect(await ipc('worktree:stays', copy, a)).toBeUndefined()
    chat(copy, 'Started since')
    expect(await ipc('worktree:remove', project, copy, a)).toEqual({
      removed: false,
      stays: expect.stringContaining('“Started since” works there too')
    })
    untouched()
  })
})

describe('what is said before', () => {
  it('app_delete_chat does not speak of losing changes that stay', async () => {
    const a = chat(copy, 'Going')
    chat(copy, 'Staying')
    await appTool('app_delete_chat', { chatId: a })
    expect(h.asked[0]).toContain('Its folder stays')
    expect(h.asked[0]).not.toContain('not kept')
  })

  it('the phone is not asked about them, and Keep adds nothing to the project', async () => {
    const a = chat(copy, 'Going')
    chat(copy, 'Staying')
    expect(await phone('ask')(a)).toEqual({
      ok: true,
      result: {
        deleted: true,
        stays: 'Its folder stays, with everything in it: “Staying” works there too.'
      }
    })
    const b = chat(copy, 'Going too')
    await phone('keep')(b)
    expect(git(project, 'log', '--format=%s')).toBe('first')
  })

  it('an incognito chat holds the folder too, without its name', async () => {
    const a = chat(copy, 'Going')
    store.setChatTitle(store.createChat(ws, copy, true), 'Private words')
    expect(await ipc('worktree:stays', copy, a)).toContain('“An incognito chat”')
  })
})

describe('a branch removed without its chat', () => {
  it('stays when an archived chat works in it: the window’s row, its Merge, the phone’s two', async () => {
    store.archiveChats([chat(copy, 'Archived')], true)
    expect(await ipc('worktree:remove', project, copy)).toMatchObject({ removed: false })
    untouched()
    const none = (): undefined => undefined
    const seen = (await branchLoss(project, 'work', none))!
    expect(await deleteBranch(project, 'work', seen.rev, none)).toMatchObject({
      thrown: false,
      why: expect.stringContaining('“Archived” works there too')
    })
    untouched()
    git(copy, 'add', '-A')
    git(copy, 'commit', '-q', '-m', 'mine')
    expect(await mergeBranch(project, 'work', none)).toMatchObject({
      why: expect.stringContaining('“Archived” works there too')
    })
    untouched()
    writeFileSync(join(copy, 'more.txt'), 'x\n')
    expect(await ipc('worktree:merge', project, copy, 'Merged')).toMatchObject({
      ok: true,
      stays: expect.stringContaining('“Archived”')
    })
    untouched()
  })
})

describe('when the Mac cannot tell', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'an unreadable path keeps the folder',
    async () => {
      const shut = join(h.dir, `shut-${n}`)
      mkdirSync(join(shut, 'in'), { recursive: true })
      const a = chat(copy, 'Going')
      const odd = chat(join(shut, 'in'), 'Somewhere')
      chmodSync(shut, 0o000)
      try {
        expect(await ipc('worktree:remove', project, copy, a)).toEqual({
          removed: false,
          stays: expect.stringContaining("couldn't tell")
        })
        untouched()
      } finally {
        chmodSync(shut, 0o755)
        store.deleteChat(odd)
      }
      expect(await ipc('worktree:remove', project, copy, a)).toEqual({ removed: true })
    }
  )
})

describe('a copy of a folder of repos', () => {
  it('stays whole for a chat above or beside, files next to the repos included', async () => {
    const many = join(h.dir, `many-${n}`)
    for (const r of ['api', 'web']) repo(join(many, r))
    const set = (await createWorktreeSet(many, { newBranch: 'both' }))!.path
    await cutRepo(set, 'api')
    writeFileSync(join(set, 'api', 'unsaved.txt'), 'only here\n')
    writeFileSync(join(set, 'loose.txt'), 'beside the repos\n')
    const a = chat(set, 'Going')
    const b = chat(join(set, 'api'), 'In one repo')
    expect(await ipc('worktree:merge', many, set, 'Kept', a)).toMatchObject({ ok: true })
    await phone('throw')(a)
    expect(readFileSync(join(set, 'api', 'unsaved.txt'), 'utf8')).toBe('only here\n')
    expect(readFileSync(join(set, 'loose.txt'), 'utf8')).toBe('beside the repos\n')
    // The repo's own worktree, asked for while a chat works in the folder above it.
    chat(set, 'Above')
    expect(await ipc('worktree:remove', join(many, 'api'), join(set, 'api'), b)).toMatchObject({
      removed: false
    })
    expect(existsSync(join(set, 'api', 'unsaved.txt'))).toBe(true)
  })

  it('a chat that comes when one repo has gone finds every repo, and what went is said', async () => {
    const many = join(h.dir, `half-${n}`)
    for (const r of ['api', 'web']) repo(join(many, r))
    const set = (await createWorktreeSet(many, { newBranch: 'both' }))!.path
    for (const r of ['api', 'web']) {
      await cutRepo(set, r)
      writeFileSync(join(set, r, 'unsaved.txt'), 'only here\n')
    }
    const a = chat(set, 'Going')
    h.onRemove = async (wt) => {
      if (!wt.endsWith('web')) return
      while (existsSync(join(set, 'api'))) await new Promise((r) => setTimeout(r, 5))
      chat(set, 'Newcomer')
    }
    try {
      expect(await phone('throw')(a)).toEqual({
        ok: true,
        result: {
          deleted: true,
          stays:
            'Its folder was removed only in part: “Newcomer” came to work there meanwhile. Its copy of api is gone, with what was not kept in it; the rest stays.'
        }
      })
    } finally {
      h.onRemove = async () => {}
    }
    expect(store.getChat(a)).toBeFalsy()
    expect(readFileSync(join(set, 'web', 'unsaved.txt'), 'utf8')).toBe('only here\n')
    // The project's own repo again, as in a copy that never changed it; a new cut keeps the branch's name.
    expect(lstatSync(join(set, 'api')).isSymbolicLink()).toBe(true)
    expect(realpathSync(join(set, 'api'))).toBe(realpathSync(join(many, 'api')))
    expect(await cutRepo(set, 'api')).toMatchObject({ ok: true, branch: 'both' })
  })

  /** What index.ts hands copy-shrink.ts, with nothing running on the Mac. */
  const shrink = (id: string, meanwhile: () => void | Promise<void> = () => {}): ReturnType<typeof shrinkAfter> =>
    shrinkAfter(id, {
      cwdOf: (c) => store.getChat(c)?.cwd,
      running: () => [],
      chatCwds: () => store.listAllChats().flatMap((c) => (c.cwd ? [c.cwd] : [])),
      log: () => undefined,
      inUse: async () => {
        await meanwhile()
        return { cwds: ['/'], commands: ['/sbin/launchd'] }
      }
    })
  const oneCut = async (name: string): Promise<{ many: string; set: string }> => {
    const many = join(h.dir, `${name}-${n}`)
    repo(join(many, 'api'))
    const set = (await createWorktreeSet(many, { newBranch: 'both' }))!.path
    await cutRepo(set, 'api')
    return { many, set }
  }
  const linked = (set: string): boolean => lstatSync(join(set, 'api')).isSymbolicLink()

  it('an untouched worktree becomes no link while another chat uses the copy, asleep or archived', async () => {
    const { many, set } = await oneCut('shrink')
    const a = chat(set, 'Finished')
    const alias = join(h.dir, `alias-${n}`)
    symlinkSync(many, alias)
    const others: [string, boolean][] = [
      [set, false],
      [set, true],
      [`${set}/`, false],
      [join(alias, '.worktrees', basename(set)), false],
      [join(set, 'api', 'app'), false]
    ]
    for (const [cwd, archived] of others) {
      const b = chat(cwd, 'Asleep')
      if (archived) store.archiveChats([b], true)
      const r = await shrink(a)
      // Null: not even looked at, for a chat inside one of its repos.
      if (r) expect(r).toMatchObject({ linked: [], why: { api: 'another chat works in this copy' } })
      expect(linked(set)).toBe(false)
      expect(git(join(set, 'api'), 'branch', '--show-current')).toBe('both')
      store.deleteChat(b)
    }
    // One that comes while it looks at what runs.
    let late = ''
    expect(await shrink(a, () => void (late = chat(set, 'Newcomer')))).toMatchObject({ linked: [] })
    expect(linked(set)).toBe(false)
    store.deleteChat(late)
    // Alone in it: as before.
    expect(await shrink(a)).toMatchObject({ linked: ['api'], kept: [] })
    expect(linked(set)).toBe(true)
  })

  it('… nor when the Mac cannot tell', async () => {
    const { set } = await oneCut('unsure')
    const a = chat(set, 'Finished')
    const loop = join(h.dir, `loop-${n}`)
    symlinkSync(loop, loop)
    const b = chat(loop, 'Unreadable')
    expect((await shrink(a))!.why.api).toMatch(/^could not tell/)
    expect(linked(set)).toBe(false)
    store.deleteChat(b)
  })

  it.each(['', '/'])('deleted while its worktrees become links again: nothing of it comes back (%j)', async (end) => {
    const { many, set } = await oneCut(`both-at-once${end && '-slash'}`)
    // The path as the chat has it: the clean-up waits its turn however it is written.
    const a = chat(set + end, 'Going')
    let gone: Promise<unknown> | undefined
    const result = await shrink(a, async () => {
      gone = phone('throw')(a)
      // Let the deletion reach the copy's lock while link-back owns it.
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(existsSync(set)).toBe(true)
      expect(existsSync(join(set, 'api', '.git'))).toBe(true)
    })
    expect(result).toMatchObject({ linked: ['api'], kept: [] })
    expect(await gone).toMatchObject({ result: { deleted: true } })
    expect(existsSync(set)).toBe(false)
    expect(git(join(many, 'api'), 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  it('one of links only goes with its last chat, not before', async () => {
    const many = join(h.dir, `links-${n}`)
    for (const r of ['api', 'web']) repo(join(many, r))
    const set = (await createWorktreeSet(many, { newBranch: 'both' }))!.path
    const [a, b] = [chat(set, 'First'), chat(`${set}/`, 'Second')]
    await ipc('chat:delete', a)
    expect(existsSync(set)).toBe(true)
    await ipc('chat:delete', b)
    expect(existsSync(set)).toBe(false)
  })
})
