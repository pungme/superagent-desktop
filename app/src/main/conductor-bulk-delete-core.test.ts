import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, on: () => undefined },
  shell: {},
  nativeImage: {},
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('./store', () => ({
  getDb: () => db,
  chatIdByCwd: () => null,
  getChat: () => undefined,
  setChatCwd: () => undefined,
  takePendingBranch: () => true
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))

import { removeCopy } from './chat-copy'
import { applyBulk, looseUnsaved, planBulk, type Deps } from './conductor-cleanup-core'
import { takeSharedSnapshot } from './shared-folder'
import { recall } from './conductor-store'
import { triageAgents } from './conductor-triage-core'
import { foldersThatStay, type BulkFilter } from '../shared/conductor-bulk-delete'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })

const NOW = Date.UTC(2026, 10, 30)
const DAY = 86_400_000
let root: string
let proj: string
let db: Database.Database
let running = new Set<string>()
let busyCwds: string[] | null = []
let removed: string[] = []
let deleted: string[] = []

const deps = (extra: Partial<Deps> = {}): Deps => ({
  now: () => NOW,
  isRunning: (id) => running.has(id),
  cwdsInUse: async () => busyCwds,
  sizeOf: async () => 0,
  removeCopy: async (p, w, o) => {
    removed.push(w)
    return removeCopy(p, w, o)
  },
  deleteChat: (id) => {
    deleted.push(id)
    db.prepare('DELETE FROM chats WHERE id = ?').run(id)
  },
  ...extra
})

