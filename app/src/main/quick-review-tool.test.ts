import { describe, it, expect, vi, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { tmpdir } from 'node:os'

/**
 * A quick review only on the person's own words (shared/quick-review.ts): the note in Main's message, and
 * conductor_quick_review, which stops a running review agent and never the check before landing.
 */
const h = vi.hoisted(() => ({
  db: null as unknown,
  events: new Map<string, { ts: number; data: string }[]>(),
  did: [] as string[],
  kv: new Map<string, string>(),
  working: new Set<string>()
}))
vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined },
  app: { getPath: () => tmpdir() }
}))
vi.mock('./session-git', () => ({
  cachedGit: () => ({}),
  freshGit: async () => ({}),
  forgetGit: () => undefined,
  setGitUpdateHandler: () => undefined
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./prompts', () => ({ setConductorProbe: () => undefined }))
vi.mock('./agent-log', () => ({ agentLog: () => undefined }))
vi.mock('./companion/rpc', () => ({
  stopFromDot: async (chatId: string) => {
    h.did.push(`stop ${chatId}`)
    return true
  },
  askFromDot: async (chatId: string, text: string) => {
    h.did.push(`send ${chatId} ${text}`)
    return { ok: true }
  },
  sendFromCard: async () => ({ ok: true })
}))
vi.mock('./store', () => ({
  getDb: () => h.db,
  getChat: () => ({ cwd: '/tmp/wt', title: 'x' }),
  getWorkspace: (id: string) =>
    ({ w1: { name: 'superagent', path: '' }, w2: { name: 'opencrew', path: '' } })[id] ?? null,
  createChat: () => 'x',
  listChatEvents: () => [],
  lastChatPreview: () => null,
  recentChatTexts: () => [],
  markPendingBranch: () => undefined,
  setChatTitle: () => undefined,
  tailChatEvents: (chatId: string) => h.events.get(chatId) ?? [],
  openCards: () => [],
  kvGet: (k: string) => h.kv.get(k),
  kvSet: (k: string, v: string) => void h.kv.set(k, v),
  kvDel: (k: string) => void h.kv.delete(k)
}))

const tools = await import('./conductor-tools')
const { enableConductor, connectChat, setReviewOf } = await import('./conductor-store')

type ToolFn = (
  args: Record<string, unknown>
) => Promise<{ content: { text: string }[]; isError?: boolean }>
const call = async (args: Record<string, unknown>): Promise<{ text: string; error: boolean }> => {
  const m = new Map<string, ToolFn>()
  tools.registerConductorTools(
    {
      registerTool: (name: string, _d: unknown, fn: ToolFn) => m.set(name, fn),
      tool: () => undefined
    } as never,
    { chatId: 'main' }
  )
  const r = await m.get('conductor_quick_review')!(args)
  return { text: r.content.map((c) => c.text).join('\n'), error: !!r.isError }
}
const person = (text: string, ago = 5_000): void => {
  h.events.set('main', [{ ts: Date.now() - ago, data: JSON.stringify({ kind: 'user', text }) }])
}
const QUICK = 'asked for a QUICK review'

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
    INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1),
      ('rev', 'w1', 'Shared signal branch', 2), ('gate', 'w1', 'Review: header', 3), ('build', 'w1', 'Faster page load', 4);
  `)
  h.db = db
  h.did = []
  h.events.clear()
  h.kv = new Map([['conductor.reviewRole:rev', '1']])
  h.working = new Set(['rev', 'gate', 'build'])
  tools.setGeneratingProbe((id) => h.working.has(id))
  enableConductor(db, 'w1', { makeMain: () => 'main' })
  for (const id of ['rev', 'gate', 'build']) connectChat(db as never, 'w1', id) // #101 #102 #103
  setReviewOf(db as never, 'gate', 'build') // the full check before landing
})

describe('the note in the message', () => {
  it('"dont do it yourself" says to hand the work over, once and in this turn (shared/who-builds.ts)', () => {
    expect(tools.conductorTurnPrefix('main', 'dont do it yourself')).toContain('THE PERSON WANTS AN AGENT ON THIS')
    expect(tools.conductorTurnPrefix('main', 'do it yourself')).not.toContain('THE PERSON WANTS AN AGENT ON THIS')
  })
  it('names the running review for "quicker please", never the landing check or a builder', () => {
    const p = tools.conductorTurnPrefix('main', 'quicker please')
    expect(p).toContain(QUICK)
    const note = p.slice(p.indexOf(QUICK))
    expect(note).toContain('#101')
    expect(note).not.toContain('#102')
    expect(note).not.toContain('#103')
  })
  it('is not there for work about speed, even while a review runs', () => {
    for (const t of [
      'make the page load faster',
      'the login is too slow, fix it',
      'review the PR that makes the page load faster'
    ])
      expect(tools.conductorTurnPrefix('main', t)).not.toContain(QUICK)
  })
  it('a bare "faster" says nothing when only the landing check runs', () => {
    h.working = new Set(['gate', 'build'])
    expect(tools.conductorTurnPrefix('main', 'faster')).not.toContain(QUICK)
  })
})

describe('conductor_quick_review', () => {
  it('stops the review agent, then has it finish from reading', async () => {
    person('quicker please')
    const r = await call({ ticket: 101 })
    expect(r.error).toBe(false)
    expect(h.did).toHaveLength(2)
    expect(h.did[0]).toBe('stop rev')
    expect(h.did[1]).toMatch(/^send rev The person wants this review quicker/)
  })
  it.each([
    ['the landing check', 102, 'quicker please', 'always runs in full'],
    ['a builder', 103, 'quicker please', 'is not a review'],
    ['work about speed', 101, 'make the page load faster', 'does not ask for a quicker review'],
    ['no words at all', 101, '', 'does not ask for a quicker review']
  ])('refuses %s, and stops nothing', async (_n, ticket, words, why) => {
    if (words) person(words)
    const r = await call({ ticket })
    expect(r.error).toBe(true)
    expect(r.text).toContain(why)
    expect(h.did).toEqual([])
  })
  it('asked twice, it stops the agent once: a second stop would cut the quick review itself', async () => {
    person('quicker please')
    h.kv.set('conductor.reviewRole:twice', '1')
    ;(h.db as Database.Database)
      .prepare(
        "INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('twice', 'w1', 'Twice', 5)"
      )
      .run()
    connectChat(h.db as never, 'w1', 'twice') // #104
    h.working.add('twice')
    expect((await call({ ticket: 104 })).error).toBe(false)
    expect((await call({ ticket: 104 })).text).toContain('already')
    expect(h.did.filter((d) => d.startsWith('stop'))).toHaveLength(1)
  })
  it('refuses an old request and a review that is not working', async () => {
    person('quicker please', 40 * 60_000)
    expect((await call({ ticket: 101 })).error).toBe(true)
    person('quicker please')
    h.working.clear()
    expect((await call({ ticket: 101 })).text).toContain('not working now')
    expect(h.did).toEqual([])
  })
  it('writes no review state: the check before landing still has to run', async () => {
    person('quicker please')
    await call({ ticket: 101 })
    const rows = (h.db as Database.Database).prepare('SELECT conductorReview FROM chats').all() as {
      conductorReview: string | null
    }[]
    expect(rows.every((x) => x.conductorReview === null)).toBe(true)
  })
})
