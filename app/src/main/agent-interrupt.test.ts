/**
 * An interrupt Superagent makes itself (2026-12-22, "why i got this a lot now?"): a send that reached the
 * dying run made it look like a lost provider, which started a second process on the same conversation.
 * Counts processes and deliveries through agent.ts and the real recovery proxy.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { interjectionNote } from '../shared/interjection'
import { notReadLine } from '../shared/queued-interrupt'
import { answersPerson, progressUpdates } from '../shared/progress-update'
import type { AgentBackend, SessionHost } from './agent-backend'

interface Proc {
  host: SessionHost
  alive: boolean
  got: string[]
  end: () => void
}
const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  procs: [] as Proc[],
  log: [] as string[],
  details: [] as string[],
  moves: true as boolean | Error,
  asked: [] as string[],
  ends: true as boolean,
  ended: 0,
  notices: [] as string[],
  chats: new Set(['c1']),
  /** How long a refused sign-in is looked at, what a limit answers, what was sent to the windows. */
  checkMs: 0,
  limit: {} as object,
  told: [] as [string, any][],
  /** A window that hears them, as EasyChat does; and whether the conversation can be resumed. */
  hear: null as ((ch: string, p: any) => void) | null,
  resumable: false,
  main: false,
  watchOk: true,
  limits: [] as unknown[],
  heldOut: [] as string[],
  side: null as string | null,
  read: false,
  uuids: [] as (string | undefined)[],
  took: [] as string[],
  sideAsked: [] as string[],
  lean: [] as string[],
  leanSays: null as string | null,
  onTake: null as ((p: Proc) => void) | null,
  onInterrupt: null as ((p: Proc) => void) | null
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(ch, fn),
    on: (ch: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(ch, fn)
  },
  app: { getPath: () => '/tmp' }
}))
vi.mock('./util', () => ({
  broadcastToWindows: (ch: string, p: { text?: string }) => {
    state.told.push([ch, p])
    state.hear?.(ch, p)
    if (ch === 'chat:notice') state.notices.push(p.text ?? '')
  }
}))
vi.mock('./attachment-log', () => ({ noteAttachments: () => undefined }))
vi.mock('./agent-log', () => ({
  agentLog: (k: string, _id: string, detail = '') => {
    state.log.push(k)
    state.details.push(`${k} ${detail}`)
  }
}))
vi.mock('./stuck-step-watch', () => ({
  forgetStuckSamples: () => undefined,
  stepStuck: () => null,
  stopStep: () => false
}))
vi.mock('./mcp', () => ({ writeWorkspaceMcpConfig: () => undefined }))
vi.mock('./computer-tools', () => ({ setShellGapProbe: () => undefined }))
vi.mock('./conductor-store', () => ({ conductorOfMain: () => (state.main ? {} : null) }))
vi.mock('./store', () => ({
  clearChatSession: () => undefined,
  // A store with nothing in it: one that cannot be read starts a chat with no tools.
  getDb: () => ({ prepare: () => ({ get: () => undefined }) }),
  getChat: (id: string) => (state.chats.has(id) ? { id, ...(state.resumable ? { claudeSessionId: 's1' } : {}) } : undefined),
  getChatModel: () => null,
  swapAgentSession: () => null,
  takeCatchUp: () => null,
  takeResumeNext: () => null,
  loadChatItems: () => [],
  getChatProvider: () => 'claude',
  setChatProvider: () => undefined,
  setChatSession: () => undefined,
  isChatArchived: () => false,
  archiveChats: () => undefined,
  isProjectArchived: () => false,
  archiveProject: () => undefined,
  kvGet: () => null,
  kvSet: () => undefined
}))
vi.mock('./accounts', () => ({
  accountEnv: () => ({}),
  accountForChat: (provider: string) => ({ id: `${provider}:login`, name: `${provider} login` }),
  authFailureFrom: () => null,
  accessRefusalFrom: () => null,
  authFailureFromEvent: (e: { refused?: boolean }) => (e?.refused ? 'login expired' : null),
  LimitGate: class {
    hold(): void {}
    limitSaid(): void {}
    said(): void {}
    fellBack(): void {}
    result(e: { limit?: boolean }): unknown {
      return e.limit ? { until: Date.now() + 3600_000, window: '5h' } : null
    }
  },
  limitFromEvent: () => null,
  isLimitReply: () => false,
  CURRENT_MODEL: 'current',
  markAuth: () => undefined,
  markModelLimited: () => Date.now(),
  agyPoolLimitedUntil: () => null,
  recordUsage: () => undefined,
  reportLimit: (...a: unknown[]) => (state.limits.push(a.slice(5)), state.limit),
  markLimited: (id: string) => (state.heldOut.push(id), Date.now()),
  markBlocked: () => Date.now(),
  listAccounts: () => [],
  credentialsWorkAgain: async () => (await new Promise((r) => setTimeout(r, state.checkMs)), state.checkMs > 0),
  moveAfterAuthFailure: () => null,
  onAuthRestored: () => undefined
}))
vi.mock('./watch-message', async (actual) => ({
  ...(await actual<object>()),
  watchMessageAllowed: () => state.watchOk
}))
vi.mock('./usage', () => ({ usageFromClaudeEvent: () => null }))
vi.mock('./connectors', () => ({ connectorsAskedFor: () => [], knownConnectors: () => [] }))
const start = vi.hoisted(() => (_opts: unknown, _ctx: unknown, host: SessionHost) => {
  const proc: Proc = { host, alive: true, got: [], end: () => undefined }
  state.procs.push(proc)
  const backend: AgentBackend = {
    get writable() {
      return proc.alive
    },
    send: (text, _images, _paths, uuid) => {
      if (!proc.alive) return false
      proc.got.push(text)
      state.uuids.push(uuid)
      return true
    },
    // Unread until its step returns; then it cannot be taken back.
    takeBack: async (uuid) => {
      const at = state.uuids.indexOf(uuid)
      if (state.read || at < 0) return false
      state.took.push(proc.got[at])
      state.onTake?.(proc)
      return true
    },
    sideQuestion: async (q) => {
      state.sideAsked.push(q)
      return state.side
    },
    interrupt: () => state.onInterrupt?.(proc),
    backgroundStep: async (toolUseId) => {
      state.asked.push(toolUseId)
      if (state.moves instanceof Error) throw state.moves
      return state.moves
    },
    // As the CLI does: the answer and the cut turn's failed result come in one breath.
    endStep: async () => {
      await new Promise((r) => setTimeout(r, 200))
      if (!state.ends) return false
      state.ended++
      host.event({ type: 'result', subtype: 'error_during_execution', is_error: true })
      return true
    },
    // Ends 900 ms after it is asked to, as a claude inside a tool call does.
    hardInterrupt: () =>
      new Promise((resolve) =>
        setTimeout(() => {
          proc.alive = false
          host.exit(0)
          setTimeout(() => resolve(true), 60)
        }, 900)
      ),
    kill: () => {
      proc.alive = false
    }
  }
  host.ready(backend)
})
vi.mock('./claude/session', () => ({ startClaudeSession: start, suggestTitleWithClaude: async () => null, askLeanClaude: async (q: string) => (state.lean.push(q), state.leanSays) }))
vi.mock('./apple/session', () => ({ startAppleSession: (o: unknown, host: SessionHost) => start(o, null, host) }))
vi.mock('./codex/session', () => ({ startCodexSession: start, suggestTitleWithCodex: async () => null }))
vi.mock('./antigravity/session', () => ({
  startAntigravitySession: start,
  suggestTitleWithAntigravity: async () => null
}))
vi.mock('./antigravity/exec', () => ({
  agyDefaultModel: () => undefined,
  agyModelLabel: (id: string) => id,
  cachedAgyModelIds: () => [],
  noteAgyDefaultModel: () => undefined
}))

const {
  registerAgentIpc,
  startAgent,
  stopAgent,
  sendToAgent,
  hardInterruptAgent,
  takeBackSends,
  endStep,
  setApprovalOpenProbe,
  findSessionByChat,
  killAllAgents,
  setResendWithoutWindow,
  setQuickContext,
  agentBus,
  tidyPass,
  interruptAgent,
  setTurnPrefixProbe,
  applyAccountMove
} = await import('./agent')
const { noteActing } = await import('./acting-calls')
const { WATCH_MESSAGE_PREFIX } = await import('./watch-message')
const { nextPlace, placeNow } = await import('./stop-place')

const sent: [string, unknown][] = []
const window_ = {
  isDestroyed: () => false,
  send: (ch: string, x: unknown) => sent.push([ch, x]),
  on: () => undefined,
  once: () => undefined
} as never
const alive = (): Proc[] => state.procs.filter((p) => p.alive)
const count = (text: string): number =>
  state.procs.slice(1).reduce((n, p) => n + p.got.join('\n').split(text).length - 1, 0)

