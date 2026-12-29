import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AgentBackend, SessionHost } from './agent-backend'

const state = vi.hoisted(() => ({
  broadcasts: [] as { ch: string; payload: Record<string, unknown> }[],
  agyStarts: [] as {
    opts: Record<string, unknown>
    host: SessionHost
    killed: boolean
    sent: string[]
  }[],
  limitedModels: new Map<string, number>(),
  reportLimitCalls: [] as {
    chatId: string
    provider: string
    accountId: string
    until: number | null
  }[],
  lineUp: [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon', hint: 'High' },
    { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon', hint: 'High' },
    { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen', hint: 'High' },
    { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5', hint: 'High' },
    { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5', hint: 'High' }
  ]
}))

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, on: () => undefined },
  app: { getPath: () => '/tmp' }
}))
vi.mock('./util', () => ({
  broadcastToWindows: (ch: string, payload: Record<string, unknown>) =>
    state.broadcasts.push({ ch, payload })
}))
vi.mock('./attachment-log', () => ({ noteAttachments: () => undefined }))
vi.mock('./agent-log', () => ({ agentLog: () => undefined }))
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
  // A store with nothing in it: one that cannot be read starts a chat with no tools.
  getDb: () => ({ prepare: () => ({ get: () => undefined }) }),
  getChat: () => ({ id: 'c1', claudeSessionId: 'conv-1', provider: 'antigravity' }),
  swapAgentSession: () => null,
  takeCatchUp: () => null,
  takeResumeNext: () => null,
  loadChatItems: () => [],
  getChatProvider: () => 'antigravity',
  setChatProvider: () => undefined,
  setChatSession: () => undefined,
  isChatArchived: () => false,
  archiveChats: () => undefined,
  isProjectArchived: () => false,
  archiveProject: () => undefined,
  kvGet: () => null,
  kvSet: () => undefined
}))
vi.mock('./remote/remote-session', () => ({ startRemoteSession: () => undefined }))
vi.mock('./remote/remote-ipc', () => ({ remoteEnvs: () => [], sshBinary: () => 'ssh' }))
vi.mock('./apple-model', () => ({ appleTitle: async () => null }))
vi.mock('./usage', () => ({ usageFromClaudeEvent: () => null }))
vi.mock('./connectors', () => ({ connectorsAskedFor: () => [], knownConnectors: () => [] }))
vi.mock('./claude/session', () => ({
  startClaudeSession: () => undefined,
  suggestTitleWithClaude: async () => null
}))
vi.mock('./codex/session', () => ({
  startCodexSession: (opts: Record<string, unknown>, _ctx: unknown, host: SessionHost) => {
    const rec = { opts, host, killed: false, sent: [] as string[] }
    state.agyStarts.push(rec)
    host.ready({
      writable: true,
      send: (text) => {
        rec.sent.push(text)
        return true
      },
      interrupt: () => undefined,
      hardInterrupt: async () => true,
      kill: () => undefined
    })
  },
  suggestTitleWithCodex: async () => null
}))
vi.mock('./antigravity/exec', () => ({
  agyDefaultModel: () => undefined,
  cachedAgyModelIds: () => state.lineUp.map((m) => m.id),
  agyModelLabel: (id: string) => {
    const m = state.lineUp.find((x) => x.id === id)
    return m ? (m.hint ? `${m.label} (${m.hint})` : m.label) : id
  },
  noteAgyDefaultModel: () => undefined
}))
vi.mock('./accounts', async () => {
  const actual = await vi.importActual<typeof import('./accounts')>('./accounts')
  return {
    accountEnv: () => ({}),
    accountForChat: () => ({ id: 'antigravity:login', name: 'Your Antigravity login' }),
    authFailureFrom: () => null,
    accessRefusalFrom: () => null,
    authFailureFromEvent: () => null,
    LimitGate: actual.LimitGate,
    limitFromEvent: actual.limitFromEvent,
    isLimitReply: actual.isLimitReply,
    CURRENT_MODEL: actual.CURRENT_MODEL,
    markAuth: () => undefined,
    markModelLimited: (key: string, until: number | null) => {
      const at = until ?? Date.now() + 3_600_000
      state.limitedModels.set(key, at)
      return at
    },
    agyPoolLimitedUntil: (pool: string) => state.limitedModels.get(`agy:${pool}`) ?? null,
    recordUsage: () => undefined,
    reportLimit: (chatId: string, provider: string, accountId: string, until: number | null) => {
      state.reportLimitCalls.push({ chatId, provider, accountId, until })
      return {
        chatId,
        provider,
        account: { id: accountId, name: 'Your Antigravity login' },
        until: until ?? Date.now() + 3_600_000,
        alternatives: [],
        switchedTo: null,
        mode: 'auto',
        agents: ['codex'],
        switchedToAgent: 'codex'
      }
    },
    listAccounts: () => [],
    credentialsWorkAgain: async () => false,
    moveAfterAuthFailure: () => null,
    onAuthRestored: () => undefined
  }
})
vi.mock('./antigravity/session', () => ({
  startAntigravitySession: (opts: Record<string, unknown>, _ctx: unknown, host: SessionHost) => {
    const rec = { opts, host, killed: false, sent: [] as string[] }
    state.agyStarts.push(rec)
    const backend: AgentBackend = {
      writable: true,
      send: (text) => {
        rec.sent.push(text)
        return true
      },
      interrupt: () => undefined,
      hardInterrupt: async () => true,
      kill: () => {
        rec.killed = true
      }
    }
    host.ready(backend)
  },
  suggestTitleWithAntigravity: async () => null
}))

