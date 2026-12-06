import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Every automatic close path, with an agent whose folder holds unsaved work (2026-12-06, #230: the
 * heartbeat tidy closed a reviewer whose test run had written an ignored PIN file). Each path must
 * either settle the work first (saved, then closed) or leave the agent open; never close it as it is.
 */
type Ev = { kind: string; ts: number; data: string }
const h = vi.hoisted(() => ({
  db: null as unknown,
  kv: new Map<string, string>(),
  events: new Map<string, Ev[]>(),
  proj: '',
  sent: [] as { chatId: string; text: string }[]
}))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('./session-git', () => ({
  cachedGit: () => ({}),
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
  stopFromDot: async () => undefined
}))
vi.mock('./agent-log', () => ({ agentLog: () => undefined }))
vi.mock('./companion/log', () => ({ record: () => undefined }))
vi.mock('./store', () => ({
  getDb: () => h.db,
  getChat: (id: string) =>
    (h.db as Database.Database).prepare('SELECT cwd, title FROM chats WHERE id = ?').get(id),
  getWorkspace: () => ({ name: 'proj', path: h.proj }),
  createChat: () => 'x',
  listChatEvents: () => [],
  lastChatPreview: () => null,
  recentChatTexts: () => [],
  markPendingBranch: () => undefined,
  setChatTitle: () => undefined,
  tailChatEvents: (id: string) => [...(h.events.get(id) ?? [])],
  openCards: () => [],
  kvGet: (k: string) => h.kv.get(k),
  kvSet: (k: string, v: string) => void h.kv.set(k, v),
  kvDel: (k: string) => void h.kv.delete(k),
  kvByPrefix: () => [],
  countQueuedSends: () => 0
}))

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

/** A reviewer of a closed author, verdict delivered an hour ago, its copy holding `dirt`. */
function reviewer(name: string, dirt: (wt: string) => void): string {
  const wt = join(h.proj, '.worktrees', name)
  git(h.proj, 'worktree', 'add', '-q', '-b', name, wt)
  dirt(wt)
  const id = `rev-${name}`
  db()
    .prepare(
      `INSERT INTO chats (id, workspaceId, title, updatedAt, cwd, conductorReviewOf, conductorState, conductorStateWhy,
         conductorStateBy, conductorStateVersion) VALUES (?, 'w1', ?, 1, ?, 'author', 'done', 'verdict: pass', 'agent', ?)`
    )
    .run(id, `Review: ${name}`, wt, STATE_RULES_VERSION)
  connectChat(db() as never, 'w1', id)
  said(id, 'VERDICT: pass\nSUMMARY: fine.\nFINDINGS: none', Date.now() - 3_600_000)
  return id
}
/** A finished (non-reviewer) agent whose report the person saw a while ago. */
function finished(name: string, dirt: (wt: string) => void): string {
  const wt = join(h.proj, '.worktrees', name)
  git(h.proj, 'worktree', 'add', '-q', '-b', name, wt)
  dirt(wt)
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
const pin = (wt: string): void => writeFileSync(join(wt, 'screener', '.pin'), '4821\n')
const conflict = (wt: string): void => {
  writeFileSync(join(wt, 'a.txt'), 'theirs\n')
  commit(wt, 'theirs')
  writeFileSync(join(h.proj, 'a.txt'), 'ours\n')
  commit(h.proj, 'ours')
  try {
    git(wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', 'main')
  } catch {
    // the conflict is the point
  }
}
const edits = (wt: string): void => writeFileSync(join(wt, 'a.txt'), 'edited, never committed\n')

beforeEach(() => {
  h.kv.clear()
  h.events.clear()
  h.sent = []
  root = realpathSync(mkdtempSync(join(tmpdir(), 'close-paths-')))
  h.proj = join(root, 'proj')
  mkdirSync(join(h.proj, 'screener'), { recursive: true })
  git(h.proj, 'init', '-q', '-b', 'main')
  writeFileSync(join(h.proj, 'a.txt'), 'a\n')
  writeFileSync(join(h.proj, 'screener', '.gitignore'), '.pin\n')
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
      conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, conductorSeenAt INTEGER, conductorReported TEXT);
  `)
  d.prepare("INSERT INTO workspaces (id, path) VALUES ('w1', ?)").run(h.proj)
  d.prepare("INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', NULL, 1)").run()
  h.db = d
  enableConductor(d, 'w1', { makeMain: () => 'main' })
  // The author of the reviews, already closed: its reviewers have nothing left to wait for.
  d.prepare("INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('author', 'w1', 'Promo page', 1)").run()
  connectChat(d as never, 'w1', 'author')
  d.prepare("UPDATE chats SET conductorClosedAt = 1 WHERE id = 'author'").run()
  tools.setCloseGuardWrite(() => true)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the heartbeat tidy (the path that closed #230)', () => {
  it('saves the PIN file first and only then closes the reviewer', async () => {
    const id = reviewer('review-mx8vfawa', pin)
    await tools.tidyProject('w1', { personAsked: false })
    expect(closed(id)).toBe(true)
    const copy = join(h.proj, '.superagent', 'from-agents', 'review-mx8vfawa-unsaved', 'screener', '.pin')
    expect(readFileSync(copy, 'utf8')).toBe('4821\n')
  })

  it('never closes a reviewer it cannot settle: it stays open and Main asks the person once', async () => {
    const id = reviewer('review-conflict', conflict)
    const r = await tools.tidyProject('w1', { personAsked: false })
    expect(closed(id)).toBe(false)
    expect(r.closedReviewers).toBe(0)
    await new Promise((res) => setTimeout(res, 50))
    const asks = h.sent.filter((s) => s.chatId === 'main')
    expect(asks).toHaveLength(1)
    expect(asks[0].text).toContain('```ask')
    expect(asks[0].text).toContain('"Leave it open"')
    // The next tick does not ask again.
    await tools.tidyProject('w1', { personAsked: false })
    expect(h.sent.filter((s) => s.chatId === 'main')).toHaveLength(1)
  })

  it('in an instance that may not write, an unsaved reviewer stays open and its folder is untouched', async () => {
    tools.setCloseGuardWrite(() => false)
    const id = reviewer('review-readonly', pin)
    await tools.tidyProject('w1', { personAsked: false })
    expect(closed(id)).toBe(false)
    expect(existsSync(join(h.proj, '.superagent'))).toBe(false)
  })
})

