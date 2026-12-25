import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * What is held while the Mac is busy is never lost, through the Conductor's own tools and the sweeps:
 * a second job is a second agent (2026-12-25: four were answered "already created and held" as #661),
 * and a finished agent with a held message stays open until it has it (2026-12-23: #623 and #620).
 */
type Ev = { kind: string; ts: number; data: string }
const h = vi.hoisted(() => ({
  ipc: new Map<string, (...a: unknown[]) => unknown>(),
  db: null as unknown,
  kv: new Map<string, string>(),
  events: new Map<string, Ev[]>(),
  proj: '',
  /** What the cached git reading says of a folder; nothing = not read yet. */
  git: new Map<string, { unmerged: number }>(),
  sent: [] as { chatId: string; text: string }[],
  made: 0
}))
vi.mock('electron', () => ({ ipcMain: { handle: (c: string, f: (...a: unknown[]) => unknown) => void h.ipc.set(c, f), on: () => undefined } }))
vi.mock('./session-git', () => ({
  cachedGit: (cwd: string) => h.git.get(cwd) ?? {},
  freshGit: async () => ({ branch: 'b', unmerged: 0 }),
  forgetGit: () => undefined,
  setGitUpdateHandler: () => undefined
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./prompts', () => ({ setConductorProbe: () => undefined }))
vi.mock('./companion/rpc', () => ({
  askFromDot: async (chatId: string, text: string) => {
    h.sent.push({ chatId, text })
    return { ok: true }
  },
  sendFromCard: async () => ({ ok: false, error: 'no pictures here' }),
  stopFromDot: async () => undefined
}))
vi.mock('./agent-log', () => ({ agentLog: () => undefined }))
vi.mock('./companion/log', () => ({ record: () => undefined }))
vi.mock('./store', () => ({
  onChatsCleared: () => undefined,
  getDb: () => h.db,
  getChat: (id: string) =>
    (h.db as Database.Database).prepare('SELECT cwd, title FROM chats WHERE id = ?').get(id),
  getWorkspace: () => ({ name: 'proj', path: h.proj }),
  createChat: (ws: string) => {
    const id = `new-${++h.made}`
    ;(h.db as Database.Database).prepare('INSERT INTO chats (id, workspaceId, updatedAt) VALUES (?, ?, 1)').run(id, ws)
    return id
  },
  listChatEvents: () => [],
  lastChatPreview: () => null,
  recentChatTexts: () => [],
  markPendingBranch: () => undefined,
  setChatTitle: (id: string, title: string) =>
    void (h.db as Database.Database).prepare('UPDATE chats SET title = ? WHERE id = ?').run(title, id),
  tailChatEvents: (id: string) => [...(h.events.get(id) ?? [])],
  tailChatTexts: (id: string) => [...(h.events.get(id) ?? [])],
  openCards: () => [],
  kvGet: (k: string) => h.kv.get(k),
  kvSet: (k: string, v: string) => void h.kv.set(k, v),
  kvDel: (k: string) => void h.kv.delete(k),
  kvByPrefix: () => [],
  countQueuedSends: () => 0
}))

// Real git repos: slow on a busy Mac, and 5 s was a coin toss there.
vi.setConfig({ testTimeout: 90_000 })

const tools = await import('./conductor-tools')
const { enableConductor, connectChat } = await import('./conductor-store')
const { STATE_RULES_VERSION } = await import('../shared/conductor-state')

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
const commit = (cwd: string, msg: string): void => {
  git(cwd, 'add', '-A')
  git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', msg)
}

let root: string
const db = (): Database.Database => h.db as Database.Database
const closed = (id: string): boolean =>
  (db().prepare('SELECT conductorClosedAt AS c FROM chats WHERE id = ?').get(id) as { c: number | null }).c != null
const said = (chatId: string, text: string, ts: number, kind = 'assistant'): void => {
  const list = h.events.get(chatId) ?? []
  list.push({ kind, ts, data: JSON.stringify({ kind, text }) })
  h.events.set(chatId, list)
}

type Out = { content: { text: string }[]; isError?: boolean }
const server = new Map<string, (i: unknown) => Promise<Out>>()
const call = async (name: string, input: unknown): Promise<string> => (await server.get(name)!(input)).content[0].text
/** "Mac under memory pressure (warn)", as it was on 2026-12-23. */
const busy = (on: boolean): void => {
  if (on) Object.assign(process.env, { COVE_E2E_FREEMEM: '6400', COVE_E2E_MEMPRESSURE: '2' })
  else for (const k of ['COVE_E2E_FREEMEM', 'COVE_E2E_MEMPRESSURE']) delete process.env[k]
}
const ticketOf = (id: string): number =>
  (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t

/** A finished agent, its work on main, its report seen long ago: the sweep closes it. */
function finished(name: string): string {
  const wt = join(h.proj, '.worktrees', name)
  git(h.proj, 'worktree', 'add', '-q', '-b', name, wt)
  const id = `agent-${name}`
  db()
    .prepare(
      `INSERT INTO chats (id, workspaceId, title, updatedAt, cwd, conductorState, conductorStateWhy,
         conductorStateBy, conductorStateVersion) VALUES (?, 'w1', ?, 1, ?, 'done', 'done', 'agent', ?)`
    )
    .run(id, name, wt, STATE_RULES_VERSION)
  connectChat(db() as never, 'w1', id)
  said(id, 'Done. Everything is on main.\n\nDONE', Date.now() - 30 * 3_600_000)
  return id
}
async function sweepTwice(): Promise<void> {
  await tools.autoCloseSweep()
  await new Promise((r) => setTimeout(r, 700))
  await tools.autoCloseSweep()
}

beforeEach(() => {
  h.kv.clear()
  h.git.clear()
  h.events.clear()
  h.sent = []
  root = realpathSync(mkdtempSync(join(tmpdir(), 'held-messages-')))
  h.proj = join(root, 'proj')
  mkdirSync(h.proj)
  git(h.proj, 'init', '-q', '-b', 'main')
  writeFileSync(join(h.proj, 'a.txt'), 'a\n')
  writeFileSync(join(h.proj, '.gitignore'), '.worktrees/\n.superagent/\n')
  commit(h.proj, 'init')
  const d = new Database(':memory:')
  d.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, path TEXT, conductorChatId TEXT,
      conductorNextTicket INTEGER NOT NULL DEFAULT 101, conductorRouting TEXT NOT NULL DEFAULT 'confirm');
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER, cwd TEXT,
      incognito INTEGER NOT NULL DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT, conductorKeepOff INTEGER NOT NULL DEFAULT 0,
      conductorNudges INTEGER NOT NULL DEFAULT 0, conductorNudgedAt INTEGER, conductorKeepNote TEXT, conductorReview TEXT,
      conductorReviewOf TEXT, conductorState TEXT, conductorStateWhy TEXT, conductorStateBy TEXT, conductorStateVersion INTEGER,
      conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT, conductorSeenAt INTEGER, conductorReported TEXT);
  `)
  d.prepare("INSERT INTO workspaces (id, path) VALUES ('w1', ?)").run(h.proj)
  d.prepare("INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1)").run()
  h.db = d
  enableConductor(d, 'w1', { makeMain: () => 'main' })
  tools.setCloseGuardWrite(() => true)
  server.clear()
  tools.registerConductorTools(
    { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
    { chatId: 'main' }
  )
  busy(true)
})
afterEach(() => {
  for (const q of tools.spawnQueue.held()) tools.spawnQueue.drop(q.chatId)
  busy(false)
  rmSync(root, { recursive: true, force: true })
})

describe('spawns while the Mac is busy', () => {
  it('every job gets its own held agent; only the same title or task is the held one', async () => {
    const jobs = [
      ['iPhone never loses a message', 'In the iOS app, keep the words and pictures when a send fails, and say why.'],
      ['Shorter agent instructions', 'Remove the contradictions from the worker protocol and measure its size again.'],
      ['Needless worktrees', 'A read-only command must not make a worktree; begin at the check that reads commands.']
    ]
    for (const [title, task] of jobs)
      expect(await call('conductor_spawn_session', { title, task, role: 'builder', newTopic: 'its own job' })).toMatch(/^Queued/)
    expect(tools.spawnQueue.held('w1')).toHaveLength(3)
    const again = await call('conductor_spawn_session', { title: jobs[1][0], task: jobs[1][1], role: 'builder' })
    expect(again).toContain('already created and held')
    expect(tools.spawnQueue.held('w1')).toHaveLength(3)
    // Each starts with its own brief.
    for (const q of tools.spawnQueue.held('w1')) await tools.spawnQueue.release(q.chatId)
    expect(h.sent.map((s) => jobs.findIndex(([, task]) => s.text.includes(task)))).toEqual([0, 1, 2])
  })
})

describe('a message held for a finished agent', () => {
  const FIX = 'The review found two problems in the header. Fix both and push.'

  it('keeps it open through every sweep and tidy, and arrives; after that it closes as usual', async () => {
    const id = finished('held-sweep')
    expect(await call('conductor_send_to_session', { ticket: ticketOf(id), text: FIX })).toMatch(/^Queued/)
    await sweepTwice()
    await tools.tidyProject('w1', { personAsked: true })
    expect(closed(id)).toBe(false)
    expect(tools.spawnQueue.isHeld(id)).toBe(true)
    busy(false)
    await tools.spawnQueue.release(id)
    expect(h.sent).toEqual([{ chatId: id, text: FIX }])
    await sweepTwice()
    expect(closed(id)).toBe(true)
  })

  it("the Conductor's own close is refused, and says what waits", async () => {
    const id = finished('held-close')
    await call('conductor_send_to_session', { ticket: ticketOf(id), text: FIX })
    expect(await call('conductor_close_session', { ticket: ticketOf(id) })).toMatch(/^Not closed: A message to it is held/)
    expect(closed(id)).toBe(false)
    expect(tools.spawnQueue.isHeld(id)).toBe(true)
  })

  it('reopens an agent that was closed all the same', async () => {
    const id = finished('held-reopen')
    await call('conductor_send_to_session', { ticket: ticketOf(id), text: FIX })
    db().prepare('UPDATE chats SET conductorClosedAt = 5 WHERE id = ?').run(id)
    await tools.spawnQueue.release(id)
    expect(closed(id)).toBe(false)
    expect(h.sent).toEqual([{ chatId: id, text: FIX }])
  })

  it('an agent that never started may still be closed by the Conductor', async () => {
    await call('conductor_spawn_session', { title: 'Twin', task: 'A job that turned out to be a duplicate of another one.' })
    const id = tools.spawnQueue.held('w1')[0].chatId
    const out = await call('conductor_close_session', { ticket: ticketOf(id), how: 'keep' })
    expect(out).not.toContain('A message to it is held')
  })
})
