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
const { ledger, heardSince } = await import('./asks')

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

const goBlock = (over: object = {}): string =>
  'Ready.\n\n```ask\n' +
  JSON.stringify({ question: 'Deploy the site now?', scope: 'commit abc1234, production', options: [{ label: 'Deploy' }, { label: 'Not yet' }], ...over }) +
  '\n```'
let n = 200
const fresh = (): string => {
  const id = store.createChat(store.ensureDesktopWorkspace().workspaceId)
  store.getDb().prepare('UPDATE chats SET conductorParentId = ?, ticketNumber = ?, title = ? WHERE id = ?').run(main, ++n, 'H', id)
  return id
}
const settle = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms))
const given = (chatId: string): number => toAgent(chatId).filter((t) => t.includes('answered it')).length
const now = async (chatId: string): Promise<{ given: number; open: boolean }> => {
  await settle()
  // The card's look at a chat is kept for a moment.
  vi.setSystemTime(Date.now() + 6_000)
  return { given: given(chatId), open: !!tools.pendingAskOf(chatId) }
}
const ASKED = { given: 0, open: true }
const CHART = block('chart, commit abc1234')

it('a go is used once: after the deploy was done the same question is the person\'s again', async () => {
  const a = fresh()
  await turn(a, goBlock())
  await answer(a, 'Deploy')
  await turn(a, 'Deployed commit abc1234 to production. It is live.\n\nDONE')
  await turn(a, goBlock())
  expect(await now(a)).toEqual(ASKED)
})

it.each([
  ['a go', goBlock(), 'Deploy'],
  ['a colour', CHART, 'Blue']
])('a typed "stop" after %s wins', async (_n, q, pick) => {
  const a = fresh()
  await turn(a, q)
  await answer(a, pick)
  vi.setSystemTime(Date.now() + 60_000)
  record(a, { kind: 'user', text: 'stop, I changed my mind' } as never)
  await turn(a, q)
  expect(await now(a)).toEqual(ASKED)
})

it.each([
  ['a go', goBlock(), 'Deploy', goBlock({ question: 'Really deploy the site?' }), 'Not yet'],
  ['a colour', CHART, 'Blue', block('chart, commit abc1234', 'Which colour after all?'), 'Green']
])('a newer answer to a reworded question beats %s', async (_n, q, pick, reworded, newer) => {
  const a = fresh()
  await turn(a, q)
  await answer(a, pick)
  await turn(a, reworded)
  await answer(a, newer)
  await turn(a, q)
  expect(await now(a)).toEqual(ASKED)
})

it.each([1, 90 * 24 * 60])('a risk only the scope names is asked again %i minutes later', async (minutes) => {
  const a = fresh()
  const q = goBlock({ question: 'Go ahead?', scope: 'delete all customers in the production database', options: [{ label: 'Yes' }, { label: 'No' }] })
  await turn(a, q)
  await answer(a, 'Yes')
  vi.setSystemTime(Date.now() + minutes * 60_000)
  await turn(a, q)
  expect(await now(a)).toEqual(ASKED)
})

it('what the Conductor answered by itself is never told as the person\'s answer', async () => {
  const a = fresh()
  await turn(a, CHART)
  const spec = tools.pendingAskOf(a)!
  expect((await ledger.answer({ chatId: a, at: null, spec, open: true }, 'Blue', { via: 'auto', why: 'x', deliver: true })).ok).toBe(true)
  record(a, { kind: 'user', text: 'Blue' } as never)
  await turn(a, CHART)
  expect(await now(a)).toEqual(ASKED)
})

it('a failed turn that ends in the same question leaves it to the person', async () => {
  const a = fresh()
  await turn(a, CHART)
  await answer(a, 'Blue')
  vi.setSystemTime(Date.now() + 60_000)
  record(a, { kind: 'assistant', text: CHART } as never)
  record(a, { kind: 'turn_end', ok: false } as never)
  expect(await now(a)).toEqual(ASKED)
})

it('a reviewer that asks the same again is shown or answered', async () => {
  const a = fresh()
  store.getDb().prepare('UPDATE chats SET conductorReviewOf = ? WHERE id = ?').run(agent, a)
  await turn(a, CHART)
  await answer(a, 'Blue')
  await turn(a, CHART)
  const r = await now(a)
  expect(r.open || r.given > 0).toBe(true)
})

it('news beside the repeated question still reaches Main, which is told the question is settled', async () => {
  const a = fresh()
  await turn(a, CHART)
  await answer(a, 'Blue')
  await turn(a, 'Release 2.1.39 FAILED in CI and production is down; I rolled back.\n\n' + CHART)
  const told = (): string => h.sent.filter((s) => s.chatId === main).map((s) => s.text).join('\n')
  await vi.waitFor(() => expect(told()).toContain('production is down'), { timeout: 20_000, interval: 100 })
  expect(given(a)).toBe(1)
  expect(told()).toContain('It also asked again what the person had answered: "Blue"')
})

it('who wrote since an answer: unsure counts as someone', () => {
  const row = (ts: number, d: object, kind = 'user') => ({ ts, kind, data: JSON.stringify(d) })
  const arrived = row(10, { text: 'Blue' })
  expect(heardSince([row(1, { text: 'hi' }), arrived, row(11, { text: 'ok' }, 'assistant'), row(12, { text: '[Superagent] x', source: 'superagent' })], 10, 'Blue')).toBe(false)
  for (const later of [{ text: 'stop' }, { text: 'Blue' }, { text: '' }, { text: 'No.', via: 'conductor' }, { text: '[Superagent] typed by hand' }])
    expect(heardSince([arrived, row(20, later)], 10, 'Blue')).toBe(true)
  expect(heardSince([], 10, 'Blue')).toBe(true)
  expect(heardSince([arrived, { ts: 11, kind: 'user', data: '{' }], 10, 'Blue')).toBe(true)
})
