import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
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
  chatIdByCwd: () => null,
  getChat: () => undefined,
  setChatCwd: () => undefined,
  takePendingBranch: () => true
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))

import { removeCopy } from './chat-copy'
import { applyBulk, planBulk, type Deps } from './conductor-cleanup-core'
import { recall } from './conductor-store'
import type { BulkFilter } from '../shared/conductor-bulk-delete'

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
  removeCopy: async (p, w) => {
    removed.push(w)
    return removeCopy(p, w)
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
      conductorClosedAt INTEGER, conductorSummary TEXT, cwd TEXT, pinned INTEGER DEFAULT 0);
  `)
  db.prepare("INSERT INTO workspaces VALUES ('w1', 'Proj', ?, 'main')").run(proj)
  db.prepare("INSERT INTO workspaces VALUES ('w2', 'Other', ?, 'main2')").run(proj)
  db.prepare(
    "INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', 'Main', 1)"
  ).run()
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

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
    const id = agent(worktree('ahead', true))
    const p = await plan()
    expect(p.items[0]).toMatchObject({ chatId: id, outcome: 'tick', reason: 'unmerged' })
    expect(p.items[0].flag).toContain('not on main')
  })

  it('unsaved files need a tick', async () => {
    const wt = worktree('dirty')
    writeFileSync(join(wt, 'note.txt'), 'x')
    const id = agent(wt)
    expect((await plan()).items[0]).toMatchObject({ chatId: id, outcome: 'tick', reason: 'dirty' })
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

  it('the project folder itself needs a tick', async () => {
    const id = agent(proj)
    expect((await plan()).items[0]).toMatchObject({
      chatId: id,
      outcome: 'tick',
      reason: 'project-folder'
    })
  })

  it('a folder a process works in is refused', async () => {
    const wt = worktree('inuse')
    const id = agent(wt)
    busyCwds = [wt]
    expect((await outcomes())[id]).toBe('refuse')
  })

  it('go first, then tick, then refused', async () => {
    const ahead = agent(worktree('ahead2', true))
    const ok = agent(null)
    const busy = agent(null)
    running.add(busy)
    expect((await plan()).items.map((i) => i.chatId)).toEqual([ok, ahead, busy])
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
    const id = agent(wt)
    const r = await applyBulk(db, 'w1', [id], new Set(), deps())
    expect(r.removed).toEqual([])
    expect(r.kept).toMatchObject([{ chatId: id, reason: 'unmerged' }])
    expect(existsSync(wt)).toBe(true)
    expect(deleted).toEqual([])
  })

  it('deletes an unmerged one that was ticked, folder and branch included', async () => {
    const wt = worktree('ahead4', true)
    const id = agent(wt)
    const r = await applyBulk(db, 'w1', [id], new Set([id]), deps())
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
    expect(git(proj, 'branch', '--list', 'ahead4').trim()).toBe('')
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
