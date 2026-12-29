import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'

/** App-boundary regression: instructions and tools, never a claim about model behaviour. */
const h = vi.hoisted(() => ({
  db: null as unknown,
  said: [] as (
    string | { text: string; source?: string; replyTo?: { role: string; text: string } }
  )[]
}))
vi.mock('electron', () => ({
  app: { getVersion: () => 'test' },
  ipcMain: { handle: () => undefined }
}))
const git = vi.hoisted(() => ({
  facts: { branch: 'b', unmerged: 2, files: ['a.ts'] } as {
    branch?: string
    unmerged?: number
    files?: string[]
  }
}))
vi.mock('./session-git', () => ({
  cachedGit: () => git.facts,
  freshGit: async () => git.facts,
  forgetGit: () => undefined,
  setGitUpdateHandler: () => undefined
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./mail', () => ({ mailConnected: () => false }))
vi.mock('./store', () => ({
  DESKTOP_WORKSPACE_ID: '__desktop__',
  getDb: () => h.db,
  getChat: () => ({ cwd: '/tmp/wt', title: 'x' }),
  getWorkspace: () => ({ name: 'proj', path: '' }),
  createChat: () => 'x',
  listChatEvents: () => [],
  lastChatPreview: () => null,
  recentChatTexts: () => [],
  markPendingBranch: () => undefined,
  setChatTitle: () => undefined,
  tailChatEvents: () =>
    h.said.map((m) => ({
      data: JSON.stringify({ kind: 'user', ...(typeof m === 'string' ? { text: m } : m) })
    })),
  openCards: () => []
}))

const { conductorTurnPrefix, registerConductorTools } = await import('./conductor-tools')
const { enableConductor } = await import('./conductor-store')
const { conductorPrompt } = await import('../shared/conductor')

beforeEach(() => {
  h.said = []
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, conductorChatId TEXT,
      conductorNextTicket INTEGER NOT NULL DEFAULT 101, conductorRouting TEXT NOT NULL DEFAULT 'confirm');
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER,
      incognito INTEGER NOT NULL DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT, conductorKeepOff INTEGER NOT NULL DEFAULT 0,
      conductorNudges INTEGER NOT NULL DEFAULT 0, conductorNudgedAt INTEGER, conductorKeepNote TEXT, conductorReview TEXT, conductorReviewOf TEXT, conductorState TEXT, conductorStateWhy TEXT, conductorStateBy TEXT, conductorStateVersion INTEGER, conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT);
    INSERT INTO workspaces (id) VALUES ('w1');
    INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1);
  `)
  h.db = db
  enableConductor(db, 'w1', { makeMain: () => 'main' })
})

// Real prompt builder, Conductor registration, provider and JSON-RPC encoding;
// no real provider process, network connection or model session.
vi.mock('./external-browser', () => ({
  browserFor: () => '',
  browserScope: () => '',
  browserName: () => ''
}))
vi.mock('./accounts', () => ({
  limitFromCodexRateLimits: () => null,
  limitFromEvent: () => null,
  setFollowProbe: () => {}
}))
vi.mock('./chat-browser-tabs', () => ({ paneOpenPage: () => null }))
vi.mock('./repo-set', () => ({ describeRepoSet: () => undefined }))
vi.mock('./mcp', () => ({
  workspaceMcpUrl: (ws: string, chat: string) => `http://localhost:1234/mcp/${ws}/${chat}`
}))
vi.mock('./hooks', () => ({ requestApproval: vi.fn(), reportAgentLifecycle: vi.fn() }))
vi.mock('./computer-guard', () => ({ computerShellVerdict: () => null }))
vi.mock('./codex/exec', () => ({ codexExec: vi.fn() }))
vi.mock('./codex/model-cache', () => ({ rememberCodexModels: vi.fn() }))
import type { AgentBackend, SessionHost } from './agent-backend'
import { buildAppendedPrompt } from './prompts'
import { addRule } from './conductor-rules'
import { CONDUCTOR_DELEGATION_RULE } from '../shared/conductor-delegation'
import { CodexClient } from './codex/client'
import { startCodexSession } from './codex/session'

