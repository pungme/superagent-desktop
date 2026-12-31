import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { SessionHost } from './agent-backend'

/**
 * A stop through the phone's real door, agent table and store (last look at 46638ecd): a message queued on the phone
 * before the stop goes in after it, and is not taken for the person's word after it. Only the CLI is a stand-in.
 */
const h = vi.hoisted(() => ({
  dir: '',
  runs: [] as { host: SessionHost; got: string[] }[],
  working: new Set<string>()
}))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { getPath: () => h.dir, getVersion: () => '0.0.0', isPackaged: false, whenReady: () => new Promise(() => undefined) }),
    ipcMain: { handle: () => undefined, on: () => undefined },
    BrowserWindow: { getAllWindows: () => [] },
    nativeImage: {},
    shell: {},
    dialog: {},
    powerMonitor: new EventEmitter()
  }
})
// Its worker thread is a built file.
vi.mock('./transcripts', async (actual) => ({ ...(await actual<object>()), initTranscripts: () => undefined, transcriptRequest: async () => undefined }))
vi.mock('./mcp', async (actual) => ({ ...(await actual<object>()), writeWorkspaceMcpConfig: () => undefined }))
vi.mock('./companion/log', async (actual) => ({ ...(await actual<object>()), isGenerating: (id: string) => h.working.has(id) }))
vi.mock('./claude/session', async (actual) => ({
  ...(await actual<object>()),
  startClaudeSession: (_opts: object, _ctx: unknown, host: SessionHost) => {
    const run = { host, got: [] as string[] }
    h.runs.push(run)
    const end = async (): Promise<boolean> => (host.exit(0), true)
    host.ready({ writable: true, send: (text: string) => (run.got.push(text), true), interrupt: () => undefined, hardInterrupt: end, kill: () => undefined } as never)
  }
}))

const store = await import('./store')
const { handleRpc } = await import('./companion/rpc')
const { logBus } = await import('./companion/log')
const { stopOf, stoppedSince, nextPlace } = await import('./stop-place')

let chatId: string
beforeAll(async () => {
  h.dir = realpathSync(mkdtempSync(join(tmpdir(), 'stop-place-')))
  await store.registerStoreIpc()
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
const rpc = (what: string, more: object = {}): Promise<unknown> => Promise.resolve(handleRpc(what as never, { chatId, ...more }))
const turn = (on: boolean): void => {
  h.working[on ? 'add' : 'delete'](chatId)
  logBus.emit('busy', { chatId })
}
const answered = (): void => {
  const { host } = h.runs.at(-1)!
  host.event({ type: 'assistant', message: { id: 'a', content: [{ type: 'text', text: 'ok' }] } } as never)
  host.event({ type: 'result', subtype: 'success', is_error: false } as never)
}
const got = (): string => h.runs.flatMap((r) => r.got).join('\n')

it.each([
  ['before the stop', true],
  ['after the stop', false]
])('a message queued on the phone %s', async (_when, stands) => {
  await rpc('chat.send', { text: 'Long work', localId: `l${nextPlace()}` })
  await vi.waitFor(() => expect(got()).toContain('Long work'), 5000)
  turn(true)
  if (stands) await rpc('chat.queueSend', { text: 'QUEUED' })
  expect(await rpc('chat.interrupt')).toMatchObject({ ok: true })
  const stop = stopOf(chatId)!
  expect(stop).toBeGreaterThan(0)
  turn(false)
  await new Promise((r) => setTimeout(r, 50))
  expect(got()).not.toContain('QUEUED')
  // A notice's turn, and its end sends what waits.
  turn(true)
  if (!stands) await rpc('chat.queueSend', { text: 'QUEUED' })
  turn(false)
  await vi.waitFor(() => expect(got()).toContain('QUEUED'), 5000)
  answered()
  expect(stopOf(chatId)).toBe(stands ? stop : undefined)
  // What the person writes now is newer.
  await rpc('chat.send', { text: 'Draw it', localId: `l${nextPlace()}` })
  await vi.waitFor(() => expect(got()).toContain('Draw it'), 5000)
  answered()
  expect(stopOf(chatId)).toBeUndefined()
  // Work from before the stop stays dropped after that, however late it comes back (a reset hours later).
  expect([stoppedSince(chatId, stop - 1), stoppedSince(chatId)]).toEqual([true, false])
}, 20_000)