describe('conductor_tidy (Main, the person asked to clean up)', () => {
  it('does not close an agent with unsaved work it may not save', async () => {
    tools.setCloseGuardWrite(() => false)
    const id = reviewer('review-tidy', pin)
    const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[] }>>()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
    const out = await server.get('conductor_tidy')!({ person_asked: true })
    expect(closed(id)).toBe(false)
    expect(out.content[0].text).not.toMatch(/closed 1 finished reviewer/)
  })
})

describe('the finish sweep (auto-close)', () => {
  it('a reviewer whose author is closed: settled first, else left open', async () => {
    const saved = reviewer('review-sweep', pin)
    const stuck = reviewer('review-sweep-conflict', conflict)
    await tools.autoCloseSweep()
    expect(closed(saved)).toBe(true)
    expect(closed(stuck)).toBe(false)
  })
})

describe("Main's conductor_close_session", () => {
  const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>()
  beforeEach(() => {
    server.clear()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
  })

  it('commits uncommitted edits to a rescue branch before closing', async () => {
    const id = finished('edits', edits)
    said('main', 'close the finished ones', Date.now() - 1_000, 'user')
    const ticket = (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
    const out = await server.get('conductor_close_session')!({ ticket, how: 'keep' })
    expect(out.content[0].text).toMatch(/^Closed/)
    expect(closed(id)).toBe(true)
    const wt = join(h.proj, '.worktrees', 'edits')
    expect(git(wt, 'status', '--porcelain')).toBe('')
    expect(git(h.proj, 'branch', '--list', 'rescue/*')).toMatch(/rescue\//)
  })

  it('refuses when it cannot tell, hands Main the one question, and unsaved_ok needs the person', async () => {
    const id = finished('stuck', conflict)
    said('main', 'close the finished ones', Date.now() - 1_000, 'user')
    const ticket = (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
    const out = await server.get('conductor_close_session')!({ ticket, how: 'keep' })
    expect(out.isError).toBe(true)
    expect(out.content[0].text).toMatch(/^Not closed/)
    expect(out.content[0].text).toContain('Leave it open')
    expect(closed(id)).toBe(false)
    // The person answered "Close it" just now: the close goes ahead, the folder stays as it is.
    said('main', 'Close it', Date.now(), 'user')
    const ok = await server.get('conductor_close_session')!({ ticket, how: 'keep', unsaved_ok: true })
    expect(ok.content[0].text).toMatch(/^Closed/)
    expect(closed(id)).toBe(true)
  })

  it('unsaved_ok without a fresh answer from the person is refused', async () => {
    const id = finished('no-answer', conflict)
    said('main', 'close the finished ones', Date.now() - 60 * 60_000, 'user')
    h.kv.set('x', 'y')
    const ticket = (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
    db().prepare('UPDATE chats SET conductorSeenAt = ? WHERE id = ?').run(Date.now(), id)
    const out = await server.get('conductor_close_session')!({ ticket, how: 'keep', unsaved_ok: true })
    expect(out.isError).toBe(true)
    expect(closed(id)).toBe(false)
  })
})

describe('every automatic close goes through the one gate', () => {
  it('conductor-tools has no bare closeSession outside closeIfSafe and the person-only doors', () => {
    const src = readFileSync(join(__dirname, 'conductor-tools.ts'), 'utf8')
    const calls = [...src.matchAll(/closeSession\((?:db|getDb\(\)), (?:r\.chatId|s\.chatId|chatId|String\(chatId\))\)/g)]
    // 1. the finish sweep's and 2. the tidy's close callbacks (inside closeIfSafe), 3. Main's close
    // tool (inside closeIfSafe, discard and the person's "Close it" outside), 4. the phone's Close and
    // 5. the card's Close (the person's own click).
    const lines = calls.map((m) => src.slice(0, m.index).split('\n').length)
    const ctx = (l: number): string => src.split('\n').slice(Math.max(0, l - 4), l).join('\n')
    const gated = lines.filter((l) => /closeIfSafe/.test(ctx(l)))
    const person = lines.filter(
      (l) =>
        !gated.includes(l) &&
        /action === 'close'|'conductor:close'|how === 'discard' \|\| override/.test(ctx(l))
    )
    expect(lines).toHaveLength(6)
    expect(gated).toHaveLength(3)
    expect(person).toHaveLength(3)
  })
})
