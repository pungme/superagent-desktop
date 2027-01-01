import Database from 'better-sqlite3'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** Sending and receiving on real folders and a real list of apps: whole, or not at all. */
const h = vi.hoisted(() => ({
  root: '',
  db: null as unknown as import('better-sqlite3').Database,
  failWrite: '' as string,
  afterList: null as null | (() => void),
  atDialog: null as null | (() => void),
  asked: [] as string[]
}))
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  return {
    ...real,
    writeFileSync: (p: string, ...rest: unknown[]) => {
      if (h.failWrite && String(p).endsWith(h.failWrite)) throw new Error('ENOSPC: disk full')
      return (real.writeFileSync as (...a: unknown[]) => void)(p, ...rest)
    }
  }
})
vi.mock('electron', () => ({
  app: { getPath: () => h.root, on: () => undefined, isReady: () => false },
  ipcMain: { handle: () => undefined, on: () => undefined },
  shell: {},
  BrowserWindow: {},
  dialog: {
    showSaveDialog: async () => {
      h.atDialog?.()
      return { filePath: join(h.root, 'out.superagent-app'), canceled: false }
    }
  }
}))
vi.mock('./user-app-files', async (original) => {
  const real = await original<typeof import('./user-app-files')>()
  return {
    ...real,
    listSource: (d: string) => {
      const r = real.listSource(d)
      h.afterList?.()
      return r
    }
  }
})
vi.mock('./user-app-view', () => ({ hasAside: () => false, readAside: () => ({}), dropAside: () => undefined,
  APPS_CHANGED: 'apps',
  appUnsaved: () => false,
  flushAllAppData: () => undefined
}))
vi.mock('./user-app-catalog', () => ({}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./prompts', () => ({}))
vi.mock('./accounts', () => ({}))
vi.mock('./companion/log', () => ({ isGenerating: () => false, logBus: { on: () => undefined } }))
vi.mock('./companion/rpc', () => ({
  askFromDot: async (chatId: string) => (h.asked.push(chatId), { ok: true })
}))
vi.mock('./store', () => {
  let n = 0
  const run = (sql: string, ...a: unknown[]): unknown => h.db.prepare(sql).run(...a)
  return {
    getDb: () => h.db,
    activeSpaceId: () => 'home',
    revealSpaceOfApp: () => false,
    ensureDesktopWorkspace: () => ({ workspaceId: 'desk' }),
    createChat: () => {
      const id = `chat-${++n}`
      run('INSERT INTO chats (id) VALUES (?)', id)
      return id
    },
    getChat: (id: string) => h.db.prepare('SELECT * FROM chats WHERE id = ?').get(id),
    setChatTitle: (id: string, t: string) => run('UPDATE chats SET title = ? WHERE id = ?', t, id),
    setChatProvider: (id: string, p: string) => run('UPDATE chats SET provider = ? WHERE id = ?', p, id),
    kvSet: () => undefined
  }
})
import { packApp, readPackage } from '../shared/user-app-package'
import { receivedChatScope } from './user-app-guard'
import {
  addReceived,
  checkShare,
  readShareFile,
  saveShare,
  shareCopy,
  sweepStaged
} from './user-app-share'
import { ensureUserApps } from './user-apps-store'
import { createUserApp, everyUserApp, pathsOf } from './user-apps'

const SECRET = 'OUTSIDE_THE_APP'
const appsOnDisk = (): string[] => readdirSync(join(h.root, 'apps'))
const chats = (): number => (h.db.prepare('SELECT count(*) n FROM chats').get() as { n: number }).n
const receive = (files: Record<string, string>): { token: string } => {
  const f = join(h.root, 'in.superagent-app')
  const bytes = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)]))
  writeFileSync(f, packApp({ name: 'Theirs', line: '', icon: 'app', color: 'blue', files: bytes }))
  return readShareFile(f) as { token: string }
}
const sent = (): string => readFileSync(join(h.root, 'out.superagent-app'), 'utf8')
const mine = (): string => {
  const { id } = createUserApp({ name: 'Mine' })
  mkdirSync(join(pathsOf(id).files, 'js'))
  writeFileSync(join(pathsOf(id).files, 'index.html'), '<p>page</p>')
  writeFileSync(join(pathsOf(id).files, 'js', 'a.js'), 'let a')
  return id
}

