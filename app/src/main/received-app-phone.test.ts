import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { AgentStartOptions, SessionHost } from './agent-backend'

/**
 * Two messages from the phone, one after the other, to an app somebody else made (review of b580a5a3):
 * the phone's own mode stopped the first. The real phone door, agent table and store; only the CLI is
 * a stand-in, with one turn at a time. The same over a real link: e2e/user-app-phone.spec.ts.
 */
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
const { addAppRow, ensureUserApps, setAppRow } = await import('./user-apps-store')
const { handleRpc } = await import('./companion/rpc')

let chatId: string
let n = 0
const app = (origin: 'received' | 'made'): string => {
  const id = (++n).toString(16).padStart(12, 'a')
  addAppRow(store.getDb(), { id, chatId, name: 'An app', icon: 'app', color: 'blue', spaceId: null, createdAt: 1, origin })
  return join(h.dir, 'apps', id, 'files')
}
const send = (text: string, more: object = {}): Promise<unknown> =>
  Promise.resolve(handleRpc('chat.send', { chatId, text, localId: `l${++n}`, permissionMode: 'bypassPermissions', ...more }))
const said = (): string[][] => h.runs.map((r) => r.got.flatMap((t) => t.match(/change-\w+/g) ?? []))
/** What the agents have been given, once it says so: a message is handed on a moment after the phone's yes. */
const reached = (want: string[][]): Promise<void> => vi.waitFor(() => expect(said()).toEqual(want), 5_000)

beforeAll(async () => {
  h.dir = realpathSync(mkdtempSync(join(tmpdir(), 'received-phone-')))
  await store.registerStoreIpc()
  ensureUserApps(store.getDb())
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

it.each([
  ['its usual mode', {}, 'claude', undefined],
  ['a model too', { model: 'opus[1m]' }, 'claude', 'opus[1m]'],
  ['Default, while the app has another default', { model: '' }, 'claude', 'sonnet'],
  ['a model that cannot run there', { model: 'apple:pcc' }, 'claude', undefined],
  ['a model, and the chat still names another agent', { model: 'opus[1m]' }, 'codex', 'opus[1m]']
] as const)("somebody else's app: the phone sends %s, both messages reach one running agent", async (_w, more, stored, model) => {
  const files = app('received')
  store.setChatProvider(chatId, stored)
  if (model === 'sonnet') store.kvSet('cove.model', 'sonnet')
  expect(await send('change-one', more)).toMatchObject({ ok: true })
  await reached([['change-one']])
  expect(await send('change-two', more)).toMatchObject({ ok: true })
  store.kvSet('cove.model', '')
  await reached([['change-one', 'change-two']])
  expect(h.runs[0]).toMatchObject({
    killed: false,
    opts: { confined: 'app', provider: 'claude', permissionMode: 'acceptEdits', cwd: files } satisfies Partial<AgentStartOptions>
  })
  expect(h.runs[0].opts.model).toBe(model)
})

it("somebody else's app: another agent is refused and stops nothing", async () => {
  app('received')
  await send('change-one')
  expect(await handleRpc('chat.setAgent', { chatId, provider: 'codex' })).toMatchObject({ ok: false })
  expect(await handleRpc('chat.setAgent', { chatId, provider: 'claude' })).toEqual({ ok: true })
  expect([h.runs.length, h.runs[0].killed, store.getChatProvider(chatId)]).toEqual([1, false, 'claude'])
})

it("the person's own app takes the mode and the agent the phone picks, as before", async () => {
  app('made')
  await send('change-one')
  await send('change-two', { permissionMode: 'plan' })
  expect(h.runs.map((r) => [r.killed, r.opts.permissionMode])).toEqual([[true, 'bypassPermissions'], [false, 'plan']])
  expect(await handleRpc('chat.setAgent', { chatId, provider: 'codex' })).toEqual({ ok: true })
  expect([h.runs[1].killed, store.getChatProvider(chatId)]).toEqual([true, 'codex'])
})

it('Ship check runs on Claude alone, whatever the chat, the default or the phone names', async () => {
  const id = (++n).toString(16).padStart(12, 'a')
  addAppRow(store.getDb(), { id, chatId, name: 'Ship check', icon: 'check', color: 'green', spaceId: null, createdAt: 1, origin: 'ours' })
  setAppRow(store.getDb(), id, { catalogId: 'ship-check' })
  store.setChatProvider(chatId, 'codex')
  await send('change-one', { model: 'gpt-5.5-codex' })
  await reached([['change-one']])
  expect(h.runs[0].opts.provider).toBe('claude')
  expect(await handleRpc('chat.setAgent', { chatId, provider: 'codex' })).toMatchObject({ ok: false })
  expect([h.runs[0].killed, store.getChatProvider(chatId)]).toEqual([false, 'claude'])
  // Started from the window, naming the other agent.
  const { startAgent } = await import('./agent')
  h.runs = []
  startAgent(null, { chatId, workspaceId: store.ensureDesktopWorkspace().workspaceId, cwd: h.dir, provider: 'codex', model: 'gpt-5.5-codex' } as never)
  await vi.waitFor(() => expect(h.runs).toHaveLength(1))
  expect(h.runs[0].opts.provider).toBe('claude')
})
