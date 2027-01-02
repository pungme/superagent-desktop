import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EventEmitter } from 'node:events'
import Database from 'better-sqlite3'

/**
 * What the Sessions panel shows without a word from the workers: a one-line summary when a worker's
 * turn ends, and "Needs you" (with what it asks) while one of its approvals is open.
 */
const h = vi.hoisted(() => ({ db: null as unknown, sent: [] as string[] }))

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('./util', () => ({ broadcastToWindows: (c: string) => h.sent.push(c) }))
vi.mock('./prompts', () => ({ setConductorProbe: () => undefined }))
vi.mock('./store', () => ({
  onChatsCleared: () => undefined,
  getDb: () => h.db,
  getChatIdBySession: (s: string) => s,
  getChat: () => ({ cwd: null }),
  getWorkspace: () => ({ name: 'proj', path: '/tmp' }),
  createChat: () => 'x',
  listChatEvents: () => [],
  lastChatPreview: () => null,
  recentChatTexts: () => [],
  markPendingBranch: () => undefined,
  setChatTitle: () => undefined
}))

const { agentsAtWork, needsThePerson, waitsForChecks, finishedAt, promptSince, setStoppedProbe, failedAgentStopped, watchConductor, sessionsOf, setGeneratingProbe } = await import('./conductor-tools')
const { mainEditNote } = await import('./main-edits')
const { enableConductor, connectChat, getConductor } = await import('./conductor-store')

let logBus: EventEmitter
let hookBus: EventEmitter

