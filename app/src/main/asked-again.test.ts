import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

/** An agent asks what the person answered already (its memory was compacted): through the real store and turn end. */
const h = vi.hoisted(() => ({ dir: '', sent: [] as { chatId: string; text: string; source?: string }[], up: true }))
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
    BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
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
vi.mock('./companion/rpc', () => ({
  askFromDot: async (chatId: string, text: string, _i?: unknown, source?: string) => {
    if (h.up) h.sent.push({ chatId, text, source })
    return h.up ? { ok: true } : { ok: false, error: 'down' }
  }
}))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const store = await import('./store')
const hooks = await import('./hooks')
const tools = await import('./conductor-tools')
const { record, logBus } = await import('./companion/log')
const { ledger } = await import('./asks')

let main = ''
let agent = ''
let other = ''
const block = (scope: string | null, q = 'Which colour for the chart?', options = ['Blue', 'Green']): string =>
  'Ready.\n\n```ask\n' +
  JSON.stringify({ question: q, ...(scope ? { scope } : {}), options: options.map((label) => ({ label })) }) +
  '\n```'
const turn = async (chatId: string, text: string): Promise<void> => {
  // A later moment than the answer before it, as in life.
  vi.setSystemTime(Date.now() + 60_000)
  record(chatId, { kind: 'user', text: '[Superagent] Your context was compacted. Carry on.', source: 'superagent' } as never)
  record(chatId, { kind: 'assistant', text } as never)
  record(chatId, { kind: 'turn_end', ok: true } as never)
  await new Promise((r) => setImmediate(r))
  await vi.waitFor(() => Promise.resolve())
}
const answer = async (chatId: string, pick: string): Promise<void> => {
  const spec = tools.pendingAskOf(chatId)!
  const r = await ledger.answer({ chatId, at: null, spec, open: true }, pick, { via: 'card', deliver: true })
  expect(r.ok).toBe(true)
  record(chatId, { kind: 'user', text: pick } as never)
}
const toAgent = (chatId: string): string[] => h.sent.filter((s) => s.chatId === chatId && s.source === 'superagent').map((s) => s.text)

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  h.dir = realpathSync(mkdtempSync(join(tmpdir(), 'asked-again-')))
  mkdirSync(join(h.dir, 'p'))
  await store.registerStoreIpc()
  const ws = store.ensureDesktopWorkspace().workspaceId
  tools.registerConductorIpc()
  tools.watchConductor(logBus, hooks.hookBus)
  ;[main, agent, other] = [store.createChat(ws), store.createChat(ws), store.createChat(ws)]
  store.getDb().prepare('UPDATE workspaces SET conductorChatId = ? WHERE id = ?').run(main, ws)
  for (const [n, id] of [agent, other].entries())
    store.getDb().prepare('UPDATE chats SET conductorParentId = ?, ticketNumber = ?, title = ? WHERE id = ?').run(main, 101 + n, `Agent ${n}`, id)
})
afterAll(async () => {
  vi.useRealTimers()
  // What a turn's end still does on its own.
  await new Promise((r) => setTimeout(r, 100))
  store.getDb().close()
  rmSync(h.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

it('the agent gets the answer it had, once per asking, and the person is not asked', async () => {
  const q = block('chart legend, commit abc1234')
  await turn(agent, q)
  expect(tools.pendingAskOf(agent)?.question).toContain('colour')
  expect(toAgent(agent)).toHaveLength(0)
  await answer(agent, 'Blue')
  await turn(agent, q)
  await vi.waitFor(() => expect(toAgent(agent)).toHaveLength(1))
  expect(toAgent(agent)[0]).toContain('→ "Blue"')
  expect(tools.pendingAskOf(agent)).toBeUndefined()
})

it('another agent with the same words is asked for itself', async () => {
  await turn(other, block('chart legend, commit abc1234'))
  expect(tools.pendingAskOf(other)?.question).toContain('colour')
  expect(toAgent(other)).toHaveLength(0)
})

it('another commit is a new question', async () => {
  await turn(agent, block('chart legend, commit def5678'))
  expect(tools.pendingAskOf(agent)?.scope).toContain('def5678')
  await answer(agent, 'Green')
})

it('an answer that cannot be handed over leaves the question to the person', async () => {
  h.up = false
  await turn(agent, block('chart legend, commit def5678'))
  await vi.waitFor(() => expect(tools.pendingAskOf(agent)?.scope).toContain('def5678'))
  h.up = true
})

it('a long hint, cut on its way to the window, is still that question', async () => {
  const hint = 'what it changes '.repeat(60)
  const text = 'Ready.\n\n```ask\n' + JSON.stringify({ question: 'Which font?', scope: 'commit aaa1111', options: [{ label: 'Sans', hint }, { label: 'Serif' }] }) + '\n```'
  await turn(agent, text)
  const { askRequest } = await import('./asks')
  const req = askRequest({ chatId: agent, at: Date.now(), spec: tools.pendingAskOf(agent), open: true })!
  expect(req.spec.options[0].hint!.length).toBeLessThan(hint.length)
  expect((await ledger.answer(req, 'Sans', { via: 'card', deliver: true })).ok).toBe(true)
  record(agent, { kind: 'user', text: 'Sans' } as never)
  expect(tools.pendingAskOf(agent)).toBeUndefined()
})

it('a deploy whose scope names no commit is asked again', async () => {
  const q = block('the landing', 'Deploy the site now?', ['Deploy', 'Not yet'])
  await turn(agent, q)
  await answer(agent, 'Deploy')
  const before = toAgent(agent).length
  await turn(agent, q)
  expect(tools.pendingAskOf(agent)?.question).toContain('Deploy')
  expect(toAgent(agent)).toHaveLength(before)
})