let client: CodexClient
let backend: AgentBackend | undefined
let calls: Array<{ method: string; params: Record<string, unknown> }>
const settle = () => new Promise((resolve) => setImmediate(resolve))
beforeEach(() => {
  addRule(
    h.db as Database.Database,
    'w1',
    "Don't start an agent for small things like a text change, a one-line fix or a quick lookup: do it directly (or answer it) in Main, and start an agent only for real work."
  )
  calls = []
  vi.spyOn(CodexClient.prototype, 'start').mockImplementation(async function (this: CodexClient) {
    client = this
  })
  vi.spyOn(CodexClient.prototype, 'alive', 'get').mockReturnValue(true)
  vi.spyOn(CodexClient.prototype, 'modelList').mockResolvedValue([
    { id: 'gpt-test', label: 'Codex', hint: '', isDefault: true }
  ])
  vi.spyOn(CodexClient.prototype, 'request').mockImplementation(async (method, params = {}) => {
    calls.push({ method, params })
    if (method.startsWith('thread/')) return { thread: { id: 'thread-1' } }
    if (method === 'turn/start') return { turn: { id: 'turn-1' } }
    return { data: [] }
  })
})
afterEach(() => {
  backend?.kill()
  backend = undefined
  ;(h.db as Database.Database).close()
  vi.restoreAllMocks()
})
function offered(chatId = 'main'): string[] {
  const names: string[] = []
  registerConductorTools({ registerTool: (name: string) => names.push(name) } as never, { chatId })
  return names
}
async function open(resumeSessionId?: string) {
  const host: SessionHost = {
    ready: (b) => {
      backend = b
    },
    event: () => {},
    stderr: () => {},
    exit: () => {},
    resumeLost: () => {
      throw new Error('Unexpected lost thread')
    },
    limit: () => {}
  }
  startCodexSession(
    {
      provider: 'codex',
      cwd: '/project',
      workspaceId: 'w1',
      chatId: 'main',
      resumeSessionId,
      permissionMode: 'plan'
    },
    { env: {} },
    host
  )
  await settle()
}
function send(text: string) {
  expect(backend!.send(conductorTurnPrefix('main', text) + text, [], [])).toBe(true)
}
function assertTools() {
  expect(offered()).toEqual(
    expect.arrayContaining(['conductor_spawn_session', 'conductor_send_to_session'])
  )
  expect(offered('ordinary-chat')).toEqual([])
}

describe('Conductor delegation on the Codex wire', () => {
  it.each([undefined, 'saved-thread'])(
    'sends the whole role and MCP server on start/resume (%s)',
    async (resume) => {
      await open(resume)
      const request = calls.find((c) => c.method === (resume ? 'thread/resume' : 'thread/start'))!
      expect(request).toBeDefined()
      const prompt = request.params.developerInstructions as string
      expect(prompt).toContain(conductorPrompt('confirm'))
      expect(prompt).toContain(CONDUCTOR_DELEGATION_RULE)
      expect(prompt).toContain(
        "Don't start an agent for small things like a text change, a one-line fix or a quick lookup: do it directly (or answer it) in Main, and start an agent only for real work."
      )
      expect(prompt).toContain('You are in plan mode')
      expect(request.params).toMatchObject({
        sandbox: 'read-only',
        approvalPolicy: 'on-request',
        config: {
          features: { computer_use: false },
          mcp_servers: {
            'cove-browser': { url: 'http://localhost:1234/mcp/w1/main' }
          }
        }
      })
      if (resume) expect(request.params.threadId).toBe(resume)
      assertTools()
      send('Make an Instagram post for 2027 submissions.')
      await settle()
      expect(JSON.stringify(calls.find((c) => c.method === 'turn/start')?.params.input)).toContain(
        CONDUCTOR_DELEGATION_RULE
      )
    }
  )
  it('sends the role after compaction without relying on earlier history', async () => {
    await open('saved-thread')
    send('Make an Instagram post for 2027 submissions.')
    await settle()
    client.emit('notification', 'thread/compacted', { threadId: 'thread-1' })
    client.emit('notification', 'turn/completed', {
      threadId: 'thread-1',
      turn: { id: 'turn-1', status: 'completed' }
    })
    // Codex owns compaction. Test only the app's next wire payload, not model retention.
    calls.length = 0
    send('Change the artwork caption and keep the same agent on it.')
    await settle()
    const next = calls.find((c) => c.method === 'turn/start')!
    expect(JSON.stringify(next.params.input)).toContain(CONDUCTOR_DELEGATION_RULE)
    expect(calls.some((c) => c.method.startsWith('thread/'))).toBe(false)
    assertTools()
  })
  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s gets the standing rule and per-turn reminder',
    (provider) => {
      expect(buildAppendedPrompt({ provider, chatId: 'main', workspaceId: 'w1' })).toContain(
        CONDUCTOR_DELEGATION_RULE
      )
      for (let n = 0; n < 8; n++)
        expect(conductorTurnPrefix('main', 'A follow-up')).toContain(CONDUCTOR_DELEGATION_RULE)
      expect(
        buildAppendedPrompt({ provider, chatId: 'ordinary-chat', workspaceId: 'w1' })
      ).not.toContain(CONDUCTOR_DELEGATION_RULE)
    }
  )
})
