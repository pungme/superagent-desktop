import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { TITLE_BY_KEY, TITLE_BY_PERSON_AT_KEY } from '../shared/agent-title'

/** Every place that takes the person's rename writes down when (2026-12-27), through the real handlers and store. */
const h = vi.hoisted(() => ({ dir: '', ipc: new Map<string, (...a: unknown[]) => unknown>() }))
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

const store = await import('./store')
const { handleRpc } = await import('./companion/rpc')
const { registerAppTools } = await import('./app-tools')

let id: string
beforeAll(async () => {
  h.dir = mkdtempSync(join(tmpdir(), 'title-by-hand-'))
  await store.registerStoreIpc()
})
afterAll(() => {
  store.getDb().close()
  rmSync(h.dir, { recursive: true, force: true })
})
beforeEach(() => {
  id = store.createChat(store.ensureDesktopWorkspace().workspaceId, h.dir)
})
const at = (): number => Number(store.kvGet(TITLE_BY_PERSON_AT_KEY + id))
const appTool = async (name: string, args: object): Promise<void> => {
  const tools = new Map<string, (a: object) => Promise<unknown>>()
  registerAppTools(
    { registerTool: (n: string, _s: unknown, f: never) => void tools.set(n, f) } as never,
    { workspaceId: 'ws', sessionId: 's', chatId: 'caller' }
  )
  await tools.get(name)!(args)
}

it.each([
  ['the window', () => h.ipc.get('chat:update')!({}, id, { title: 'Mine' })],
  ['the phone', () => handleRpc('chat.rename', { chatId: id, title: 'Mine' })],
  ['app_rename_chat', () => appTool('app_rename_chat', { chatId: id, title: 'Mine' })]
])('a rename from %s is the person’s, with its time', async (_n, rename) => {
  const before = Date.now()
  await rename()
  expect(store.getChat(id)?.title).toBe('Mine')
  expect(store.kvGet(TITLE_BY_KEY + id)).toBe('person')
  expect(at()).toBeGreaterThanOrEqual(before)
  expect(at()).toBeLessThanOrEqual(Date.now())
})

it('an automatic name from the window is not theirs', () => {
  h.ipc.get('chat:update')!({}, id, { title: 'Auto', onlyIfTitle: null })
  expect(store.getChat(id)?.title).toBe('Auto')
  expect(store.kvGet(TITLE_BY_KEY + id)).toBeFalsy()
  expect(store.kvGet(TITLE_BY_PERSON_AT_KEY + id)).toBeFalsy()
})