beforeEach(() => {
  h.root = mkdtempSync(join(tmpdir(), 'app-share-'))
  mkdirSync(join(h.root, 'apps'))
  mkdirSync(join(h.root, 'outside'))
  writeFileSync(join(h.root, 'outside', 'a.js'), SECRET)
  h.db = new Database(':memory:')
  h.db.exec('CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT, archivedAt INTEGER, provider TEXT)')
  h.db.exec('CREATE TABLE spaces (id TEXT PRIMARY KEY)')
  ensureUserApps(h.db)
  h.failWrite = ''
  h.afterList = h.atDialog = null
  h.asked = []
})
afterEach(() => {
  h.db.close()
  rmSync(h.root, { recursive: true, force: true })
})

it('a received app is all there, marked, and its chat shut in', () => {
  const { token } = receive({ 'index.html': 'x', 'js/a.js': 'y' })
  const made = addReceived(token)!
  const a = everyUserApp()[0]
  expect(a).toMatchObject({ id: made.id, origin: 'received', name: 'Theirs', empty: false })
  // A confined Claude works on it, whatever the default agent is.
  expect(h.db.prepare('SELECT provider FROM chats WHERE id = ?').get(a.chatId)).toEqual({ provider: 'claude' })
  expect(readFileSync(join(pathsOf(a.id).files, 'js', 'a.js'), 'utf8')).toBe('y')
  expect(receivedChatScope(a.chatId)).toBe('app')
  expect(appsOnDisk()).toEqual([a.id])
  expect(addReceived(token)).toBeNull()
})

it('a disk that fills up in the middle leaves no app, no chat and no files, and Add works again', () => {
  const { token } = receive({ 'index.html': 'x', 'second.js': 'y' })
  h.failWrite = 'second.js'
  expect(() => addReceived(token)).toThrow('disk full')
  expect(everyUserApp()).toEqual([])
  expect([chats(), appsOnDisk()]).toEqual([0, []])
  h.failWrite = ''
  expect(addReceived(token)).not.toBeNull()
  expect(everyUserApp()).toHaveLength(1)
})

it('so does a list of apps that cannot be written', () => {
  const { token } = receive({ 'index.html': 'x' })
  h.db.exec(`CREATE TRIGGER no BEFORE INSERT ON user_apps BEGIN SELECT RAISE(ABORT, 'full'); END`)
  expect(() => addReceived(token)).toThrow('full')
  expect([chats(), appsOnDisk()]).toEqual([0, []])
  expect(h.db.prepare('SELECT * FROM received_chats').all()).toEqual([])
  h.db.exec('DROP TRIGGER no')
  expect(addReceived(token)).not.toBeNull()
})

it('sweeps what a crash left, and nothing else', () => {
  const id = mine()
  mkdirSync(join(h.root, 'apps', '.incoming-abc'))
  sweepStaged()
  expect(appsOnDisk()).toEqual([id])
})

it.each(['js', 'js/a.js', ''])(
  'a link swapped in after the listing (%s) stops the sending',
  async (at) => {
    const id = mine()
    const place = join(pathsOf(id).files, at)
    let done = false
    h.afterList = () => {
      if (done || !existsSync(place)) return
      done = true
      renameSync(place, join(h.root, 'was'))
      symlinkSync(join(h.root, 'outside', at.endsWith('.js') ? 'a.js' : ''), place)
    }
    expect(await saveShare(null, id, { name: 'Mine', line: '' })).toHaveProperty('why')
    expect(done).toBe(true)
    expect(existsSync(join(h.root, 'out.superagent-app'))).toBe(false)
  }
)

