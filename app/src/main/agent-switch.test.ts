import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AgentBackend, SessionHost } from './agent-backend'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  claudeStarts: [] as { host: SessionHost; killed: boolean }[],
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
vi.mock('./claude/session', () => ({
  startClaudeSession: (_opts: unknown, _ctx: unknown, host: SessionHost) => {
    const rec = { host, killed: false }
    state.claudeStarts.push(rec)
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

const { registerAgentIpc, startAgent, stopAgent, findSessionByChat, killAllAgents } =
  await import('./agent')

function fakeSender() {
  return {
    isDestroyed: () => false,
    send: () => undefined,
    on: () => undefined
  }
}

describe('agent provider switch and stop guards', () => {
  beforeEach(() => {
    killAllAgents()
    state.claudeStarts.length = 0
    state.agyStarts.length = 0
    state.chatProviders.clear()
    if (!state.handlers.has('agent:start')) registerAgentIpc()
  })

  it('does not adopt an unowned Claude session when the window switches the chat to Antigravity', () => {
    // Main started an unowned Claude session on this chat (e.g. Conductor Main).
    const claudeId = startAgent(null, { chatId: 'chat-main', cwd: '/tmp', provider: 'claude' })
    expect(findSessionByChat('chat-main')?.id).toBe(claudeId)
    expect(state.claudeStarts).toHaveLength(1)

    // The window switches the chat to Antigravity and calls agent:start.
    const handleStart = state.handlers.get('agent:start')!
    const agyId = handleStart(
      { sender: fakeSender() },
      { chatId: 'chat-main', cwd: '/tmp', provider: 'antigravity' }
    ) as string

    expect(agyId).not.toBe(claudeId)
    expect(state.claudeStarts[0].killed).toBe(true)
    expect(state.agyStarts).toHaveLength(1)
    expect(findSessionByChat('chat-main')?.id).toBe(agyId)
  })

  it('adopts an unowned session when the requested provider matches', () => {
    const agyId = startAgent(null, { chatId: 'chat-same', cwd: '/tmp', provider: 'antigravity' })
    const handleStart = state.handlers.get('agent:start')!
    const adopted = handleStart(
      { sender: fakeSender() },
      { chatId: 'chat-same', cwd: '/tmp', provider: 'antigravity' }
    ) as string

    expect(adopted).toBe(agyId)
    expect(state.agyStarts).toHaveLength(1)
    expect(findSessionByChat('chat-same')?.owned).toBe(true)
  })

  it('kills and rejects a late host.ready() call from a deliberately stopped session', () => {
    const claudeId = startAgent(null, { chatId: 'chat-zombie', cwd: '/tmp', provider: 'claude' })
    stopAgent(claudeId, 'window: chat view restarting')
    expect(findSessionByChat('chat-zombie')).toBeUndefined()

    // Simulate a late retry calling host.ready() after stopAgent already removed the session.
    let zombieKilled = false
    state.claudeStarts[0].host.ready({
      writable: true,
      send: () => true,
      interrupt: () => undefined,
      hardInterrupt: async () => true,
      kill: () => {
        zombieKilled = true
      }
    })

    expect(zombieKilled).toBe(true)
    expect(findSessionByChat('chat-zombie')).toBeUndefined()
  })
})
