import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'

/**
 * Superagent quit in the middle of an app's own job: started, it is not started again; never
 * started, it runs once. The real routines on a database in memory; a quit drops everything else.
 */
const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, on: () => undefined },
  BrowserWindow: { getAllWindows: () => [] },
  Notification: { isSupported: () => false },
  powerMonitor: { on: () => undefined },
  app: { getPath: () => '/tmp' }
}))
vi.mock('./browser', () => ({}))
vi.mock('./automation', () => ({}))
vi.mock('./mcp', () => ({}))
vi.mock('./store', () => ({ getDb: () => h.db, kvGet: () => null }))
vi.mock('./claude/routine', () => ({}))
vi.mock('./codex/routine', () => ({}))
vi.mock('./antigravity/routine', () => ({}))
vi.mock('./accounts', () => ({}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./hooks', () => ({ requestApproval: vi.fn() }))
vi.mock('./open-request', () => ({ askToOpen: vi.fn() }))
vi.mock('./app-hotkey', () => ({ bringAppForward: vi.fn() }))
vi.mock('./dot-link', () => ({}))
vi.mock('./dot-projects', () => ({ allProjects: () => [] }))
vi.mock('./companion/reaper', () => ({}))
vi.mock('./app-tools-more', () => ({ registerMoreAppTools: vi.fn() }))
vi.mock('./companion/rpc', () => ({}))

import { CATALOG } from '../shared/app-catalog'

const APP = 'a1b2c3d4e5f6'
const JOB = CATALOG.find((c) => c.id === 'weekly-report')!.agent!.own!.job
// Friday 2026-10-09, when the job is due.
const DUE = new Date(2026, 9, 9, 15, 0).getTime()
let db: Database.Database
/** Every job the agent was given, over all starts of the app. */
let given: string[]
let working: boolean
let latest: { text: string; at: number } | undefined
/** Where the quit comes: before the words are in the chat, or never (null). */
let hang: boolean
let app: { r: typeof import('./routines'); own: typeof import('./user-app-own') }

const row = (): Record<string, unknown> => db.prepare('SELECT * FROM routines').get() as Record<string, unknown>
const runs = (): { status: string; summary: string }[] =>
  db.prepare('SELECT status, summary FROM routine_runs ORDER BY startedAt').all() as never
const log = (kind: string, data: object): void => {
  db.prepare('INSERT INTO chat_events (chatId, seq, ts, kind, data) VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM chat_events), ?, ?, ?)').run(
    'c1', Date.now(), kind, JSON.stringify({ kind, ...data })
  )
}
async function start(): Promise<void> {
  vi.resetModules()
  app = { own: await import('./user-app-own'), r: await import('./routines') }
  app.own.setAppJob((x, goOn) =>
    app.own.runOwnJob(
      x,
      {
        app: () => ({ origin: 'ours', catalogId: 'weekly-report', chatId: 'c1' }),
        working: () => working,
        waits: () => null,
        send: async (_c, text) => {
          if (hang) return new Promise(() => undefined)
          log('user', { text, source: 'superagent' })
          given.push(text)
          working = true
          return { ok: true }
        },
        latest: () => latest,
        now: Date.now,
        sleep: (ms) => new Promise((go) => setTimeout(go, ms))
      },
      goOn
    )
  )
  app.r.startRoutines()
}
/** Everything in memory is gone, the agent's turn too. */
function quit(): void {
  app.r.stopRoutines()
  // clearAllTimers sets the clock back too.
  const now = Date.now()
  vi.clearAllTimers()
  vi.setSystemTime(now)
  working = false
}
const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

beforeEach(async () => {
  vi.useFakeTimers({ now: DUE - 864e5 })
  db = new Database(':memory:')
  db.exec(`CREATE TABLE workspaces (id TEXT PRIMARY KEY, path TEXT, browserUrl TEXT); INSERT INTO workspaces (id, path) VALUES ('w', '/tmp/w');
    CREATE TABLE chats (id TEXT, workspaceId TEXT);
    CREATE TABLE chat_events (chatId TEXT, seq INTEGER, ts INTEGER, kind TEXT, data TEXT);
    CREATE TABLE user_apps (id TEXT PRIMARY KEY, name TEXT, origin TEXT, catalogId TEXT, chatId TEXT);
    INSERT INTO user_apps VALUES ('${APP}', 'Weekly report', 'ours', 'weekly-report', 'c1')`)
  h.db = db
  given = []
  working = false
  latest = undefined
  hang = false
  await start()
  app.own.setOwnTime(db, { id: APP, chatId: 'c1', origin: 'ours', catalogId: 'weekly-report' } as never, { workspaceId: 'w', cwd: '/tmp/w' }, 'fri 15:00')
  expect(row().nextRunAt).toBe(DUE)
  quit()
  vi.setSystemTime(DUE + 5 * 60_000)
})
afterEach(() => {
  quit()
  vi.useRealTimers()
})

/** Longer than any of its waits, and many ticks. */
const LONG = 3 * 3_600_000

describe('a job that never started runs once after the restart', () => {
  it('quit before its time was looked at', async () => {
    await start()
    quit()
    await start()
    await pass(61_000)
    latest = { text: 'The report is ready.', at: Date.now() }
    working = false
    await pass(LONG)
    expect(given).toHaveLength(1)
    expect(row()).toMatchObject({ lastRunStatus: 'ok', nextRunAt: DUE + 7 * 864e5 })
  })
  it('quit just before the words reached its chat', async () => {
    hang = true
    await start()
    await pass(61_000)
    expect(row().lastRunStatus).toBe('running')
    expect(given).toEqual([])
    quit()
    hang = false
    await start()
    expect(row()).toMatchObject({ lastRunStatus: 'error', nextRunAt: DUE })
    await pass(61_000)
    latest = { text: 'The report is ready.', at: Date.now() }
    working = false
    await pass(LONG)
    expect(given).toHaveLength(1)
  })
  it('words like a job’s that the person or an agent wrote are not a start', async () => {
    hang = true
    await start()
    await pass(61_000)
    log('user', { text: app.own.ownWords('Weekly report', JOB, Date.now()) })
    log('assistant', { text: app.own.ownWords('Weekly report', JOB, Date.now()) })
    quit()
    hang = false
    await start()
    await pass(61_000)
    expect(given).toHaveLength(1)
  })
})

describe('a job that had started is not started again', () => {
  const begin = async (): Promise<void> => {
    await start()
    await pass(60_000)
    expect(given).toHaveLength(1)
  }
  it('quit just after the start: its time has moved on before anything else runs', async () => {
    await begin()
    quit()
    await start()
    expect(row()).toMatchObject({ lastRunStatus: 'running', nextRunAt: DUE + 7 * 864e5 })
    await pass(LONG)
    expect(given).toHaveLength(1)
    expect(row()).toMatchObject({ lastRunStatus: 'error', lastRunSummary: app.own.OWN_CUT })
    expect(runs()).toEqual([{ status: 'error', summary: app.own.OWN_CUT }])
  })
  it('sent on in its chat, what it says there is how the same run ended', async () => {
    await begin()
    await pass(20_000)
    latest = { text: 'I look at the notes.', at: Date.now() }
    quit()
    vi.setSystemTime(Date.now() + 60_000)
    await start()
    await pass(8_000)
    working = true
    await pass(300_000)
    expect(row().lastRunStatus).toBe('running')
    latest = { text: 'The report is ready.', at: Date.now() }
    working = false
    await pass(LONG)
    expect(given).toHaveLength(1)
    expect(runs()).toEqual([{ status: 'ok', summary: 'The report is ready.' }])
  })
  it('nor after a second quit, or a start days later', async () => {
    await begin()
    quit()
    await start()
    await pass(3_000)
    quit()
    vi.setSystemTime(DUE + 3 * 864e5)
    await start()
    await pass(LONG)
    expect(given).toHaveLength(1)
    expect(row().nextRunAt).toBe(DUE + 7 * 864e5)
  })
  it('its next time comes as always', async () => {
    await begin()
    quit()
    await start()
    await pass(LONG)
    vi.setSystemTime(DUE + 7 * 864e5)
    await pass(61_000)
    expect(given).toHaveLength(2)
  })
  it('stopped by the person meanwhile, it stays off', async () => {
    await begin()
    app.own.setOwnTime(db, { id: APP } as never, { workspaceId: 'w', cwd: '/tmp/w' }, null)
    quit()
    await start()
    await pass(LONG)
    expect(given).toHaveLength(1)
    expect(row().enabled).toBe(0)
  })
})

describe('sent on after a restart, the agent gets the job again only if it may not have read it', () => {
  it('no sign of it yet: the job goes along', () => {
    log('user', { text: app.own.ownWords('Weekly report', JOB, DUE), source: 'superagent' })
    log('turn_end', {})
    expect(app.own.unreadJob(db, 'c1')).toContain(JOB)
  })
  it('begun, or told something else since: no', () => {
    log('user', { text: app.own.ownWords('Weekly report', JOB, DUE), source: 'superagent' })
    log('tool', { name: 'Read' })
    expect(app.own.unreadJob(db, 'c1')).toBe('')
    log('user', { text: app.own.ownWords('Weekly report', JOB, DUE), source: 'superagent' })
    log('user', { text: 'Leave it' })
    expect(app.own.unreadJob(db, 'c1')).toBe('')
    expect(app.own.unreadJob(db, 'other')).toBe('')
  })
})
