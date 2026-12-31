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
  chatProviders: new Map<string, string>(),
  kv: new Map<string, string>(),
  models: new Map<string, string>(),
  items: [] as unknown[],
  mains: new Set<string>(),
  sent: [] as { channel: string; p: { text?: string } }[]
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(ch, fn),
    on: () => undefined
  },
  app: { getPath: () => '/tmp' }
}))
vi.mock('./util', () => ({ broadcastToWindows: (channel: string, p: never) => state.sent.push({ channel, p }) }))
vi.mock('./attachment-log', () => ({ noteAttachments: () => undefined }))
vi.mock('./agent-log', () => ({ agentLog: () => undefined }))
vi.mock('./stuck-step-watch', () => ({
  forgetStuckSamples: () => undefined,
  stepStuck: () => null,
  stopStep: () => false
}))
vi.mock('./mcp', () => ({ writeWorkspaceMcpConfig: () => undefined }))
vi.mock('./computer-tools', () => ({ setShellGapProbe: () => undefined }))
vi.mock('./conductor-store', () => ({ conductorOfMain: (_db: unknown, id: string) => (state.mains.has(id) ? {} : null) }))
vi.mock('./store', () => ({
  clearChatSession: () => undefined,
  // A store with nothing in it: one that cannot be read starts a chat with no tools.
  getDb: () => ({ prepare: () => ({ get: () => undefined }) }),
  getChat: () => undefined,
  swapAgentSession: () => null,
  takeCatchUp: () => null,
  takeResumeNext: () => null,
  loadChatItems: () => state.items,
  getChatProvider: (id: string) => state.chatProviders.get(id) ?? 'claude',
  setChatProvider: (id: string, p: string) => state.chatProviders.set(id, p),
  setChatSession: () => undefined,
  isChatArchived: () => false,
  archiveChats: () => undefined,
  isProjectArchived: () => false,
  archiveProject: () => undefined,
  kvGet: (k: string) => state.kv.get(k),
  kvSet: (k: string, v: string) => void state.kv.set(k, v),
  getChatModel: (id: string) => state.models.get(id) ?? null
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

vi.mock('./claude/models', () => ({
  cachedClaudeModels: () => [
    { id: '', label: 'Default', hint: '' },
    { id: 'opus', label: 'Opus 5.6', hint: '' },
    { id: 'sonnet', label: 'Sonnet 5.6', hint: '' },
    { id: 'haiku', label: 'Haiku 5.5', hint: '' }
  ]
}))

const { startAgent, sendToAgent, killAllAgents } = await import('./agent')
const { autoPickOf, noteAutoMessage, onAuto, pickForTask } = await import('./auto-model')

const last = (): (typeof state.claudeStarts)[number] => state.claudeStarts[state.claudeStarts.length - 1]
const said = (role: string, text: string): unknown => ({ kind: 'msg', msg: { role, text } })
const start = (chatId: string): string =>
  startAgent(null, { chatId, cwd: '/tmp', provider: 'claude', model: 'auto' })
const init = { type: 'system', subtype: 'init', model: 'claude-sonnet-5-6', session_id: 's1' }
const result = { type: 'result', subtype: 'success', is_error: false, result: 'ok' }

describe('a chat on Auto (shared/auto-model.ts)', () => {
  beforeEach(() => {
    killAllAgents()
    state.claudeStarts.length = 0
    state.kv.clear()
    state.models.clear()
    state.mains.clear()
    state.items = []
    state.sent.length = 0
  })

  it('starts on the model its first message calls for, never on "auto"', () => {
    state.items = [said('user', 'Add a filter to the list')]
    start('a1')
    expect(last().model).toBe('sonnet')
    expect(autoPickOf('a1')).toMatchObject({ level: 'normal', label: 'Sonnet 5.6' })
  })

  it('judges the first message when nothing was written at the start', () => {
    const id = start('a2')
    expect(last().model).toBeUndefined()
    sendToAgent(id, 'Fix the typo in the footer')
    expect(last().setModel).toEqual(['haiku'])
  })

  it('a chat already under way keeps what it ran, and so does a Conductor', () => {
    state.items = [said('user', 'Fix the typo'), said('assistant', 'Done')]
    state.kv.set('model.auto.from:a3', 'opus')
    start('a3')
    expect(last().model).toBe('opus')
    state.items = [said('user', 'Fix the typo')]
    state.mains.add('m')
    state.kv.set('cove.model', 'opus')
    start('m')
    expect(last().model).toBe('opus')
    expect(autoPickOf('m')?.level).toBeNull()
  })

  it('stays put on ordinary messages and moves up between turns when stuck', () => {
    state.items = [said('user', 'Add a filter to the list')]
    const id = start('a4')
    const run = last()
    // The first message is what was judged: not a sign of trouble, whatever it says.
    sendToAgent(id, 'Add a filter, it is still broken')
    run.host.event(init)
    run.host.event(result)
    sendToAgent(id, 'rename it too', [], { from: 'desktop', standalone: true })
    run.host.event(result)
    sendToAgent(id, 'it is still broken', [], { from: 'desktop', standalone: true })
    expect(run.setModel).toEqual([])
    // Mid-turn: noted, not switched.
    sendToAgent(id, 'same error again', [], { from: 'desktop', standalone: true })
    expect(run.setModel).toEqual([])
    expect(autoPickOf('a4')?.id).toBe('opus')
    run.host.event(result)
    // No request had carried it: it has a turn of its own, and that one ends too.
    run.host.event(result)
    sendToAgent(id, 'go on', [], { from: 'desktop', standalone: true })
    expect(run.setModel).toEqual(['opus'])
    expect(state.sent.filter((s) => s.channel === 'chat:notice').map((s) => s.p.text)).toEqual([
      '↑ Auto: Opus 5.6 from here (it was stuck).'
    ])
  })

  it('a failed review moves an agent up at its next message', () => {
    pickForTask('a5', { text: 'Add a filter', role: 'builder' })
    const id = start('a5')
    last().host.event(init)
    last().host.event(result)
    noteAutoMessage('a5', '', true)
    sendToAgent(id, 'Fix these findings', [], { from: 'desktop', via: 'conductor', standalone: true })
    expect(last().setModel).toEqual(['opus'])
  })

  it('a picked model is left alone, and is not on Auto', () => {
    state.kv.set('cove.model', 'auto')
    state.models.set('a6', 'opus')
    expect(onAuto('a6')).toBe(false)
    expect(onAuto('other')).toBe(true)
    const id = startAgent(null, { chatId: 'a6', cwd: '/tmp', provider: 'claude', model: 'opus' })
    sendToAgent(id, 'Fix the typo')
    expect(last().model).toBe('opus')
    expect(last().setModel).toEqual([])
    expect(autoPickOf('a6')).toBeNull()
  })
})
