/**
 * A usage limit during Superagent's own /compact, with the real accounts code (the review of c7b65a3f,
 * finding 2): the last message, answered long ago ("RELEASE THE BETA"), came back as the person's. Its three
 * ways (shared/account-limits.ts `limitCarryOn`): the message itself, "in case you had not read it yet", and a
 * bare "carry on". Now nothing is sent, and the next message moves by itself, once, in its own words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentBackend, SessionHost } from './agent-backend'

const state = vi.hoisted(() => ({
  uuids: [] as (string | undefined)[],
  procs: [] as { host: SessionHost; got: string[]; provider: string }[],
  told: [] as [string, Record<string, unknown>][],
  sid: 's' as string | null,
  provider: 'claude'
}))
vi.mock('electron', () => ({
  app: { getPath: () => process.env.COVE_USER_DATA },
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: { handle: () => undefined, on: () => undefined },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() }
}))
vi.mock('./util', () => ({ broadcastToWindows: (ch: string, p: Record<string, unknown>) => state.told.push([ch, p ?? {}]) }))
vi.mock('./claude-cli', () => ({ findClaude: () => 'claude', findCodex: () => 'codex', findAgy: () => null, agentEnv: (_b: string, env = process.env) => env }))
vi.mock('./agent-signin', () => ({ signInAgent: () => undefined }))
vi.mock('./attachment-log', () => ({ noteAttachments: () => undefined }))
vi.mock('./agent-log', () => ({ agentLog: () => undefined }))
vi.mock('./stuck-step-watch', () => ({ forgetStuckSamples: () => undefined, stepStuck: () => null, stopStep: () => false }))
vi.mock('./mcp', () => ({ writeWorkspaceMcpConfig: () => undefined }))
vi.mock('./computer-tools', () => ({ setShellGapProbe: () => undefined }))
vi.mock('./conductor-store', () => ({ conductorOfMain: () => ({}), conductorOfWorker: () => null }))
vi.mock('./store', () => ({
  clearChatSession: () => (state.sid = null),
  getDb: () => ({}),
  getChat: (id: string) => ({ id, claudeSessionId: state.sid }),
  getChatModel: () => null,
  swapAgentSession: () => null,
  takeCatchUp: () => null,
  takeResumeNext: () => null,
  loadChatItems: () => [],
  getChatProvider: () => state.provider,
  setChatProvider: (_id: string, p: string) => (state.provider = p),
  setChatSession: () => undefined,
  isChatArchived: () => false,
  archiveChats: () => undefined,
  isProjectArchived: () => false,
  archiveProject: () => undefined,
  kvGet: () => null,
  kvSet: () => undefined
}))
const starter = vi.hoisted(() => (provider: string) => (_o: unknown, _c: unknown, host: SessionHost) => {
  const got: string[] = []
  state.procs.push({ host, got, provider })
  let alive = true
  const backend = {
    get writable() {
      return alive
    },
    send: (t: string, _i: unknown, _p: unknown, uuid?: string) => (got.push(t), state.uuids.push(uuid), true),
    interrupt: () => undefined,
    hardInterrupt: async () => true,
    kill: () => void (alive = false)
  }
  host.ready(backend as unknown as AgentBackend)
})
vi.mock('./claude/session', () => ({ startClaudeSession: starter('claude'), suggestTitleWithClaude: async () => null, askLeanClaude: async () => null }))
vi.mock('./codex/session', () => ({ startCodexSession: starter('codex'), suggestTitleWithCodex: async () => null }))

const accounts = await import('./accounts')
const { findSessionByChat, interruptAgent, killAllAgents, sendToAgent, setResendWithoutWindow, startAgent, tidyPass } = await import('./agent')

const realHome = process.env.HOME
let dir: string
/** What was sent to a chat with no window: the words, and whether they count as the person's. */
const resent: [string, boolean][] = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cove-tidy-limit-'))
  process.env.COVE_USER_DATA = dir
  process.env.HOME = join(dir, 'home')
  mkdirSync(process.env.HOME, { recursive: true })
  vi.useFakeTimers()
  accounts._resetAccountsForTests()
  accounts._setLoginForTests('claude', { signedIn: true, detail: 'a@example.com' } as never)
  state.procs.length = state.told.length = resent.length = 0
  state.sid = 's'
  state.provider = 'claude'
  setResendWithoutWindow(async (chatId, text, _images, _source, silent) => {
    resent.push([text, !silent])
    const id = findSessionByChat(chatId)?.id ?? startAgent(null, { chatId, provider: state.provider as 'claude' })
    return sendToAgent(id, text, [], { from: 'ios', silent: true })
  })
})
afterEach(async () => {
  killAllAgents()
  await vi.advanceTimersByTimeAsync(60_000)
  vi.useRealTimers()
  process.env.HOME = realHome
  rmSync(dir, { recursive: true, force: true })
})

