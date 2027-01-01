import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { SessionHost } from './agent-backend'

/** Watch messages through the real RPC, store and agent boundary; only the CLI is a stand-in. */
const h = vi.hoisted(() => ({
  dir: '',
  runs: [] as { opts: Record<string, unknown>; got: string[]; killed: boolean }[]
}))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      getPath: () => h.dir,
      getVersion: () => '0.0.0',
      isPackaged: false,
      whenReady: () => new Promise(() => undefined)
    }),
    ipcMain: { handle: () => undefined, on: () => undefined },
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
vi.mock('./mcp', async (actual) => ({ ...(await actual<object>()), writeWorkspaceMcpConfig: () => undefined }))
const start = vi.hoisted(() => (opts: object, _ctx: unknown, host: SessionHost) => {
  const run = { opts: opts as Record<string, unknown>, got: [] as string[], killed: false }
  h.runs.push(run)
  host.ready({
    writable: true,
    send: (text: string) => (run.got.push(text), true),
    interrupt: () => undefined,
    hardInterrupt: async () => true,
    kill: () => void (run.killed = true)
  } as never)
})
vi.mock('./claude/session', async (actual) => ({ ...(await actual<object>()), startClaudeSession: start }))
vi.mock('./codex/session', async (actual) => ({ ...(await actual<object>()), startCodexSession: start }))

const store = await import('./store')
const { ensureUserApps } = await import('./user-apps-store')
const { handleRpc } = await import('./companion/rpc')

let chatId: string

beforeAll(async () => {
  h.dir = realpathSync(mkdtempSync(join(tmpdir(), 'received-phone-')))
  await store.registerStoreIpc()
  ensureUserApps(store.getDb())
  const { startCompanionLog } = await import('./companion/log')
  startCompanionLog()
})
afterAll(() => {
  store.getDb().close()
  rmSync(h.dir, { recursive: true, force: true })
})
beforeEach(() => {
  h.runs = []
  chatId = store.createChat(store.ensureDesktopWorkspace().workspaceId, h.dir)
  store.setChatProvider(chatId, 'claude')
})

it('Watch RPC rejects unknown routes and open project questions, and never records a personal go', async () => {
  const projectId = store.getChat(chatId)!.workspaceId
  expect(await handleRpc('watch.status', { chatId, projectId })).toMatchObject({ ok: true, result: { version: 1, allowed: true } })
  expect(await handleRpc('watch.message', { chatId, projectId: 'other', text: 'a note', localId: 'watch-wrong' })).toMatchObject({ ok: false })
  expect(await handleRpc('watch.message', { chatId, projectId, text: 'release it', localId: 'watch-one' })).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(h.runs.some(r => r.got.some(t => t.includes('Apple Watch: a non-authorizing message')))).toBe(true))
  const user = store.tailChatTexts(chatId, 20).filter(r => r.kind === 'user').map(r => JSON.parse(r.data))
  expect(user.find(r => r.id === 'watch-one')).toMatchObject({ source: 'superagent' })
  const other = store.createChat(projectId, h.dir)
  store.appendChatEvent(other, 'assistant', { kind: 'assistant', text: 'NEEDS YOU: choose a time' })
  const { findSessionByChat, sendToAgent } = await import('./agent')
  const { WATCH_MESSAGE_PREFIX } = await import('./watch-message')
  expect(sendToAgent(findSessionByChat(chatId)!.id, WATCH_MESSAGE_PREFIX + 'yes', [], { from: 'ios' })).toBe(false)
  expect(await handleRpc('watch.status', { chatId, projectId })).toMatchObject({ ok: true, result: { allowed: false } })
  expect(await handleRpc('watch.message', { chatId, projectId, text: 'yes', localId: 'watch-two' })).toMatchObject({ ok: false })
  expect(store.tailChatTexts(chatId, 20).some(r => JSON.parse(r.data).id === 'watch-two')).toBe(false)
})
