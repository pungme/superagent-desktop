/**
 * An interrupt Superagent makes itself (2026-12-22, "why i got this a lot now?"): a send that reached the
 * dying run made it look like a lost provider, which started a second process on the same conversation.
 * Counts processes and deliveries through agent.ts and the real recovery proxy.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  notices: [] as string[],
  chats: new Set(['c1'])
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(ch, fn),
    on: (ch: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(ch, fn)
  },
  app: { getPath: () => '/tmp' }
}))
vi.mock('./util', () => ({
  broadcastToWindows: (ch: string, p: { text?: string }) =>
    ch === 'chat:notice' && state.notices.push(p.text ?? '')
}))
vi.mock('./attachment-log', () => ({ noteAttachments: () => undefined }))
vi.mock('./agent-log', () => ({ agentLog: (k: string) => state.log.push(k) }))
vi.mock('./stuck-step-watch', () => ({
  forgetStuckSamples: () => undefined,
  stepStuck: () => null,
  stopStep: () => false
}))
vi.mock('./mcp', () => ({ writeWorkspaceMcpConfig: () => undefined }))
vi.mock('./computer-tools', () => ({ setShellGapProbe: () => undefined }))
vi.mock('./conductor-store', () => ({ conductorOfMain: () => null }))
vi.mock('./store', () => ({
  clearChatSession: () => undefined,
  getDb: () => ({}),
  getChat: (id: string) => (state.chats.has(id) ? { id } : undefined),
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
  authFailureFromEvent: () => null,
  LimitGate: class {
    hold(): void {}
    limitSaid(): void {}
    said(): void {}
    fellBack(): void {}
    result(): null {
      return null
    }
  },
  limitFromEvent: () => null,
  isLimitReply: () => false,
  CURRENT_MODEL: 'current',
  markAuth: () => undefined,
  markModelLimited: () => Date.now(),
  agyPoolLimitedUntil: () => null,
  recordUsage: () => undefined,
  reportLimit: () => ({}),
  listAccounts: () => [],
  credentialsWorkAgain: async () => false,
  moveAfterAuthFailure: () => null,
  onAuthRestored: () => undefined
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
    send: (text) => {
      proc.got.push(text)
      return true
    },
    interrupt: () => undefined,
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
vi.mock('./claude/session', () => ({ startClaudeSession: start, suggestTitleWithClaude: async () => null }))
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
  findSessionByChat,
  killAllAgents,
  setResendWithoutWindow,
  agentBus
} = await import('./agent')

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

  it('stop and restart leave one process', async () => {
    const id = await working(window_)
    stopAgent(id, 'account changed')
    expect(sendToAgent(id, 'late')).toBe(false)
    startAgent(window_, opts)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(alive()).toHaveLength(1)
    expect(state.procs).toHaveLength(2)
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
    refuse = false
    startAgent(null, opts)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(count('KEEP-ME')).toBe(1)
    expect(state.notices).toHaveLength(1)
  })

  it('a chat deleted meanwhile gets nothing and says nothing', async () => {
    const id = await working(null)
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
    expect(await cut).toBe('stopped')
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
    expect(state.procs[1].got[0]).toContain('interrupted before you answered')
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

  it('a real crash still recovers, once', async () => {
    await working(window_)
    state.procs[0].alive = false
    state.procs[0].host.exit(1, 'provider crashed')
    await vi.advanceTimersByTimeAsync(5000)
    expect(alive()).toHaveLength(1)
    expect(state.procs[1].got).toEqual(['Long work'])
  })
})