const window_ = { isDestroyed: () => false, send: () => undefined, on: () => undefined, once: () => undefined } as never
const LIMIT = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.round(Date.now() / 1000) + 7200, overageStatus: 'rejected' } }
const answer = (): void => {
  const { host } = state.procs[0]
  host.event({ type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'Yes.' }], usage: { cache_read_input_tokens: 170_000 } } })
  host.event({ type: 'result', subtype: 'success', is_error: false, result: 'Yes.', modelUsage: { a: { contextWindow: 1_000_000 } } })
}
/** The limit, as the CLI says it: the event, its own words, the failed result. */
const limitHits = (): void => {
  const { host } = state.procs[0]
  host.event(LIMIT)
  host.limit(accounts.limitFromEvent(LIMIT)!)
  host.event({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 9pm" }] } })
  host.event({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your 5-hour limit · resets 9pm" })
}
async function untilTidy(owner: never | null, midTurn: boolean): Promise<string> {
  const id = startAgent(owner, { chatId: 'c1', provider: 'claude' })
  state.procs[0].host.event({ type: 'system', subtype: 'init', session_id: 's' })
  if (midTurn) sendToAgent(id, 'first')
  await vi.advanceTimersByTimeAsync(5000)
  sendToAgent(id, 'RELEASE THE BETA')
  await vi.advanceTimersByTimeAsync(5000)
  answer()
  await vi.advanceTimersByTimeAsync(200_000)
  tidyPass()
  expect(state.procs[0].got.at(-1)).toBe('/compact')
  state.procs[0].host.event({ type: 'system', subtype: 'status', status: 'compacting' })
  return id
}
const sentAnywhere = (): string => JSON.stringify([resent, state.told.filter(([ch]) => ch !== 'accounts:changed'), state.procs.slice(1).map((p) => p.got)])

describe.each([
  ['no window', false],
  ['a window open', true]
])('a usage limit in our own compaction, %s', (_w, open) => {
  describe.each([
    ['the chat would move to another agent', { other: 'codex', midTurn: false }],
    ['its conversation cannot be resumed', { other: 'claude', midTurn: false, lost: true }],
    ['the last message had come mid-turn', { other: 'claude', midTurn: true }],
    ['the last message had begun its turn', { other: 'claude', midTurn: false }],
    ['there is nowhere to go until the reset', { other: null, midTurn: false }]
  ] as [string, { other: 'claude' | 'codex' | null; midTurn: boolean; lost?: boolean }][])('%s', (_n, o) => {
    beforeEach(() => {
      if (o.other === 'claude') accounts.addClaudeToken('Second', `sk-ant-oat01-${'a'.repeat(40)}`)
      if (o.other === 'codex') accounts._setLoginForTests('codex', { signedIn: true, detail: 'b@example.com' } as never)
    })
    it('nothing is sent again, not even after the reset, and the account is known to be out', async () => {
      await untilTidy(open ? window_ : null, o.midTurn)
      if (o.lost) state.sid = null
      limitHits()
      expect(accounts.listAccounts('claude')[0].limitedUntil).toBeTruthy()
      await vi.advanceTimersByTimeAsync(60_000)
      tidyPass()
      await vi.advanceTimersByTimeAsync(3 * 3_600_000)
      expect(resent).toEqual([])
      expect(sentAnywhere()).not.toMatch(/RELEASE|carry on|continue|in case you had not read/i)
      expect(state.told.filter(([ch]) => ch === 'accounts:limit')).toEqual([])
      expect(state.procs).toHaveLength(1)
      expect(state.procs[0].got.filter((t) => t === '/compact')).toHaveLength(1)
    })
    it('the next message goes on its way once, in its own words only', async () => {
      const id = await untilTidy(open ? window_ : null, o.midTurn)
      if (o.lost) state.sid = null
      limitHits()
      await vi.advanceTimersByTimeAsync(60_000)
      sendToAgent(id, 'what is running?', [], { from: 'ios' })
      await vi.advanceTimersByTimeAsync(5000)
      expect(sentAnywhere()).not.toMatch(/RELEASE|in case you had not read/)
      const here = state.procs[0].got.filter((t) => t.includes('what is running?')).length
      // Another Claude account takes it; with none, this one is asked all the same (credits, an early reset).
      if (o.other !== 'claude') return expect([here, resent]).toEqual([1, []])
      expect(here).toBe(0)
      if (open) {
        const notices = state.told.filter(([ch]) => ch === 'accounts:limit')
        expect(notices.map(([, n]) => (n.carryOn as { text: string }).text)).toEqual(['what is running?'])
      } else expect(resent.map(([t]) => t)).toEqual(['what is running?'])
    })
  })
})

describe.each([
  ['its answer had begun', () => state.procs[0].host.event({ type: 'assistant', message: { id: 'n', content: [{ type: 'text', text: 'Looking.' }] } }), {}],
  ['the model was only asked', () => state.procs[0].host.event({ type: 'system', subtype: 'status', status: 'requesting' }), {}],
  ['its result names it', () => undefined, { named: true }]
] as [string, () => void, { named?: boolean }][])('an ended compaction without a result, then a limit in the message’s turn: %s', (_n, shows, o) => {
  it('is acted on: the message goes on its way on the other account', async () => {
    accounts.addClaudeToken('Second', `sk-ant-oat01-${'a'.repeat(40)}`)
    const id = await untilTidy(null, false)
    sendToAgent(id, 'what is running?', [], { from: 'ios' })
    await vi.advanceTimersByTimeAsync(1000)
    const { host } = state.procs[0]
    host.event({ type: 'system', subtype: 'status', status: null })
    shows()
    host.event(LIMIT)
    host.limit(accounts.limitFromEvent(LIMIT)!)
    host.event({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 9pm" }] } })
    host.event({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your 5-hour limit · resets 9pm", ...(o.named ? { user_message_uuids: [state.uuids.at(-1)] } : {}) })
    await vi.advanceTimersByTimeAsync(5000)
    expect(resent).toHaveLength(1)
    expect(sentAnywhere()).not.toMatch(/RELEASE/)
    expect(state.procs.length).toBe(2)
  })
})

it('a request and words while the compaction runs, then a limit: the compaction’s own, nothing is sent on', async () => {
  accounts.addClaudeToken('Second', `sk-ant-oat01-${'a'.repeat(40)}`)
  const id = await untilTidy(null, false)
  sendToAgent(id, 'what is running?', [], { from: 'ios' })
  await vi.advanceTimersByTimeAsync(1000)
  const { host } = state.procs[0]
  host.event({ type: 'system', subtype: 'status', status: 'requesting' })
  host.event({ type: 'stream_event', event: { delta: { text: 'Summary' } } })
  limitHits()
  await vi.advanceTimersByTimeAsync(5000)
  expect([resent, state.procs.length]).toEqual([[], 1])
  expect(accounts.listAccounts('claude')[0].limitedUntil).toBeTruthy()
})

it('Stop, then a new message, and one turn takes both and fails: the new one goes in again, the stopped one does not', async () => {
  const id = await untilTidy(null, false)
  sendToAgent(id, 'STOPPED ONE', [], { from: 'ios' })
  await vi.advanceTimersByTimeAsync(500)
  interruptAgent(id)
  sendToAgent(id, 'NEW ONE', [], { from: 'ios' })
  await vi.advanceTimersByTimeAsync(500)
  const { host } = state.procs[0]
  const user_message_uuids = state.uuids.slice(-2)
  expect(new Set(user_message_uuids).size).toBe(2)
  host.event({ type: 'system', subtype: 'status', status: null, compact_result: 'failed' })
  host.event({ type: 'result', subtype: 'error_during_execution', is_error: true })
  host.event({ type: 'system', subtype: 'status', status: 'requesting', user_message_uuids })
  const why = 'API Error: 500 Internal server error'
  host.event({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: why }] } })
  host.event({ type: 'result', subtype: 'success', is_error: true, result: why, user_message_uuids })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(state.procs).toHaveLength(2)
  expect(state.procs[1].got).toHaveLength(1)
  expect(state.procs[1].got[0]).toContain('NEW ONE')
  expect(state.procs[1].got[0]).not.toContain('STOPPED ONE')
})