it('the copy without my data does not follow one either', async () => {
  const id = mine()
  rmSync(join(pathsOf(id).files, 'js'), { recursive: true })
  h.afterList = () => {
    h.afterList = null
    rmSync(join(pathsOf(id).files, 'index.html'))
    symlinkSync(join(h.root, 'outside', 'a.js'), join(pathsOf(id).files, 'index.html'))
  }
  expect(await shareCopy(id)).toHaveProperty('why')
  expect([everyUserApp().length, h.asked.length]).toEqual([1, 0])
})

it('files that grew after the listing do not get past the limit', async () => {
  const id = mine()
  h.afterList = () => {
    h.afterList = null
    for (const f of ['index.html', 'js/a.js'])
      writeFileSync(join(pathsOf(id).files, f), Buffer.alloc(2 * 1024 * 1024 + 1))
  }
  expect(checkShare(id)).toHaveProperty('why')
})

it('sends the files, says which, and a failed save leaves nothing under its name', async () => {
  const id = mine()
  expect(checkShare(id)).toMatchObject({ files: ['index.html', 'js/a.js'] })
  h.failWrite = '.part'
  expect(await saveShare(null, id, { name: 'Mine', line: '' })).toHaveProperty('why')
  expect(
    readdirSync(h.root).filter((n) => n.includes('superagent-app') || n.includes('.part'))
  ).toEqual([])
  h.failWrite = ''
  expect(await saveShare(null, id, { name: 'Mine', line: '' })).toHaveProperty('saved')
  const r = readPackage(sent())
  expect(r.ok && Object.keys(r.app.files)).toEqual(['index.html', 'js/a.js'])
})

it('a copy of a stranger’s app is a stranger’s app before its agent starts', async () => {
  const { id } = addReceived(receive({ 'index.html': 'x' }).token)!
  await shareCopy(id)
  expect(everyUserApp().map((a) => a.origin)).toEqual(['received', 'received'])
  expect(receivedChatScope(h.asked[0])).toBe('app')
})

it('a page of ours that is sent no longer sends anybody to an agent, and what was handed in stays', async () => {
  const id = mine()
  writeFileSync(join(pathsOf(id).files, 'index.html'), '<script>const AGENT = true</script>')
  writeFileSync(join(pathsOf(id).files, 'from-agent.json'), '[{"id":"a","say":"SECRET","put":{}}]')
  await saveShare(null, id, { name: 'Mine', line: '' })
  expect(sent()).toContain(Buffer.from('<script>const AGENT = false</script>').toString('base64'))
  expect(sent()).not.toContain('from-agent')
  expect(readFileSync(join(pathsOf(id).files, 'index.html'), 'utf8')).toContain('AGENT = true')
})

it.each(['work.json', 'Work.JSON', 'js/work.json'])('what its agent worked out for the person (%s) is not sent, not listed and not in the copy', async (name) => {
  const id = mine()
  writeFileSync(join(pathsOf(id).files, name), '[{"patient":"SECRET"}]')
  expect(checkShare(id)).toMatchObject({ files: ['index.html', 'js/a.js'], dataFiles: [] })
  await saveShare(null, id, { name: 'Mine', line: '' })
  const r = readPackage(sent())
  expect(r.ok && Object.keys(r.app.files)).toEqual(['index.html', 'js/a.js'])
  await shareCopy(id)
  const copy = everyUserApp().find((a) => a.id !== id)!
  expect(readdirSync(pathsOf(copy.id).files).sort()).toEqual(['index.html', 'js'])
  expect(readdirSync(join(pathsOf(copy.id).files, 'js'))).toEqual(['a.js'])
  // The person's own app keeps it.
  expect(readFileSync(join(pathsOf(id).files, name), 'utf8')).toContain('SECRET')
})
