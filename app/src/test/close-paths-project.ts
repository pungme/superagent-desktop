import { expect, vi, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The made-up project the close-paths*.test.ts files share (so they run side by side), and held-messages.test.ts.
 *
 * Every close path, with an agent whose folder holds unsaved work or commits not on main (2026-12-06,
 * #230: the heartbeat tidy closed a reviewer whose test run had written an ignored PIN file; 2026-12-09,
 * "why would unsaved work be closed?": #194 #195 #199 auto-closed, #167 closed by Main's `how: keep`).
 * Nothing closes such an agent: not the sweep, not the tidy, not Main's tool (with or without `how`),
 * not the phone, and the person's own click only after a confirm that names what would be left. The
 * agent stays open and its card says "Not finished: unsaved work (…)".
 */
type Ev = { kind: string; ts: number; data: string }
const h = vi.hoisted(() => ({
  ipc: new Map<string, (...a: unknown[]) => unknown>(),
  db: null as unknown,
  kv: new Map<string, string>(),
  events: new Map<string, Ev[]>(),
  proj: '',
  /** Where the app would keep its files (accounts.json). */
  userData: '',
  /** What the cached git reading says of a folder; nothing = not read yet. */
  git: new Map<string, { unmerged: number }>(),
  sent: [] as { chatId: string; text: string }[]
}))
vi.mock('electron', () => ({
  app: { getPath: () => h.userData },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (t: string) => Buffer.from(t, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8')
  },
  ipcMain: { handle: (c: string, f: (...a: unknown[]) => unknown) => void h.ipc.set(c, f), on: () => undefined } }))
vi.mock('../main/session-git', () => ({
  cachedGit: (cwd: string) => h.git.get(cwd) ?? {},
  freshGit: async () => ({ branch: 'b', unmerged: 0 }),
  headOnBase: async () => null,
  forgetGit: () => undefined,
  setGitUpdateHandler: () => undefined
}))
vi.mock('../main/util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('../main/prompts', () => ({ setConductorProbe: () => undefined }))
vi.mock('../main/companion/rpc', () => ({
  askFromDot: async (chatId: string, text: string) => {
    h.sent.push({ chatId, text })
    return { ok: true }
  },
  sendFromCard: async () => ({ ok: false, error: 'no pictures here' }),
  stopFromDot: async () => undefined
}))
vi.mock('../main/agent-log', () => ({ agentLog: () => undefined }))
vi.mock('../main/companion/log', () => ({ record: () => undefined }))
vi.mock('../main/store', () => ({
  onChatsCleared: () => undefined,
  getDb: () => h.db,
  getChat: (id: string) =>
    (h.db as Database.Database).prepare('SELECT cwd, title, pinned, pinnedAt, favorite FROM chats WHERE id = ?').get(id),
  getChatProvider: () => 'claude',
  getChatModel: (id: string) =>
    ((h.db as Database.Database).prepare('SELECT model FROM chats WHERE id = ?').get(id) as { model: string | null }).model,
  setChatModel: (id: string, m: string | null) =>
    void (h.db as Database.Database).prepare('UPDATE chats SET model = ? WHERE id = ?').run(m, id),
  setChatPinned: (id: string, on: boolean) =>
    void (h.db as Database.Database).prepare('UPDATE chats SET pinned = ?, pinnedAt = ? WHERE id = ?').run(on ? 1 : 0, on ? Date.now() : null, id),
  getWorkspace: () => ({ name: 'proj', path: h.proj }),
  createChat: (ws: string) => {
    const id = `new-${(h.db as Database.Database).prepare('SELECT count(*) AS n FROM chats').get()!['n' as never]}`
    ;(h.db as Database.Database).prepare('INSERT INTO chats (id, workspaceId, updatedAt) VALUES (?, ?, 1)').run(id, ws)
    return id
  },
  setChatCwd: (id: string, cwd: string) => void (h.db as Database.Database).prepare('UPDATE chats SET cwd = ? WHERE id = ?').run(cwd, id),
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

export { h }
export const tools = await import('../main/conductor-tools')
const { enableConductor, connectChat } = await import('../main/conductor-store')
const { STATE_RULES_VERSION } = await import('../shared/conductor-state')
const { shipsBeingRead } = await import('../main/ship-facts')

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
export const commit = (cwd: string, msg: string): void => {
  git(cwd, 'add', '-A')
  git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', msg)
}

let root: string
export const db = (): Database.Database => h.db as Database.Database
export const closed = (id: string): boolean =>
  (db().prepare('SELECT conductorClosedAt AS c FROM chats WHERE id = ?').get(id) as { c: number | null }).c != null
export const said = (chatId: string, text: string, ts: number, kind = 'assistant'): void => {
  const list = h.events.get(chatId) ?? []
  list.push({ kind, ts, data: JSON.stringify({ kind, text }) })
  h.events.set(chatId, list)
}

/** A reviewer of a closed author, verdict delivered an hour ago, its copy holding `dirt`. */
export function reviewer(name: string, dirt: (wt: string) => void): string {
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
export function finished(name: string, dirt: (wt: string) => void): string {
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
/**
 * The first sweep only starts reading git for a finished agent (ship-facts is async); the second acts,
 * once that reading is in. A fixed pause was too short on a loaded Mac, and then a "stays open" proved nothing.
 */
export async function sweepTwice(at?: number): Promise<void> {
  await tools.autoCloseSweep(at)
  await vi.waitFor(() => expect(shipsBeingRead()).toBe(0), { timeout: 60_000, interval: 5 })
  await tools.autoCloseSweep(at)
}
export const pin = (wt: string): void => writeFileSync(join(wt, 'screener', '.pin'), '4821\n')
export const conflict = (wt: string): void => {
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
export const noteOf = (id: string): string | null =>
  (db().prepare('SELECT conductorStateNote AS n FROM chats WHERE id = ?').get(id) as { n: string | null }).n
export const ahead = (wt: string): void => {
  writeFileSync(join(wt, 'b.txt'), 'new commit\n')
  commit(wt, 'work not on main')
}
export const edits = (wt: string): void => writeFileSync(join(wt, 'a.txt'), 'edited, never committed\n')

beforeEach(() => {
  h.kv.clear()
  h.git.clear()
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
      conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT, conductorSeenAt INTEGER, conductorReported TEXT,
      model TEXT, pinned INTEGER NOT NULL DEFAULT 0, pinnedAt INTEGER, favorite INTEGER NOT NULL DEFAULT 0);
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
afterEach(async () => {
  // A close can leave a reading of git behind it; on Windows its folder cannot be removed meanwhile.
  await vi.waitFor(() => expect(shipsBeingRead()).toBe(0), { timeout: 20_000, interval: 5 })
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})
