import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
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

const card = vi.hoisted(() => ({ ask: vi.fn(async () => false) }))
vi.mock('./hooks', async (real) => ({ ...(await real<object>()), requestApproval: card.ask }))

const { enableConductor } = await import('./conductor-store')
const { askFromDot, sendToChat } = await import('./companion/rpc')
const { isWatchTurn, noteSend, forgetWatchTurnsForTests } = await import('./watch-turn')
const { findSessionByChat, sendToAgent, stopAgent } = await import('./agent')
const { LOOP_STOP_NOTE, SELF_PACE_NOTE } = await import('../shared/loop')
beforeEach(() => {
  store.kvSet('watch.turns', '{}')
  forgetWatchTurnsForTests()
  card.ask.mockClear()
})

it.each([LOOP_STOP_NOTE, SELF_PACE_NOTE])('a loop round never ends the check, whichever way it is sent (W5)', async (note) => {
  noteSend(chatId, { watch: true })
  await sendToChat({ chatId, text: 'look again' + note }) // starts its agent, as with no window open
  expect(isWatchTurn(chatId)).toBe(true)
  const s = findSessionByChat(chatId)!
  stopAgent(s.id, 'test', { final: true } as never)
  await sendToChat({ chatId, text: 'x', source: 'superagent' })
  const next = findSessionByChat(chatId)!
  stopAgent(next.id, 'test', { final: true } as never)
  await askFromDot(chatId, 'mine')
  expect(isWatchTurn(chatId)).toBe(false)
  noteSend(chatId, { watch: true })
  sendToAgent(findSessionByChat(chatId)!.id, 'look again' + note, [], { from: 'desktop' }) // as a window sends it
  expect(isWatchTurn(chatId)).toBe(true)
})

it.each(['/compact', '/compact keep the open questions'])('%s of the person does not end the check, their words do (X3)', async (compact) => {
  noteSend(chatId, { watch: true })
  await sendToChat({ chatId, text: compact }) // starts its agent
  expect(isWatchTurn(chatId)).toBe(true)
  stopAgent(findSessionByChat(chatId)!.id, 'test', { final: true } as never)
  await sendToChat({ chatId, text: 'x', source: 'superagent' })
  stopAgent(findSessionByChat(chatId)!.id, 'test', { final: true } as never)
  await askFromDot(chatId, compact)
  expect(h.runs.at(-1)!.got.at(-1)).toContain(compact)
  expect(isWatchTurn(chatId)).toBe(true)
  stopAgent(findSessionByChat(chatId)!.id, 'test', { final: true } as never)
  await askFromDot(chatId, 'compact the footer')
  expect(isWatchTurn(chatId)).toBe(false)
})

it('a reviewer started in a Watch turn, or for an agent in one, is under the check (W2)', async () => {
  const { startReview } = await import('./conductor-tools')
  const repo = join(h.dir, 'garden')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@e.invalid', 'commit', '-qm', 'x', '--allow-empty'])
  const ws = 'garden'
  const group = (store.getDb().prepare('SELECT id FROM groups LIMIT 1').get() as { id: string }).id
  store.getDb().prepare('INSERT INTO workspaces (id, groupId, name, path, position) VALUES (?, ?, ?, ?, 9)').run(ws, group, 'garden', repo)
  const main = store.createChat(ws, repo)
  enableConductor(store.getDb(), ws, { makeMain: () => main })
  const ask = { workspaceId: ws, asked: 'Check it', claims: 'It works', criteria: 'It works', byHand: true }
  noteSend(main, { watch: true })
  const no = await startReview({ ...ask, how: 'Release it now' } as never)
  expect(no).toMatchObject({ ok: false, text: expect.stringContaining('A Watch message is never a go') })
  const r = await startReview({ ...ask, how: 'Run the tests' } as never)
  if (!r.ok) throw new Error(r.text)
  expect(r).toMatchObject({ ok: true, text: expect.any(String) })
  expect(isWatchTurn(r.chatId)).toBe(true)
})

