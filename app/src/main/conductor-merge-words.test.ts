import { beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { tmpdir } from 'node:os'

/** What the Conductor says when a merge landed but more was written ('late'), or a repo is nested. */
const h = vi.hoisted(() => ({
  db: null as unknown,
  merge: {} as { ok: boolean; reason?: string; detail?: string }
}))
vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined },
  app: { getPath: () => tmpdir() }
}))
vi.mock('./session-git', () => ({
  cachedGit: () => ({}),
  freshGit: async () => ({ unmerged: 1, branch: 'b' }),
  forgetGit: () => undefined,
  setGitUpdateHandler: () => undefined
}))
vi.mock('./chat-copy', () => ({ mergeCopy: async () => h.merge }))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./prompts', () => ({ setConductorProbe: () => undefined }))
vi.mock('./agent-log', () => ({ agentLog: () => undefined }))
vi.mock('./store', () => ({
  getDb: () => h.db,
  getChat: () => ({ cwd: '/nowhere/wt', title: 'x' }),
  getWorkspace: () => ({ name: 'p', path: '/nowhere' }),
  listChatEvents: () => [],
  lastChatPreview: () => null,
  recentChatTexts: () => [],
  // The person's own go, which a merge needs (the cases below are about what comes after it).
  tailChatEvents: () => [{ kind: 'user', ts: Date.now(), data: JSON.stringify({ kind: 'user', text: 'merge #101' }) }],
  tailChatTexts: () => [],
  openCards: () => [],
  kvGet: () => undefined,
  kvSet: () => undefined,
  kvDel: () => undefined
}))

const card = vi.hoisted(() => ({ ask: vi.fn(async (..._a: unknown[]) => false) }))
vi.mock('./hooks', async (real) => ({ ...(await real<object>()), requestApproval: card.ask }))
const tools = await import('./conductor-tools')
const { enableConductor, connectChat } = await import('./conductor-store')

type ToolFn = (a: Record<string, unknown>) => Promise<{ content: { text: string }[] }>
const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
  const m = new Map<string, ToolFn>()
  tools.registerConductorTools(
    {
      registerTool: (n: string, _d: unknown, fn: ToolFn) => m.set(n, fn),
      tool: () => undefined
    } as never,
    { chatId: 'main' }
  )
  return (await m.get(name)!(args)).content.map((c) => c.text).join('\n')
}
const every = async (): Promise<string[]> => [
  await call('conductor_close_session', { ticket: 101, how: 'merge' }),
  await call('conductor_merge_session', { ticket: 101 }),
  (await tools.conductorMergeFor('w1', 'build')).error ?? ''
]

beforeEach(() => {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, conductorChatId TEXT,
      conductorNextTicket INTEGER NOT NULL DEFAULT 101, conductorRouting TEXT NOT NULL DEFAULT 'confirm');
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER,
      incognito INTEGER NOT NULL DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT, conductorKeepOff INTEGER NOT NULL DEFAULT 0,
      conductorNudges INTEGER NOT NULL DEFAULT 0, conductorNudgedAt INTEGER, conductorKeepNote TEXT, conductorReview TEXT, conductorReviewOf TEXT, conductorState TEXT, conductorStateWhy TEXT, conductorStateBy TEXT, conductorStateVersion INTEGER, conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT);
    INSERT INTO workspaces (id) VALUES ('w1');
    INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1), ('build', 'w1', 'Faster', 2);
  `)
  h.db = db
  enableConductor(db, 'w1', { makeMain: () => 'main' })
  connectChat(db as never, 'w1', 'build') // #101
})

it('late: says that the changes are in the project and what is left', async () => {
  h.merge = { ok: false, reason: 'late' }
  for (const said of await every()) {
    expect(said).toContain('Its changes are in the project')
    expect(said).not.toContain('Could not merge')
  }
})

it('nested: names the folder', async () => {
  h.merge = { ok: false, reason: 'nested', detail: 'tool' }
  for (const said of await every()) expect(said).toContain('tool in this chat is a git repository')
})

it('any other reason reads as before', async () => {
  h.merge = { ok: false, reason: 'conflict' }
  const [close, merge, phone] = await every()
  expect(close).toBe('Could not merge it (conflict). Nothing was closed.')
  expect(merge).toContain('(conflict).')
  expect(phone).toBe('conflict')
})

it('in a turn from the Watch a merge asks on a card first, and a no leaves everything as it is', async () => {
  const { noteSend, forgetWatchTurnsForTests } = await import('./watch-turn')
  h.merge = { ok: false, reason: 'conflict' }
  noteSend('main', { watch: true })
  try {
    expect(await call('conductor_merge_session', { ticket: 101 })).toContain('Blocked by Superagent')
    expect(await call('conductor_close_session', { ticket: 101, how: 'merge' })).toContain('Nothing was closed')
    expect(card.ask).toHaveBeenCalledTimes(2)
    expect(card.ask.mock.calls[0][4]).toBe('guardrail')
    card.ask.mockResolvedValue(true)
    expect(await call('conductor_merge_session', { ticket: 101 })).toContain('(conflict).')
  } finally {
    forgetWatchTurnsForTests()
  }
})

it('asks too when the agent being merged works on a Watch message (W3)', async () => {
  const { noteSend, forgetWatchTurnsForTests } = await import('./watch-turn')
  h.merge = { ok: false, reason: 'conflict' }
  card.ask.mockReset().mockResolvedValue(false)
  try {
    await call('conductor_merge_session', { ticket: 101 })
    expect(card.ask).not.toHaveBeenCalled() // an ordinary turn, an ordinary agent
    noteSend('build', { watch: true })
    expect(await call('conductor_merge_session', { ticket: 101 })).toContain('Blocked by Superagent')
    expect(await call('conductor_close_session', { ticket: 101, how: 'merge' })).toContain('Nothing was closed')
    expect(card.ask).toHaveBeenCalledTimes(2)
  } finally {
    forgetWatchTurnsForTests()
  }
})