const { startAgent, sendToAgent, killAllAgents, agentBus, setResendWithoutWindow } = await import('./agent')
const { LIMIT_CARRY_ON } = await import('../shared/account-limits')

function fakeOwner() {
  return {
    isDestroyed: () => false,
    send: () => undefined,
    on: () => undefined
  } as unknown as Electron.WebContents
}

describe('Antigravity same-provider model fallback routing in agent.ts', () => {
  beforeEach(() => {
    killAllAgents()
    state.broadcasts.length = 0
    state.agyStarts.length = 0
    state.limitedModels.clear()
    state.reportLimitCalls.length = 0
    state.lineUp = [
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon', hint: 'High' },
      { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon', hint: 'High' },
      { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen', hint: 'High' },
      { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5', hint: 'High' },
      { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5', hint: 'High' }
    ]
  })

  it('routes Codex model-credit exhaustion to account handling instead of restarting on a Claude model', () => {
    const id = startAgent(fakeOwner(), { chatId: 'codex-quota', cwd: '/tmp', provider: 'codex' })
    const session = state.agyStarts[0]
    sendToAgent(id, 'continue work', [])
    session.host.limit({ until: null, model: 'current' })
    session.host.event({
      type: 'result',
      is_error: true,
      result: "You're out of usage credits. Switch to another model to continue."
    })
    expect(state.broadcasts.filter((b) => b.ch === 'accounts:model-limit')).toHaveLength(0)
    expect(state.limitedModels.size).toBe(0)
    expect(state.reportLimitCalls).toHaveLength(1)
    expect(state.reportLimitCalls[0].provider).toBe('codex')
  })

  it('prefers remaining same-provider pool (Gemini -> Claude Opus 5.5) before cross-provider fallback, then falls through when all pools are exhausted', () => {
    const id1 = startAgent(fakeOwner(), { chatId: 'c1', cwd: '/tmp', provider: 'antigravity' })
    const s1 = state.agyStarts[0]
    s1.host.event({
      type: 'system',
      subtype: 'init',
      session_id: 'conv-1',
      model: 'gemini-4-neon-high'
    })
    sendToAgent(id1, 'fix the bug', [])

    // 1) Gemini pool hits quota -> jumps directly to Claude Opus 5.5 (skipping Carbon/Hydrogen in Gemini pool).
    const quotaEvent1 = {
      type: 'result',
      is_error: true,
      result:
        'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h35m.'
    }
    s1.host.limit({ until: Date.now() + 4 * 3_600_000 })
    s1.host.event(quotaEvent1)

    expect(state.limitedModels.has('agy:gemini')).toBe(true)
    expect(state.reportLimitCalls).toHaveLength(0) // stayed on Antigravity; no cross-provider eviction!
    const modelLimits = state.broadcasts.filter((b) => b.ch === 'accounts:model-limit')
    expect(modelLimits).toHaveLength(1)
    expect(modelLimits[0].payload).toMatchObject({
      chatId: 'c1',
      model: 'gemini-4-neon-high',
      fallback: 'claude-opus-5-5-high',
      modelLabel: 'Gemini 4 Neon (High)',
      fallbackLabel: 'Claude Opus 5.5 (High)',
      again: 'fix the bug',
      carryOn: { text: LIMIT_CARRY_ON, quiet: true }
    })

    // 2) Respawned session runs Claude Opus 5.5 and ALSO exhausts the `3p` pool ->
    // must NOT cycle back to Gemini or try Sonnet (same `3p` pool); falls through to cross-provider reportLimit.
    const id2 = startAgent(fakeOwner(), {
      chatId: 'c1',
      cwd: '/tmp',
      provider: 'antigravity',
      resumeSessionId: 'conv-1'
    })
    const s2 = state.agyStarts[1]
    s2.host.event({
      type: 'system',
      subtype: 'init',
      session_id: 'conv-1',
      model: 'claude-opus-5-5-high',
      model_fallback: true
    })
    sendToAgent(id2, 'fix the bug', [])
    s2.host.limit({ until: Date.now() + 5 * 3_600_000 })
    s2.host.event({
      type: 'result',
      is_error: true,
      result: 'Individual quota reached. Resets in 5h.'
    })

    expect(state.limitedModels.has('agy:3p')).toBe(true)
    // Still only 1 model-limit notice (no cycling!) and NOW cross-provider reportLimit runs.
    expect(state.broadcasts.filter((b) => b.ch === 'accounts:model-limit')).toHaveLength(1)
    expect(state.reportLimitCalls).toHaveLength(1)
    expect(state.reportLimitCalls[0]).toMatchObject({
      chatId: 'c1',
      provider: 'antigravity',
      accountId: 'antigravity:login'
    })
  })

  it('bounds same-provider fallback hops even when many pools fail in a row', () => {
    state.lineUp = [
      { id: 'pool-a-high', label: 'Pool A', hint: 'High' },
      { id: 'pool-b-high', label: 'Pool B', hint: 'High' },
      { id: 'pool-c-high', label: 'Pool C', hint: 'High' },
      { id: 'pool-d-high', label: 'Pool D', hint: 'High' },
      { id: 'pool-e-high', label: 'Pool E', hint: 'High' }
    ]

    for (let i = 0; i < 4; i++) {
      const id = startAgent(fakeOwner(), {
        chatId: 'c-bound',
        cwd: '/tmp',
        provider: 'antigravity'
      })
      const s = state.agyStarts[i]
      s.host.event({
        type: 'system',
        subtype: 'init',
        session_id: 'conv-b',
        model: state.lineUp[i].id
      })
      sendToAgent(id, 'hello', [])
      s.host.limit({ until: Date.now() + 3_600_000 })
      s.host.event({
        type: 'result',
        is_error: true,
        result: 'Individual quota reached. Resets in 2h.'
      })
    }

    // Capped at MAX_AGY_FALLBACK_HOPS = 3 same-provider switches; the 4th falls through to reportLimit.
    expect(state.broadcasts.filter((b) => b.ch === 'accounts:model-limit')).toHaveLength(3)
    expect(state.reportLimitCalls).toHaveLength(1)
  })

  it('never marks a pool limited or triggers fallback on context-window overflow or unrelated errors', () => {
    const id = startAgent(fakeOwner(), { chatId: 'c-ctx', cwd: '/tmp', provider: 'antigravity' })
    const s = state.agyStarts[0]
    s.host.event({
      type: 'system',
      subtype: 'init',
      session_id: 'conv-c',
      model: 'gemini-4-neon-high'
    })
    sendToAgent(id, 'huge prompt', [])
    // Neither context-window overflow nor unrelated errors emit host.limit via limitFromEvent.
    s.host.event({
      type: 'result',
      is_error: true,
      result: 'Context window limit reached. Prompt is too long.'
    })
    s.host.event({
      type: 'result',
      is_error: true,
      result: '500 Internal Server Error'
    })

    expect(state.limitedModels.size).toBe(0)
    expect(state.broadcasts.filter((b) => b.ch === 'accounts:model-limit')).toHaveLength(0)
    expect(state.reportLimitCalls).toHaveLength(0)
  })

  it('passes the earliest exhausted-pool reset to reportLimit when all Antigravity pools are out', () => {
    const now = Date.now()
    const geminiReset = now + 3_600_000 // 1h
    const threePReset = now + 5 * 86_400_000 // 5d
    state.limitedModels.set('agy:gemini', geminiReset)

    const id = startAgent(fakeOwner(), {
      chatId: 'c-earliest',
      cwd: '/tmp',
      provider: 'antigravity',
      resumeSessionId: 'conv-1'
    })
    const s = state.agyStarts[0]
    s.host.event({
      type: 'system',
      subtype: 'init',
      session_id: 'conv-1',
      model: 'claude-opus-5-5-high',
      model_fallback: true
    })
    sendToAgent(id, 'continue task', [])
    s.host.limit({ until: threePReset })
    s.host.event({
      type: 'result',
      is_error: true,
      result: 'Individual quota reached. Resets in 120h.'
    })

    expect(state.broadcasts.filter((b) => b.ch === 'accounts:model-limit')).toHaveLength(0)
    expect(state.reportLimitCalls).toHaveLength(1)
    expect(state.reportLimitCalls[0].until).toBe(geminiReset)
  })

  it('pre-routes an idle Antigravity session away from a known-exhausted pool without sending to the exhausted process', () => {
    const resetAt = Date.now() + 2 * 3_600_000
    const id = startAgent(fakeOwner(), {
      chatId: 'c-presend',
      cwd: '/tmp',
      provider: 'antigravity',
      resumeSessionId: 'conv-1'
    })
    const s = state.agyStarts[0]
    s.host.event({
      type: 'system',
      subtype: 'init',
      session_id: 'conv-1',
      model: 'gemini-4-neon-high'
    })
    // Another chat or /usage exhausted Gemini while this chat sat idle.
    state.limitedModels.set('agy:gemini', resetAt)

    sendToAgent(id, 'run the migration', [])

    // Never wrote to the exhausted Gemini backend!
    expect(s.sent).toHaveLength(0)
    expect(state.reportLimitCalls).toHaveLength(0)
    const modelLimits = state.broadcasts.filter((b) => b.ch === 'accounts:model-limit')
    expect(modelLimits).toHaveLength(1)
    expect(modelLimits[0].payload).toMatchObject({
      chatId: 'c-presend',
      model: 'gemini-4-neon-high',
      fallback: 'claude-opus-5-5-high',
      until: resetAt,
      again: 'run the migration',
      carryOn: null
    })
  })

  it('pre-routes an idle Antigravity session to reportLimit with the earliest reset when every pool is already exhausted', () => {
    const now = Date.now()
    const geminiReset = now + 45 * 60_000
    const threePReset = now + 3 * 86_400_000
    const id = startAgent(fakeOwner(), {
      chatId: 'c-presend-allout',
      cwd: '/tmp',
      provider: 'antigravity',
      resumeSessionId: 'conv-1'
    })
    const s = state.agyStarts[0]
    s.host.event({
      type: 'system',
      subtype: 'init',
      session_id: 'conv-1',
      model: 'claude-opus-5-5-high'
    })
    state.limitedModels.set('agy:gemini', geminiReset)
    state.limitedModels.set('agy:3p', threePReset)

    sendToAgent(id, 'deploy now', [])

    expect(s.sent).toHaveLength(0)
    expect(state.broadcasts.filter((b) => b.ch === 'accounts:model-limit')).toHaveLength(0)
    expect(state.reportLimitCalls).toHaveLength(1)
    expect(state.reportLimitCalls[0]).toMatchObject({
      chatId: 'c-presend-allout',
      provider: 'antigravity',
      accountId: 'antigravity:login',
      until: geminiReset
    })
  })

  it('does NOT trigger pre-send fallback or respawn loop when sendToAgent runs before system/init on a newly spawned session', () => {
    vi.useFakeTimers()
    try {
      const resetAt = Date.now() + 2 * 3_600_000
      state.limitedModels.set('agy:gemini', resetAt)

      // 1) Default chat (no explicit opts.model): flush before system/init arrives.
      const idDefault = startAgent(fakeOwner(), {
        chatId: 'c-preinit-default',
        cwd: '/tmp',
        provider: 'antigravity',
        resumeSessionId: 'conv-1'
      })
      const sDefault = state.agyStarts[0]
      sendToAgent(idDefault, 'first message on fallback default', [])
      vi.advanceTimersByTime(2000)
      expect(sDefault.sent).toHaveLength(1)
      expect(sDefault.sent[0]).toContain('first message on fallback default')
      expect(state.broadcasts.filter((b) => b.ch === 'accounts:model-limit')).toHaveLength(0)
      expect(state.reportLimitCalls).toHaveLength(0)

      // 2) Explicit opts.model still set to the exhausted Gemini model while the
      // newly respawned backend is launching on Claude Opus 5.5 (before system/init).
      const idExplicit = startAgent(fakeOwner(), {
        chatId: 'c-preinit-explicit',
        cwd: '/tmp',
        provider: 'antigravity',
        model: 'gemini-4-neon-high',
        resumeSessionId: 'conv-1'
      })
      const sExplicit = state.agyStarts[1]
      sendToAgent(idExplicit, 'resend after fallback respawn', [])
      vi.advanceTimersByTime(2000)
      expect(sExplicit.sent).toHaveLength(1)
      expect(sExplicit.sent[0]).toContain('resend after fallback respawn')
      expect(state.broadcasts.filter((b) => b.ch === 'accounts:model-limit')).toHaveLength(0)
      expect(state.reportLimitCalls).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('still picks the earliest known pool reset even when cachedAgyModelIds is empty', () => {
    const now = Date.now()
    const geminiReset = now + 1_800_000 // 30m
    const threePReset = now + 5 * 86_400_000 // 5d
    state.lineUp = []
    state.limitedModels.set('agy:gemini', geminiReset)

    const id = startAgent(fakeOwner(), {
      chatId: 'c-empty-lineup-earliest',
      cwd: '/tmp',
      provider: 'antigravity',
      resumeSessionId: 'conv-1'
    })
    const s = state.agyStarts[0]
    s.host.event({
      type: 'system',
      subtype: 'init',
      session_id: 'conv-1',
      model: 'claude-opus-5-5-high',
      model_fallback: true
    })
    sendToAgent(id, 'keep going', [])
    s.host.limit({ until: threePReset })
    s.host.event({
      type: 'result',
      is_error: true,
      result: 'Individual quota reached. Resets in 120h.'
    })

    expect(state.reportLimitCalls).toHaveLength(1)
    expect(state.reportLimitCalls[0].until).toBe(geminiReset)
  })

  it('headless limit carry-on resends silently so iOS never gets a duplicate user bubble', () => {
    vi.useFakeTimers()
    const users: { chatId?: string; text: string }[] = []
    const resends: { chatId?: string }[] = []
    const onUser = (u: { chatId?: string; text: string }): void => {
      users.push(u)
    }
    const onResend = (r: { chatId?: string }): void => {
      resends.push(r)
    }
    agentBus.on('user', onUser)
    agentBus.on('resend', onResend)
    try {
      const resendCalls: { chatId: string; text: string; source?: string; silent?: boolean }[] = []
      setResendWithoutWindow(async (chatId, text, _images, source, silent) => {
        resendCalls.push({ chatId, text, source, silent })
        const nextId = startAgent(null, { chatId, cwd: '/tmp', provider: 'codex' })
        return sendToAgent(nextId, text, [], { from: 'ios', source, silent })
      })

      const id = startAgent(null, {
        chatId: 'c-ios-double',
        cwd: '/tmp',
        provider: 'antigravity',
        resumeSessionId: 'conv-1'
      })
      const s = state.agyStarts[0]
      s.host.event({
        type: 'system',
        subtype: 'init',
        session_id: 'conv-1',
        model: 'claude-opus-5-5-high'
      })
      // Every Antigravity pool is out -> pre-send switches to codex and resends.
      state.limitedModels.set('agy:gemini', Date.now() + 60_000)
      state.limitedModels.set('agy:3p', Date.now() + 60_000)

      sendToAgent(id, 'Cloud env? For what?', [], { from: 'ios', localId: 'ios-1' })
      vi.advanceTimersByTime(400)

      expect(resendCalls).toHaveLength(1)
      expect(resendCalls[0]).toMatchObject({
        chatId: 'c-ios-double',
        text: 'Cloud env? For what?',
        silent: true
      })
      // Delivered to the replacement Codex session...
      expect(state.agyStarts[1].sent).toHaveLength(1)
      expect(state.agyStarts[1].sent[0]).toContain('Cloud env? For what?')
      // ...with only ONE user event emitted (never a duplicate bubble on iOS) and one resend.
      expect(users.filter((u) => u.chatId === 'c-ios-double')).toHaveLength(1)
      expect(resends.filter((r) => r.chatId === 'c-ios-double')).toHaveLength(1)
    } finally {
      agentBus.off('user', onUser)
      agentBus.off('resend', onResend)
      setResendWithoutWindow(async () => false)
      vi.useRealTimers()
    }
  })

  it('desktop silent resend delivers to the backend without logging a second user event', () => {
    const users: { chatId?: string }[] = []
    const resends: { chatId?: string }[] = []
    const ownerMsgs: unknown[] = []
    const onUser = (u: { chatId?: string }): void => {
      users.push(u)
    }
    const onResend = (r: { chatId?: string }): void => {
      resends.push(r)
    }
    agentBus.on('user', onUser)
    agentBus.on('resend', onResend)
    try {
      const owner = {
        isDestroyed: () => false,
        send: (...args: unknown[]) => ownerMsgs.push(args),
        on: () => undefined
      } as unknown as Electron.WebContents
      const id = startAgent(owner, { chatId: 'c-desk-silent', cwd: '/tmp', provider: 'codex' })
      sendToAgent(id, 'same prompt', [], { from: 'desktop', silent: true })
      expect(state.agyStarts[0].sent).toEqual(['same prompt'])
      expect(users.filter((u) => u.chatId === 'c-desk-silent')).toHaveLength(0)
      expect(resends.filter((r) => r.chatId === 'c-desk-silent')).toHaveLength(1)
      expect(ownerMsgs).toHaveLength(0)
    } finally {
      agentBus.off('user', onUser)
      agentBus.off('resend', onResend)
    }
  })
})
