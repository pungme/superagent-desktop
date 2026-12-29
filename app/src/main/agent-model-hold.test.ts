import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AgentBackend, SessionHost } from './agent-backend'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  claudeStarts: [] as {
    host: SessionHost
    killed: boolean
    model?: string
    setModel: (string | null)[]
  }[],
  agyStarts: [] as { host: SessionHost; killed: boolean }[],
  chatProviders: new Map<string, string>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(ch, fn),
    on: () => undefined
  },
  app: { getPath: () => '/tmp' }
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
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
  getChat: () => undefined,
  swapAgentSession: () => null,
  takeCatchUp: () => null,
  takeResumeNext: () => null,
  loadChatItems: () => [],
  getChatProvider: (id: string) => state.chatProviders.get(id) ?? 'claude',
  setChatProvider: (id: string, p: string) => state.chatProviders.set(id, p),
  setChatSession: () => undefined,
  isChatArchived: () => false,
  archiveChats: () => undefined,
  isProjectArchived: () => false,
  archiveProject: () => undefined,
  kvGet: () => null,
  kvSet: () => undefined,
  getChatModel: () => null
}))
vi.mock('./accounts', () => ({
  accountEnv: () => ({}),
  accountForChat: (provider: string) => ({ id: `${provider}:login`, name: `${provider} login` }),
  authFailureFrom: () => null,
  accessRefusalFrom: () => null,
  authFailureFromEvent: () => null,
  LimitGate: class {
    hold(): void {
      // stand-in
    }
    limitSaid(): void {
      // stand-in
    }
    said(): void {
      // stand-in
    }
    fellBack(): void {
      // stand-in
    }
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
vi.mock('./claude/session', () => ({
  runModelFor: (m: string | undefined) => m || 'default',
  startClaudeSession: (opts: { model?: string }, _ctx: unknown, host: SessionHost) => {
    const rec = { host, killed: false, model: opts.model, setModel: [] as (string | null)[] }
    state.claudeStarts.push(rec)
    const backend: AgentBackend = {
      writable: true,
      setModel: (m) => {
        rec.setModel.push(m)
        return true
      },
      send: () => true,
      interrupt: () => undefined,
      hardInterrupt: async () => true,
      kill: () => {
        rec.killed = true
      }
    }
    host.ready(backend)
  },
  suggestTitleWithClaude: async () => null
}))
vi.mock('./codex/session', () => ({
  startCodexSession: () => undefined,
  suggestTitleWithCodex: async () => null
}))
vi.mock('./antigravity/session', () => ({
  startAntigravitySession: (_opts: unknown, _ctx: unknown, host: SessionHost) => {
    const rec = { host, killed: false }
    state.agyStarts.push(rec)
    const backend: AgentBackend = {
      writable: true,
      send: () => true,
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
vi.mock('./antigravity/exec', () => ({
  agyDefaultModel: () => undefined,
  agyModelLabel: (id: string) => id,
  cachedAgyModelIds: () => [],
  noteAgyDefaultModel: () => undefined
}))

const { startAgent, sendToAgent, killAllAgents } = await import('./agent')
const { FALLBACK_PIN_MS, MODEL_HOLD_IDLE_MS } = await import('../shared/model-fallback')

const init = (model: string): Record<string, unknown> => ({
  type: 'system',
  subtype: 'init',
  model,
  session_id: 's1'
})
const result = { type: 'result', subtype: 'success', is_error: false }
const last = (): (typeof state.claudeStarts)[number] =>
  state.claudeStarts[state.claudeStarts.length - 1]

describe('the model a chat on Default keeps (token audit 2026-12-18, item 1)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 18, 10, 0))
    killAllAgents()
    state.claudeStarts.length = 0
  })

  it('a restart within the hour starts on the model its last run used, not on Default again', () => {
    startAgent(null, { chatId: 'm1', cwd: '/tmp', provider: 'claude' })
    expect(last().model).toBeUndefined()
    last().host.event(init('claude-sonnet-5-5'))
    last().host.event(result)
    killAllAgents()
    // Idle 20 minutes, the process was stopped; it wakes (maybe on another account).
    vi.advanceTimersByTime(20 * 60_000)
    startAgent(null, { chatId: 'm1', cwd: '/tmp', provider: 'claude', model: 'default' })
    expect(last().model).toBe('claude-sonnet-5-5')
  })

  it('a cold cache (an hour idle) or a picked model goes back to the pick', () => {
    startAgent(null, { chatId: 'm2', cwd: '/tmp', provider: 'claude' })
    last().host.event(init('claude-opus-5-5'))
    last().host.event(result)
    killAllAgents()
    vi.advanceTimersByTime(MODEL_HOLD_IDLE_MS)
    startAgent(null, { chatId: 'm2', cwd: '/tmp', provider: 'claude' })
    expect(last().model).toBeUndefined()
    last().host.event(init('claude-opus-5-5'))
    last().host.event(result)
    killAllAgents()
    // The person picks Sonnet: that, and no hold afterwards on Default either.
    startAgent(null, { chatId: 'm2', cwd: '/tmp', provider: 'claude', model: 'sonnet' })
    expect(last().model).toBe('sonnet')
    killAllAgents()
    startAgent(null, { chatId: 'm2', cwd: '/tmp', provider: 'claude' })
    expect(last().model).toBeUndefined()
  })

  it('a fallback mid-session is held with set_model once, and lifted after the hour between turns', () => {
    const sid = startAgent(null, { chatId: 'm3', cwd: '/tmp', provider: 'claude' })
    const run = last()
    run.host.event(init('claude-fable-5-2'))
    const fell = {
      type: 'system',
      subtype: 'model_fallback',
      original_model: 'claude-fable-5-2',
      fallback_model: 'claude-opus-5-5',
      trigger: 'overloaded'
    }
    run.host.event(fell)
    expect(run.setModel).toEqual(['claude-opus-5-5'])
    run.host.event(fell)
    expect(run.setModel).toEqual(['claude-opus-5-5'])
    run.host.event(result)
    vi.advanceTimersByTime(FALLBACK_PIN_MS)
    sendToAgent(sid, 'next', [], { from: 'desktop' })
    vi.advanceTimersByTime(5_000)
    expect(run.setModel).toEqual(['claude-opus-5-5', 'default'])
  })
})