beforeEach(() => {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, conductorChatId TEXT,
      conductorNextTicket INTEGER NOT NULL DEFAULT 101, conductorRouting TEXT NOT NULL DEFAULT 'confirm');
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER,
      incognito INTEGER NOT NULL DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT,
      conductorKeepOff INTEGER NOT NULL DEFAULT 0, conductorNudges INTEGER NOT NULL DEFAULT 0, conductorNudgedAt INTEGER, conductorKeepNote TEXT, conductorReview TEXT, conductorReviewOf TEXT, conductorState TEXT, conductorStateWhy TEXT, conductorStateBy TEXT, conductorStateVersion INTEGER, conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT);
    INSERT INTO workspaces (id) VALUES ('w1');
    INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1), ('wk', 'w1', 'Fix header', 2);
  `)
  h.db = db
  h.sent.length = 0
  enableConductor(db, 'w1', { makeMain: () => 'main' })
  connectChat(db, 'w1', 'wk')
  logBus = new EventEmitter()
  hookBus = new EventEmitter()
  watchConductor(logBus, hookBus)
  setGeneratingProbe(() => false)
})

const sessions = (): ReturnType<typeof sessionsOf> => sessionsOf(getConductor(h.db as never, 'w1')!)

describe('conductor: what the workers say without being asked', () => {
  it('leaves the first sentence of its last reply when a turn ends', () => {
    logBus.emit('event', {
      event: {
        chatId: 'wk',
        data: { kind: 'assistant', text: 'I fixed the header so it never wraps. More detail here.' }
      }
    })
    logBus.emit('event', { event: { chatId: 'wk', data: { kind: 'turn_end' } } })
    expect(sessions()[0].summary).toBe('I fixed the header so it never wraps.')
    expect(h.sent).toContain('conductor:changed')
  })

  it('shows Needs you, and what it asks, until the approval is answered', () => {
    hookBus.emit('approval', {
      requestId: 'r1',
      sessionId: 'wk',
      toolName: 'Run',
      preview: 'Run: rm -rf build'
    })
    expect(sessions()[0].status).toBe('needs-you')
    expect(sessions()[0].approval).toMatchObject({ requestId: 'r1', preview: 'Run: rm -rf build' })
    expect(sessions()[0].approval).toMatchObject({
      line: 'Wants to remove build and everything in it',
      risk: 'deletes recursively'
    })
    hookBus.emit('approval-end', { requestId: 'r1' })
    expect(sessions()[0].status).toBe('idle')
    expect(sessions()[0].approval).toBeUndefined()
  })

  it('the Live Activity hears of the agents that work or ask, with the request, and of no other', () => {
    expect(agentsAtWork('w1')).toEqual([])
    setGeneratingProbe((c) => c === 'wk')
    expect(agentsAtWork('w1')).toMatchObject([{ chatId: 'wk', state: 'working' }])
    hookBus.emit('approval', { requestId: 'r1', sessionId: 'wk', toolName: 'Run', preview: 'Run: ls' })
    expect(agentsAtWork('w1')).toMatchObject([{ chatId: 'wk', state: 'needs-you', request: 'r1' }])
    expect(needsThePerson('w1')).toMatchObject([{ chatId: 'wk', request: 'r1', kind: 'permission', at: promptSince('wk') }])
    expect(promptSince('wk')).toBeGreaterThan(Date.now() - 5000)
    hookBus.emit('approval-end', { requestId: 'r1' })
    expect(promptSince('wk')).toBeUndefined()
    expect(needsThePerson('w1')).toEqual([])
  })

  it('"for CI or a review" only when that is what every waiting agent waits for', () => {
    const db = h.db as InstanceType<typeof Database>
    const put = (why: string, id = 'wk'): void =>
      void db.prepare("UPDATE chats SET conductorState = 'waiting', conductorStateWhy = ?, conductorStateBy = 'agent' WHERE id = ?").run(why, id)
    expect(waitsForChecks('w1')).toBe(false)
    const got = ['CI', 'review', 'CI, checks every 5 min', 'Apple review (+1 more)', 'deploy', 'a reply', 'review fixes', 'not on main yet', 'asks you: ship it?'].map((why) => {
      put(why)
      return waitsForChecks('w1')
    })
    expect(got).toEqual([true, true, true, true, false, false, false, false, false])
    put('CI')
    db.prepare("INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('w2', 'w1', 'Other', 3)").run()
    connectChat(h.db as never, 'w1', 'w2')
    put('a reply', 'w2')
    expect(waitsForChecks('w1')).toBe(false)
  })

  it('finished, for the Live Activity: ready or done; not waiting, put off, idle, stopped, closed or failed', () => {
    const now = Date.now()
    const db = h.db as InstanceType<typeof Database>
    const put = (state: string): void =>
      void db.prepare("UPDATE chats SET conductorState = ?, conductorStateBy = 'person', conductorStateAt = ? WHERE id = 'wk'").run(state, now)
    const got = ['done', 'ready', 'waiting', 'later', 'idle', 'needs-you'].map((s) => {
      put(s)
      return [s, sessions()[0].state, finishedAt('wk', now)]
    })
    for (const [, shown, fin] of got) expect([shown, fin]).toEqual([shown, shown === 'done' || shown === 'ready'])
    expect(got.map((g) => g[2])).toContain(true)
    put('done')
    setStoppedProbe(() => false, () => now - 2000)
    expect(finishedAt('wk', now)).toBe(false)
    expect(finishedAt('solo', now)).toBe(false)
    setStoppedProbe(() => false, () => now - 60 * 60_000)
    expect(finishedAt('wk', now)).toBe(true)
    db.prepare("UPDATE chats SET conductorClosedAt = ? WHERE id = 'wk'").run(now)
    expect(finishedAt('wk', now)).toBe(false)
    // An ordinary chat: its turn ended by itself.
    const end = (o: object): void => void logBus.emit('event', { event: { chatId: 'solo', data: { kind: 'turn_end', ...o } } })
    end({})
    expect(finishedAt('solo', now)).toBe(true)
    end({ ok: false })
    expect(finishedAt('solo', now)).toBe(false)
    logBus.emit('event', { event: { chatId: 'solo', data: { kind: 'assistant', text: "You've hit your usage limit · resets 3pm" } } })
    end({})
    expect(finishedAt('solo', now)).toBe(false)
    setStoppedProbe(() => false, () => 0)
  })

  it("a Conductor's file edits are counted from the turn's end and from the person's words, not a notice's", () => {
    const edit = (): string => mainEditNote({ session_id: 'main', tool_name: 'Edit', tool_input: { file_path: '/p/a.ts' } })
    const say = (data: object): unknown => logBus.emit('event', { event: { chatId: 'main', data } })
    for (const over of [{ kind: 'turn_end' }, { kind: 'user', text: 'now the footer' }]) {
      expect(edit() + edit()).toBe('')
      say(over)
      expect(edit() + edit()).toBe('')
      say({ kind: 'user', text: '[Superagent] heartbeat', source: 'superagent' })
      expect(edit()).toContain('3 file edits')
      say({ kind: 'turn_end' })
    }
  })

  it('ignores a chat that is not a session', () => {
    logBus.emit('event', {
      event: {
        chatId: 'other',
        data: { kind: 'assistant', text: 'Hello there, this is long enough.' }
      }
    })
    logBus.emit('event', { event: { chatId: 'other', data: { kind: 'turn_end' } } })
    expect(h.sent).toEqual([])
  })

  it('keeps a Stop pressed after the retries ran out, so a restart does not read it as an error', () => {
    const say = (data: object): unknown => logBus.emit('event', { event: { chatId: 'wk', data } })
    const fail = (): void => {
      say({ kind: 'assistant', text: 'API Error: 500 Internal server error' })
      say({ kind: 'turn_end', ok: true, paused: true })
    }
    const saved = (): unknown =>
      (h.db as InstanceType<typeof Database>).prepare("SELECT conductorStateWhy AS why FROM chats WHERE id = 'wk'").get()
    fail()
    expect(saved()).toEqual({ why: 'stopped on an error' })
    expect(failedAgentStopped('wk')).toBe(true)
    expect(saved()).toEqual({ why: 'stopped' })
    expect(failedAgentStopped('wk')).toBe(false)
    // A new message is new work: the next failure is one again.
    say({ kind: 'user', text: 'go on' })
    fail()
    expect(saved()).toEqual({ why: 'stopped on an error' })
    // Mid-turn the Stop is the turn's own business.
    setGeneratingProbe(() => true)
    expect(failedAgentStopped('wk')).toBe(false)
    expect(saved()).toEqual({ why: 'stopped on an error' })
  })
})