describe.each(['claude', 'codex', 'antigravity'] as const)('%s: an interrupt of ours', (provider) => {
  const said: string[] = []
  const onUser = ({ text }: { text: string }): number => said.push(text)
  const opts = { chatId: 'c1', provider }
  beforeEach(() => {
    vi.useFakeTimers()
    killAllAgents()
    state.procs.length = 0
    state.log.length = 0
    state.details.length = 0
    state.asked.length = 0
    state.ends = true
    state.ended = 0
    setApprovalOpenProbe(() => false)
    state.moves = true
    state.notices.length = 0
    state.chats.add('c1')
    sent.length = 0
    said.length = 0
    agentBus.on('user', onUser)
    if (!state.handlers.has('agent:start')) registerAgentIpc()
    setResendWithoutWindow(async (chatId, text, images, source, silent) => {
      const id = findSessionByChat(chatId)?.id ?? startAgent(null, { chatId, provider })
      return sendToAgent(id, text, images, { from: 'ios', source, silent })
    })
  })
  afterEach(async () => {
    killAllAgents()
    await vi.advanceTimersByTimeAsync(60_000)
    agentBus.off('user', onUser)
    vi.useRealTimers()
  })

  async function working(owner: never | null): Promise<string> {
    const id = startAgent(owner, opts)
    sendToAgent(id, 'Long work')
    await vi.advanceTimersByTimeAsync(5000)
    expect(state.procs[0].got).toEqual(['Long work'])
    return id
  }

  it('two messages and a notice sent during it reach the new run once each; one process', async () => {
    const id = await working(window_)
    const cut = hardInterruptAgent(id, { window: true })
    await vi.advanceTimersByTimeAsync(300)
    expect(sendToAgent(id, 'QUICK-ONE')).toBe(true)
    // the window's own retry of the turn that was cut
    sendToAgent(id, 'continue', [], { from: 'desktop', silent: true })
    await vi.advanceTimersByTimeAsync(300)
    expect(sendToAgent(id, 'NOTICE-TWO', [], { from: 'ios', source: 'superagent' })).toBe(true)
    await vi.advanceTimersByTimeAsync(320) // the process has gone, the interrupt is not over yet
    expect(sendToAgent(id, 'QUICK-THREE')).toBe(true)
    await vi.advanceTimersByTimeAsync(100)
    expect(await cut).toBe(true)
    startAgent(window_, opts)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(alive()).toHaveLength(1)
    expect(state.procs).toHaveLength(2)
    for (const m of ['QUICK-ONE', 'NOTICE-TWO', 'QUICK-THREE']) expect([m, count(m)]).toEqual([m, 1])
    expect(count('continue')).toBe(0)
    expect(said).toEqual(['Long work', 'QUICK-ONE', 'NOTICE-TWO', 'QUICK-THREE'])
  })

  it('a chat no window has open: the message starts the next run itself', async () => {
    const id = await working(null)
    const cut = hardInterruptAgent(id)
    await vi.advanceTimersByTimeAsync(300)
    sendToAgent(id, 'FROM-PHONE', [], { from: 'ios' })
    sendToAgent(id, 'FROM-PHONE-2', [], { from: 'ios' })
    await vi.advanceTimersByTimeAsync(60_000)
    await cut
    expect(alive()).toHaveLength(1)
    expect(state.procs).toHaveLength(2)
    expect([count('FROM-PHONE-2'), count('FROM-PHONE')]).toEqual([1, 2])
  })

  it('a message from the phone in the middle of the work asks for its answer first; a notice does not', async () => {
    const id = await working(null)
    sendToAgent(id, 'whatis omit?', [], { from: 'ios' })
    sendToAgent(id, 'NOTICE', [], { from: 'ios', source: 'superagent' })
    sendToAgent(id, 'Yes, do it', [], { from: 'ios', standalone: true })
    const [, asked, notice, pick] = state.procs[0].got
    expect(asked).toBe(interjectionNote(provider) + 'whatis omit?')
    expect([notice, pick]).toEqual(['NOTICE', 'Yes, do it'])
    expect(said).toContain('whatis omit?')
  })

  it('only an update that answers the person is marked as words, for the window and the log alike', async () => {
    const id = await working(window_)
    const log: Record<string, unknown>[] = []
    const onEvent = ({ event }: { event: Record<string, unknown> }): number => log.push(event)
    agentBus.on('event', onEvent)
    const { host } = state.procs[0]
    const update = (m: string): void =>
      host.event({ type: 'assistant', narration_block_indexes: [0], message: { id: m, content: [{ type: 'thinking', thinking: m }] } })
    const step = (): void => host.event({ type: 'user', message: { content: [{ type: 'tool_result' }] } })
    host.event({ type: 'assistant', message: { id: 'm0', content: [{ type: 'text', text: 'On it.' }] } })
    update('chatter 1')
    sendToAgent(id, 'NOTICE', [], { from: 'ios', source: 'superagent' })
    sendToAgent(id, 'From the Conductor', [], { from: 'ios', via: 'conductor' })
    step()
    update('chatter 2')
    sendToAgent(id, 'whatis omit?', [], { from: 'ios' })
    step()
    update('the answer')
    step()
    update('chatter 3')
    agentBus.off('event', onEvent)
    const words = (events: Record<string, unknown>[]): string[] => events.filter(answersPerson).flatMap(progressUpdates)
    expect(words(log)).toEqual(['the answer'])
    expect(words(sent.filter(([ch]) => ch.startsWith('agent:event:')).map(([, e]) => e as Record<string, unknown>))).toEqual(['the answer'])
  })

  it('stopped from the phone: the window showing the chat is told, and starts nothing', async () => {
    const id = await working(window_)
    void hardInterruptAgent(id)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent.filter(([ch]) => ch === `agent:exit:${id}`)).toHaveLength(1)
    expect(state.handlers.get('agent:died')!({}, id)).toMatchObject({ reason: 'stopped' })
    expect(alive()).toHaveLength(0)
  })

  it('an interrupt alone starts nothing', async () => {
    const id = await working(null)
    void hardInterruptAgent(id)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(alive()).toHaveLength(0)
    expect(state.procs).toHaveLength(1)
  })

  it('failed results of the old run, with a new message sent, show no error in the window', async () => {
    const id = await working(window_)
    const cut = hardInterruptAgent(id, { window: true })
    const failed = { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'aborted' }
    state.procs[0].host.event(failed)
    sendToAgent(id, 'NEW-MESSAGE')
    state.procs[0].host.event(failed)
    await vi.advanceTimersByTimeAsync(1000)
    await cut
    startAgent(window_, opts)
    state.procs[0].host.event(failed)
    await vi.advanceTimersByTimeAsync(60_000)
    const seen = sent.filter(([ch]) => ch.startsWith('agent:event:')).map(([, e]) => e as Record<string, unknown>)
    expect(seen.filter((e) => e.is_error || e.subtype !== 'success')).toEqual([])
    expect(count('NEW-MESSAGE')).toBe(1)
    expect(alive()).toHaveLength(1)
  })

  it('a message still being folded survives when the person takes over, not when they only stop', async () => {
    for (const takeOver of [true, false]) {
      state.procs.length = 0
      const id = startAgent(window_, opts)
      sendToAgent(id, 'JUST-TYPED')
      const cut = hardInterruptAgent(id, { window: true, takingOver: takeOver })
      await vi.advanceTimersByTimeAsync(1000)
      await cut
      startAgent(window_, opts)
      await vi.advanceTimersByTimeAsync(60_000)
      expect([takeOver, count('JUST-TYPED')]).toEqual([takeOver, takeOver ? 1 : 0])
      expect(alive()).toHaveLength(1)
    }
  })

  it('a window opening the chat mid-interrupt gets a new run, not the dying one', async () => {
    const id = await working(null)
    const cut = hardInterruptAgent(id)
    const next = state.handlers.get('agent:start')!({ sender: window_ }, opts)
    expect(next).not.toBe(id)
    await vi.advanceTimersByTimeAsync(60_000)
    await cut
    expect(alive()).toHaveLength(1)
    expect(findSessionByChat('c1')?.id).toBe(next)
  })

  const inBackground = (n: number): void =>
    state.procs[0].host.event({ type: 'system', subtype: 'background_tasks_changed', tasks: Array.from({ length: n }, (_, i) => ({ task_id: `b${i}` })) })

  it('background work alive: only the step ends, and the same run reads all that waited as one message', async () => {
    const id = await working(window_)
    inBackground(1)
    sendToAgent(id, 'FIRST')
    const cut = endStep(id, { why: '30s-rule', step: 'mail search' })
    await vi.advanceTimersByTimeAsync(100)
    sendToAgent(id, 'SENT-MEANWHILE')
    expect(await endStep(id, { why: 'cmd-enter' })).toBe('busy')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await cut).toBe('ended')
    expect(state.procs).toHaveLength(1)
    expect(alive()).toHaveLength(1)
    const after = state.procs[0].got.slice(1).filter((t) => t !== 'FIRST' && !/^\[[^\]]*\]\s*FIRST$/.test(t))
    expect(after).toHaveLength(1)
    expect(after[0].match(/mail search|FIRST|SENT-MEANWHILE/g)).toEqual(['mail search', 'FIRST', 'SENT-MEANWHILE'])
    expect(said).toEqual(['Long work', 'FIRST', 'SENT-MEANWHILE'])
    const seen = sent.filter(([ch]) => ch.startsWith('agent:event:')).map(([, e]) => e as Record<string, unknown>)
    expect(seen.filter((e) => e.is_error)).toEqual([])
  })

  it('background work alive and a CLI that cannot end only the step: nothing is ended, all is delivered once', async () => {
    state.ends = false
    const id = await working(window_)
    const cut = endStep(id, { why: 'answer-button', background: 1 })
    await vi.advanceTimersByTimeAsync(100)
    sendToAgent(id, 'SENT-MEANWHILE')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await cut).toBe('waits')
    expect(alive()).toHaveLength(1)
    expect(state.procs).toHaveLength(1)
    expect(state.procs[0].got.join().split('SENT-MEANWHILE')).toHaveLength(2)
  })

  it('no background work: the run may be cut; an open approval: the 30 s rule keeps off, a press does not', async () => {
    const id = await working(window_)
    expect(await endStep(id, { why: '30s-rule' })).toBe('end-run')
    expect(await endStep('gone', { why: 'answer-button', background: 1 })).toBe('end-run')
    inBackground(1)
    inBackground(0)
    setApprovalOpenProbe((chat) => chat === 'c1')
    expect(await endStep(id, { why: '30s-rule' })).toBe('approval')
    expect(await endStep(id, { why: 'answer-button' })).toBe('end-run')
    setApprovalOpenProbe((_chat, tool) => tool === 'ask_for_key')
    expect(await endStep(id, { why: '30s-rule', tool: 'Bash' })).toBe('end-run')
    expect(await endStep(id, { why: '30s-rule', tool: 'ask_for_key' })).toBe('approval')
    expect(state.ended).toBe(0)
  })

  const DEPLOY = { type: 'tool_use', id: 'tu-deploy', name: 'Bash', input: { command: 'npm run deploy' } }
  const SEND = { type: 'tool_use', id: 'tu-send', name: 'mcp__cove-browser__conductor_send_to_session', input: { ticket: 149, text: 'Keep only iOS going' } }
  const calls = (...content: unknown[]): void => state.procs[0].host.event({ type: 'assistant', message: { id: 'm1', content } })

  // 2026-12-24: the window named the newest call, an order still waiting its turn; it cannot move, so the deploy was cut.
  it('a deploy with an order behind it: the deploy is what moves, whatever call the window names', async () => {
    const id = await working(window_)
    calls(DEPLOY, SEND)
    const move = state.handlers.get('agent:background-step')! as (...a: unknown[]) => Promise<boolean>
    expect(await move({}, id, 'tu-send', '30s-rule')).toBe(true)
    expect(state.asked).toEqual(['tu-deploy'])
  })

  it('an order to an agent under way is never cut for a message, until it has clearly hung', async () => {
    const id = await working(window_)
    calls(SEND)
    for (const why of ['30s-rule', 'answer-button'] as const) expect(await endStep(id, { why, background: 1 })).toBe('acting')
    expect(state.ended).toBe(0)
    await vi.advanceTimersByTimeAsync(91_000)
    expect(await endStep(id, { why: '30s-rule' })).toBe('end-run')
  })

  it('an order that waits for the yes of the person is no order under way: a press may end it', async () => {
    const id = await working(window_)
    calls(SEND)
    setApprovalOpenProbe(() => true)
    expect(await endStep(id, { why: 'answer-button' })).toBe('end-run')
  })

  // Review 1 of 9abbf91d: Codex and Antigravity send no call id, and "no record" was told as "never ran, do it again".
  it.each(['conductor_send_to_session', 'conductor_merge_session'])('%s with no call id is never told as "never ran"', async (tool) => {
    const id = await working(null)
    const noId = [{}, { _meta: {} }]
    await noteActing('c1', tool, noId, async () => ({ content: [{ text: 'Done with #149.' }] }))
    calls({ ...SEND, name: `mcp__cove-browser__${tool}` })
    const cut = hardInterruptAgent(id, { takingOver: true, why: '30s-rule', step: tool })
    sendToAgent(id, 'QUESTION')
    await vi.advanceTimersByTimeAsync(20_000)
    await cut
    const got = state.procs.slice(1).flatMap((p) => p.got).join('\n')
    expect(got).toMatch(new RegExp(`not known: ${tool} #149[^\\n]*Look first whether it arrived`))
    expect(got).not.toMatch(/never ran|do it again/)
  })

  it('cut all the same, the Conductor is told once which order never ran and which one arrived', async () => {
    const id = await working(null)
    await noteActing('c1', 'conductor_send_to_session', [{}, { _meta: { 'claudecode/toolUseId': 'tu-went' } }], async () => ({ content: [{ text: 'Sent to #150.' }] }))
    calls({ ...SEND, id: 'tu-went', input: { ticket: 150, text: 'Go' } }, DEPLOY, SEND)
    const cut = hardInterruptAgent(id, { takingOver: true, why: '30s-rule', step: 'npm run deploy' })
    sendToAgent(id, 'QUESTION')
    await vi.advanceTimersByTimeAsync(20_000)
    await cut
    const got = state.procs.slice(1).flatMap((p) => p.got).join('\n')
    expect(got).toMatch(/perhaps never started: npm run deploy/)
    expect(got).toMatch(/DID go through, do not repeat it: conductor_send_to_session #150/)
    expect(got).toMatch(/never ran[^\n]*#149 "Keep only iOS going"[^\n]*once/)
    expect(got.split('#149')).toHaveLength(2)
    expect(count('QUESTION')).toBe(1)
  })

  it('Stop while the step is being ended wins: the process ends and nothing is delivered', async () => {
    const id = await working(window_)
    inBackground(1)
    sendToAgent(id, 'QUESTION')
    const cut = endStep(id, { why: 'answer-button' })
    await vi.advanceTimersByTimeAsync(100)
    const stop = hardInterruptAgent(id, { window: true, why: 'stop' })
    await vi.advanceTimersByTimeAsync(5000)
    expect([await cut, await stop]).toEqual(['busy', true])
    startAgent(window_, opts)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(state.procs[0].alive).toBe(false)
    expect(count('QUESTION')).toBe(0)
  })

  it('a plain Stop while a "stop, and do this instead" is still ending is heard, once ("Until done" goes off)', async () => {
    const id = await working(window_)
    const heard: unknown[] = []
    const on = (p: unknown): void => void heard.push(p)
    agentBus.on('stopped-idle', on)
    const cut = hardInterruptAgent(id, { window: true, takingOver: true })
    expect(heard).toEqual([])
    const stops = [hardInterruptAgent(id, { window: true }), hardInterruptAgent(id, { window: true })]
    await vi.advanceTimersByTimeAsync(5000)
    await Promise.all([cut, ...stops])
    agentBus.off('stopped-idle', on)
    expect(heard).toEqual([{ chatId: 'c1' }])
  })

  it('stop and restart leave one process', async () => {
    const id = await working(window_)
    stopAgent(id, 'account changed')
    expect(sendToAgent(id, 'late')).toBe(false)
    startAgent(window_, opts)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(alive()).toHaveLength(1)
    expect(state.procs).toHaveLength(2)
  })

  it('a Watch message marks the turn, also for what the person adds while it runs', async () => {
    const { isWatchTurn } = await import('./watch-turn')
    state.watchOk = true
    const id = startAgent(null, opts)
    expect(sendToAgent(id, WATCH_MESSAGE_PREFIX + 'carry on', [], { from: 'ios' })).toBe(true)
    expect(isWatchTurn(opts.chatId)).toBe(true)
    sendToAgent(id, 'and the footer', [], { from: 'ios' })
    expect(isWatchTurn(opts.chatId)).toBe(true) // still the turn the Watch started
  })

  it('a Watch message ends no stop: what was stopped stays stopped, and a refused one changes nothing', async () => {
    const { personStopped, stopOf } = await import('./stop-place')
    const id = startAgent(null, opts)
    const before = placeNow()
    personStopped('c1')
    const stop = stopOf('c1')
    state.watchOk = false
    expect(sendToAgent(id, WATCH_MESSAGE_PREFIX + 'go on', [], { from: 'ios', place: Infinity })).toBe(false)
    expect(stopOf('c1')).toBe(stop)
    state.watchOk = true
    expect(sendToAgent(id, WATCH_MESSAGE_PREFIX + 'OLD', [], { from: 'ios', place: before })).toBe(false)
    expect(sendToAgent(id, WATCH_MESSAGE_PREFIX + 'NEW', [], { from: 'ios' })).toBe(true)
    expect(stopOf('c1')).toBe(stop)
    expect(sendToAgent(id, 'STOPPED WORK', [], { from: 'desktop', silent: true, place: before })).toBe(false)
  })

  it.each([true, false])('a Watch message the cut run had is never joined to the words of the person (allowed: %s)', async (allowed) => {
    state.watchOk = true
    const id = await working(null)
    // Codex takes on what it asks about when a turn starts, so a Watch message never joins a running one.
    expect(sendToAgent(id, WATCH_MESSAGE_PREFIX + 'FROM-WATCH', [], { from: 'ios' })).toBe(provider !== 'codex')
    if (provider === 'codex') return
    void hardInterruptAgent(id, { takingOver: true })
    expect(sendToAgent(id, WATCH_MESSAGE_PREFIX + 'TOO-LATE', [], { from: 'ios' })).toBe(false)
    sendToAgent(id, 'MY-ANSWER', [], { from: 'ios' })
    state.watchOk = allowed
    await vi.advanceTimersByTimeAsync(60_000)
    state.watchOk = true
    const got = state.procs.slice(1).flatMap((p) => p.got)
    expect(got.filter((t) => t.includes('MY-ANSWER'))).toHaveLength(1)
    expect(got.filter((t) => t.includes('FROM-WATCH'))).toHaveLength(allowed ? 1 : 0)
    expect(got.some((t) => t.includes('FROM-WATCH') && t.includes('MY-ANSWER'))).toBe(false)
    expect(got.join()).not.toContain('TOO-LATE')
  })

  it('a second interrupt with a delivery still due does not spin', async () => {
    const id = await working(null)
    const cut = hardInterruptAgent(id, { window: true, takingOver: true })
    sendToAgent(id, 'WAITS', [], { from: 'ios' })
    let tries = 0
    setResendWithoutWindow(async (chatId, text, images, source, silent) => {
      tries++
      const at = findSessionByChat(chatId)?.id ?? startAgent(null, { chatId, provider })
      return sendToAgent(at, text, images, { from: 'ios', source, silent })
    })
    await vi.advanceTimersByTimeAsync(960)
    await cut
    const next = startAgent(window_, opts) // its delivery is due in 300 ms
    void hardInterruptAgent(next, { window: true, takingOver: true })
    sendToAgent(next, 'WAITS-TOO', [], { from: 'ios' })
    await vi.advanceTimersByTimeAsync(700)
    expect(tries).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(alive()).toHaveLength(1)
    expect([count('WAITS-TOO'), count('WAITS')]).toEqual([1, 2])
  })

  it('a refused run keeps the message, says so once, and the next run gets it', async () => {
    const id = await working(null)
    state.procs.at(-1)!.host.event({ type: 'system', subtype: 'init' })
    let refuse = true
    setResendWithoutWindow(async (chatId, text, images, source, silent) =>
      refuse
        ? false
        : sendToAgent(startAgent(null, { chatId, provider }), text, images, { from: 'ios', source, silent })
    )
    void hardInterruptAgent(id)
    sendToAgent(id, 'KEEP-ME', [], { from: 'ios' })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(alive()).toHaveLength(0)
    expect(state.notices).toHaveLength(1)
    // Kept in memory only: the line must say so.
    expect(state.notices[0]).toMatch(/quit/)
    refuse = false
    startAgent(null, opts)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(count('KEEP-ME')).toBe(1)
    expect(state.notices).toHaveLength(1)
  })

  it('a chat deleted meanwhile gets nothing and says nothing', async () => {
    const id = await working(null)
    state.procs.at(-1)!.host.event({ type: 'system', subtype: 'init' })
    setResendWithoutWindow(async () => false)
    void hardInterruptAgent(id)
    sendToAgent(id, 'GONE', [], { from: 'ios' })
    state.chats.delete('c1')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(state.notices).toEqual([])
    startAgent(null, opts)
    await vi.advanceTimersByTimeAsync(5000)
    expect(count('GONE')).toBe(0)
  })

  it('a Stop from the phone during a takeover takes the waiting messages back', async () => {
    const id = await working(window_)
    sendToAgent(id, 'EARLIER')
    const cut = state.handlers.get('agent:hard-interrupt')!({}, id, true)
    sendToAgent(id, 'WAITS')
    sendToAgent(id, 'NOTICE', [], { from: 'ios', source: 'superagent' })
    void hardInterruptAgent(id) // the phone's
    sendToAgent(id, 'AFTER-STOP')
    await vi.advanceTimersByTimeAsync(1000)
    expect(await cut).toEqual({ stopped: true, took: false })
    startAgent(window_, opts)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(['EARLIER', 'WAITS', 'NOTICE', 'AFTER-STOP'].map(count)).toEqual([0, 0, 1, 1])
  })

  it('a Stop between two runs takes them back too', async () => {
    const id = await working(window_)
    const cut = hardInterruptAgent(id, { window: true, takingOver: true })
    sendToAgent(id, 'WAITS')
    await vi.advanceTimersByTimeAsync(1000)
    await cut
    expect(takeBackSends('c1')).toBe(true)
    expect(takeBackSends('c1')).toBe(false)
    startAgent(window_, opts)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(count('WAITS')).toBe(0)
  })

  it('what was sent before the takeover and never answered goes along with it, in one message', async () => {
    const id = await working(window_)
    const host = state.procs[0].host
    host.event({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use' }] } })
    sendToAgent(id, 'EARLIER')
    const cut = hardInterruptAgent(id, { window: true, takingOver: true })
    await vi.advanceTimersByTimeAsync(1000)
    await cut
    const next = startAgent(window_, opts)
    sendToAgent(next, 'TAKEOVER')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(state.procs[1].got).toHaveLength(1)
    expect([count('EARLIER'), count('TAKEOVER'), count('Long work')]).toEqual([1, 1, 0])
    expect(state.procs[1].got[0]).toContain('not answered yet')
    expect(said).toEqual(['Long work', 'EARLIER', 'TAKEOVER'])
  })

  it('an answered one does not go again, and a plain Stop sends nothing', async () => {
    for (const takingOver of [true, false]) {
      state.procs.length = 0
      const id = await working(window_)
      const { host } = state.procs[0]
      host.event({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use' }] } })
      sendToAgent(id, 'EARLIER')
      if (takingOver) {
        host.event({ type: 'user', message: { content: [{ type: 'tool_result' }] } })
        host.event({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'Yes.' }] } })
      }
      const cut = hardInterruptAgent(id, { window: true, takingOver })
      await vi.advanceTimersByTimeAsync(1000)
      await cut
      startAgent(window_, opts)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(state.procs[1].got).toEqual([])
    }
  })

  it('the next run reads everything in the order it was sent, the correction last', async () => {
    const id = await working(window_)
    const cutBy = state.handlers.get('agent:hard-interrupt')!
    state.procs[0].host.event({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use' }] } })
    sendToAgent(id, 'ONE')
    sendToAgent(id, 'TWO', [], { from: 'ios' })
    const cut = cutBy({}, id, true, { text: 'THREE', images: [] })
    sendToAgent(id, 'FOUR')
    void cutBy({}, id, true, { text: 'THREE', images: [] })
    void cutBy({}, id, true, { text: 'LAST', images: [] })
    await vi.advanceTimersByTimeAsync(1000)
    expect(await cut).toEqual({ stopped: false, took: true })
    const next = startAgent(window_, opts)
    sendToAgent(next, 'AFTER') // typed while it restarted: the window sends it the moment it is up
    await vi.advanceTimersByTimeAsync(10_000)
    expect(state.procs[1].got).toHaveLength(1)
    const got = state.procs[1].got[0]
    expect(got.match(/ONE|TWO|THREE|FOUR|LAST|AFTER/g)).toEqual(['ONE', 'TWO', 'THREE', 'FOUR', 'THREE', 'LAST', 'AFTER'])
    // Only what the cut run had been given is marked, and nothing tells the agent to do it anyway.
    expect(got.match(/not answered yet/g)).toHaveLength(2)
    expect(got.slice(got.indexOf('THREE'))).not.toContain('not answered yet')
    expect(got).toContain('may replace it')
    expect(said).toEqual(['Long work', 'ONE', 'TWO', 'THREE', 'FOUR', 'THREE', 'LAST', 'AFTER'])
  })

  it('cut again before it answered: still in order', async () => {
    const id = await working(window_)
    const cutBy = state.handlers.get('agent:hard-interrupt')!
    state.procs[0].host.event({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use' }] } })
    sendToAgent(id, 'ONE')
    void cutBy({}, id, true, { text: 'TWO', images: [] })
    await vi.advanceTimersByTimeAsync(1000)
    const next = startAgent(window_, opts)
    await vi.advanceTimersByTimeAsync(5000)
    void cutBy({}, next, true, { text: 'LAST', images: [] })
    await vi.advanceTimersByTimeAsync(1000)
    startAgent(window_, opts)
    await vi.advanceTimersByTimeAsync(5000)
    expect(state.procs[2].got).toHaveLength(1)
    expect(state.procs[2].got[0].match(/ONE|TWO|LAST/g)).toEqual(['ONE', 'TWO', 'LAST'])
    expect(state.procs[2].got[0].match(/not answered yet/g)).toHaveLength(2)
  })

  it('a chat no window has open gets them in order too', async () => {
    const id = await working(null)
    void hardInterruptAgent(id)
    for (const t of ['ONE', 'TWO', 'LAST']) sendToAgent(id, t, [], { from: 'ios' })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(state.procs[1].got.join('\n').match(/ONE|TWO|LAST/g)).toEqual(['ONE', 'TWO', 'LAST'])
  })

  it('the window closes while it is interrupted: older message, notice and correction are one message', async () => {
    const id = await working(window_)
    state.procs[0].host.event({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use' }] } })
    const pic = (data: string): { mediaType: string; data: string } => ({ mediaType: 'image/png', data })
    sendToAgent(id, 'PUBLISH IT', [pic('AAAA')])
    sendToAgent(id, 'NEWS', [], { from: 'ios', source: 'superagent' })
    void state.handlers.get('agent:hard-interrupt')!({}, id, true, { text: 'DO NOT PUBLISH', images: [pic('BBBB')] })
    const sends: { text: string; images: number }[] = []
    setResendWithoutWindow(async (chatId, text, images, source, silent) => {
      sends.push({ text, images: images.length })
      if (sends.length === 1) return false // refused once: nothing is lost or split
      return sendToAgent(startAgent(null, { chatId, provider }), text, images, { from: 'ios', source, silent })
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sends).toHaveLength(2)
    for (const s of sends) {
      expect(s.text.match(/DO NOT PUBLISH|PUBLISH IT|NEWS/g)).toEqual(['PUBLISH IT', 'DO NOT PUBLISH', 'NEWS'])
      expect(s.images).toBe(2)
    }
    expect(state.procs[1].got).toHaveLength(1)
  })

  it('with the window there, a notice between them does not split them either', async () => {
    const id = await working(window_)
    state.procs[0].host.event({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use' }] } })
    sendToAgent(id, 'PUBLISH IT')
    sendToAgent(id, 'NEWS', [], { from: 'ios', source: 'superagent' })
    void state.handlers.get('agent:hard-interrupt')!({}, id, true, { text: 'DO NOT PUBLISH', images: [] })
    await vi.advanceTimersByTimeAsync(1000)
    startAgent(window_, opts)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(state.procs[1].got).toHaveLength(1)
    expect(state.procs[1].got[0].match(/DO NOT PUBLISH|PUBLISH IT|NEWS/g)).toEqual(['PUBLISH IT', 'DO NOT PUBLISH', 'NEWS'])
  })

  it('a bare /compact still goes in by itself', async () => {
    const id = await working(null)
    void hardInterruptAgent(id)
    for (const t of ['ONE', '/compact', 'TWO']) sendToAgent(id, t, [], { from: 'ios' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(state.procs[1].got).toContain('/compact')
    expect(state.procs[1].got.join('\n').match(/ONE|\/compact|TWO/g)).toEqual(['ONE', '/compact', 'TWO'])
  })

  it('a nudge to go on is not sent again after a redirect; other notices are', async () => {
    const NUDGE = '[Conductor] Yes, continue with the next step.'
    const FACT = '[Conductor] What you waited for happened: the build is out.'
    const id = await working(window_)
    state.procs[0].host.event({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use' }] } })
    for (const t of [NUDGE, FACT]) sendToAgent(id, t, [], { from: 'ios', source: 'superagent' })
    void state.handlers.get('agent:hard-interrupt')!({}, id, true, { text: 'INSTEAD', images: [] })
    sendToAgent(id, NUDGE, [], { from: 'ios', source: 'superagent' })
    await vi.advanceTimersByTimeAsync(1000)
    startAgent(window_, opts)
    await vi.advanceTimersByTimeAsync(20_000)
    expect([count('Yes, continue'), count('waited for happened'), count('INSTEAD')]).toEqual([0, 1, 1])
  })

  it('a message the main process cannot take is handed back to the window', async () => {
    const how = await state.handlers.get('agent:hard-interrupt')!({}, 'gone-long-ago', true, { text: 'X', images: [] })
    expect(how).toEqual({ stopped: false, took: false })
  })

  it('a step moved to the background ends nothing, and the log says why', async () => {
    const id = await working(window_)
    const move = state.handlers.get('agent:background-step')!
    sendToAgent(id, 'fixed?')
    expect(await move({}, id, 'tu1', '30s-rule')).toBe(true)
    expect([state.asked, alive().length, state.log.includes('interrupt')]).toEqual([['tu1'], 1, false])
    expect(state.procs[0].got).toEqual(['Long work', 'fixed?'])
    expect(state.details).toContain('background-step chat=c1 why=30s-rule moved=true')
    state.moves = new Error('gone')
    expect(await move({}, id, 'tu1', 'cmd-enter')).toBe(false)
    void hardInterruptAgent(id)
    expect(await move({}, id, 'tu1', '30s-rule')).toBe(false)
  })

  it('a step that had to be cut is named ahead of the message, once', async () => {
    const id = await working(window_)
    state.procs[0].host.event({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use' }] } })
    sendToAgent(id, 'fixed?')
    void state.handlers.get('agent:hard-interrupt')!({}, id, true, undefined, { why: '30s-rule', step: 'npm run build' })
    await vi.advanceTimersByTimeAsync(1000)
    startAgent(window_, opts)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(state.procs[1].got).toHaveLength(1) // one message, so one answer
    const all = state.procs[1].got[0]
    expect(all.match(/npm run build|fixed\?/g)).toEqual(['npm run build', 'fixed?'])
    expect(all).toMatch(/start that step again/)
    expect(said).toEqual(['Long work', 'fixed?']) // the note is for the agent only
    expect(state.details).toContain('interrupt chat=c1 why=30s-rule')
  })

  it('so it is when the window is slow and main starts the run itself', async () => {
    const id = await working(window_)
    state.procs[0].host.event({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use' }] } })
    sendToAgent(id, 'fixed?')
    void state.handlers.get('agent:hard-interrupt')!({}, id, true, undefined, { why: '30s-rule', step: 'npm run build' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(alive()).toHaveLength(1)
    expect(state.procs[1].got).toHaveLength(1)
    expect(state.procs[1].got[0].match(/npm run build|fixed\?/g)).toEqual(['npm run build', 'fixed?'])
  })

  it('Stop during that takes the note back too: nothing is started again', async () => {
    const id = await working(window_)
    sendToAgent(id, 'fixed?')
    void state.handlers.get('agent:hard-interrupt')!({}, id, true, undefined, { why: '30s-rule', step: 'npm run build' })
    await vi.advanceTimersByTimeAsync(200)
    void hardInterruptAgent(id, { why: 'phone' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(count('npm run build')).toBe(0)
    expect(alive()).toHaveLength(0)
  })

  it('a real crash still recovers, once', async () => {
    await working(window_)
    state.procs[0].alive = false
    state.procs[0].host.exit(1, 'provider crashed')
    await vi.advanceTimersByTimeAsync(5000)
    expect(alive()).toHaveLength(1)
    expect(state.procs[1].got).toEqual(['Long work'])
  })
})

describe('a quick reply beside a Conductor’s turn', () => {
  const quick = (): string[] =>
    sent.filter(([ch, e]) => ch.startsWith('agent:event:') && (e as { superagent_quick?: string }).superagent_quick).map(([, e]) => (e as { message: { content: { text: string }[] } }).message.content[0].text)
  beforeEach(() => {
    vi.useFakeTimers()
    killAllAgents()
    for (const a of [state.procs, state.notices, state.asked, state.uuids, state.took, state.sideAsked, state.lean, sent]) a.length = 0
    state.leanSays = state.onTake = null
    state.main = true
    state.side = 'ANSWER\nNo.'
    state.read = false
    state.moves = true
    state.ends = true
    state.ended = 0
    setQuickContext({ saved: () => '', live: () => '' })
  })
  afterEach(async () => {
    // What is owed is kept per chat: the next test starts with nothing owed.
    state.procs.at(-1)?.host.event({ type: 'result', subtype: 'success', is_error: false })
    state.procs.at(-1)?.host.event({ type: 'result', subtype: 'success', is_error: false })
    killAllAgents()
    await vi.advanceTimersByTimeAsync(60_000)
    state.main = false
    vi.useRealTimers()
  })
  async function inStep(owner: never | null, as: Partial<Parameters<typeof startAgent>[1]> = {}): Promise<string> {
    const id = startAgent(owner, { chatId: 'c1', provider: 'claude', ...as })
    sendToAgent(id, 'Long work')
    const { host } = state.procs[0]
    host.event({ type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'On it.' }, { type: 'tool_use', id: 'tu', name: 'Bash', input: { command: 'swift test' } }] } })
    await vi.advanceTimersByTimeAsync(1000)
    return id
  }

  it('is shown once, the message is replaced by one with the note, and what came after it keeps its place', async () => {
    const id = await inStep(window_)
    sendToAgent(id, 'cloudflare?')
    sendToAgent(id, 'NOTICE', [], { from: 'ios', source: 'superagent' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(quick()).toEqual(['No.'])
    expect(state.took).toEqual(['NOTICE', 'cloudflare?'])
    const [, , , again, notice] = state.procs[0].got
    expect(again).toMatch(/already showed them this quick reply in your name: "No\."[\s\S]*\]\n\ncloudflare\?$/)
    expect(notice).toBe('NOTICE')
    expect(state.procs[0].got).toHaveLength(5)
  })
  it('read meanwhile: nothing beside the turn’s own answer', async () => {
    const id = await inStep(window_)
    state.read = true
    sendToAgent(id, 'cloudflare?')
    const { host } = state.procs[0]
    host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu' }] } })
    await vi.advanceTimersByTimeAsync(3000)
    host.event({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'No, not needed.' }] } })
    await vi.advanceTimersByTimeAsync(40_000)
    expect(quick()).toEqual([])
    expect(state.procs[0].got).toHaveLength(2)
  })
  it('an order gets a line that claims nothing, and the agent is told it is not done', async () => {
    state.side = 'ORDER\nDone, all deleted.'
    const id = await inStep(window_)
    sendToAgent(id, 'delete the closed agents')
    await vi.advanceTimersByTimeAsync(2000)
    expect(quick()).toEqual(['Got it. I take this up as soon as the running step lets me.'])
    expect(state.procs[0].got.at(-1)).toMatch(/it is NOT done/)
  })
  // 2026-12-30, 15:24 to 15:31: four times "Got it. I take this up next.", twice in a row, and no answer.
  describe('several messages wait', () => {
    const LINE = 'Got it. I take this up next.'
    const got = (): string => state.procs[0].got.join('\n---\n')
    /** The turn's request is out and Claude says nothing. */
    async function silent(): Promise<string> {
      const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
      // Whatever an earlier test left unanswered in this chat is answered.
      sendToAgent(id, 'Hello')
      await vi.advanceTimersByTimeAsync(1500)
      state.procs[0].host.event({ type: 'assistant', message: { id: 'h', content: [{ type: 'text', text: 'Hello.' }] } })
      state.procs[0].host.event({ type: 'result', subtype: 'success', is_error: false })
      sendToAgent(id, 'Draw the bar')
      await vi.advanceTimersByTimeAsync(1500)
      state.procs[0].host.event({ type: 'system', subtype: 'status', status: 'requesting' })
      return id
    }

    it('the fixed line once, then what goes on and how many wait, then nothing', async () => {
      state.side = 'ORDER'
      const id = await silent()
      sendToAgent(id, 'test in the background please')
      sendToAgent(id, 'it takes over my screen')
      await vi.advanceTimersByTimeAsync(3000)
      sendToAgent(id, 'no windows please')
      await vi.advanceTimersByTimeAsync(3000)
      expect(quick()).toEqual([LINE, 'A request to Claude is still running. Your 2 messages go in together next.'])
    })
    it('a step runs: it is named', async () => {
      state.side = 'ORDER'
      const id = await inStep(window_)
      for (const t of ['one', 'two', 'three']) sendToAgent(id, t)
      await vi.advanceTimersByTimeAsync(3000)
      expect(quick()).toEqual([
        'Got it. I take this up as soon as the running step lets me.',
        'A step still runs: swift test. Your 3 messages go in together right after it.'
      ])
    })
    it('answered in between: the next order gets its own line again', async () => {
      state.side = 'ORDER'
      const id = await silent()
      const { host } = state.procs[0]
      sendToAgent(id, 'one')
      await vi.advanceTimersByTimeAsync(2000)
      host.event({ type: 'assistant', message: { id: 'a', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } })
      host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1' }] } })
      host.event({ type: 'assistant', message: { id: 'b', content: [{ type: 'text', text: 'Doing one.' }] } })
      sendToAgent(id, 'two')
      await vi.advanceTimersByTimeAsync(2000)
      expect(quick()).toEqual([LINE, LINE])
    })
    /** One step is done, so the turn's own order counts as taken up; its next request is silent. */
    async function deepInWork(): Promise<string> {
      const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
      sendToAgent(id, 'Long work')
      // Given to the agent before it takes the step.
      await vi.advanceTimersByTimeAsync(3000)
      const { host } = state.procs[0]
      host.event({ type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'On it.' }, { type: 'tool_use', id: 'tu', name: 'Bash', input: { command: 'swift test' } }] } })
      await vi.advanceTimersByTimeAsync(1000)
      host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu' }] } })
      request()
      return id
    }
    const request = (): void => state.procs[0].host.event({ type: 'system', subtype: 'status', status: 'requesting' })
    const again = (): string[] => quick().filter((l) => l.startsWith('Claude gave no answer'))
    const last = (): string => state.procs[0].got.at(-1)!

    it('Claude answers on the side and not in the turn: asked again with all of them, in order, and the work goes on', async () => {
      state.side = 'ORDER'
      const id = await silent()
      sendToAgent(id, 'test in the background please')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(state.ended).toBe(0)
      sendToAgent(id, 'no windows please')
      await vi.advanceTimersByTimeAsync(16_000)
      expect(state.ended).toBe(1)
      expect(last()).toMatch(/^\[Superagent\] Claude gave no answer[\s\S]*Nobody stopped your work[\s\S]*Draw the bar[\s\S]*test in the background[\s\S]*no windows/)
      expect(again()).toEqual([expect.stringMatching(/for 2\d seconds, so I asked again, with your 3 messages\.$/)])
      // The window is told that the work goes on.
      expect(sent.some(([, e]) => (e as { type?: string; goes_on?: boolean })?.type === 'result' && (e as { goes_on?: boolean }).goes_on)).toBe(true)
      expect(state.procs).toHaveLength(1)
    })
    // Review of 18afa490, finding 1 (P1, P2).
    it('some steps in: the new turn hears that the old order goes on; "thanks!" ends nothing', async () => {
      state.side = 'NOTHING'
      const id = await deepInWork()
      sendToAgent(id, 'thanks!')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(state.ended).toBe(0)
      state.side = 'ORDER'
      sendToAgent(id, 'use blue for the bar')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(state.ended).toBe(1)
      expect(last()).toMatch(/Nobody stopped your work and no step was cut\. Answer the messages below first, then go on with what you were doing/)
      expect(last()).toMatch(/Then go on with your work\.\]\n\nuse blue for the bar$/)
      expect(last()).not.toContain('reply exactly [quiet]')
      expect(last()).not.toContain('Long work')
      expect(last()).toContain('None of this is a yes')
    })
    // Finding 2 (P4) and 3 (P3).
    it('ended twice at most, with a longer wait, one line; then the request may take what it takes', async () => {
      state.side = 'ORDER'
      const id = await deepInWork()
      const ends: number[] = []
      for (let t = 0; t < 600; t++) {
        if (t % 30 === 0) sendToAgent(id, `hello ${t}`)
        await vi.advanceTimersByTimeAsync(1000)
        if (state.ended > ends.length) {
          ends.push(t)
          request()
        }
      }
      expect(ends).toHaveLength(2)
      expect(ends[0]).toBeLessThan(25)
      expect(ends[1] - ends[0]).toBeGreaterThanOrEqual(89)
      expect(again()).toHaveLength(1)
    })
    it('the second request is silent too and nobody writes: asked once more; an answer starts the count again', async () => {
      state.side = 'ORDER'
      const id = await deepInWork()
      sendToAgent(id, 'one')
      await vi.advanceTimersByTimeAsync(24_000)
      expect(state.ended).toBe(1)
      request()
      await vi.advanceTimersByTimeAsync(80_000)
      expect(state.ended).toBe(1)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(state.ended).toBe(2)
      expect(last().split('Nobody stopped your work')).toHaveLength(2)
      expect(last().endsWith('one')).toBe(true)
      request()
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(state.ended).toBe(2)
      const { host } = state.procs[0]
      host.event({ type: 'assistant', message: { id: 'w', content: [{ type: 'text', text: 'One is done.' }, { type: 'tool_use', id: 't9', name: 'Bash', input: { command: 'ls' } }] } })
      host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't9' }] } })
      request()
      sendToAgent(id, 'two')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(state.ended).toBe(3)
    })
    // Finding 4 (P5, P6).
    it('the side question had no answer: nothing is ended, whatever another small request said', async () => {
      state.side = null
      state.leanSays = 'ORDER'
      const id = await deepInWork()
      sendToAgent(id, 'one')
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(state.ended).toBe(0)
      // The quick reply's own, and three looks whether Claude is there.
      expect(state.sideAsked).toHaveLength(4)
    })
    it('Claude Code is retrying by itself: nothing is ended', async () => {
      state.side = 'ORDER'
      const id = await deepInWork()
      state.procs[0].host.event({ type: 'system', subtype: 'api_retry', error_status: 529 })
      sendToAgent(id, 'one')
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(state.ended).toBe(0)
    })
    it('Claude has begun to answer: nothing is ended', async () => {
      state.side = 'ORDER'
      const id = await silent()
      state.procs[0].host.event({ type: 'stream_event', event: { type: 'message_start', message: { id: 'x' } } })
      sendToAgent(id, 'one')
      await vi.advanceTimersByTimeAsync(90_000)
      expect(state.ended).toBe(0)
    })
    // Finding 5 (P16, P11).
    it('a picture, and words behind it, are watched like the rest', async () => {
      state.side = 'OK'
      const id = await deepInWork()
      sendToAgent(id, 'why is this red?', [{ mediaType: 'image/png', data: 'aGk=' }])
      sendToAgent(id, 'NOTICE', [], { from: 'desktop', source: 'superagent' })
      sendToAgent(id, 'and this?')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(state.ended).toBe(1)
      expect(last()).toMatch(/why is this red\?[\s\S]*attached an image[\s\S]*and this\?[\s\S]*NOTICE/)
      expect(last().split('why is this red?')).toHaveLength(2)
      expect(again()).toEqual([expect.stringContaining('with your 2 messages.')])
    })
    it('a re-ask and a stop are no new message of the person', async () => {
      const heard: unknown[] = []
      const on = (p: unknown): void => void heard.push(p)
      agentBus.on('user', on)
      state.side = 'ORDER'
      const id = await deepInWork()
      sendToAgent(id, 'one')
      await vi.advanceTimersByTimeAsync(24_000)
      sendToAgent(id, 'stop')
      await vi.advanceTimersByTimeAsync(5000)
      agentBus.off('user', on)
      expect(state.ended).toBe(2)
      expect((heard as { text: string }[]).map((h) => h.text)).toEqual(['Long work', 'one', 'stop'])
    })
    // Finding 7 (P9).
    it('a merge that still runs is not called ended, and what waited behind it never started', async () => {
      const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
      sendToAgent(id, 'Long work')
      await vi.advanceTimersByTimeAsync(3000)
      const call = (tid: string, name: string, input: object): object => ({ type: 'tool_use', id: tid, name: `mcp__cove-browser__${name}`, input })
      state.procs[0].host.event({ type: 'assistant', message: { id: 'm', content: [call('m1', 'conductor_merge_session', { ticket: 720 }), call('m2', 'conductor_send_to_session', { ticket: 721, text: 'go' })] } })
      let merged = (): void => undefined
      void noteActing('c1', 'conductor_merge_session', [{ _meta: { 'claudecode/toolUseId': 'm1' } }], () => new Promise<void>((r) => (merged = r)))
      sendToAgent(id, 'stop')
      await vi.advanceTimersByTimeAsync(2500)
      expect(state.ended).toBe(0)
      await vi.advanceTimersByTimeAsync(4000)
      expect(state.ended).toBe(1)
      expect(last()).toMatch(/Had already begun and still finishes by itself, the stop does not undo it: conductor_merge_session #720/)
      expect(last()).toMatch(/Never started: conductor_send_to_session #721/)
      expect(last()).not.toContain('Ended in the middle')
      expect(quick()).toEqual(['Stopped, but a step that had already begun may still finish. I read your message now.'])
      merged()
    })
    // Re-check of 30259a54, R1 (P20, P17b): what the person stopped stays stopped.
    const GO_ON = /Nobody stopped your work|go on with/i
    it('a request made again after a stop never says go on; the next turn may again', async () => {
      state.side = 'ORDER'
      const id = await inStep(window_)
      sendToAgent(id, 'stop')
      await vi.advanceTimersByTimeAsync(3000)
      request()
      sendToAgent(id, 'hello?')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(state.ended).toBe(2)
      expect(last()).toMatch(/the person stopped your work, and that stands[\s\S]*\n\nstop\n\n[\s\S]*hello\?$/)
      expect(last().replace('Do not go on with the work', '')).not.toMatch(GO_ON)
      // The stop is answered and a step taken: it still stands in this turn.
      expect(last()).toMatch(/What they asked for after the stop still holds: finish that, and do nothing else/)
      const { host } = state.procs[0]
      host.event({ type: 'assistant', message: { id: 's', content: [{ type: 'text', text: 'Stopped.' }, { type: 'tool_use', id: 't5', name: 'Bash', input: { command: 'ls' } }] } })
      host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't5' }] } })
      request()
      sendToAgent(id, 'and now?')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(state.ended).toBe(3)
      expect(last()).toContain('that stands')
      expect(last()).not.toMatch(GO_ON)
      host.event({ type: 'assistant', message: { id: 'e', content: [{ type: 'text', text: 'All quiet.' }] } })
      host.event({ type: 'result', subtype: 'success', is_error: false })
      sendToAgent(id, 'Draw the bar')
      await vi.advanceTimersByTimeAsync(1500)
      request()
      sendToAgent(id, 'in blue')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(state.ended).toBe(4)
      expect(last()).toMatch(/Nobody stopped your work/)
    })
    it('asked again first, then stop, then silent once more: no "go on" is left in what is passed on', async () => {
      state.side = 'ORDER'
      const id = await deepInWork()
      sendToAgent(id, 'one')
      await vi.advanceTimersByTimeAsync(24_000)
      expect(last()).toContain('Then go on with your work.')
      request()
      sendToAgent(id, 'stop')
      await vi.advanceTimersByTimeAsync(3000)
      expect(last()).toMatch(/They said stop/)
      expect(last().replace('Do not go on with the work', '')).not.toMatch(GO_ON)
      const before = state.ended
      request()
      await vi.advanceTimersByTimeAsync(130_000)
      expect(state.ended).toBeGreaterThan(before)
      expect(last()).toContain('that stands')
      expect(last().replace('Do not go on with the work', '')).not.toMatch(GO_ON)
    })
    // Re-check of d0396956, A (Q6): the Stop button of the Mac, the phone and the dot.
    const buttons: [string, Parameters<typeof hardInterruptAgent>[1]][] = [['Mac', { window: true, why: 'stop' }], ['phone', { why: 'phone' }], ['dot', { why: 'dot' }]]
    it.each(buttons)('the Stop button stands too, until the turn after it has ended (%s)', async (_n, by) => {
      state.side = 'ORDER'
      const first = await inStep(window_)
      void hardInterruptAgent(first, by)
      await vi.advanceTimersByTimeAsync(3000)
      const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
      const run = state.procs.at(-1)!
      const ask = (): void => run.host.event({ type: 'system', subtype: 'status', status: 'requesting' })
      sendToAgent(id, 'why did you do that?')
      await vi.advanceTimersByTimeAsync(1500)
      ask()
      sendToAgent(id, 'hello?')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(state.ended).toBe(1)
      expect(run.got.at(-1)).toMatch(/the person stopped your work, and that stands/)
      expect(run.got.at(-1)).not.toMatch(GO_ON)
      run.host.event({ type: 'assistant', message: { id: 'z', content: [{ type: 'text', text: 'Because.' }] } })
      run.host.event({ type: 'result', subtype: 'success', is_error: false })
      sendToAgent(id, 'Draw the bar')
      await vi.advanceTimersByTimeAsync(1500)
      ask()
      sendToAgent(id, 'in blue')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(run.got.at(-1)).toMatch(/Nobody stopped your work/)
    })
    it.each(['Stop with no run up', '"stop" typed while the run restarts'])('%s stands too', async (how) => {
      state.side = 'ORDER'
      const first = await inStep(window_)
      void hardInterruptAgent(first, { window: true, takingOver: true })
      if (how.startsWith('"')) sendToAgent(first, 'stop')
      await vi.advanceTimersByTimeAsync(500)
      // The phone and the dot, between two runs (companion/rpc.ts).
      if (!how.startsWith('"')) takeBackSends('c1')
      const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
      const run = state.procs.at(-1)!
      await vi.advanceTimersByTimeAsync(4000)
      sendToAgent(id, 'what was that?')
      await vi.advanceTimersByTimeAsync(1500)
      run.host.event({ type: 'system', subtype: 'status', status: 'requesting' })
      sendToAgent(id, 'hello?')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(state.ended).toBe(1)
      expect(run.got.at(-1)).toMatch(/the person stopped your work, and that stands/)
      expect(run.got.at(-1)).not.toMatch(GO_ON)
    })
    // Last look at 46638ecd: whoever stops, and wherever the work is carried on from, main decides.
    describe('nothing carries on what a stop is newer than', () => {
      const run = (): (typeof state.procs)[number] => state.procs.at(-1)!
      const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
      const all = (): string => state.procs.slice(1).flatMap((p) => p.got).join('\n')
      const CUT = /Long work|cut off|carry on/i
      const LIMIT = { result: 'usage limit', limit: true }
      let resent: string[]
      let hours = 0
      beforeEach(() => {
        // A refused sign-in is looked at once in ten minutes.
        vi.setSystemTime(Date.now() + 3600_000 * ++hours)
        state.side = 'ORDER'
        state.told.length = 0
        resent = []
        setResendWithoutWindow(async (chatId, text, images, source, silent, place) => {
          resent.push(text)
          await new Promise((r) => setTimeout(r, 200))
          const id = findSessionByChat(chatId)?.id ?? startAgent(null, { chatId, provider: 'claude' })
          return sendToAgent(id, text, images, { from: 'ios', source, silent, place })
        })
      })
      afterEach(() => {
        state.checkMs = 0
        state.limit = {}
      })
      const phoneStop = (): void => {
        const live = findSessionByChat('c1')
        if (live) void hardInterruptAgent(live.id, { why: 'phone' })
        else takeBackSends('c1')
      }
      const ends = async (how: 'sign-in' | 'limit', owner: never | null = null): Promise<void> => {
        state.checkMs = 1000
        state.limit = { provider: 'claude', account: { id: 'a', name: 'A' }, switchedTo: { id: 'b', name: 'B' }, window: '5h', until: 1 }
        const id = startAgent(owner, { chatId: 'c1', provider: 'claude' })
        sendToAgent(id, 'Long work')
        await wait(1500)
        run().host.event({ type: 'assistant', message: { id: 'w', content: [{ type: 'text', text: 'On it.' }] } })
        run().host.event({ type: 'result', subtype: 'success', is_error: true, ...(how === 'limit' ? LIMIT : { refused: true, result: 'Failed to authenticate. API Error: 401 OAuth token has expired' }) })
      }
      it.each([
        ['sign-in', 'S4, while it is checked', 500],
        ['sign-in', 'S3, just before the restart', 1100],
        ['sign-in', 'while the new run is being started', 1400],
        ['limit', 'just before the restart', 100],
        ['limit', 'while the new run is being started', 400]
      ] as const)('Stop from the phone while a refused %s is repaired (%s)', async (how, _when, at) => {
        await ends(how)
        await wait(at)
        phoneStop()
        await wait(8000)
        expect(all()).not.toMatch(CUT)
        // What the person writes next gets through, and is itself carried on.
        sendToAgent(findSessionByChat('c1')?.id ?? startAgent(null, { chatId: 'c1', provider: 'claude' }), 'Draw the bar')
        await wait(1500)
        expect(all()).toContain('Draw the bar')
        resent = []
        run().host.event({ type: 'result', subtype: 'success', is_error: true, ...LIMIT })
        await wait(8000)
        expect(resent).toHaveLength(1)
        expect(all()).toMatch(/cut off|Draw the bar[^]*Draw the bar/)
      })
      it.each(['sign-in', 'limit'] as const)('without a stop the work goes on (%s)', async (how) => {
        await ends(how)
        await wait(8000)
        expect(all()).toMatch(CUT)
      })
      it.each(['phone', 'dot', 'window'] as const)('the window carries on by itself, stopped from the %s meanwhile', async (by) => {
        const old = await inStep(window_)
        stopAgent(old, 'account changed')
        await wait(50)
        if (by === 'window') void hardInterruptAgent(old, { window: true, why: 'stop', chatId: 'c1' })
        else takeBackSends('c1')
        // A notice that comes in between does not make the old work new.
        const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
        if (by !== 'phone') sendToAgent(id, '[Superagent] Agent #720 finished.', [], NOTICE)
        const n = state.told.length
        expect(sendToAgent(id, 'CARRY ON', [], { from: 'desktop', silent: true })).toBe(false)
        await wait(15_000)
        expect(run().got.join()).not.toContain('CARRY ON')
        if (by !== 'phone') expect(run().got.join()).toContain('#720 finished')
        // The window hears that it waits for nothing, when nothing else runs.
        else expect(state.told.slice(n)).toContainEqual(['chat:stopped', expect.objectContaining({ chatId: 'c1', dropped: true })])
        // Pressed by the person, after the stop: that is a new word.
        expect(sendToAgent(id, 'AGAIN', [], { from: 'desktop', silent: true, place: Infinity })).toBe(true)
      })
      it('what the window is told to carry on names its place', async () => {
        await ends('sign-in', window_)
        await wait(1500)
        const told = state.told.find(([ch, p]) => ch === 'accounts:auth' && p.carryOn)!
        takeBackSends('c1')
        const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
        expect(sendToAgent(id, told[1].carryOn.text, [], { from: 'desktop', silent: true, place: told[1].carryOn.place })).toBe(false)
      })
      it('a limit while "stop" is answered: the answer still comes', async () => {
        const id = await inStep(null)
        sendToAgent(id, 'stop')
        await wait(3000)
        state.limit = { provider: 'claude', account: { id: 'a', name: 'A' }, switchedTo: { id: 'b', name: 'B' }, window: '5h', until: 1 }
        run().host.event({ type: 'result', subtype: 'success', is_error: true, ...LIMIT })
        await wait(8000)
        expect(resent).toHaveLength(1)
        expect(run().got.join()).toContain(resent[0])
      })
      it('what waited for the next run goes back when Stop comes while that run is started; a notice goes on', async () => {
        const id = await inStep(null)
        void hardInterruptAgent(id, { why: 'cmd-enter', takingOver: true })
        sendToAgent(id, 'Draw it blue')
        sendToAgent(id, '[Superagent] Agent #720 finished.', [], NOTICE)
        for (let i = 0; i < 200 && !resent.length; i++) await wait(25)
        expect(resent).toHaveLength(1)
        phoneStop()
        await wait(15_000)
        expect(all()).not.toContain('Draw it blue')
        expect(all()).toContain('#720 finished')
      })
      it('C4: a message queued before the stop goes in and does not end the stop', async () => {
        const first = await inStep(window_)
        const queued = nextPlace()
        void hardInterruptAgent(first, { window: true, why: 'stop' })
        await wait(3000)
        const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
        const said = async (a: string, b: string): Promise<string> => {
          sendToAgent(id, a)
          await wait(1500)
          run().host.event({ type: 'system', subtype: 'status', status: 'requesting' })
          sendToAgent(id, b)
          await wait(25_000)
          return run().got.at(-1)!
        }
        expect(sendToAgent(id, 'QUEUED', [], { from: 'ios', localId: 'row1', nth: queued, place: placeNow() })).toBe(true)
        await wait(1500)
        expect(run().got.join()).toContain('QUEUED')
        run().host.event({ type: 'assistant', message: { id: 'q', content: [{ type: 'text', text: 'ok' }] } })
        run().host.event({ type: 'result', subtype: 'success', is_error: false })
        expect(await said('why?', 'hello?')).toMatch(/the person stopped your work, and that stands/)
      })
    })
    // Re-check of 13fa36a4, 1 (N1, N1b): a notice about an agent is not the person's word.
    const NOTICE = { from: 'ios', source: 'superagent' } as const
    it.each(['after the stop', 'while the stop is ending', 'after a typed stop was answered'])('a turn that only read a notice does not forget the stop (%s)', async (when) => {
      state.side = 'ORDER'
      const first = await inStep(window_)
      const run = (): (typeof state.procs)[number] => state.procs.at(-1)!
      const over = (text: string): void => {
        run().host.event({ type: 'assistant', message: { id: text, content: [{ type: 'text', text }] } })
        run().host.event({ type: 'result', subtype: 'success', is_error: false })
      }
      const ask = (): void => run().host.event({ type: 'system', subtype: 'status', status: 'requesting' })
      let id = first
      if (when === 'after a typed stop was answered') {
        sendToAgent(first, 'stop')
        await vi.advanceTimersByTimeAsync(3000)
        over('Stopped.')
      } else {
        void hardInterruptAgent(first, { window: true, why: 'stop' })
        if (when === 'while the stop is ending') sendToAgent(first, '[Superagent] Agent #720 finished.', [], NOTICE)
        await vi.advanceTimersByTimeAsync(3000)
        id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
      }
      if (when !== 'while the stop is ending') sendToAgent(id, '[Superagent] Agent #720 finished.', [], NOTICE)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(run().got.at(-1)).toContain('Agent #720 finished')
      const before = state.ended
      over('Noted.')
      sendToAgent(id, 'why did you do that?')
      await vi.advanceTimersByTimeAsync(1500)
      ask()
      sendToAgent(id, 'hello?')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(state.ended).toBe(before + 1)
      expect(run().got.at(-1)).toMatch(/the person stopped your work, and that stands/)
      expect(run().got.at(-1)).not.toMatch(GO_ON)
      // Their question is answered: now it is over.
      over('Because.')
      sendToAgent(id, 'Draw the bar')
      await vi.advanceTimersByTimeAsync(1500)
      ask()
      sendToAgent(id, 'in blue')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(run().got.at(-1)).toMatch(/Nobody stopped your work/)
    })
    // 2 (N5): the window still names the run that an account or model switch ended.
    it.each(['no run yet', 'the new run works already'])('Stop on the Mac while the run restarts is heard (%s)', async (now) => {
      state.side = 'ORDER'
      const heard: unknown[] = []
      const on = (p: { typed?: boolean }): void => void heard.push(p)
      const old = await inStep(window_)
      stopAgent(old, 'account changed')
      await vi.advanceTimersByTimeAsync(100)
      let id = ''
      if (now !== 'no run yet') {
        id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
        sendToAgent(id, 'Carry on where you stopped.', [], { from: 'desktop', silent: true })
        await vi.advanceTimersByTimeAsync(1500)
      }
      agentBus.on('interrupted', on)
      void hardInterruptAgent(old, { window: true, why: 'stop', chatId: 'c1' })
      await vi.advanceTimersByTimeAsync(3000)
      agentBus.off('interrupted', on)
      expect(heard).toEqual([expect.objectContaining({ chatId: 'c1', takingOver: false })])
      if (id) expect(state.procs.at(-1)!.alive).toBe(false)
      id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
      const run = state.procs.at(-1)!
      sendToAgent(id, 'why did you do that?')
      await vi.advanceTimersByTimeAsync(1500)
      run.host.event({ type: 'system', subtype: 'status', status: 'requesting' })
      sendToAgent(id, 'hello?')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(run.got.at(-1)).toMatch(/the person stopped your work, and that stands/)
      expect(run.got.at(-1)).not.toMatch(GO_ON)
    })
    it('a message that takes over while the run restarts is no stop', async () => {
      const heard: unknown[] = []
      const on = (p: unknown): void => void heard.push(p)
      const old = await inStep(window_)
      stopAgent(old, 'account changed')
      agentBus.on('interrupted', on)
      void hardInterruptAgent(old, { window: true, takingOver: true, why: 'cmd-enter', chatId: 'c1' })
      await vi.advanceTimersByTimeAsync(1000)
      agentBus.off('interrupted', on)
      expect(heard).toEqual([])
    })
    // 4 (B4) and 5 (B5).
    it.each([['its end is reported during the cut', 'Bash', true], ['a skill is open beside it', 'Skill', false], ['a file is read beside it', 'Read', false]] as const)('whose card it was: %s', async (_n, other, background) => {
      let open = true
      const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
      sendToAgent(id, 'Long work')
      await vi.advanceTimersByTimeAsync(3000)
      const { host } = state.procs[0]
      const tasks = (n: object[]): void => host.event({ type: 'system', subtype: 'background_tasks_changed', tasks: n })
      if (background) tasks([{ task_id: 'g' }])
      const calls = [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm run deploy' } }]
      host.event({ type: 'assistant', message: { id: 'm', content: background ? calls : [...calls, { type: 'tool_use', id: 'o1', name: other, input: { skill: 'review' } }] } })
      const close = (p: { closed?: string[] }): void => {
        open = false
        p.closed?.push('Bash')
        // Reported between the stop and the end of the turn.
        if (background) queueMicrotask(() => tasks([]))
      }
      setApprovalOpenProbe(() => open)
      agentBus.on('interrupted', close)
      sendToAgent(id, 'stop')
      await vi.advanceTimersByTimeAsync(3000)
      agentBus.off('interrupted', close)
      setApprovalOpenProbe(() => false)
      expect(last()).toMatch(other === 'Read' ? /Never started: npm run deploy/ : /that is not known: npm run deploy/)
    })
    // B (Q8): a sub-agent's card names the same chat and the same tool.
    it.each(['background', 'in the turn'])('a sub-agent waited for the yes (%s): the command that ran is not called "never started"', async (where) => {
      let open = true
      const close = (p: { closed?: string[] }): void => { open = false; p.closed?.push('Bash') }
      const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
      sendToAgent(id, 'Long work')
      await vi.advanceTimersByTimeAsync(3000)
      const { host } = state.procs[0]
      const bash = { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm run deploy' } }
      const agent = { type: 'tool_use', id: 'a1', name: 'Agent', input: { prompt: 'x' } }
      if (where === 'background') host.event({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'g' }] })
      host.event({ type: 'assistant', message: { id: 'm', content: where === 'background' ? [bash] : [bash, agent] } })
      host.event({ type: 'assistant', parent_tool_use_id: 'a1', message: { id: 'n', content: [{ type: 'tool_use', id: 's1', name: 'Bash', input: { command: 'rm x' } }] } })
      setApprovalOpenProbe(() => open)
      agentBus.on('interrupted', close)
      sendToAgent(id, 'stop')
      await vi.advanceTimersByTimeAsync(3000)
      agentBus.off('interrupted', close)
      setApprovalOpenProbe(() => false)
      expect(last()).toMatch(/May have gone through, that is not known: npm run deploy/)
      expect(last()).not.toContain('Never started')
      expect(quick()).toEqual(['Stopped, but a step that had already begun may still finish. I read your message now.'])
    })
    // R2: whoever closes the card says for which tool.
    it('the step that waited for a yes never started, once its card is closed', async () => {
      let open = true
      const close = (p: { closed?: string[] }): void => { open = false; p.closed?.push('mcp__cove-browser__mail_send') }
      setApprovalOpenProbe(() => open)
      agentBus.on('interrupted', close)
      const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
      sendToAgent(id, 'Mail it')
      await vi.advanceTimersByTimeAsync(3000)
      state.procs[0].host.event({ type: 'assistant', message: { id: 'm', content: [{ type: 'tool_use', id: 'x', name: 'mcp__cove-browser__mail_send', input: {} }] } })
      sendToAgent(id, 'stop')
      await vi.advanceTimersByTimeAsync(3000)
      agentBus.off('interrupted', close)
      setApprovalOpenProbe(() => false)
      expect(last()).toMatch(/Never started: [^.]*mail_send[\s\S]*It was taken back, and they did not say yes/)
      expect(quick()).toEqual(['Stopped what I was doing. I read your message now.'])
    })
    it('a question to the person was open: the stop is no yes to it', async () => {
      const id = await inStep(window_)
      setApprovalOpenProbe(() => true)
      sendToAgent(id, 'stop')
      await vi.advanceTimersByTimeAsync(3000)
      setApprovalOpenProbe(() => false)
      expect(last()).toMatch(/A question to them is still open, and they did not say yes\. A stop is never a yes/)
    })
    // Finding 8.
    it('a typed stop is heard like the Stop button, once, before the turn ends; no other message is', async () => {
      const heard: unknown[] = []
      const on = (p: unknown): void => void heard.push([p, state.ended])
      agentBus.on('interrupted', on)
      state.side = 'ORDER'
      const id = await inStep(window_)
      sendToAgent(id, 'stop #720')
      await vi.advanceTimersByTimeAsync(3000)
      expect([heard, state.ended]).toEqual([[], 0])
      sendToAgent(id, 'stop')
      await vi.advanceTimersByTimeAsync(3000)
      agentBus.off('interrupted', on)
      expect(heard).toEqual([[{ chatId: 'c1', takingOver: false, typed: true, closed: [] }, 0]])
    })
    it.each(['stop', 'i sad stop', 'STOP it now!!'])('"%s" ends the turn at once and is answered next', async (text) => {
      state.side = 'ORDER'
      const id = await inStep(window_)
      sendToAgent(id, interjectionNote('claude') + text)
      await vi.advanceTimersByTimeAsync(500)
      expect(state.ended).toBe(1)
      expect(quick()).toEqual(['Stopped what I was doing. I read your message now.'])
      await vi.advanceTimersByTimeAsync(3000)
      expect(state.procs[0].got.at(-1)).toMatch(/They said stop, so Superagent ended your turn[\s\S]*Ended in the middle, not finished: swift test[\s\S]*what still runs\.\]\n\n/)
      expect(state.procs[0].got.at(-1)!.endsWith(text)).toBe(true)
      expect(quick()).toHaveLength(1)
    })
    it.each(['claude', 'codex'] as const)('a CLI that cannot end only its turn: the run ends, and the next one reads it (%s)', async (provider) => {
      setResendWithoutWindow(async (chatId, text) => sendToAgent(startAgent(null, { chatId, provider }), text, [], { from: 'desktop', announced: true }))
      state.ends = false
      const id = await inStep(null, { provider })
      sendToAgent(id, 'stop', [], { from: 'ios' })
      await vi.advanceTimersByTimeAsync(20_000)
      expect(state.procs.slice(1).flatMap((p) => p.got).filter((t) => /They said stop[\s\S]*\n\nstop$/.test(t))).toHaveLength(1)
      expect(state.procs[0].alive).toBe(false)
    })
    it('an order that names what to stop is no stop of the turn', async () => {
      state.side = 'ORDER'
      const id = await inStep(window_)
      sendToAgent(id, 'stop the deploy')
      await vi.advanceTimersByTimeAsync(3000)
      expect(state.ended).toBe(0)
      expect(quick()).toHaveLength(1)
    })
    it('the person goes in ahead of the notices that wait: mid-turn, held, and for the next run', async () => {
      state.side = null
      const news = { from: 'desktop', source: 'superagent' } as const
      const id = await inStep(window_)
      sendToAgent(id, 'NOTICE 1', [], news)
      sendToAgent(id, 'NOTICE 2', [], news)
      const before = state.procs[0].got.length
      sendToAgent(id, 'why no answer')
      await vi.advanceTimersByTimeAsync(1000)
      expect(state.procs[0].got.slice(before).map((t) => t.split('\n\n').at(-1))).toEqual(['why no answer', 'NOTICE 1', 'NOTICE 2'])
      // Ended for it: what goes in next has the person first too.
      void endStep(id, { why: 'answer-button', background: 1 })
      await vi.advanceTimersByTimeAsync(6000)
      const next = got().slice(got().lastIndexOf('why no answer'))
      expect(next).toMatch(/NOTICE 1[\s\S]*NOTICE 2/)
    })
  })
  it('a press on a choice, a notice and an agent’s chat get none', async () => {
    const id = await inStep(window_)
    sendToAgent(id, 'Yes', [], { from: 'ios', standalone: true })
    sendToAgent(id, 'NOTICE', [], { from: 'ios', source: 'superagent' })
    await vi.advanceTimersByTimeAsync(3000)
    state.main = false
    sendToAgent(id, 'cloudflare?')
    await vi.advanceTimersByTimeAsync(3000)
    expect(quick()).toEqual([])
  })
  it('with no window on the chat its step gives way after 8 s too', async () => {
    state.side = 'ORDER'
    const id = await inStep(null)
    sendToAgent(id, 'delete the closed agents', [], { from: 'ios' })
    await vi.advanceTimersByTimeAsync(7000)
    expect(state.asked).toEqual([])
    await vi.advanceTimersByTimeAsync(2000)
    expect(state.asked).toEqual(['tu'])
  })
  it('a step ended for the message while the reply is looked for: the next run answers, once', async () => {
    const id = await inStep(window_)
    let say = (_: string): void => undefined
    state.side = null
    const slow = new Promise<string>((r) => (say = r))
    state.side = slow as unknown as string
    sendToAgent(id, 'cloudflare?')
    void state.handlers.get('agent:end-step')?.({}, id, { why: '30s-rule', tool: 'Bash', background: 1, step: 'swift test' })
    await vi.advanceTimersByTimeAsync(1000)
    say('ANSWER\nNo.')
    await vi.advanceTimersByTimeAsync(5000)
    expect(quick()).toEqual([])
    expect(state.ended).toBe(1)
  })

  const said = (): string[] => state.procs.slice(1).flatMap((p) => p.got)
  const phase = (): { inTurn: boolean } | null => state.handlers.get('agent:phase')!({}, 'c1') as never

  // Review of f8f8c98e, major 1: their conversation went to Anthropic, and Claude spoke in their name.
  it.each([{ provider: 'codex' }, { provider: 'antigravity' }, { model: 'apple:on-device' }] as const)(
    'a Conductor that is not a Claude on this Mac is asked nothing, and nobody speaks for it (%o)',
    async (as) => {
      state.leanSays = 'ANSWER\nClaude speaking for you.'
      const id = await inStep(window_, as)
      sendToAgent(id, 'cloudflare?')
      await vi.advanceTimersByTimeAsync(40_000)
      expect([state.lean, state.sideAsked, quick()]).toEqual([[], [], []])
      expect(state.procs[0].got).toHaveLength(2)
    }
  )
  // Major 2.
  it.each([
    ['a window open', true],
    ['no window', false]
  ])('answered on the side, then the run is taken over: the next run knows, %s', async (_n, open) => {
    const owner = open ? window_ : null
    setResendWithoutWindow(async (chatId, text) => sendToAgent(startAgent(null, { chatId, provider: 'claude' }), text, [], { from: 'desktop', announced: true }))
    const id = await inStep(owner)
    sendToAgent(id, 'cloudflare?')
    await vi.advanceTimersByTimeAsync(2000)
    expect(quick()).toEqual(open ? ['No.'] : [])
    void hardInterruptAgent(id, { takingOver: true, window: open })
    await vi.advanceTimersByTimeAsync(1500)
    if (open) startAgent(window_, { chatId: 'c1', provider: 'claude' })
    await vi.advanceTimersByTimeAsync(20_000)
    const about = said().filter((t) => t.includes('cloudflare?'))
    expect(about).toHaveLength(1)
    expect(about[0]).toMatch(/already showed them this quick reply in your name: "No\."[\s\S]*cloudflare\?/)
    expect(about[0].slice(about[0].lastIndexOf('[Sent before'))).not.toMatch(/not answered yet/)
  })
  it('answered on the side, then only its step is ended: the turn after it knows', async () => {
    const id = await inStep(window_)
    sendToAgent(id, 'cloudflare?')
    await vi.advanceTimersByTimeAsync(2000)
    const before = state.procs[0].got.length
    void endStep(id, { why: 'answer-button', tool: 'Bash', background: 1, step: 'swift test' })
    await vi.advanceTimersByTimeAsync(10_000)
    const after = state.procs[0].got.slice(before).filter((t) => t.includes('cloudflare?'))
    expect(after).toHaveLength(1)
    expect(after[0]).toMatch(/already showed them this quick reply/)
    expect(after[0].slice(after[0].lastIndexOf('[Sent before'))).not.toMatch(/not answered yet/)
  })
  // Major 3.
  it('a picture or a file is not seen on the side: no quick reply; a quoted message is passed along', async () => {
    const id = await inStep(window_)
    sendToAgent(id, 'what is wrong here?', [{ mediaType: 'image/png', data: 'aGk=' }])
    sendToAgent(id, 'and here?\n\nAttached files:\n/tmp/a.pdf')
    await vi.advanceTimersByTimeAsync(12_000)
    expect([state.lean, state.sideAsked, quick()]).toEqual([[], [], []])
    // It has looked at them now (until then nothing is answered on the side, see below).
    state.procs[0].host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu' }] } })
    sendToAgent(id, 'why that?', [], { from: 'desktop', replyTo: { role: 'assistant', text: 'Netlify it is.' } })
    await vi.advanceTimersByTimeAsync(2000)
    expect(state.sideAsked).toHaveLength(1)
    expect(state.sideAsked[0]).toMatch(/Replying to your earlier message:\n> "Netlify it is\."\n\nwhy that\?$/)
  })
  // Minor 1.
  it('a message that begins the turn costs nothing, unless that turn begins by making room', async () => {
    const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
    state.leanSays = 'ANSWER\nNo.'
    sendToAgent(id, 'cloudflare?')
    await vi.advanceTimersByTimeAsync(10_000)
    expect([state.lean, state.sideAsked]).toEqual([[], []])
    state.procs[0].host.event({ type: 'system', subtype: 'status', status: 'compacting' })
    await vi.advanceTimersByTimeAsync(2000)
    expect([state.lean.length, state.sideAsked.length, quick()]).toEqual([1, 0, ['No.']])
  })
  // Minor 2.
  it('the process dies while the message is taken back: it goes to the next run, once, with what was said', async () => {
    setResendWithoutWindow(async (chatId, text) => sendToAgent(startAgent(null, { chatId, provider: 'claude' }), text, [], { from: 'desktop', announced: true }))
    const id = await inStep(window_)
    state.onTake = (p) => void (p.alive = false)
    sendToAgent(id, 'cloudflare?')
    await vi.advanceTimersByTimeAsync(2000)
    state.onTake = null
    stopAgent(id, 'e2e: gone')
    await vi.advanceTimersByTimeAsync(20_000)
    const about = said().filter((t) => t.includes('cloudflare?'))
    expect(about).toHaveLength(1)
    expect(about[0]).toMatch(/already showed them this quick reply/)
  })
  it('the turn ends while the message is taken back: it begins the next one, and the chat works', async () => {
    const id = await inStep(window_)
    state.onTake = (p) => p.host.event({ type: 'result', subtype: 'success' })
    sendToAgent(id, 'cloudflare?')
    await vi.advanceTimersByTimeAsync(2000)
    expect(phase()?.inTurn).toBe(true)
    expect(state.procs[0].got.at(-1)).toMatch(/reply exactly \[quiet\][\s\S]*cloudflare\?$/)
  })
  // Minor 3.
  it('a run that is being replaced does not speak for the next one', async () => {
    const id = await inStep(window_)
    void hardInterruptAgent(id, { takingOver: true, window: true })
    await vi.advanceTimersByTimeAsync(100)
    expect(phase()).toBeNull()
  })
  // Re-review of aa267f3c, the major: "stop the deploy", then "what is running?".
  it('an order sent before an answered question keeps its place: the event names the question, and the order still gets its words', async () => {
    const id = await inStep(window_)
    state.side = 'ORDER'
    sendToAgent(id, 'stop the deploy', [], { from: 'desktop', localId: 'u-order' })
    await vi.advanceTimersByTimeAsync(2000)
    state.side = 'ANSWER\nNo.'
    sendToAgent(id, 'cloudflare?', [], { from: 'desktop', localId: 'u-question' })
    await vi.advanceTimersByTimeAsync(2000)
    const about = sent.flatMap(([, e]) => ((e as { superagent_quick?: string })?.superagent_quick ? [e as Record<string, unknown>] : []))
    expect(about.map((e) => [e.superagent_quick, e.superagent_quick_for])).toEqual([['order', 'u-order'], ['answer', 'u-question']])
    const { host } = state.procs[0]
    host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu' }] } })
    const words = { type: 'assistant', narration_block_indexes: [0], message: { id: 'm2', content: [{ type: 'thinking', thinking: 'The deploy is stopped.' }] } }
    host.event(words)
    expect(answersPerson(words)).toBe(true)
  })
  // Minor 1.
  it('a question behind a picture nobody has looked at gets no quick reply; once the agent has it, it does', async () => {
    const id = await inStep(window_)
    sendToAgent(id, 'look', [{ mediaType: 'image/png', data: 'aGk=' }])
    sendToAgent(id, 'what is wrong here?')
    await vi.advanceTimersByTimeAsync(12_000)
    expect([state.lean, state.sideAsked, quick()]).toEqual([[], [], []])
    const { host } = state.procs[0]
    host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu' }] } })
    host.event({ type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', id: 'tu2', name: 'Bash', input: { command: 'swift test' } }] } })
    sendToAgent(id, 'and cloudflare?')
    await vi.advanceTimersByTimeAsync(3000)
    expect(quick()).toEqual(['No.'])
  })
  // Minor 3.
  it('a question that began the turn, some steps, then making room: answered on the side', async () => {
    const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
    state.leanSays = 'ANSWER\nNo.'
    sendToAgent(id, 'cloudflare?')
    const { host } = state.procs[0]
    host.event({ type: 'assistant', message: { id: 'm', content: [{ type: 'tool_use', id: 'tu', name: 'Bash', input: { command: 'ls' } }] } })
    await vi.advanceTimersByTimeAsync(45_000)
    host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu' }] } })
    expect(quick()).toEqual([])
    host.event({ type: 'system', subtype: 'status', status: 'compacting' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(quick()).toEqual(['No.'])
  })
  // Minor 4.
  it('told "got it" and not begun: kept for a restart until the agent takes it up; an answered question is not', async () => {
    const { promisedOf } = await import('./agent')
    const id = await inStep(window_)
    state.side = 'ORDER'
    sendToAgent(id, interjectionNote('claude') + 'stop the deploy')
    await vi.advanceTimersByTimeAsync(2000)
    state.side = 'ANSWER\nNo.'
    sendToAgent(id, 'cloudflare?')
    await vi.advanceTimersByTimeAsync(2000)
    expect(promisedOf('c1')).toEqual(['stop the deploy'])
    const { host } = state.procs[0]
    host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu' }] } })
    host.event({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'Stopping it.' }] } })
    expect(promisedOf('c1')).toEqual([])
  })

  /** 2026-12-28, "The agent is hanging again": four messages waited three minutes behind a compaction. */
  describe('making room', () => {
    const said: string[] = []
    const bus: string[] = []
    const on = {
      'waits-for-room': (p: { text: string }): void => void said.push(p.text),
      compacting: (): void => void bus.push('compacting')
    }
    beforeEach(() => {
      said.length = bus.length = state.limits.length = state.heldOut.length = 0
      state.onInterrupt = null
      for (const [k, f] of Object.entries(on)) agentBus.on(k, f)
    })
    afterEach(() => {
      state.onInterrupt = null
      for (const [k, f] of Object.entries(on)) agentBus.off(k, f)
    })
    const compacting = (): void => state.procs[0].host.event({ type: 'system', subtype: 'status', status: 'compacting' })
    const answerWith = (tokens: number): void => {
      const { host } = state.procs[0]
      host.event({ type: 'assistant', message: { id: `m${tokens}`, content: [{ type: 'text', text: 'Yes.' }], usage: { input_tokens: 5, cache_read_input_tokens: tokens } } })
      host.event({ type: 'result', subtype: 'success', result: 'Yes.', modelUsage: { a: { contextWindow: 1_000_000 }, b: { contextWindow: 200_000 } } })
    }
    /** As the CLI does with an interrupted /compact: its turn ends with an error, the conversation stays. */
    const cancels = (p: Proc): void => {
      p.host.event({ type: 'system', subtype: 'status', status: null })
      p.host.event({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Compaction canceled.' })
    }
    const long = async (tokens: number): Promise<string> => {
      const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
      state.procs[0].host.event({ type: 'system', subtype: 'init', session_id: 's' })
      sendToAgent(id, 'hello')
      // A first message is held for a second: answered before that, it would wait for ever.
      await vi.advanceTimersByTimeAsync(1100)
      answerWith(tokens)
      await vi.advanceTimersByTimeAsync(100)
      return id
    }
    const compacts = (): number => state.procs[0].got.filter((t) => t === '/compact').length

    // The independent review of 4fc1f0df + c7b65a3f (2026-12-28): its probes, as tests.
    describe('the review', () => {
      const all = (): number => state.procs.reduce((n, p) => n + p.got.filter((t) => t === '/compact').length, 0)
      /** Ten seconds a step is enough: the pass runs every five in the app. */
      const pass = async (ms: number, each?: () => Promise<void>): Promise<void> => {
        for (let t = 0; t < ms; t += 5000) {
          await vi.advanceTimersByTimeAsync(5000)
          const before = all()
          tidyPass()
          if (all() > before) await each?.()
        }
      }
      const host = (): SessionHost => state.procs.at(-1)!.host
      const FAILS: [string, Record<string, unknown>][] = [
        ['a failed status and an empty success', { type: 'result', subtype: 'success', is_error: false, result: '' }],
        ['an error result', { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Error during compaction: overloaded' }],
        ['a success that says "Not compacted"', { type: 'result', subtype: 'success', is_error: false, result: 'Not compacted' }],
        ['a network error', { type: 'result', subtype: 'success', is_error: true, result: 'API Error: Connection error.' }]
      ]
      it.each(FAILS)('one that makes no room is not started again and again: %s', async (_n, res) => {
        await long(180_000)
        const at: number[] = []
        const fails = async (): Promise<void> => {
          at.push(Date.now())
          host().event({ type: 'system', subtype: 'status', status: 'compacting' })
          await vi.advanceTimersByTimeAsync(2000)
          host().event({ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'x' })
          host().event({ ...res })
        }
        await vi.advanceTimersByTimeAsync(200_000)
        await pass(3 * 3_600_000, fails)
        // Three tries in three hours, five and then fifteen minutes apart; no process was started again for it.
        expect([all(), state.procs.length]).toEqual([3, 1])
        expect(at[1] - at[0]).toBeGreaterThanOrEqual(5 * 60_000)
        expect(at[2] - at[1]).toBeGreaterThanOrEqual(15 * 60_000)
        expect(sent.some(([, e]) => (e as { subtype?: string })?.subtype === 'model_recovery')).toBe(false)
        // A turn has ended since: one more.
        sendToAgent(state.procs.length ? findSessionByChat('c1')!.id : '', 'hi')
        answerWith(180_000)
        await pass(30 * 60_000, fails)
        expect(all()).toBe(4)
        // It works again: the count starts over.
        sendToAgent(findSessionByChat('c1')!.id, 'hi')
        answerWith(180_000)
        await pass(40 * 60_000, async () => {
          host().event({ type: 'system', subtype: 'compact_boundary', compact_metadata: { post_tokens: 30_000 } })
          host().event({ type: 'result', subtype: 'success', result: '' })
        })
        expect(all()).toBe(5)
        expect(state.details.filter((d) => d.startsWith('tidy-over')).at(-1)).toContain('made room')
      })
      it('one that ends with a boundary and no room made counts as failed', async () => {
        await long(180_000)
        await vi.advanceTimersByTimeAsync(200_000)
        await pass(2 * 3_600_000, async () => {
          host().event({ type: 'system', subtype: 'compact_boundary', compact_metadata: { post_tokens: 180_000 } })
          host().event({ type: 'result', subtype: 'success', result: '' })
        })
        expect(all()).toBe(3)
      })
      it('its process dies: the compaction is not sent again, and what was sent behind it is, once', async () => {
        const id = await long(215_000)
        await vi.advanceTimersByTimeAsync(200_000)
        tidyPass()
        compacting()
        sendToAgent(id, 'cloudflare?')
        state.procs[0].alive = false
        state.procs[0].host.exit(1)
        await vi.advanceTimersByTimeAsync(60_000)
        expect([all(), state.procs.length, count('cloudflare?')]).toEqual([1, 2, 1])
      })
      it('its process dies after it was asked to end: the message goes on once, and its turn is its own', async () => {
        const id = await long(180_000)
        await vi.advanceTimersByTimeAsync(200_000)
        tidyPass()
        compacting()
        sendToAgent(id, 'cloudflare?')
        state.procs[0].alive = false
        state.procs[0].host.exit(1)
        await vi.advanceTimersByTimeAsync(10_000)
        expect([all(), state.procs.length, count('cloudflare?')]).toEqual([1, 2, 1])
        // A limit in that turn is the message's, and is acted on.
        host().event({ type: 'result', subtype: 'success', is_error: true, result: 'usage limit', limit: true })
        expect(state.limits).toHaveLength(1)
      })
      it('Stop during it: not again for five minutes', async () => {
        const id = await long(180_000)
        await vi.advanceTimersByTimeAsync(200_000)
        tidyPass()
        compacting()
        state.onInterrupt = (p) => void setTimeout(() => cancels(p), 100)
        interruptAgent(id)
        await pass(4 * 60_000)
        expect(all()).toBe(1)
      })
      it('a limit in it: noted, and nothing is ever sent again', async () => {
        const resent: string[] = []
        setResendWithoutWindow(async (_c, text) => (resent.push(text), true))
        const id = await long(125_000)
        sendToAgent(id, 'first')
        sendToAgent(id, 'RELEASE THE BETA')
        answerWith(180_000)
        await vi.advanceTimersByTimeAsync(200_000)
        tidyPass()
        compacting()
        const before = sent.length
        host().event({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: "You've hit your 5-hour limit" }] } })
        host().event({ type: 'result', subtype: 'success', is_error: true, result: 'usage limit', limit: true })
        await vi.advanceTimersByTimeAsync(60_000)
        expect([state.limits, resent, state.heldOut]).toEqual([[], [], ['claude:login']])
        expect(JSON.stringify(sent.slice(before))).not.toMatch(/RELEASE|hit your|usage limit/)
      })
      it.each([
        ['the interrupt gets lost', false],
        ['the CLI ends it after all', true]
      ])('a message just before it reports itself: %s', async (_n, ends) => {
        const id = await long(180_000)
        await vi.advanceTimersByTimeAsync(200_000)
        tidyPass()
        state.leanSays = 'ANSWER\nNo.'
        sendToAgent(id, 'cloudflare?', [], { from: 'ios' })
        await vi.advanceTimersByTimeAsync(1500)
        compacting()
        if (ends) cancels(state.procs[0])
        await vi.advanceTimersByTimeAsync(4000)
        expect([quick(), said.length]).toEqual(ends ? [[], 0] : [['No.'], 1])
        expect(state.procs[0].got.filter((t) => t.includes('cloudflare?')).length - state.took.length).toBe(1)
      })
      it('ended for a message, and the turn after it makes room by itself: that is answered on the side too', async () => {
        const id = await long(180_000)
        await vi.advanceTimersByTimeAsync(200_000)
        tidyPass()
        compacting()
        state.leanSays = 'ANSWER\nNo.'
        state.onInterrupt = (p) => void setTimeout(() => cancels(p), 300)
        sendToAgent(id, 'cloudflare?', [], { from: 'ios' })
        await vi.advanceTimersByTimeAsync(5000)
        expect(quick()).toEqual([])
        compacting()
        await vi.advanceTimersByTimeAsync(2000)
        expect(quick()).toEqual(['No.'])
      })
      it('a picture during one the CLI does not end: the chat says that it waits', async () => {
        const id = await long(180_000)
        await vi.advanceTimersByTimeAsync(200_000)
        tidyPass()
        compacting()
        sendToAgent(id, 'look', [{ mediaType: 'image/png', data: 'aGk=' }], { from: 'ios' })
        await vi.advanceTimersByTimeAsync(2000)
        expect(said).toEqual([])
        await vi.advanceTimersByTimeAsync(2000)
        expect(said).toHaveLength(1)
        expect(said[0]).toContain('your message is next')
      })
      it('an ordinary chat gets no notice', async () => {
        state.main = false
        const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
        sendToAgent(id, 'fix it', [], { from: 'ios' })
        compacting()
        await vi.advanceTimersByTimeAsync(10_000)
        expect(said).toEqual([])
      })
      it.each([
        [180_000, 0],
        [215_000, 1]
      ])('while agents report it waits a minute, unless it is nearly full: %i tokens', async (tokens, soon) => {
        const id = await long(tokens)
        await vi.advanceTimersByTimeAsync(200_000)
        for (let i = 0; i < 4; i++) {
          sendToAgent(id, `[Superagent] #${i} finished`, [], { from: 'desktop', source: 'superagent', standalone: true })
          answerWith(tokens)
          await pass(40_000)
        }
        expect(all()).toBe(soon)
        await pass(30_000)
        expect(all()).toBe(1)
      })
    })

    it('done by itself between two turns once the person is quiet, bare, and only when it got long', async () => {
      await long(125_000)
      await vi.advanceTimersByTimeAsync(600_000)
      tidyPass()
      expect(compacts()).toBe(0)
      killAllAgents()
      state.procs.length = 0
      await long(180_000)
      await vi.advanceTimersByTimeAsync(170_000)
      tidyPass()
      expect(compacts()).toBe(0)
      await vi.advanceTimersByTimeAsync(15_000)
      tidyPass()
      tidyPass()
      expect(compacts()).toBe(1)
      // The room it made is known: not again.
      compacting()
      state.procs[0].host.event({ type: 'system', subtype: 'compact_boundary', compact_metadata: { pre_tokens: 180_000, post_tokens: 30_000 } })
      state.procs[0].host.event({ type: 'result', subtype: 'success', result: '' })
      await vi.advanceTimersByTimeAsync(600_000)
      tidyPass()
      expect(compacts()).toBe(1)
      expect(bus).toEqual(['compacting'])
    })

    /** What decides how much the next state block says (conductor-tools.ts); 2026-12-31, "compacts too often". */
    describe('what its conversation still holds is said', () => {
      const heard: string[] = []
      const hear = ['compacting-ends', 'all-read', 'unread', 'started'].map((k) => [k, (p: { resume?: string }): void => void heard.push(k === 'started' ? `started ${p.resume ?? '-'}` : k)] as const)
      beforeEach(() => {
        heard.length = 0
        if (!state.handlers.has('agent:stop')) registerAgentIpc()
        for (const [k, f] of hear) agentBus.on(k, f)
      })
      afterEach(() => {
        for (const [k, f] of hear) agentBus.off(k, f)
      })
      it('a turn that ends well with nothing waiting has read everything; one that fails does not', async () => {
        const id = await long(180_000)
        expect(heard).toEqual(['started -', 'compacting-ends', 'all-read'])
        heard.length = 0
        sendToAgent(id, 'and this')
        await vi.advanceTimersByTimeAsync(1100)
        state.procs[0].host.event({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'x' })
        expect(heard).not.toContain('all-read')
      })
      it('our own /compact that made no room only says so', async () => {
        await long(180_000)
        await vi.advanceTimersByTimeAsync(200_000)
        tidyPass()
        expect(compacts()).toBe(1)
        heard.length = 0
        compacting()
        cancels(state.procs[0])
        expect(heard).toEqual(['compacting-ends'])
      })
      it('a message that waits when the turn ends is not read yet', async () => {
        const id = await long(180_000)
        sendToAgent(id, 'one')
        await vi.advanceTimersByTimeAsync(1100)
        sendToAgent(id, 'two')
        heard.length = 0
        state.procs[0].host.event({ type: 'result', subtype: 'success', result: 'Yes.' })
        expect(heard).not.toContain('all-read')
      })
      it('the message a compaction gives way to hears of it before its state block is made', async () => {
        const id = await long(180_000)
        await vi.advanceTimersByTimeAsync(200_000)
        tidyPass()
        compacting()
        heard.length = 0
        setTurnPrefixProbe(() => (heard.push('block'), ''))
        sendToAgent(id, 'cloudflare?', [], { from: 'ios' })
        setTurnPrefixProbe(() => '')
        expect(heard.slice(0, 2)).toEqual(['compacting-ends', 'block'])
      })
      describe('put to sleep in the middle of it, a message comes, and it fails', () => {
        const resent: string[] = []
        beforeEach(() => {
          resent.length = 0
          setResendWithoutWindow(async (_c, text) => (resent.push(text), true))
        })
        const asleep = async (): Promise<string> => {
          const id = await long(215_000)
          await vi.advanceTimersByTimeAsync(200_000)
          tidyPass()
          compacting()
          state.handlers.get('agent:stop')!({}, id, 'chat off screen, asleep: idle 2 min')
          return id
        }
        const fails = (): void => state.procs[0].host.event({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Not compacted' })
        const times = (): number => state.procs.flatMap((p) => p.got).filter((t) => t.includes('DO THIS')).length - state.took.length
        const ways: [string, (id: string) => boolean][] = [
          ['the phone', (id) => sendToAgent(id, 'DO THIS', [], { from: 'ios' })],
          ['an agent', (id) => sendToAgent(id, '[Superagent] #1 finished: DO THIS', [], { from: 'desktop', source: 'superagent', standalone: true })],
          ['a silent notice', (id) => sendToAgent(id, 'DO THIS', [], { from: 'desktop', silent: true })],
          ['the Mac, back on the chat', (id) => {
            expect(state.handlers.get('agent:start')!({ sender: window_ }, { chatId: 'c1', provider: 'claude' })).toBe(id)
            return sendToAgent(id, 'DO THIS')
          }]
        ]
        it.each(ways)('from %s: the same run reads it, once', async (_n, send) => {
          const id = await asleep()
          expect(send(id)).toBe(true)
          await vi.advanceTimersByTimeAsync(1500)
          fails()
          await vi.advanceTimersByTimeAsync(1000)
          expect(findSessionByChat('c1')?.id).toBe(id)
          state.procs[0].host.event({ type: 'system', subtype: 'status', status: 'requesting' })
          await vi.advanceTimersByTimeAsync(20_000)
          expect(findSessionByChat('c1')?.id).toBe(id)
          answerWith(100_000)
          await vi.advanceTimersByTimeAsync(20_000)
          expect([times(), resent, state.procs.length]).toEqual([1, [], 1])
        })
        it.each(ways.slice(0, 2))('from %s, and no turn begins: a new run gets it, once', async (_n, send) => {
          const id = await asleep()
          send(id)
          await vi.advanceTimersByTimeAsync(1500)
          fails()
          await vi.advanceTimersByTimeAsync(60_000)
          expect(findSessionByChat('c1')).toBeFalsy()
          expect(resent).toHaveLength(1)
          expect(resent[0].split('DO THIS')).toHaveLength(2)
        })
        it('and a Stop of the person: nobody gets it', async () => {
          const id = await asleep()
          sendToAgent(id, 'DO THIS', [], { from: 'ios' })
          await vi.advanceTimersByTimeAsync(1500)
          await Promise.all([hardInterruptAgent(id), vi.advanceTimersByTimeAsync(60_000)])
          expect(resent).toEqual([])
        })
      })
      it('a run that dies at every start, paused or stopped between two tries, has read nothing', async () => {
        for (const stop of [false, true]) {
          killAllAgents()
          state.procs.length = 0
          const id = startAgent(window_, { chatId: 'c1', provider: 'claude', resumeSessionId: 's1' } as never)
          sendToAgent(id, 'NEVER READ')
          await vi.advanceTimersByTimeAsync(1100)
          heard.length = 0
          for (let i = 0; i < (stop ? 1 : 14); i++) {
            state.procs.at(-1)!.host.exit(1, 'boom')
            await vi.advanceTimersByTimeAsync(stop ? 100 : 31_000)
          }
          if (stop) interruptAgent(id)
          await vi.advanceTimersByTimeAsync(60_000)
          // Its made-up end of the turn was there.
          expect(heard).toContain('compacting-ends')
          expect(heard).not.toContain('all-read')
        }
      })
      it('a conversation that is gone: the first message has the whole state in the new one', async () => {
        const n = { whole: 0 }
        state.resumable = true
        setTurnPrefixProbe((_c, message) => (message ? '[CHANGES]' : (n.whole++, '[WHOLE]')))
        const id = startAgent(window_, { chatId: 'c1', provider: 'claude', resumeSessionId: 's1' } as never)
        sendToAgent(id, 'FIRST')
        await vi.advanceTimersByTimeAsync(1100)
        state.procs[0].host.exit(1, 'No conversation found with session ID: s1')
        await vi.advanceTimersByTimeAsync(5000)
        setTurnPrefixProbe(() => '')
        state.resumable = false
        expect(state.procs).toHaveLength(2)
        const got = state.procs[1].got.filter((t) => t.includes('FIRST'))
        expect([got.length, n.whole]).toEqual([1, 1])
        expect(got[0]).toMatch(/^\[WHOLE\][\s\S]*\[CHANGES\][\s\S]*FIRST/)
      })
      it('put to sleep in the middle of it: it ends first, then the agent stops', async () => {
        const id = await long(180_000)
        await vi.advanceTimersByTimeAsync(200_000)
        tidyPass()
        compacting()
        state.handlers.get('agent:stop')!({}, id, 'chat off screen, asleep: idle 2 min')
        expect(findSessionByChat('c1')?.id).toBe(id)
        state.procs[0].host.event({ type: 'system', subtype: 'compact_boundary', compact_metadata: { post_tokens: 30_000 } })
        state.procs[0].host.event({ type: 'result', subtype: 'success', result: '' })
        await vi.advanceTimersByTimeAsync(100)
        expect(findSessionByChat('c1')).toBeFalsy()
        expect(state.details.filter((d) => d.startsWith('tidy-over')).at(-1)).toContain('made room')
      })
    })

    it('never in a turn, never in a chat that is no Conductor', async () => {
      const id = await long(180_000)
      sendToAgent(id, '[Superagent] news', [], { from: 'desktop', source: 'superagent', standalone: true })
      await vi.advanceTimersByTimeAsync(600_000)
      tidyPass()
      expect(compacts()).toBe(0)
      answerWith(180_000)
      state.main = false
      await vi.advanceTimersByTimeAsync(600_000)
      tidyPass()
      expect(compacts()).toBe(0)
    })

    it('gives way to the person: ended at once, their messages read in order, once each, nothing on the side', async () => {
      const id = await long(180_000)
      await vi.advanceTimersByTimeAsync(200_000)
      tidyPass()
      compacting()
      let ended = 0
      state.onInterrupt = (p) => {
        ended++
        setTimeout(() => cancels(p), 300)
      }
      for (const t of ['ALPHA', 'BRAVO', 'CHARLIE']) {
        sendToAgent(id, t, [], { from: 'ios' })
        await vi.advanceTimersByTimeAsync(50)
      }
      await vi.advanceTimersByTimeAsync(5000)
      expect(ended).toBe(1)
      expect(state.procs).toHaveLength(1)
      expect(state.procs[0].got.join('\n').match(/ALPHA|BRAVO|CHARLIE/g)).toEqual(['ALPHA', 'BRAVO', 'CHARLIE'])
      expect([state.lean, quick(), said]).toEqual([[], [], []])
      // Not again in the same breath.
      answerWith(180_000)
      await vi.advanceTimersByTimeAsync(200_000)
      tidyPass()
      expect(compacts()).toBe(1)
    })

    it('the CLI does not end it: the quick reply answers within seconds after all', async () => {
      const id = await long(180_000)
      await vi.advanceTimersByTimeAsync(200_000)
      tidyPass()
      compacting()
      state.leanSays = 'ANSWER\nNo.'
      sendToAgent(id, 'cloudflare?', [], { from: 'ios' })
      await vi.advanceTimersByTimeAsync(6000)
      expect(quick()).toEqual(['No.'])
    })

    it('one that cannot wait goes on, and the chat says so once, with the time', async () => {
      const id = await long(215_000)
      await vi.advanceTimersByTimeAsync(50_000)
      tidyPass()
      expect(compacts()).toBe(1)
      compacting()
      let ended = 0
      state.onInterrupt = () => void ended++
      sendToAgent(id, 'one', [], { from: 'ios' })
      sendToAgent(id, 'two', [], { from: 'ios' })
      expect(ended).toBe(0)
      expect(said).toHaveLength(1)
      expect(said[0]).toMatch(/^Tidying up its memory, your message is next\. This takes one to three minutes \(since \d/)
    })

    it('19:13 on 28 Dec: behind a picture, in a compaction of the CLI: said, answered on the side, all read once', async () => {
      const id = startAgent(window_, { chatId: 'c1', provider: 'claude' })
      const { host } = state.procs[0]
      sendToAgent(id, 'the name is not filled in', [{ mediaType: 'image/png', data: 'aGk=' }], { from: 'ios' })
      host.event({ type: 'assistant', message: { id: 'm', content: [{ type: 'tool_use', id: 'tu', name: 'Bash', input: { command: 'ls' } }] } })
      host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu' }] } })
      compacting()
      expect(said).toHaveLength(1)
      state.leanSays = 'ORDER'
      sendToAgent(id, 'Answer me', [], { from: 'ios' })
      await vi.advanceTimersByTimeAsync(3000)
      expect(state.lean[0]).toMatch(/carries a picture or a file you cannot see/)
      expect(quick()).toHaveLength(1)
      expect(said).toHaveLength(1)
      host.event({ type: 'system', subtype: 'compact_boundary', compact_metadata: { pre_tokens: 364_000, post_tokens: 62_000 } })
      // Taken back and sent again with what was said: one copy is left to read.
      const copies = state.procs[0].got.filter((t) => t.includes('Answer me') && !t.includes('This is about their message'))
      expect(copies.length - state.took.length).toBe(1)
    })
  })
})

/**
 * Every way to stop, in everything a chat can be doing, with everything that can come after (four reviews found one
 * missing case each, 2026-12-31). Two rules, in every row: work from before the stop never runs again, and what the
 * person writes after it is read once, or the chat says why not.
 */
describe('a stop, whatever the chat was doing and whatever comes next', () => {
  const STOPS = ['button', 'dot', 'phone', 'typed on the Mac', 'typed on the phone'] as const
  const DOING = ['a turn', 'the restart is due', 'the run is starting', 'a sign-in is checked', 'a limit is waited out', 'the account is moved', 'a message that waited has its turn'] as const
  const AFTER = ['nothing', 'a message', 'a message that hits the limit', 'a notice'] as const
  type Row = { by: (typeof STOPS)[number]; doing: (typeof DOING)[number]; after: (typeof AFTER)[number] }
  const NEXT = 'Draw the bar'
  const CARRIED = /cut off by a usage limit/
  const LIMIT = { result: 'usage limit', limit: true }
  const allOut = (): object => ({ provider: 'claude', account: { id: 'a', name: 'A' }, window: '5h', until: 1, resumeAt: Date.now() + 600_000 })
  const moved = { provider: 'claude', account: { id: 'a', name: 'A' }, switchedTo: { id: 'b', name: 'B' }, window: '5h', until: 1 }
  const opts = { chatId: 'c1', provider: 'claude' } as const
  const lines: string[] = []
  const onLine = ({ text }: { text: string }): number => lines.push(text)
  let hours = 100
  let answered: Map<object, number>
  let busy: Set<object>
  /** What the next turns of these words end on. */
  let refuse: (text: string) => boolean
  /** The window on the chat: it restarts its own runs and keeps what is written meanwhile. */
  let win: { id: string; up: boolean; stop: number; pending: Waits[] } | null
  type Waits = { text: string; images?: typeof PICTURE; silent?: boolean; place?: number; msgId?: string; held?: number; stops?: boolean }
  const PICTURE = [{ mediaType: 'image/png', data: 'aGk=' }]
  /** What preload sends for the window. */
  const ipc = (ch: string, ...a: unknown[]): unknown => state.handlers.get(ch)!({}, ...a)
  let msgs = 0
  /** EasyChat's takeBackWaiting. */
  const takeBack = (before = Infinity): void => {
    const waits = win!.pending
    win!.pending = waits.filter((m) => !m.silent && (m.stops || (m.held ?? 0) > before))
    const theirs = waits.filter((m) => !win!.pending.includes(m) && !m.silent)
    for (const m of win!.pending) m.stops = false
    if (theirs.length) lines.push(notReadLine(theirs.map((m) => m.text)))
  }
  const respawn = (ms = 500): void => {
    stopAgent(win!.id, 'account changed')
    win!.up = false
    setTimeout(() => {
      if (!win || win.up) return
      Object.assign(win, { id: startAgent(window_, opts), up: true })
      for (const q of win.pending.splice(0)) ipc('agent:send', win.id, q.text, q.images, undefined, false, q.silent, q.msgId, { place: q.place, held: q.held })
    }, ms)
  }
  const carries = (c: { text: string; place?: number } | null | undefined): void => {
    if (c && !(c.place !== undefined && win!.stop > c.place)) win!.pending.push({ text: c.text, silent: true, place: c.place })
    respawn()
  }
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 3600_000 * ++hours)
    killAllAgents()
    for (const l of [state.procs, state.told, state.notices, lines]) l.length = 0
    Object.assign(state, { main: true, resumable: true, ends: true, side: 'ORDER', checkMs: 0, limit: {}, read: false })
    state.chats.add('c1')
    answered = new Map()
    busy = new Set()
    refuse = () => false
    win = null
    setApprovalOpenProbe(() => false)
    if (!state.handlers.has('agent:start')) registerAgentIpc()
    agentBus.on('carry-on', onLine)
    state.hear = (ch, p) => {
      if (!win) return
      if (ch === 'chat:stopped') {
        win.stop = Math.max(win.stop, p.place)
        if (!p.dropped) takeBack(p.place)
      }
      if (ch === 'accounts:resume') carries(p)
      if (ch === 'accounts:limit' || (ch === 'accounts:auth' && p.carryOn)) setTimeout(() => carries(p.carryOn), 300)
    }
    setResendWithoutWindow(async (chatId, text, images, source, silent, place) => {
      await new Promise((r) => setTimeout(r, 200))
      return sendToAgent(findSessionByChat(chatId)?.id ?? startAgent(null, opts), text, images, { from: 'ios', source, silent, place })
    })
  })
  afterEach(async () => {
    win = null
    killAllAgents()
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    agentBus.off('carry-on', onLine)
    Object.assign(state, { main: false, resumable: false, side: null, checkMs: 0, limit: {}, hear: null })
    vi.useRealTimers()
  })
  /** Time goes by, and a run answers what it was given, one after the other, a second each. */
  const go = async (ms: number): Promise<void> => {
    for (let t = 0; t < ms; t += 100) {
      await vi.advanceTimersByTimeAsync(100)
      for (const p of alive()) {
        const seen = answered.get(p) ?? 0
        if (p.got.length <= seen || busy.has(p)) continue
        const news = p.got[seen]
        answered.set(p, seen + 1)
        busy.add(p)
        setTimeout(() => {
          busy.delete(p)
          if (!p.alive) return
          p.host.event({ type: 'assistant', message: { id: `m${seen}-${state.procs.indexOf(p)}`, content: [{ type: 'text', text: 'Ok.' }] } })
          p.host.event({ type: 'result', subtype: 'success', is_error: false, ...(refuse(news) ? { is_error: true, ...LIMIT } : {}) })
        }, 1000)
      }
    }
  }
  const fromPhone = (text: string, more: object = {}, images: typeof PICTURE | [] = []): boolean =>
    sendToAgent(findSessionByChat('c1')?.id ?? startAgent(null, opts), text, images, { from: 'ios', ...more })
  const write = (text: string, images: typeof PICTURE | [] = []): void => {
    if (!win) return void fromPhone(text, {}, images)
    if (win.up) return void sendToAgent(win.id, text, images)
    // EasyChat's submit: a bare "stop" between two runs is a stop, and is answered.
    const stops = text === 'stop' && !OLD
    if (stops) void hardInterruptAgent('', { window: true, why: 'stop', chatId: 'c1' })
    const msgId = `w${++msgs}`
    if (!OLD) ipc('agent:wrote', msgId)
    win.pending.push({ text, images, msgId, held: win.stop + 0.5, stops })
  }
  const OLD = !!process.env.STOP_TABLE_OLD
  const stop = (by: Row['by']): void => {
    if (by.startsWith('typed')) return write('stop')
    if (by === 'button') {
      const cut = win!.up ? win!.id : ''
      takeBack()
      void hardInterruptAgent(cut, { window: true, why: 'stop', chatId: 'c1' }).then(() => cut && (OLD || win?.id === cut) && respawn(100))
      return
    }
    const live = findSessionByChat('c1')
    if (live) void hardInterruptAgent(live.id, { why: by as 'phone' })
    else takeBackSends('c1')
  }
  /** "Long work" was given and answered in part; then what the row says happens to it. */
  const begin = async (by: Row['by'], doing: Row['doing']): Promise<void> => {
    const owner = by === 'button' || by === 'typed on the Mac' ? window_ : null
    const id = startAgent(owner, opts)
    if (owner) win = { id, up: true, stop: 0, pending: [] }
    sendToAgent(id, 'Long work')
    await vi.advanceTimersByTimeAsync(1500)
    const { host } = state.procs[0]
    answered.set(state.procs[0], 1)
    host.event({ type: 'assistant', message: { id: 'w', content: [{ type: 'text', text: 'On it.' }, { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'swift test' } }] } })
    if (doing === 'a turn') return void (await vi.advanceTimersByTimeAsync(3000))
    host.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } })
    if (doing === 'a message that waited has its turn') {
      // Written in the last request of the first turn: the CLI makes it a turn of its own, whose request has no word yet.
      host.event({ type: 'system', subtype: 'status', status: 'requesting' })
      sendToAgent(id, 'Old wish', [], owner ? undefined : { from: 'ios' })
      await vi.advanceTimersByTimeAsync(1000)
      host.event({ type: 'assistant', message: { id: 'w2', content: [{ type: 'text', text: 'Done.' }] } })
      host.event({ type: 'result', subtype: 'success', is_error: false })
      await vi.advanceTimersByTimeAsync(50)
      host.event({ type: 'system', subtype: 'status', status: 'requesting' })
      answered.set(state.procs[0], 2)
      return void (await vi.advanceTimersByTimeAsync(4000))
    }
    if (doing === 'a sign-in is checked') {
      state.checkMs = 1000
      host.event({ type: 'result', subtype: 'success', is_error: true, refused: true, result: 'Failed to authenticate. API Error: 401 OAuth token has expired' })
      return void (await vi.advanceTimersByTimeAsync(500))
    }
    const waits = doing === 'a limit is waited out' || doing === 'the account is moved'
    state.limit = waits ? allOut() : moved
    host.event({ type: 'result', subtype: 'success', is_error: true, ...LIMIT })
    // accounts.ts tells the window; here the one account that is left takes over.
    if (win && !waits) state.hear!('accounts:limit', { carryOn: { text: 'Your turn was cut off by a usage limit.', place: placeNow() } })
    await vi.advanceTimersByTimeAsync(waits ? 5000 : doing === 'the restart is due' ? 100 : 400)
    if (doing !== 'the account is moved') return
    applyAccountMove('c1', 'b', true)
    await vi.advanceTimersByTimeAsync(100)
  }
  const rows: Row[] = STOPS.flatMap((by) => DOING.flatMap((doing) => AFTER.map((after) => ({ by, doing, after }))))
  it.each(rows)('$by, while $doing, then $after', async ({ by, doing, after }) => {
    await begin(by, doing)
    const before = state.procs.map((p) => p.got.length)
    const ended = state.ended
    stop(by)
    await go(300)
    const limit = after === 'a message that hits the limit'
    if (limit) {
      state.limit = allOut()
      let once = false
      refuse = (text) => !once && text.includes(NEXT) && (once = true)
    }
    if (after === 'a notice') fromPhone('[Superagent] Agent #720 finished.', { source: 'superagent' })
    else if (after !== 'nothing') write(NEXT)
    await go(15_000)
    const got = (): string[] => state.procs.flatMap((p, i) => p.got.slice(before[i] ?? 0))
    const told = (): string => [...lines, ...state.notices].join('\n')
    // Work from before the stop never runs again.
    // (Unanswered at a typed "stop", the agent is told that it was, and not to do it.)
    const early = got().filter((t) => /Long work|Old wish/.test(t.replace(/and before they said stop\. [^\]]*do not start any work[^\]]*\]\n\nOld wish/, '')) || CARRIED.test(t))
    expect(early).toEqual([])
    // A turn that ran has ended.
    if (/turn$/.test(doing)) expect(state.ended > ended || !state.procs[0].alive).toBe(true)
    // The chat never says that it does.
    if (after === 'nothing' && !by.startsWith('typed')) expect(told().split('\n').filter((l) => /sent again|carries on\.$/.test(l) && state.checkMs)).toEqual([])
    // What the person writes after it is read once, "stop" included.
    if (by.startsWith('typed')) expect(got().filter((t) => /(^|\n)stop(\n|$)/.test(t)).length).toBeGreaterThan(0)
    if (after === 'a message' || limit) expect(got().join('\n').split(NEXT)).toHaveLength(2)
    if (after === 'a notice') expect(got().join('\n')).toContain('#720 finished')
    // After the reset: that message goes on, once; nothing else does.
    const n = got().length
    await go(12 * 60_000)
    const late = got().slice(n)
    if (limit) expect(late).toHaveLength(1)
    else expect(late.filter((t) => CARRIED.test(t) || /Long work/.test(t))).toEqual([])
    // A stop always has a place.
    for (const [ch, p] of state.told) if (ch === 'chat:stopped') expect(p.place).toEqual(expect.any(Number))
  }, 20_000)
  // The last look at 8b09f29c: more than one thing after the stop.
  const gotSince = (before: number[]): string[] => state.procs.flatMap((p, i) => p.got.slice(before[i] ?? 0))
  const times = (list: string[], text: string): number => list.join('\n').split(text).length - 1
  const notRead = (): string[] => [...new Set([...lines, ...state.notices])].filter((l) => l.startsWith('Not read'))
  /** Every line about it is there once, in the person's words. */
  const linesAreClean = (): void => {
    for (const list of [lines, state.notices]) {
      const said = list.filter((l) => l.startsWith('Not read'))
      expect(new Set(said).size).toBe(said.length)
      expect(said.filter((l) => /\[|Superagent|They said stop|: "stop"/.test(l))).toEqual([])
    }
    expect(state.notices.filter((l) => l.includes('has not reached'))).toEqual([])
  }
  const each = STOPS.flatMap((by) => DOING.map((doing) => ({ by, doing })))
  it.each(each.flatMap((x) => [0, 200, 1300].map((gap) => ({ ...x, gap }))))('two stops: $by, while $doing, a message, "stop" $gap ms later and a message right behind it', async ({ by, doing, gap }) => {
    await begin(by, doing)
    const before = state.procs.map((p) => p.got.length)
    stop(by)
    await go(200)
    write('First wish')
    await go(gap)
    write('stop')
    write('Second wish')
    await go(30_000)
    const got = gotSince(before)
    expect(times(got, 'Second wish')).toBe(1)
    // Read, or named; never neither.
    expect(times(got, 'First wish') > 0 || notRead().some((l) => l.includes('First wish'))).toBe(true)
    linesAreClean()
    // Nothing is left that blocks the line.
    write('Third wish')
    await go(10_000)
    expect(times(gotSince(before), 'Third wish')).toBe(1)
  })
  it.each(each)('several messages and a picture after a stop: $by, while $doing', async ({ by, doing }) => {
    await begin(by, doing)
    const before = state.procs.map((p) => p.got.length)
    stop(by)
    await go(300)
    write('One wish')
    write('', PICTURE)
    await go(100)
    write('Two wish')
    await go(400)
    write('Three wish')
    await go(30_000)
    const got = gotSince(before)
    expect(got.join('\n').match(/One wish|Two wish|Three wish/g)).toEqual(['One wish', 'Two wish', 'Three wish'])
    expect(times(got, 'The user attached an image')).toBe(1)
    expect(notRead()).toEqual([])
  })
  it.each(each)('refused by the limit twice after a stop: $by, while $doing', async ({ by, doing }) => {
    await begin(by, doing)
    const before = state.procs.map((p) => p.got.length)
    stop(by)
    await go(300)
    state.limit = allOut()
    let left = 2
    refuse = (text) => (text.includes(NEXT) || CARRIED.test(text)) && left > 0 && (left--, (state.limit = allOut()), true)
    write(NEXT)
    await go(15_000)
    await go(12 * 60_000)
    await go(12 * 60_000)
    await go(12 * 60_000)
    const got = gotSince(before)
    // ("In case you had not read it yet" is said with the carry-on of one that came mid-turn.)
    expect(times(got.filter((t) => !CARRIED.test(t)), NEXT)).toBe(1)
    expect(got.filter((t) => CARRIED.test(t))).toHaveLength(2)
    expect(left).toBe(0)
  })
  it.each(STOPS.flatMap((by) => (['a turn', 'a message that waited has its turn'] as const).map((doing) => ({ by, doing }))))('a card is open: $by, while $doing', async ({ by, doing }) => {
    await begin(by, doing)
    let open = true
    setApprovalOpenProbe(() => open)
    const close = (p: { closed?: string[] }): void => {
      if (open) p.closed?.push('Bash')
      open = false
    }
    agentBus.on('interrupted', close)
    const before = state.procs.map((p) => p.got.length)
    const ended = state.ended
    stop(by)
    await go(300)
    write(NEXT)
    await go(15_000)
    agentBus.off('interrupted', close)
    expect([open, state.ended > ended || !state.procs[0].alive]).toEqual([false, true])
    expect(times(gotSince(before), NEXT)).toBe(1)
    expect(notRead()).toEqual([])
  })
  it('a request without a word is made again too when its turn is a message that waited', async () => {
    setQuickContext({ saved: () => '', live: () => '' })
    await begin('phone', 'a message that waited has its turn')
    const n = state.procs[0].got.length
    const { ended } = state
    sendToAgent(findSessionByChat('c1')!.id, 'And blue', [], { from: 'ios' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(state.ended).toBe(ended + 1)
    expect(state.procs[0].got.slice(n).at(-1)).toMatch(/Nobody stopped your work[^]*Old wish[^]*And blue/)
  })
  it('the run was thought to have a message to read, and has none: it does not count as at work for long', async () => {
    await begin('phone', 'a turn')
    state.read = true
    const { host } = state.procs[0]
    sendToAgent(findSessionByChat('c1')!.id, 'Old wish', [], { from: 'ios' })
    host.event({ type: 'result', subtype: 'success', is_error: false })
    const at = (): boolean => (ipc('agent:phase', 'c1') as { inTurn: boolean }).inTurn
    expect(at()).toBe(true)
    await vi.advanceTimersByTimeAsync(6000)
    expect(at()).toBe(false)
    host.event({ type: 'system', subtype: 'status', status: 'requesting' })
    expect(at()).toBe(true)
  })

  // The probes of the last look at 9ff33224.
  const said = (): string => [...lines, ...state.notices].join('\n')
  const allGot = (): string[] => state.procs.slice(1).flatMap((p) => p.got)
  /** Every account is out, and NEXT is written and refused too; `stopped` before it. */
  const refusedTwice = async (stopped: boolean): Promise<void> => {
    await begin('phone', 'a limit is waited out')
    if (stopped) stop('phone')
    await go(300)
    let once = false
    refuse = (text) => !once && text.includes(NEXT) && (once = true)
    write(NEXT)
    await go(5000)
  }
  it.each([['R1', true], ['R2, no stop', false]] as const)('%s: refused by the limit again, it goes on at the reset; moved to another account by hand, now', async (_n, stopped) => {
    await refusedTwice(stopped)
    const n = state.procs.flatMap((p) => p.got).length
    applyAccountMove('c1', 'b', true)
    await go(5000)
    const late = state.procs.flatMap((p) => p.got)
    expect(late.length).toBe(n + 1)
    expect(late.filter((t) => CARRIED.test(t))).toHaveLength(1)
    await go(12 * 60_000)
    expect(state.procs.flatMap((p) => p.got)).toHaveLength(n + 1)
  })
  it('T3: "stop" from the phone between two runs; what the window sends on after it is dropped, with a place (K1 too)', async () => {
    await begin('phone', 'a turn')
    stopAgent(findSessionByChat('c1')!.id, 'account changed')
    const place = placeNow()
    write('stop')
    await go(3000)
    const id = findSessionByChat('c1')!.id
    expect(sendToAgent(id, 'CARRY ON', [], { from: 'desktop', silent: true, place })).toBe(false)
    write(NEXT)
    await go(5000)
    // The stop is over: an old one is dropped all the same.
    state.told.length = 0
    expect(sendToAgent(id, 'CARRY ON', [], { from: 'desktop', silent: true, place })).toBe(false)
    expect(state.told).toEqual([['chat:stopped', { chatId: 'c1', place: expect.any(Number), dropped: true }]])
    expect(allGot().join()).not.toContain('CARRY ON')
  })
  it('N3: the window asks main before it says that work goes on', async () => {
    const stands = (): unknown => state.handlers.get('agent:stopped-since')!({}, 'c1')
    await begin('phone', 'a turn')
    expect(stands()).toBe(false)
    stop('phone')
    await go(2000)
    fromPhone('[Superagent] Agent #720 finished.', { source: 'superagent' })
    await go(500)
    expect(stands()).toBe(true)
    write(NEXT)
    expect(stands()).toBe(false)
  })
  it.each(['phone', 'dot', 'button'] as const)('sent, and cut before any agent read it: the chat says so once (%s)', async (by) => {
    await begin(by, 'the restart is due')
    await go(3000)
    // A run that has not said a word.
    stopAgent(findSessionByChat('c1')!.id, 'account changed')
    const id = startAgent(win ? window_ : null, opts)
    if (win) Object.assign(win, { id, up: true })
    sendToAgent(id, NEXT)
    await vi.advanceTimersByTimeAsync(60)
    stop(by)
    await vi.advanceTimersByTimeAsync(5000)
    expect(state.notices).toEqual([`Not read, because you pressed Stop: "${NEXT}". Send it again if you still want it.`])
    expect(lines.filter((l) => l.startsWith('Not read'))).toHaveLength(1)
    expect(state.procs.slice(-1)[0].got.join()).not.toContain(NEXT)
  })
  it('what an agent has begun to answer is not called unread', async () => {
    await begin('phone', 'a turn')
    stop('phone')
    await go(3000)
    expect(said()).not.toContain('Not read')
  })
  it('no stop, but written while the sign-in is checked: read once, and the work goes on', async () => {
    await begin('phone', 'a sign-in is checked')
    write(NEXT)
    await go(15_000)
    expect(allGot().join('\n').split(NEXT)).toHaveLength(2)
    expect(allGot().filter((t) => CARRIED.test(t))).toHaveLength(1)
  })
})