function worktree(name: string, commit = false): string {
  const wt = join(proj, '.worktrees', name)
  git(proj, 'worktree', 'add', '-q', '-b', name, wt)
  if (commit) {
    writeFileSync(join(wt, `${name}.txt`), name)
    git(wt, 'add', '.')
    git(wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', name)
  }
  return wt
}

let n = 0
function agent(
  cwd: string | null,
  o: { closedDaysAgo?: number | null; pinned?: number; ws?: string } = {}
): string {
  const id = `chat${++n}`
  const closed = o.closedDaysAgo === undefined ? 3 : o.closedDaysAgo
  db.prepare(
    `INSERT INTO chats (id, workspaceId, title, updatedAt, incognito, conductorParentId, ticketNumber,
       conductorClosedAt, conductorSummary, cwd, pinned) VALUES (?, ?, ?, ?, 0, 'main', ?, ?, 'Did it.', ?, ?)`
  ).run(
    id,
    o.ws ?? 'w1',
    `WD-${n} Task ${n}`,
    NOW - (closed ?? 0) * DAY,
    100 + n,
    closed == null ? null : NOW - closed * DAY,
    cwd,
    o.pinned ?? 0
  )
  return id
}

beforeEach(() => {
  n = 0
  running = new Set()
  busyCwds = []
  removed = []
  deleted = []
  root = realpathSync(mkdtempSync(join(tmpdir(), 'bulk-')))
  proj = join(root, 'proj')
  mkdirSync(proj)
  git(proj, 'init', '-q', '-b', 'main')
  writeFileSync(join(proj, 'a.txt'), 'a')
  git(proj, 'add', '.')
  git(proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init')
  db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT, path TEXT, conductorChatId TEXT);
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER,
      incognito INTEGER DEFAULT 0, conductorParentId TEXT, ticketNumber INTEGER,
      conductorClosedAt INTEGER, conductorSummary TEXT, cwd TEXT, pinned INTEGER DEFAULT 0,
      claudeSessionId TEXT);
    CREATE TABLE chat_events (chatId TEXT, seq INTEGER, ts INTEGER, kind TEXT, data TEXT);
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT);
  `)
  db.prepare("INSERT INTO workspaces VALUES ('w1', 'Proj', ?, 'main')").run(proj)
  db.prepare("INSERT INTO workspaces VALUES ('w2', 'Other', ?, 'main2')").run(proj)
  db.prepare(
    "INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', 'Main', 1)"
  ).run()
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

const closed: BulkFilter = { kind: 'closed' }
const plan = (f: BulkFilter = closed) => planBulk(db, 'w1', f, deps())
const outcomes = async (f: BulkFilter = closed): Promise<Record<string, string>> =>
  Object.fromEntries((await plan(f)).items.map((i) => [i.chatId, i.outcome]))

describe('which agents a filter names', () => {
  it('closed: every closed agent, never an open one, never a pinned one, never Main', async () => {
    const a = agent(null)
    const b = agent(null)
    agent(null, { closedDaysAgo: null })
    agent(null, { pinned: 1 })
    expect(Object.keys(await outcomes()).sort()).toEqual([a, b].sort())
  })

  it('closed-before: only those closed before the date', async () => {
    const old = agent(null, { closedDaysAgo: 40 })
    agent(null, { closedDaysAgo: 5 })
    const o = await outcomes({ kind: 'closed-before', before: NOW - 30 * DAY })
    expect(Object.keys(o)).toEqual([old])
  })

  it('numbers: those numbers, closed or not, and says which do not exist', async () => {
    const a = agent(null)
    const open = agent(null, { closedDaysAgo: null })
    agent(null)
    const p = await plan({ kind: 'numbers', tickets: [101, 102, 999] })
    expect(p.items.map((i) => i.chatId).sort()).toEqual([a, open].sort())
    expect(p.missing).toEqual([999])
  })

  it('does not reach another project', async () => {
    agent(null, { ws: 'w2' })
    expect((await plan()).items).toEqual([])
  })
})

describe('refusal rules', () => {
  it('a merged clean worktree and a folder-less agent go without a tick', async () => {
    const wt = worktree('merged-one')
    const a = agent(wt)
    const b = agent(null)
    expect(await outcomes()).toEqual({ [a]: 'go', [b]: 'go' })
  })

  it('unmerged commits need a tick, and are flagged', async () => {
    const id = agent(worktree('ahead', true), { closedDaysAgo: null })
    const p = await plan({ kind: 'numbers', tickets: [101] } as BulkFilter)
    expect(p.items[0]).toMatchObject({ chatId: id, outcome: 'tick', reason: 'unmerged' })
    expect(p.items[0].flag).toContain('not on main')
  })

  it('unsaved files need a tick', async () => {
    const wt = worktree('dirty')
    writeFileSync(join(wt, 'note.txt'), 'x')
    const id = agent(wt, { closedDaysAgo: null })
    expect((await plan({ kind: 'numbers', tickets: [101] } as BulkFilter)).items[0]).toMatchObject({
      chatId: id,
      outcome: 'tick',
      reason: 'dirty'
    })
  })

  it('a running agent is refused, even when listed by number', async () => {
    const id = agent(worktree('busy'))
    running.add(id)
    const p = await plan({ kind: 'numbers', tickets: [101] })
    expect(p.items[0]).toMatchObject({ outcome: 'refuse', reason: 'running' })
  })

  it('a folder-less agent that is running is refused too', async () => {
    const id = agent(null, { closedDaysAgo: null })
    running.add(id)
    expect((await outcomes({ kind: 'numbers', tickets: [101] }))[id]).toBe('refuse')
  })

  it('the project folder itself, with nothing of the agent in it, goes without a tick (the folder stays)', async () => {
    const id = agent(proj)
    expect((await plan()).items[0]).toMatchObject({ chatId: id, outcome: 'go', hasFolder: false })
  })

  it('a folder a process works in is refused', async () => {
    const wt = worktree('inuse')
    const id = agent(wt)
    busyCwds = [wt]
    expect((await outcomes())[id]).toBe('refuse')
  })

  it('go first, then tick, then refused', async () => {
    const ahead = agent(worktree('ahead2', true), { closedDaysAgo: null })
    const ok = agent(null, { closedDaysAgo: null })
    const busy = agent(null, { closedDaysAgo: null })
    running.add(busy)
    expect(
      (await plan({ kind: 'numbers', tickets: [101, 102, 103] })).items.map((i) => i.chatId)
    ).toEqual([ok, ahead, busy])
  })
})

describe('closed agents are never held back (2026-12-09)', () => {
  it('a closed agent with unmerged commits or unsaved files goes without a tick, and nothing is flagged', async () => {
    const a = agent(worktree('c-ahead', true))
    const wt = worktree('c-dirty')
    writeFileSync(join(wt, 'note.txt'), 'x')
    const b = agent(wt)
    const p = await plan()
    expect(Object.fromEntries(p.items.map((i) => [i.chatId, i.outcome]))).toEqual({
      [a]: 'go',
      [b]: 'go'
    })
    expect(p.items.every((i) => !i.flag && !i.reason)).toBe(true)
  })
})

describe('deleting', () => {
  it('removes folder, branch and record of a safe one, with a history line', async () => {
    const wt = worktree('done-one')
    const id = agent(wt)
    const r = await applyBulk(db, 'w1', [id], new Set(), deps())
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
    expect(git(proj, 'branch', '--list', 'done-one').trim()).toBe('')
    expect(deleted).toEqual([id])
    expect(recall(db, 'w1', { kind: 'history' })).toHaveLength(1)
  })

  it('keeps an unmerged one that was not ticked: folder, branch and record stay', async () => {
    const wt = worktree('ahead3', true)
    const id = agent(wt, { closedDaysAgo: null })
    const r = await applyBulk(db, 'w1', [id], new Set(), deps())
    expect(r.removed).toEqual([])
    expect(r.kept).toMatchObject([{ chatId: id, reason: 'unmerged' }])
    expect(existsSync(wt)).toBe(true)
    expect(deleted).toEqual([])
  })

  it('deletes an unmerged one that was ticked, folder and branch included', async () => {
    const wt = worktree('ahead4', true)
    const id = agent(wt, { closedDaysAgo: null })
    const r = await applyBulk(db, 'w1', [id], new Set([id]), deps())
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
    expect(git(proj, 'branch', '--list', 'ahead4').trim()).toBe('')
  })

  it('Delete, Keep Branch: only the chat goes; the unmerged folder and branch stay', async () => {
    const wt = worktree('ahead5', true)
    const id = agent(wt)
    const r = await applyBulk(db, 'w1', [id], new Set([id]), deps(), new Set([id]))
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(deleted).toEqual([id])
    expect(existsSync(wt)).toBe(true)
    expect(git(proj, 'branch', '--list', 'ahead5').trim()).toContain('ahead5')
  })

  it("the person's Delete deletes even when its folder will not go: the chat goes, the folder stays (2026-12-15)", async () => {
    const wt = worktree('stuck', true)
    const id = agent(wt)
    const r = await applyBulk(
      db,
      'w1',
      [id],
      new Set([id]),
      deps({ removeCopy: async () => false })
    )
    expect(r.kept).toEqual([])
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(deleted).toEqual([id])
    expect(existsSync(wt)).toBe(true)
  })

  it('an unticked one whose folder will not go is still kept', async () => {
    const wt = worktree('stuck2')
    const id = agent(wt)
    const r = await applyBulk(db, 'w1', [id], new Set(), deps({ removeCopy: async () => false }))
    expect(r.removed).toEqual([])
    expect(r.kept[0].reason).toBe('failed')
  })

  it('a tick never reaches a running agent', async () => {
    const wt = worktree('run')
    const id = agent(wt)
    running.add(id)
    const r = await applyBulk(db, 'w1', [id], new Set([id]), deps())
    expect(r.removed).toEqual([])
    expect(r.kept[0].reason).toBe('running')
    expect(existsSync(wt)).toBe(true)
  })

  it('a tick never makes it remove a folder a process works in', async () => {
    const wt = worktree('inuse2', true)
    const id = agent(wt)
    busyCwds = [wt]
    const r = await applyBulk(db, 'w1', [id], new Set([id]), deps())
    expect(r.removed).toEqual([])
    expect(existsSync(wt)).toBe(true)
  })

  it('a ticked agent that worked in the project folder loses its chat, never the folder', async () => {
    const id = agent(proj)
    const r = await applyBulk(db, 'w1', [id], new Set([id]), deps())
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(removed).toEqual([])
    expect(existsSync(join(proj, 'a.txt'))).toBe(true)
  })

  it('a ticked link is never followed', async () => {
    const target = join(root, 'precious')
    mkdirSync(target)
    writeFileSync(join(target, 'keep.txt'), 'x')
    mkdirSync(join(proj, '.worktrees'), { recursive: true })
    const link = join(proj, '.worktrees', 'linked')
    symlinkSync(target, link)
    const id = agent(link)
    await applyBulk(db, 'w1', [id], new Set([id]), deps())
    expect(existsSync(join(target, 'keep.txt'))).toBe(true)
    expect(removed).toEqual([])
  })

  it('judges again at the moment of deletion: an agent that started running since is kept', async () => {
    const id = agent(null)
    expect((await outcomes())[id]).toBe('go')
    running.add(id)
    const r = await applyBulk(db, 'w1', [id], new Set(), deps())
    expect(r.removed).toEqual([])
    expect(deleted).toEqual([])
  })

  it('deletes only the ids it was given', async () => {
    const a = agent(null)
    const b = agent(null)
    await applyBulk(db, 'w1', [a], new Set(), deps())
    expect(deleted).toEqual([a])
    expect(db.prepare('SELECT id FROM chats WHERE id = ?').get(b)).toBeTruthy()
  })

  it('in a mode that must not touch folders, only folder-less agents are deleted; a ticked one loses its chat only', async () => {
    const wt = worktree('sandboxed')
    const withFolder = agent(wt)
    const none = agent(null)
    const d = deps({ allowPath: () => false })
    const p = await planBulk(db, 'w1', closed, d)
    expect(Object.fromEntries(p.items.map((i) => [i.chatId, i.outcome]))).toEqual({
      [none]: 'go',
      [withFolder]: 'tick'
    })
    const r = await applyBulk(db, 'w1', [none, withFolder], new Set([withFolder]), d)
    expect(r.removed).toHaveLength(2)
    expect(existsSync(wt)).toBe(true)
    expect(removed).toEqual([])
  })
})

// --- Agents with no folder of their own (they read in the project's checkout) ---------------------

/** The project checkout's state, to prove nothing of it changed. */
const checkout = (): string =>
  git(proj, 'status', '--porcelain') +
  readdirSync(proj).sort().join(',') +
  readFileSync(join(proj, 'a.txt'), 'utf8')

/** A chat's own record: its first and last events (its time around), and optional edits by name. */
function events(id: string, from: number, to: number, edits: string[] = []): void {
  const ins = db.prepare('INSERT INTO chat_events VALUES (?, ?, ?, ?, ?)')
  ins.run(id, 1, from, 'user', '{"kind":"user"}')
  edits.forEach((f, i) =>
    ins.run(id, 2 + i, from + 1000, 'diff', JSON.stringify({ kind: 'diff', file: f }))
  )
  ins.run(id, 99, to, 'turn_end', '{"kind":"turn_end"}')
}
const touch = (p: string, t: number): void => utimesSync(p, t / 1000, t / 1000)
const T0 = Date.UTC(2026, 9, 1) // the old edits: two months before
const START = NOW - 4 * DAY
const END = NOW - 3 * DAY

describe('an agent in the project checkout (no folder of its own)', () => {
  beforeEach(() => {
    // Edits that were there long before any agent: one changed file, one new file.
    writeFileSync(join(proj, 'a.txt'), 'the person’s own edit')
    writeFileSync(join(proj, 'old-notes.md'), 'x')
    touch(join(proj, 'a.txt'), T0)
    touch(join(proj, 'old-notes.md'), T0)
  })

  it('with only old edits in the folder: deletable without a tick, and the folder is untouched', async () => {
    const none = agent(null)
    const inProj = agent(proj)
    events(none, START, END)
    events(inProj, START, END)
    const before = checkout()
    const p = await plan()
    expect(Object.fromEntries(p.items.map((i) => [i.chatId, i.outcome]))).toEqual({
      [none]: 'go',
      [inProj]: 'go'
    })
    // The card mentions the old edits once, calmly, as older than these agents.
    expect(p.projectEdits).toEqual({ files: ['a.txt', 'old-notes.md'], beforeAgents: true })
    const r = await applyBulk(db, 'w1', [none, inProj], new Set(), deps())
    expect(r.removed.map((x) => x.chatId).sort()).toEqual([none, inProj].sort())
    expect(removed).toEqual([])
    expect(checkout()).toBe(before)
  })

  it('a snapshot from its start: old edits are not its, even with the same names in its record', async () => {
    const id = agent(null)
    const snap = await takeSharedSnapshot(proj, START)
    db.prepare('INSERT INTO kv VALUES (?, ?)').run(`sharedSnap:${id}`, JSON.stringify(snap))
    events(id, START, END, ['a.txt'])
    expect((await plan()).items[0]).toMatchObject({ chatId: id, outcome: 'go' })
  })

  it('a snapshot from its start: a file it changed after it started is held, and stays', async () => {
    const id = agent(null)
    const snap = await takeSharedSnapshot(proj, START)
    db.prepare('INSERT INTO kv VALUES (?, ?)').run(`sharedSnap:${id}`, JSON.stringify(snap))
    events(id, START, END)
    writeFileSync(join(proj, 'made-by-agent.ts'), 'export {}')
    touch(join(proj, 'made-by-agent.ts'), START + 60_000)
    const item = (await plan()).items[0]
    expect(item).toMatchObject({
      outcome: 'tick',
      reason: 'edited-shared',
      files: ['made-by-agent.ts']
    })
    expect(item.flag).toBe('changed made-by-agent.ts in your project folder (they stay)')
    // Not ticked: kept. Ticked: the chat goes, the file and the folder stay.
    expect((await applyBulk(db, 'w1', [id], new Set(), deps())).kept[0].reason).toBe(
      'edited-shared'
    )
    const before = checkout()
    const r = await applyBulk(db, 'w1', [id], new Set([id]), deps())
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(removed).toEqual([])
    expect(checkout()).toBe(before)
    expect(existsSync(join(proj, 'made-by-agent.ts'))).toBe(true)
  })

  it('no snapshot (an older agent): its transcript’s Edit/Write paths decide', async () => {
    const editor = agent(null)
    const reader = agent(null)
    events(editor, START, END)
    events(reader, START, END)
    const d = deps({
      editedPaths: async (c) => (c.chatId === editor ? [join(proj, 'a.txt')] : [join(root, 'x.ts')])
    })
    const p = await planBulk(db, 'w1', closed, d)
    const by = Object.fromEntries(p.items.map((i) => [i.chatId, i]))
    expect(by[editor]).toMatchObject({ outcome: 'tick', reason: 'edited-shared', files: ['a.txt'] })
    expect(by[reader].outcome).toBe('go')
  })

  it('no snapshot and no session log: a name in its own record counts only for a file changed while it was around', async () => {
    const id = agent(null)
    events(id, START, END, ['a.txt', 'fresh.ts'])
    writeFileSync(join(proj, 'fresh.ts'), 'x')
    touch(join(proj, 'fresh.ts'), START + 5000)
    const d = deps({ editedPaths: async () => null })
    // a.txt is two months old: the person's, not this agent's.
    expect((await planBulk(db, 'w1', closed, d)).items[0]).toMatchObject({
      reason: 'edited-shared',
      files: ['fresh.ts']
    })
  })

  it('nothing known about it at all: the old edits are not its', async () => {
    const id = agent(null)
    const d = deps({ editedPaths: async () => null })
    expect((await planBulk(db, 'w1', closed, d)).items[0]).toMatchObject({
      chatId: id,
      outcome: 'go'
    })
  })
})

describe('an agent with its own worktree', () => {
  it('unsaved work is held as before, and the card names the file', async () => {
    const wt = worktree('own-dirty')
    writeFileSync(join(wt, 'draft.md'), 'x')
    const id = agent(wt, { closedDaysAgo: null })
    const item = (await plan({ kind: 'numbers', tickets: [101] } as BulkFilter)).items[0]
    expect(item).toMatchObject({
      chatId: id,
      outcome: 'tick',
      reason: 'dirty',
      files: ['draft.md']
    })
    expect(item.flag).toBe('unsaved in its folder: draft.md')
    expect((await applyBulk(db, 'w1', [id], new Set(), deps())).kept[0].reason).toBe('dirty')
    expect(existsSync(join(wt, 'draft.md'))).toBe(true)
  })

  it('pre-existing edits in the project checkout never hold an agent with its own clean copy', async () => {
    writeFileSync(join(proj, 'a.txt'), 'the person’s own edit')
    const id = agent(worktree('own-clean'))
    expect((await plan()).items[0]).toMatchObject({ chatId: id, outcome: 'go' })
  })

  it('a nested .superagent and a before/after build are not unsaved work; the .superagent is moved to the project', async () => {
    writeFileSync(join(proj, '.gitignore'), '.superagent/\napp/out-before/\n')
    mkdirSync(join(proj, 'app'))
    writeFileSync(join(proj, 'app', 'index.ts'), 'export {}')
    git(proj, 'add', '.')
    git(proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'ignore')
    const wt = worktree('shots')
    mkdirSync(join(wt, 'app', '.superagent'), { recursive: true })
    writeFileSync(join(wt, 'app', '.superagent', 'after.png'), 'png')
    mkdirSync(join(wt, 'app', 'out-before'), { recursive: true })
    writeFileSync(join(wt, 'app', 'out-before', 'index.js'), 'x')
    const id = agent(wt)
    expect((await plan()).items[0]).toMatchObject({ chatId: id, outcome: 'go' })
    await applyBulk(db, 'w1', [id], new Set(), deps())
    expect(existsSync(wt)).toBe(false)
    expect(
      readFileSync(join(proj, '.superagent', 'from-agents', 'shots', 'app', 'after.png'), 'utf8')
    ).toBe('png')
  })
})

describe('loose things at the top of a copy of several repos', () => {
  it('only real files count: not links, empty files, empty folders, test output or .superagent', () => {
    const set = join(root, 'multi', '.worktrees', 'wt-a')
    mkdirSync(set, { recursive: true })
    writeFileSync(join(set, 'cove.db'), '')
    mkdirSync(join(set, 'test-results'))
    writeFileSync(join(set, 'test-results', '.last-run.json'), '{}')
    mkdirSync(join(set, 'empty'))
    mkdirSync(join(set, '.superagent'))
    writeFileSync(join(set, '.superagent', 'x.png'), 'x')
    symlinkSync(proj, join(set, 'linked-repo'))
    expect(looseUnsaved(set)).toEqual([])
    writeFileSync(join(set, 'notes.md'), 'mine')
    expect(looseUnsaved(set)).toEqual(['notes.md'])
  })
})

// 2026-12-28: a folder is never removed while any other chat works in it (folder-use.ts).
describe('deleting an agent whose folder another chat works in', () => {
  const insert = (cwd: string): void =>
    void db
      .prepare("INSERT INTO chats (id, workspaceId, title, updatedAt, cwd) VALUES ('plain', 'w1', 'Plain', 1, ?)")
      .run(cwd)
  const dirty = (name: string): string => {
    const wt = worktree(name)
    writeFileSync(join(wt, 'unsaved.txt'), 'only here')
    return wt
  }
  const safe = (wt: string): void =>
    expect(readFileSync(join(wt, 'unsaved.txt'), 'utf8')).toBe('only here')

  it('says so instead of warning about its files, and only the agent goes', async () => {
    const wt = dirty('shared-open')
    const id = agent(wt, { closedDaysAgo: null })
    insert(join(wt, 'sub'))
    const [item] = (await plan({ kind: 'chats', ids: [id] })).items
    expect(item).toMatchObject({
      reason: 'shared',
      hasFolder: false,
      flag: 'its folder is shared with another chat (only the chat goes)'
    })
    const r = await applyBulk(db, 'w1', [id], new Set([id]), deps())
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    safe(wt)
  })

  it('a chat that starts between the question and the yes: the agent goes, unticked too, the folder stays', async () => {
    const wt = dirty('shared-since')
    const id = agent(wt)
    expect((await plan({ kind: 'chats', ids: [id] })).items[0].outcome).toBe('go')
    insert(wt)
    const r = await applyBulk(db, 'w1', [id], new Set(), deps())
    expect(r.kept).toEqual([])
    expect(deleted).toEqual([id])
    safe(wt)
  })

  it('of two in one folder, one kept because it runs: the folder stays', async () => {
    const wt = dirty('shared-pair')
    const [a, b] = [agent(wt), agent(wt)]
    running.add(b)
    const r = await applyBulk(db, 'w1', [a, b], new Set([a, b]), deps())
    expect(r.removed.map((x) => x.chatId)).toEqual([a])
    safe(wt)
  })

  it('when the Mac cannot tell: the folder is not said to go, and does not', async () => {
    const wt = dirty('shared-unsure')
    const id = agent(wt)
    const loop = join(proj, 'loop')
    symlinkSync(loop, loop)
    insert(loop)
    const { items } = await plan({ kind: 'chats', ids: [id] })
    expect(items[0]).toMatchObject({
      reason: 'unknown',
      hasFolder: false,
      flag: 'its folder could not be checked (only the chat goes)'
    })
    expect(foldersThatStay(items)).toBe(', except one the Mac could not check')
    const [said] = await triageAgents(db, 'w1', [id], deps(), { write: true })
    expect(said.words).toBe(
      "Only the chat goes; its folder stays: the Mac couldn't tell whether another chat works there."
    )
    const r = await applyBulk(db, 'w1', [id], new Set([id]), deps())
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    safe(wt)
  })
})
