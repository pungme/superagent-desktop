import Database from 'better-sqlite3'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MeetingsState } from '../../shared/meetings'
import type { Answer } from './engine'

/**
 * Meetings deleted while it is busy or looked at, through the app's own deleteUserApp and its own calls.
 * Made up: the agent, the words, the Trash (a folder) and the store. No microphone and no helper is started.
 */
type Ask = (prompt: string, signal: AbortSignal) => Promise<Answer>
const h = vi.hoisted(() => ({
  root: '', db: null as unknown as import('better-sqlite3').Database, calls: new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>(),
  asked: [] as string[], ask: null as unknown as Ask, trash: null as null | (() => Promise<void>), choose: null as null | (() => Promise<string[]>)
}))
vi.mock('electron', () => ({
  app: { isReady: () => true, isPackaged: false, getPath: () => h.root, on: () => undefined, getPreferredSystemLanguages: () => ['en-US'] },
  ipcMain: { handle: (n: string, f: never) => void h.calls.set(n, f), on: () => undefined },
  shell: { trashItem: async (p: string) => (await h.trash?.(), renameSync(p, join(h.root, 'trash', p.split('/').at(-1)!))) },
  BrowserWindow: class { static getAllWindows = () => [] }, BaseWindow: class {}, Notification: class {}, net: { isOnline: () => true },
  dialog: { showOpenDialog: async () => ({ filePaths: await h.choose!() }), showMessageBox: async () => ({ response: 0 }) },
  Menu: {}, Tray: class {}, nativeImage: {}, powerSaveBlocker: {}
}))
vi.mock('./sign', () => ({ signOn: () => undefined, signOff: () => undefined }))
vi.mock('./agent', () => ({ askBare: (_a: string, p: string, signal: AbortSignal) => (h.asked.push(p), h.ask(p, signal)) }))
vi.mock('../mic', () => ({ micAccess: async () => 'granted' }))
vi.mock('../user-app-view', () => ({ hasAside: () => false, appUnsaved: () => false, onAppUnsaved: () => undefined, onAppSaved: () => undefined, setUserAppsRoot: () => undefined, flushAllAppData: () => undefined, reloadApp: () => undefined, forgetApp: () => undefined }))
vi.mock('../user-app-own', () => ({ dropOwnTime: () => undefined, ownTime: () => null, setAppJob: () => undefined, setInboxJob: () => undefined }))
vi.mock('../util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('../accounts', () => ({ setStaysOnAgent: () => undefined }))
vi.mock('../agent', () => ({ findSessionByChat: () => undefined, stopAgent: () => undefined }))
vi.mock('../agent-log', () => ({ agentLog: () => undefined }))
vi.mock('../companion/log', () => ({ isGenerating: () => false, logBus: { on: () => undefined } }))
vi.mock('../companion/rpc', () => ({ askFromDot: async () => ({ ok: true }) }))
vi.mock('../dot-projects', () => ({ allProjects: () => [] }))
vi.mock('../environment', () => ({ detectEnvironment: async () => ({ claude: { installed: true, loggedIn: true } }) }))
vi.mock('../logins', () => ({ appGens: () => ({ get: () => null, set: () => undefined, read: () => null, write: () => undefined }), cipher: () => null }))
vi.mock('../mail', () => ({ mailConnected: () => false, mailStatus: () => ({ supported: true, connected: false }), callMail: async () => undefined, mailForInbox: async () => ({}) }))
vi.mock('../store', () => ({
  getDb: () => h.db, activeSpaceId: () => 'home', revealSpaceOfApp: () => false, ensureDesktopWorkspace: () => ({ workspaceId: 'desk' }),
  createChat: () => (h.db.prepare("INSERT INTO chats (id) VALUES ('chat-1')").run(), 'chat-1'),
  getChat: (id: string) => h.db.prepare('SELECT * FROM chats WHERE id = ?').get(id), getChatIdBySession: () => undefined, getWorkspace: () => undefined,
  setChatTitle: () => undefined, setChatProvider: () => undefined, setChatCwd: () => undefined, archiveChats: () => undefined, addCard: () => undefined, announceBoard: () => undefined,
  markPendingBranch: () => undefined, kvSet: () => undefined, kvGet: () => null, kvDel: () => undefined, DESKTOP_WORKSPACE_ID: 'desk'
}))
import { addCatalogApp } from '../user-app-catalog'
import { deleteUserApp } from '../user-apps'
import { ensureUserApps } from '../user-apps-store'
import { registerMeetings } from './index'

const NOTES = 'Soup stays.\nMara orders plates.'
const minutes: Answer = { ok: true, by: 'claude', text: JSON.stringify({ title: 'Menu', summary: [{ text: 'The soup stays.', at: [0] }], decisions: [{ text: 'Soup stays', at: [0], quote: 'Soup stays.' }], todos: [], questions: [] }) }
const wait = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms))
const frame = {}
const contents = { mainFrame: frame, once: () => undefined }
let id = ''
const call = <T>(what: string, ...a: unknown[]): Promise<T> => h.calls.get(`meetings:${what}`)!({ sender: contents, senderFrame: frame }, id, ...a) as Promise<T>
const state = (): Promise<MeetingsState> => call('state')
const folder = (): string => join(h.root, 'apps', id)
const noTrash = (during: () => Promise<unknown>): void => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  h.trash = async () => {
    await during()
    expect(existsSync(folder())).toBe(false)
    throw new Error('no Trash')
  }
}
const written = async (n: number): Promise<void> => {
  await vi.waitFor(async () => expect((await state()).rows.filter((r) => r.step === 'ready' && !r.problem)).toHaveLength(n), { timeout: 4000 })
}
beforeAll(() => {
  // Neither the speech helper nor the one for the Mac's sound.
  process.env.COVE_USER_DATA = '/made-up'
  process.env.COVE_E2E_MEETINGS_ENGINE = 'whisper'
  Object.assign(process, { getSystemVersion: () => '26.0' })
})
beforeEach(() => {
  vi.useRealTimers()
  Object.assign(h, { root: mkdtempSync(join(tmpdir(), 'meetings-delete-')), db: new Database(':memory:'), asked: [], ask: async () => minutes, trash: null, choose: null })
  mkdirSync(join(h.root, 'trash'))
  h.db.exec('CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT, archivedAt INTEGER, provider TEXT); CREATE TABLE spaces (id TEXT PRIMARY KEY)')
  ensureUserApps(h.db)
  registerMeetings(() => ({ webContents: contents }) as never)
  id = addCatalogApp('meetings')!.id
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(h.root, { recursive: true, force: true })
})
const gone = async (): Promise<void> => {
  await wait()
  expect(readdirSync(join(h.root, 'apps'))).toEqual([])
  expect(readdirSync(join(h.root, 'trash'))).toHaveLength(1)
}