it('the routine tools ask in a Watch turn, and only there (W6)', async () => {
  const { registerAppTools } = await import('./app-tools')
  const { registerManageTools } = await import('./app-tools-manage')
  const { registerRoutineTools } = await import('./routine-tools')
  type Fn = (a: Record<string, unknown>, x?: unknown) => Promise<{ content: { text: string }[] }>
  const tools = new Map<string, Fn>()
  const server = { registerTool: (n: string, _d: unknown, fn: Fn) => void tools.set(n, fn), tool: () => undefined } as never
  const ws = store.getChat(chatId)!.workspaceId
  const ctx = { workspaceId: ws, sessionId: 'S', chatId } as never
  registerAppTools(server, ctx)
  registerManageTools(server, ctx)
  registerRoutineTools(server, { workspaceId: ws, chatId })
  const { listRoutines, startRoutines, stopRoutines } = await import('./routines')
  startRoutines()
  stopRoutines()
  const make = (): Promise<unknown> => tools.get('create_routine')!({ prompt: 'look at the page', intervalMinutes: 60 })
  await make()
  expect(card.ask).not.toHaveBeenCalled()
  const [it0] = listRoutines(ws)
  expect(it0.prompt).toBe('look at the page')
  noteSend(chatId, { watch: true })
  const said = [
    await tools.get('create_routine')!({ prompt: 'another', intervalMinutes: 60 }),
    await tools.get('app_routine')!({ id: it0.id, action: 'run' }),
    await tools.get('app_routine')!({ id: it0.id, action: 'resume' }),
    await tools.get('app_routine_edit')!({ id: it0.id, prompt: 'release it' }),
    await tools.get('delete_routine')!({ id: it0.id })
  ].map((r) => r.content[0].text)
  for (const t of said) expect(t).toContain('Blocked by Superagent')
  // Each card says that the Watch started it, as a command's does (Y4).
  for (const c of card.ask.mock.calls as unknown as string[][]) expect(c[3]).toMatch(/^# Started from your Apple Watch: this needs your yes here\.\n./)
  expect(card.ask).toHaveBeenCalledTimes(5)
  expect(listRoutines(ws).map((r) => r.prompt)).toEqual(['look at the page'])
  // Off is always allowed.
  await tools.get('app_routine')!({ id: it0.id, action: 'pause' })
  expect(card.ask).toHaveBeenCalledTimes(5)
  card.ask.mockResolvedValueOnce(true)
  await tools.get('delete_routine')!({ id: it0.id })
  expect(listRoutines(ws)).toEqual([])
})

it("the Conductor's own answer never reaches an agent on a Watch message, and does reach any other (the person's words would end the check)", async () => {
  const { registerConductorTools, pendingAskOf } = await import('./conductor-tools')
  const { setSelfAnswer } = await import('./self-answer-setting')
  const ws = store.addProjectWorkspace('meadow', h.dir)
  const main = store.createChat(ws, h.dir)
  enableConductor(store.getDb(), ws, { makeMain: () => main })
  setSelfAnswer(ws, true)
  type Fn = (a: Record<string, unknown>, x?: unknown) => Promise<{ content: { text: string }[] }>
  const tools = new Map<string, Fn>()
  registerConductorTools({ registerTool: (n: string, _d: unknown, fn: Fn) => void tools.set(n, fn), tool: () => undefined } as never, { chatId: main })
  const agent = (ticket: number): string => {
    const id = store.createChat(ws, h.dir)
    store.setChatProvider(id, 'claude')
    store.getDb().prepare('UPDATE chats SET conductorParentId = ?, ticketNumber = ? WHERE id = ?').run(main, ticket, id)
    const text = 'Both read fine.\n\n```ask\n{"question":"Which heading colour?","options":[{"label":"Leave it"},{"label":"Darker green"}]}\n```'
    // Asked ten minutes ago: a question that was just asked is never answered for the person.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 600_000 })
    store.appendChatEvent(id, 'assistant', { kind: 'assistant', id: `m${ticket}`, text })
    vi.useRealTimers()
    return id
  }
  const answer = async (ticket: number): Promise<string> =>
    (await tools.get('conductor_answer_ask')!({ ticket, mode: 'self', basis: { kind: 'obvious', ref: 'Leave it', reason: 'nothing to gain' } })).content[0].text
  const usual = agent(901)
  const watched = agent(902)
  noteSend(watched, { watch: true })
  h.runs = []

  expect(await answer(902)).toMatch(/^Not answered: .*an Apple Watch message started its work, so only the person answers it/)
  expect(h.runs).toEqual([])
  expect(pendingAskOf(watched)?.question).toBe('Which heading colour?')
  expect(isWatchTurn(watched)).toBe(true)

  expect(await answer(901)).toContain('with "Leave it"')
  expect(h.runs).toHaveLength(1)
  expect(isWatchTurn(usual)).toBe(false)
})
