import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

/** An agent asks what the person answered already (its memory was compacted): always the person's again. Through the real store and turn end. */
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

it('the same question after its answer is the person\'s again, and the agent is told nothing', async () => {
  const q = block('chart legend, commit abc1234')
  await turn(agent, q)
  expect(tools.pendingAskOf(agent)?.question).toContain('colour')
  expect(toAgent(agent)).toHaveLength(0)
  await answer(agent, 'Blue')
  await turn(agent, q)
  expect(tools.pendingAskOf(agent)?.question).toContain('colour')
  expect(toAgent(agent)).toHaveLength(0)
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
const now = async (chatId: string): Promise<{ told: number; open: boolean }> => {
  await settle()
  // The card's look at a chat is kept for a moment.
  vi.setSystemTime(Date.now() + 6_000)
  return { told: toAgent(chatId).length, open: !!tools.pendingAskOf(chatId) }
}
const ASKED = { told: 0, open: true }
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

it('a reviewer that asks the same again is shown', async () => {
  const a = fresh()
  store.getDb().prepare('UPDATE chats SET conductorReviewOf = ? WHERE id = ?').run(agent, a)
  await turn(a, CHART)
  await answer(a, 'Blue')
  await turn(a, CHART)
  expect(await now(a)).toEqual(ASKED)
})

it('news beside the repeated question still reaches Main', async () => {
  const a = fresh()
  await turn(a, CHART)
  await answer(a, 'Blue')
  await turn(a, 'Release 2.1.39 FAILED in CI and production is down; I rolled back.\n\n' + CHART)
  const told = (): string => h.sent.filter((s) => s.chatId === main).map((s) => s.text).join('\n')
  await vi.waitFor(() => expect(told()).toContain('production is down'), { timeout: 20_000, interval: 100 })
  expect(await now(a)).toEqual(ASKED)
})

it.each([
  ['How many seats do I add?', ['5', '10'], 'team account, seats'],
  ['What do I do with the 300 old files?', ['Get rid of them', 'Keep them'], 'folder exports'],
  ['Which build goes out to the testers?', ['Build 41', 'Build 42'], 'builds 41 and 42'],
  ['How do I go on?', ['Yes, do it', 'No'], 'commit abc1234'],
  ['Go ahead?', ['Yes', 'No'], 'production deploy of commit abc1234'],
  ['Go ahead?', ['Yes', 'No'], 'delete old backups'],
  ['Turn it on for everyone?', ['Yes', 'No'], 'feature flag X'],
  ['Run the script?', ['Yes', 'No'], 'scripts/rm-old-rows.sh on prod'],
  ['Cancel the running job?', ['Yes', 'No'], 'job 9'],
  ['Transfer 500 EUR to a supplier?', ['Yes', 'No'], 'bank'],
  ['Deploy it?', ['Yes', 'No'], 'the landing at 10.30'],
  ['Deploy it?', ['Yes', 'No'], 'landing page, budget 12.50 EUR'],
  ['Deploy it?', ['Yes', 'No'], 'ticket 1234567'],
  ['Deploy it?', ['Yes', 'No'], 'iOS 18.2 users']
])('%j %j (%s), done once and asked again in the same words, is the person\'s', async (q, labels, scope) => {
  const a = fresh()
  await turn(a, block(scope, q, labels))
  await answer(a, labels[0])
  await turn(a, 'I did that now, as you picked. It is finished.\n\nDONE')
  await turn(a, block(scope, q, labels))
  expect(await now(a)).toEqual(ASKED)
})

it('a stored question whose scope is an object is asked, drawn as text and answered for that scope', async () => {
  const q = (scope: object): string => 'Ready.\n\n```ask\n' + JSON.stringify({ question: 'Which header?', scope, options: [{ label: 'Short' }, { label: 'Tall' }] }) + '\n```'
  const a = fresh()
  const scope = { commit: '1a2b3c4', target: 'the test site' }
  await turn(a, q(scope))
  const open = tools.pendingAskOf(a)!
  expect(open.scope).toBe('{"commit":"1a2b3c4","target":"the test site"}')
  const { askRequest } = await import('./asks')
  // Sent back with the scope as the object it was, its keys turned round.
  const req = askRequest({ chatId: a, at: null, open: true, spec: { ...open, scope: { target: scope.target, commit: scope.commit } } })!
  expect(req.spec.scope).toBe(open.scope)
  const other = askRequest({ chatId: a, at: null, open: true, spec: { ...open, scope: { ...scope, commit: 'fffffff' } } })!
  expect((await ledger.answer(other, 'Short', { via: 'card', deliver: true })).ok).toBe(false)
  expect((await ledger.answer(req, 'Short', { via: 'card', deliver: true })).ok).toBe(true)
})
