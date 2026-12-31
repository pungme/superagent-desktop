import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

/**
 * Whose window an answer comes from: a yes to a saved login, and any answer on the Conductor's card, only from
 * the app's own window, its top frame. Through the real handlers and store.
 */
const h = vi.hoisted(() => ({ dir: '', ipc: new Map<string, (...a: unknown[]) => unknown>() }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const set = (c: string, f: (...a: unknown[]) => unknown): void => void h.ipc.set(c, f)
  return {
    app: Object.assign(new EventEmitter(), {
      getPath: () => h.dir,
      getVersion: () => '0.0.0',
      isPackaged: false,
      whenReady: () => new Promise(() => undefined)
    }),
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (t: string) => Buffer.from(t, 'utf8'),
      decryptString: (b: Buffer) => b.toString('utf8')
    },
    ipcMain: { handle: set, on: set },
    BrowserWindow: { getAllWindows: () => [], fromWebContents: (s: { win?: unknown }) => s?.win ?? null },
    nativeImage: {},
    shell: {},
    dialog: {},
    powerMonitor: new EventEmitter()
  }
})
vi.mock('./transcripts', async (actual) => ({
  ...(await actual<object>()),
  initTranscripts: () => undefined,
  transcriptRequest: async () => undefined
}))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const store = await import('./store')
const hooks = await import('./hooks')
const logins = await import('./logins')
const tools = await import('./conductor-tools')
const cstore = await import('./conductor-store')

const win = { isDestroyed: () => false, webContents: null as unknown }
const sender = { win, mainFrame: {} }
win.webContents = sender
const own = { sender, senderFrame: sender.mainFrame }
/** A frame inside the window, and a page in a pane (no window of its own). */
const strangers = [
  { sender, senderFrame: {} },
  { sender: { mainFrame: sender.mainFrame }, senderFrame: sender.mainFrame }
]
let ws = ''
let agent = ''

beforeAll(async () => {
  h.dir = realpathSync(mkdtempSync(join(tmpdir(), 'answer-window-')))
  mkdirSync(join(h.dir, 'p'))
  await store.registerStoreIpc()
  ws = store.ensureDesktopWorkspace().workspaceId
  logins.registerLoginIpc(() => false)
  hooks.registerHookIpc(logins.trusted)
  tools.registerConductorIpc()
  tools.watchConductor(new EventEmitter(), hooks.hookBus)
  const main = store.createChat(ws)
  agent = store.createChat(ws)
  store.getDb().prepare('UPDATE workspaces SET conductorChatId = ? WHERE id = ?').run(main, ws)
  store.getDb().prepare('UPDATE chats SET conductorParentId = ? WHERE id = ?').run(main, agent)
  expect(cstore.conductorOfWorker(store.getDb(), agent)?.chatId).toBe(main)
})
afterAll(() => {
  store.getDb().close()
  rmSync(h.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const waits = (id: string): boolean => hooks.openCards().some((c) => c.requestId === id)
const newest = (): string => hooks.openCards().at(-1)!.requestId

it('a login’s "Allow once" counts from the app’s own window only; a No counts from anywhere', async () => {
  const resolve = h.ipc.get('guardrail:resolve')!
  const one = hooks.requestLoginApproval(ws, agent, 'Sign in to example.com')
  let id = newest()
  for (const e of strangers)
    for (const always of [false, true]) {
      resolve(e, id, true, always)
      expect(waits(id)).toBe(true)
    }
  resolve(own, id, true, false)
  expect(await one).toBe('once')

  const two = hooks.requestLoginApproval(ws, agent, 'Sign in to example.com')
  id = newest()
  resolve(strangers[1], id, false, false)
  expect(await two).toBe('deny')
})

it('the Conductor’s card is answered from the app’s own window only', async () => {
  const answer = h.ipc.get('conductor:answer')!
  const p = hooks.requestApproval(ws, agent, 'Bash', 'git push origin main', 'permission')
  const id = newest()
  for (const e of strangers)
    for (const yes of [true, false]) {
      expect(await answer(e, ws, id, yes)).toBe(false)
      expect(waits(id)).toBe(true)
    }
  expect(await answer(own, ws, id, true)).toBe(true)
  expect(await p).toBe(true)
})