describe('Meetings goes to the Trash', () => {
  it('while the file chooser is open: the file picked after it is not taken', async () => {
    let pick!: (f: string[]) => void
    h.choose = () => new Promise((r) => (pick = r))
    const going = call('file', null, 'en-US')
    await vi.waitFor(() => expect(pick).toBeTruthy())
    expect(await deleteUserApp(id)).toEqual({ ok: true })
    pick([join(h.root, 'made-up.m4a')])
    expect(await going).toEqual({ why: expect.stringContaining('closed') })
    await gone()
    expect(h.asked).toEqual([])
  })
  it('while the minutes are written: that ends, and a late answer brings nothing back', async () => {
    let answer!: (a: Answer) => void
    let signal!: AbortSignal
    h.ask = (_p, s) => ((signal = s), new Promise((r) => (answer = r)))
    await call('notes', NOTES)
    await vi.waitFor(() => expect(answer).toBeTruthy())
    expect(await deleteUserApp(id)).toEqual({ ok: true })
    expect(signal.aborted).toBe(true)
    answer(minutes)
    await gone()
  })
  it('looked at and given notes on the way: nothing new starts', async () => {
    await call('notes', NOTES)
    await written(1)
    h.trash = async () => {
      await state().catch(() => undefined)
      await call('notes', 'Said on the way').catch(() => undefined)
      await wait()
    }
    expect(await deleteUserApp(id)).toEqual({ ok: true })
    await gone()
    expect(h.asked).toHaveLength(1)
  })
  it('never opened before, and first looked at on the way: nothing new starts either', async () => {
    h.trash = async () => {
      await call('notes', NOTES).catch(() => undefined)
      await wait()
    }
    expect(await deleteUserApp(id)).toEqual({ ok: true })
    await gone()
    expect(h.asked).toEqual([])
  })
})

describe('it could not go to the Trash', () => {
  it('everything is there and works again, and the minutes that were cut off are written', async () => {
    await call('notes', NOTES)
    await written(1)
    let signal: AbortSignal | undefined
    h.ask = (_p, s) => ((signal = s), new Promise(() => undefined))
    const second = await call<string>('notes', 'Tom brings bread.')
    await vi.waitFor(() => expect(signal).toBeTruthy())
    noTrash(async () => {
      h.ask = async () => minutes
      await state().catch(() => undefined)
      await call('get', second).catch(() => undefined)
      await wait()
    })
    expect(await deleteUserApp(id)).toMatchObject({ ok: false })
    expect(readdirSync(join(h.root, 'apps'))).toEqual([id])
    await written(2)
    expect((await call<{ lines: { text: string }[] }>('get', second)).lines.map((l) => l.text)).toEqual(['Tom brings bread.'])
    await call('notes', 'One more.')
    await written(3)
    expect(await call('delete', id, second)).toBe(true)
    expect((await state()).rows).toHaveLength(2)
    // Still the only one: what it deletes is gone from the disk too.
    expect(readdirSync(join(folder(), 'meetings'))).toHaveLength(2)
  })
  it('a file chooser that was open all the while still leads to it', async () => {
    let pick!: (f: string[]) => void
    h.choose = () => new Promise((r) => (pick = r))
    const going = call<{ why: string }>('file', null, 'en-US')
    await vi.waitFor(() => expect(pick).toBeTruthy())
    noTrash(() => wait())
    expect(await deleteUserApp(id)).toMatchObject({ ok: false })
    await wait()
    pick([join(h.root, 'made-up.txt')])
    // Looked at, not turned away.
    expect((await going).why).toContain('not a sound file')
  })
  it('then a second try takes it away for good', async () => {
    await call('notes', NOTES)
    await written(1)
    noTrash(() => wait())
    expect(await deleteUserApp(id)).toMatchObject({ ok: false })
    h.trash = null
    await wait()
    expect(await deleteUserApp(id)).toEqual({ ok: true })
    await gone()
    const [named] = readdirSync(join(h.root, 'trash'))
    const [m] = readdirSync(join(h.root, 'trash', named, 'meetings'))
    expect(readFileSync(join(h.root, 'trash', named, 'meetings', m, 'words.jsonl'), 'utf8')).toContain('Mara orders plates.')
  })
})
