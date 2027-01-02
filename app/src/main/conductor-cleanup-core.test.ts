import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { readFileSync } from 'fs'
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
import { settleForClose } from './close-guard-core'
import {
  applyBulk,
  planBulk,
  applyCleanup,
  applyFolderCleanup,
  planFolders,
  discardAgent,
  lineFor,
  planCleanup,
  startSchedule,
  type Deps
} from './conductor-cleanup-core'
import { recall } from './conductor-store'
import { DAY_MS } from '../shared/conductor-cleanup'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })

const NOW = Date.UTC(2026, 10, 29)
let root: string
let proj: string
let db: Database.Database
let running = new Set<string>()
let busyCwds: string[] | null = []
let removed: string[] = []
let deleted: string[] = []
let detached: string[] = []

const deps = (): Deps => ({
  now: () => NOW,
  isRunning: (id) => running.has(id),
  cwdsInUse: async () => busyCwds,
  sizeOf: async () => 1024 * 1024,
  removeCopy: async (p, w, o) => {
    removed.push(w)
    return removeCopy(p, w, o)
  },
  rescue: async (c) =>
    (
      await settleForClose(
        {
          cwd: c.cwd,
          projectPath: c.projectPath,
          title: c.title,
          ticket: c.ticket,
          reviewer: false
        },
        { write: true }
      )
    ).verdict === 'close',
  deleteChat: (id) => {
    deleted.push(id)
    db.prepare('DELETE FROM chats WHERE id = ?').run(id)
  },
  detached: (id) => void detached.push(id)
})

/** A worktree of the project on its own branch, with one commit when `commit` is set. */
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
  o: {
    closedDaysAgo?: number | null
    idleDaysAgo?: number
    summary?: string
    title?: string
    pinned?: number
  } = {}
): string {
  const id = `chat${++n}`
  const closed = o.closedDaysAgo === undefined ? 40 : o.closedDaysAgo
  db.prepare(
    `INSERT INTO chats (id, workspaceId, title, updatedAt, incognito, conductorParentId, ticketNumber,
       conductorClosedAt, conductorSummary, cwd, pinned) VALUES (?, 'w1', ?, ?, 0, 'main', ?, ?, ?, ?, ?)`
  ).run(
    id,
    o.title ?? `WD-${n} Task ${n}`,
    NOW - (o.idleDaysAgo ?? closed ?? 0) * DAY_MS,
    100 + n,
    closed == null ? null : NOW - closed * DAY_MS,
    o.summary ?? 'Did the thing.',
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
  detached = []
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-')))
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
      conductorSeenAt INTEGER);
  `)
  db.prepare("INSERT INTO workspaces VALUES ('w1', 'Proj', ?, 'main')").run(proj)
  db.prepare(
    "INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', 'Main', 1)"
  ).run()
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

const run = (days = 30, only: string[] | null = null): ReturnType<typeof applyCleanup> =>
  applyCleanup(db, days, deps(), only)

describe('cleaning up an old closed agent', () => {
  it('removes a clean, merged worktree, its branch and its record, after writing a history line', async () => {
    const wt = worktree('done-one')
    const id = agent(wt, { title: 'WD-231 Fix header wrap', closedDaysAgo: 40 })
    const r = await run()
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(r.freed).toBe(1024 * 1024)
    expect(existsSync(wt)).toBe(false)
    expect(git(proj, 'branch', '--list', 'done-one').trim()).toBe('')
    expect(deleted).toEqual([id])
    const h = recall(db, 'w1', { kind: 'history' })
    expect(h).toHaveLength(1)
    expect(h[0].text).toContain('WD-231 Fix header wrap')
    expect(h[0].text).toContain('Work: merged')
    expect(h[0].text).toContain('Closed 2026-10-20')
    expect(lineFor(r, 'w1')).toBe('Cleaned up 1 agent older than 30 days, freed 1 MB')
  })

  it('leaves an agent that is not old enough, and one the clock has been reset on by reopening', async () => {
    const wt = worktree('young')
    agent(wt, { closedDaysAgo: 29 })
    const reopened = worktree('reopened')
    // Reopened: not closed any more, and Done idle only 2 days.
    agent(reopened, { closedDaysAgo: null, idleDaysAgo: 2 })
    const r = await run()
    expect(r.removed).toEqual([])
    expect(existsSync(wt) && existsSync(reopened)).toBe(true)
  })

  it('is Off at 0', async () => {
    const wt = worktree('x')
    agent(wt)
    expect((await run(0)).removed).toEqual([])
    expect(existsSync(wt)).toBe(true)
  })

  it('removes the record alone for an agent that never had a folder, or whose folder is gone', async () => {
    const a = agent(null)
    const b = agent(join(proj, '.worktrees', 'vanished'))
    const r = await run()
    expect(r.removed.map((x) => x.chatId).sort()).toEqual([a, b].sort())
    expect(removed).toEqual([])
  })

  it('removes a Done agent (idle, merged) older than N days', async () => {
    const wt = worktree('idle-done')
    const id = agent(wt, { closedDaysAgo: null, idleDaysAgo: 45 })
    expect((await run()).removed.map((x) => x.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
  })
})

describe('a closed agent is ALWAYS removed at the end of its countdown (2026-12-09)', () => {
  const branches = (): string => git(proj, 'branch', '--format=%(refname:short)')

  it('a dirty tree: saved to a rescue branch first, then folder and agent go; nothing "kept"', async () => {
    const wt = worktree('dirty')
    const id = agent(wt)
    writeFileSync(join(wt, 'wip.txt'), 'not committed')
    const r = await run()
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(r.kept).toEqual([])
    expect(existsSync(wt)).toBe(false)
    expect(deleted).toEqual([id])
    const rescue = branches()
      .split('\n')
      .find((b) => b.startsWith('rescue/'))!
    expect(git(proj, 'show', `${rescue}:wip.txt`)).toBe('not committed')
  })

  it('a modified tracked file is saved the same way', async () => {
    const wt = worktree('mod')
    const id = agent(wt)
    writeFileSync(join(wt, 'a.txt'), 'changed')
    expect((await run()).removed.map((x) => x.chatId)).toEqual([id])
    const rescue = branches()
      .split('\n')
      .find((b) => b.startsWith('rescue/'))!
    expect(git(proj, 'show', `${rescue}:a.txt`)).toBe('changed')
  })

  it('unmerged commits stay reachable on a rescue branch; the folder and agent go', async () => {
    const wt = worktree('ahead', true)
    const id = agent(wt)
    const r = await run()
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(r.kept).toEqual([])
    expect(existsSync(wt)).toBe(false)
    const rescue = branches()
      .split('\n')
      .find((b) => b.startsWith('rescue/'))!
    expect(git(proj, 'show', `${rescue}:ahead.txt`)).toBe('ahead')
  })

  it('when the work cannot be saved the folder is not touched now and the next run tries again; never "kept"', async () => {
    const wt = worktree('unsavable')
    const id = agent(wt)
    writeFileSync(join(wt, 'wip.txt'), 'x')
    const d = { ...deps(), rescue: async () => false }
    const r = await applyCleanup(db, 30, d, null)
    expect(r.removed).toEqual([])
    expect(r.kept).toEqual([])
    expect(existsSync(wt)).toBe(true)
    const again = await run()
    expect(again.removed.map((x) => x.chatId)).toEqual([id])
  })

  it("the project's own folder: only the record goes, the folder is never touched", async () => {
    const id = agent(proj)
    const r = await run()
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(r.kept).toEqual([])
    expect(removed).toEqual([])
    expect(existsSync(proj)).toBe(true)
  })

  it('a folder that holds a project, or sits above it: record only', async () => {
    const id = agent(root)
    expect((await run()).removed.map((x) => x.chatId)).toEqual([id])
    expect(existsSync(root)).toBe(true)
  })

  it('a worktree outside .worktrees or in another project: record only, folder untouched', async () => {
    const wt = join(root, 'elsewhere')
    git(proj, 'worktree', 'add', '-q', '-b', 'elsewhere', wt)
    const id = agent(wt)
    expect((await run()).removed.map((x) => x.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(true)
    expect(removed).toEqual([])
  })

  it('a link in .worktrees: record only, nothing behind the link is followed', async () => {
    const target = join(root, 'precious')
    mkdirSync(target)
    writeFileSync(join(target, 'keep.txt'), 'mine')
    mkdirSync(join(proj, '.worktrees'), { recursive: true })
    const link = join(proj, '.worktrees', 'sneaky')
    symlinkSync(target, link)
    const id = agent(link)
    const r = await run()
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(existsSync(join(target, 'keep.txt'))).toBe(true)
    expect(removed).toEqual([])
  })

  it('a folder another chat that stays also uses: the record goes, the folder stays for that chat', async () => {
    const wt = worktree('shared')
    const id = agent(wt)
    agent(wt, { closedDaysAgo: 1 })
    expect((await run()).removed.map((x) => x.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(true)
  })

  it('a pinned agent and one the person chose to Keep are no exception once closed', async () => {
    const wt = worktree('pinned')
    const p = agent(wt, { pinned: 1 })
    const wt2 = worktree('exempt')
    const ex = agent(wt2)
    const r = await applyCleanup(db, 30, deps(), null, new Set([ex]))
    expect(r.removed.map((x) => x.chatId).sort()).toEqual([p, ex].sort())
    expect(r.kept).toEqual([])
  })
})

describe('what waits without being shown as kept', () => {
  it('a folder some process works in, or a running agent: not removed now, no "kept" result', async () => {
    const wt = worktree('busy')
    agent(wt)
    busyCwds = [join(wt, 'sub')]
    const r = await run()
    expect(r.removed).toEqual([])
    expect(r.kept).toEqual([])
    expect(existsSync(wt)).toBe(true)
    busyCwds = []
    const alive = worktree('alive')
    const id = agent(alive)
    running.add(id)
    expect((await run()).removed.map((x) => x.chatId)).not.toContain(id)
  })

  it('a Done agent (not closed) with unmerged work is left alone without a fuss', async () => {
    const wt = worktree('done-ahead', true)
    agent(wt, { closedDaysAgo: null, idleDaysAgo: 60 })
    const r = await run()
    expect(r.removed).toEqual([])
    expect(r.kept).toEqual([])
    expect(existsSync(wt)).toBe(true)
  })

  it('judges again at the moment of removal: work written after the preview is saved first, never lost', async () => {
    const wt = worktree('late')
    const id = agent(wt)
    const plan = await planCleanup(db, 30, deps())
    expect(plan[0].verdict.safe).toBe(true)
    writeFileSync(join(wt, 'surprise.txt'), 'written after the preview')
    const r = await run(30, [id])
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    const rescue = git(proj, 'branch', '--format=%(refname:short)')
      .split('\n')
      .find((b) => b.startsWith('rescue/'))!
    expect(git(proj, 'show', `${rescue}:surprise.txt`)).toBe('written after the preview')
  })
})

describe('the preview', () => {
  it('lists each due agent with its size and whether it is safe, and changes nothing', async () => {
    const ok = agent(worktree('ok'))
    const bad = agent(worktree('bad', true))
    const plan = await planCleanup(db, 30, deps())
    expect(plan.map((p) => [p.chatId, p.verdict.safe, p.bytes]).sort()).toEqual(
      [
        [ok, true, 1024 * 1024],
        [bad, true, 1024 * 1024]
      ].sort()
    )
    expect(deleted).toEqual([])
    expect(removed).toEqual([])
  })
})

describe('a repo set (a folder of repos)', () => {
  it('a repo in it with uncommitted work is saved to a rescue branch, then the copy goes', async () => {
    const set = join(root, 'multi')
    mkdirSync(set)
    const repo = join(set, 'api')
    mkdirSync(repo)
    git(repo, 'init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'f'), 'f')
    git(repo, 'add', '.')
    git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'i')
    db.prepare("UPDATE workspaces SET path = ? WHERE id = 'w1'").run(set)
    const wt = join(set, '.worktrees', 'chat')
    mkdirSync(wt, { recursive: true })
    git(repo, 'worktree', 'add', '-q', '-b', 'chat', join(wt, 'api'))
    writeFileSync(join(wt, 'api', 'wip'), 'wip')
    const id = agent(wt)
    const r = await run()
    expect(r.removed.map((x) => x.chatId)).toEqual([id])
    expect(r.kept).toEqual([])
    expect(existsSync(wt)).toBe(false)
    const rescue = git(repo, 'branch', '--format=%(refname:short)')
      .split('\n')
      .find((b) => b.startsWith('rescue/'))
    expect(rescue).toBeTruthy()
  })
})

describe('Discard (the person said so)', () => {
  it('removes unmerged work of a kept agent but never the project folder', async () => {
    const wt = worktree('discard-me', true)
    const id = agent(wt)
    expect((await discardAgent(db, id, deps())).ok).toBe(true)
    expect(existsSync(wt)).toBe(false)
    const own = agent(proj)
    expect(await discardAgent(db, own, deps())).toEqual({ ok: false, reason: 'project-folder' })
    expect(existsSync(proj)).toBe(true)
  })
})

describe('the schedule (fake clock)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('runs once after the first delay, then every 12 hours, never two at once', async () => {
    let calls = 0
    let release: (() => void) | null = null
    const stop = startSchedule(
      () => {
        calls++
        return calls === 2 ? new Promise<void>((r) => (release = r)) : Promise.resolve()
      },
      { first: 45_000, every: 12 * 3_600_000 }
    )
    await vi.advanceTimersByTimeAsync(44_999)
    expect(calls).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toBe(1)
    await vi.advanceTimersByTimeAsync(12 * 3_600_000 - 1)
    expect(calls).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toBe(2)
    // Run 2 is still going; the next tick must wait for it and not start a second.
    release!()
    await vi.advanceTimersByTimeAsync(12 * 3_600_000)
    expect(calls).toBe(3)
    stop()
    await vi.advanceTimersByTimeAsync(48 * 3_600_000)
    expect(calls).toBe(3)
  })

  it('keeps its schedule when a run throws', async () => {
    let calls = 0
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const stop = startSchedule(
      async () => {
        if (++calls === 1) throw new Error('boom')
      },
      { first: 1000, every: 5000 }
    )
    await vi.advanceTimersByTimeAsync(1000)
    await vi.advanceTimersByTimeAsync(5000)
    expect(calls).toBe(2)
    stop()
    err.mockRestore()
  })
})

describe('the fast layer: a finished agent loses its folder, keeps everything else', () => {
  const cwdOf = (id: string): string | null =>
    (db.prepare('SELECT cwd FROM chats WHERE id = ?').get(id) as { cwd: string | null }).cwd
  const folders = (
    grace: number | null = 0,
    only: string[] | null = null
  ): ReturnType<typeof applyFolderCleanup> => applyFolderCleanup(db, grace, deps(), only)

  it('removes a clean, merged folder and branch of a closed agent; chat, summary and ticket stay', async () => {
    const wt = worktree('finished')
    const id = agent(wt, { closedDaysAgo: 0, title: 'WD-9 Finished' })
    // node_modules is rebuildable and does not stop it.
    mkdirSync(join(wt, 'node_modules', 'x'), { recursive: true })
    writeFileSync(join(wt, '.gitignore'), 'node_modules/\n')
    git(wt, 'add', '.gitignore')
    git(wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'ignore')
    git(proj, 'merge', '-q', '--ff-only', 'finished')
    const r = await folders()
    expect(r.cleaned.map((c) => c.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
    expect(git(proj, 'branch', '--list', 'finished').trim()).toBe('')
    const row = db
      .prepare('SELECT title, ticketNumber, conductorSummary FROM chats WHERE id = ?')
      .get(id)
    expect(row).toEqual({
      title: 'WD-9 Finished',
      ticketNumber: 101,
      conductorSummary: 'Did the thing.'
    })
    expect(cwdOf(id)).toBeNull()
    expect(detached).toEqual([id])
    expect(deleted).toEqual([])
    expect(recall(db, 'w1', { kind: 'history' })[0].text).toContain('Folder cleaned up')
  })

  it('an open Done agent keeps its warm folder on a scheduled run for a day; Clean up now takes it', async () => {
    const wt = worktree('done-idle')
    const id = agent(wt, { closedDaysAgo: null, idleDaysAgo: 0.5 })
    expect((await folders(30 * 60_000)).cleaned).toEqual([])
    expect((await folders(0)).cleaned).toEqual([])
    expect(existsSync(wt)).toBe(true)
    expect(cwdOf(id)).toBe(wt)
    expect((await folders(null)).cleaned.map((c) => c.chatId)).toEqual([id])
  })

  it('a Done agent loses its folder once it is closed (and the grace has passed)', async () => {
    const wt = worktree('done-then-closed')
    const id = agent(wt, { closedDaysAgo: null, idleDaysAgo: 0.5 })
    expect((await folders(0)).cleaned).toEqual([])
    db.prepare('UPDATE chats SET conductorClosedAt = ? WHERE id = ?').run(NOW - 31 * 60_000, id)
    expect((await folders(30 * 60_000)).cleaned.map((c) => c.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
  })

  // 2026-12-22: ~80 GB of clean worktrees of Done agents nobody went back to filled the disk.
  it('a Done agent idle a day loses its clean, merged folder; its branch stays and it can be reopened', async () => {
    const wt = worktree('done-day', true)
    git(proj, 'merge', '-q', '--ff-only', 'done-day')
    const id = agent(wt, { closedDaysAgo: null, idleDaysAgo: 1 })
    const r = await folders(30 * 60_000)
    expect(r.cleaned.map((c) => c.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
    // Nothing of the branch is deleted, and git has no record of the folder left.
    expect(git(proj, 'branch', '--list', 'done-day').trim()).toContain('done-day')
    expect(git(proj, 'worktree', 'list')).not.toContain('done-day')
    // The agent stays and its next message cuts a fresh folder (detached marks it).
    expect(cwdOf(id)).toBeNull()
    expect(detached).toEqual([id])
    expect(deleted).toEqual([])
  })

  it('a Done agent the person has seen goes after 6 hours idle, an unseen one waits the day', async () => {
    const seenWt = worktree('done-seen')
    const unseenWt = worktree('done-unseen')
    const seen = agent(seenWt, { closedDaysAgo: null, idleDaysAgo: 7 / 24 })
    agent(unseenWt, { closedDaysAgo: null, idleDaysAgo: 7 / 24 })
    db.prepare('UPDATE chats SET conductorSeenAt = ? WHERE id = ?').run(NOW - 60_000, seen)
    const r = await folders(30 * 60_000)
    expect(r.cleaned.map((c) => c.chatId)).toEqual([seen])
    expect(existsSync(seenWt)).toBe(false)
    expect(existsSync(unseenWt)).toBe(true)
  })

  it('a Done agent with uncommitted changes or commits not on main keeps its folder, untouched', async () => {
    const dirtyWt = worktree('done-dirty')
    writeFileSync(join(dirtyWt, 'a.txt'), 'edited')
    const aheadWt = worktree('done-ahead', true)
    const dirty = agent(dirtyWt, { closedDaysAgo: null, idleDaysAgo: 3 })
    const ahead = agent(aheadWt, { closedDaysAgo: null, idleDaysAgo: 3 })
    const r = await folders(30 * 60_000)
    expect(r.cleaned).toEqual([])
    expect(r.kept.map((k) => [k.chatId, k.reason]).sort()).toEqual(
      [
        [dirty, 'dirty'],
        [ahead, 'unmerged']
      ].sort()
    )
    expect(readFileSync(join(dirtyWt, 'a.txt'), 'utf8')).toBe('edited')
    expect(existsSync(aheadWt)).toBe(true)
    expect(git(proj, 'branch', '--format=%(refname:short)')).not.toContain('rescue/')
  })

  it('a Done agent whose commits are pushed to its branch (not on main) loses its folder; the branch stays', async () => {
    const origin = join(root, 'origin.git')
    execFileSync('git', ['init', '-q', '--bare', origin])
    git(proj, 'remote', 'add', 'origin', origin)
    const wt = worktree('done-pushed', true)
    git(wt, 'push', '-q', 'origin', 'HEAD:done-pushed')
    const id = agent(wt, { closedDaysAgo: null, idleDaysAgo: 2 })
    const r = await folders(30 * 60_000)
    expect(r.cleaned.map((c) => c.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
    expect(git(proj, 'log', '-1', '--format=%s', 'done-pushed').trim()).toBe('done-pushed')
  })

  it('a Done agent that runs again keeps its folder whatever its age', async () => {
    const wt = worktree('done-running')
    const id = agent(wt, { closedDaysAgo: null, idleDaysAgo: 3 })
    running.add(id)
    expect((await folders(30 * 60_000)).cleaned).toEqual([])
    expect(existsSync(wt)).toBe(true)
  })

  it('waits for the grace', async () => {
    const wt = worktree('fresh')
    agent(wt, { closedDaysAgo: 0 })
    db.prepare('UPDATE chats SET conductorClosedAt = ?').run(NOW - 60_000)
    expect((await folders(30 * 60_000)).cleaned).toEqual([])
    expect(existsSync(wt)).toBe(true)
  })

  it('does nothing to an agent that is still working (not closed, no summary)', async () => {
    const wt = worktree('busy-one')
    agent(wt, { closedDaysAgo: null, idleDaysAgo: 5, summary: '' })
    expect((await folders()).cleaned).toEqual([])
    expect(existsSync(wt)).toBe(true)
  })

  const rescueBranch = (): string | undefined =>
    git(proj, 'branch', '--format=%(refname:short)')
      .split('\n')
      .find((x) => x.startsWith('rescue/'))

  // 2026-12-09: a closed agent's folder always goes; what it holds is saved first.
  it('uncommitted changes of a closed agent are saved to a rescue branch, then the folder goes', async () => {
    const wt = worktree('wip')
    const id = agent(wt, { closedDaysAgo: 0 })
    writeFileSync(join(wt, 'a.txt'), 'edited')
    const r = await folders()
    expect(r.cleaned.map((c) => c.chatId)).toEqual([id])
    expect(r.kept).toEqual([])
    expect(existsSync(wt)).toBe(false)
    expect(git(proj, 'show', `${rescueBranch()}:a.txt`)).toBe('edited')
  })

  it('an ignored file that is not rebuildable (a .env) is copied into the project, then the folder goes', async () => {
    const wt = worktree('env')
    const id = agent(wt, { closedDaysAgo: 0 })
    const ex = join(git(wt, 'rev-parse', '--git-common-dir').trim(), 'info', 'exclude')
    writeFileSync(ex, readFileSync(ex, 'utf8') + '\n.env\n')
    writeFileSync(join(wt, '.env'), 'SECRET=1')
    const r = await folders()
    expect(r.cleaned.map((c) => c.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
    expect(
      readFileSync(join(proj, '.superagent', 'from-agents', 'env-unsaved', '.env'), 'utf8')
    ).toBe('SECRET=1')
  })

  it('commits not in main stay on a rescue branch; the folder goes', async () => {
    const wt = worktree('ahead-one', true)
    const id = agent(wt, { closedDaysAgo: 0 })
    const r = await folders()
    expect(r.cleaned.map((c) => c.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
    expect(git(proj, 'show', `${rescueBranch()}:ahead-one.txt`)).toBe('ahead-one')
  })

  it("ignored files the repo's .gitignore documents as compiled go; an undocumented one is saved, then goes", async () => {
    writeFileSync(join(proj, '.gitignore'), '# compiled by build.sh\nbin/tool\n\nlocal.txt\n')
    git(proj, 'add', '.gitignore')
    git(proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'ignore')
    const made = worktree('made')
    mkdirSync(join(made, 'bin'))
    writeFileSync(join(made, 'bin', 'tool'), 'binary')
    const a = agent(made, { closedDaysAgo: 0 })
    const mine = worktree('mine')
    writeFileSync(join(mine, 'local.txt'), 'something of mine')
    const b = agent(mine, { closedDaysAgo: 0 })
    const r = await folders()
    expect(r.cleaned.map((c) => c.chatId).sort()).toEqual([a, b].sort())
    expect(r.kept).toEqual([])
    expect(
      readFileSync(join(proj, '.superagent', 'from-agents', 'mine-unsaved', 'local.txt'), 'utf8')
    ).toBe('something of mine')
  })

  it('a commit landed by a rebase/cherry-pick counts as merged', async () => {
    const wt = worktree('picked', true)
    const id = agent(wt, { closedDaysAgo: 0 })
    const sha = git(wt, 'rev-parse', 'HEAD').trim()
    git(proj, 'commit', '--allow-empty', '-q', '-m', 'other', '--author', 't <t@t>')
    git(proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'cherry-pick', sha)
    expect((await folders()).cleaned.map((c) => c.chatId)).toEqual([id])
  })

  it('a process working in it: not touched now, never reported as kept', async () => {
    const wt = worktree('lsof')
    const id = agent(wt, { closedDaysAgo: 0 })
    busyCwds = [wt]
    const r = await folders()
    expect(r.cleaned).toEqual([])
    expect(existsSync(wt)).toBe(true)
    expect(cwdOf(id)).toBe(wt)
    expect(removed).toEqual([])
  })

  it("the project's own folder, a link, or a folder outside .worktrees: never removed or touched", async () => {
    agent(proj, { closedDaysAgo: 0 })
    const target = join(root, 'mine')
    mkdirSync(target)
    mkdirSync(join(proj, '.worktrees'), { recursive: true })
    symlinkSync(target, join(proj, '.worktrees', 'ln'))
    agent(join(proj, '.worktrees', 'ln'), { closedDaysAgo: 0 })
    const out = join(root, 'out-wt')
    git(proj, 'worktree', 'add', '-q', '-b', 'out-wt', out)
    agent(out, { closedDaysAgo: 0 })
    const r = await folders()
    expect(r.kept).toEqual([])
    expect(existsSync(proj) && existsSync(target) && existsSync(out)).toBe(true)
    expect(removed).toEqual([])
  })

  it('moves a .superagent folder to the project instead of losing it', async () => {
    const wt = worktree('mockups')
    const id = agent(wt, { closedDaysAgo: 0 })
    const ex = join(git(wt, 'rev-parse', '--git-common-dir').trim(), 'info', 'exclude')
    writeFileSync(ex, readFileSync(ex, 'utf8') + '\n.superagent/\n')
    mkdirSync(join(wt, '.superagent', 'research'), { recursive: true })
    writeFileSync(join(wt, '.superagent', 'research', 'notes.md'), 'my research')
    const r = await folders()
    expect(r.cleaned.map((c) => c.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
    const moved = r.cleaned[0].rescued!
    expect(moved.startsWith(join(proj, '.superagent', 'from-agents'))).toBe(true)
    expect(readFileSync(join(moved, 'files', 'research', 'notes.md'), 'utf8')).toBe('my research')
    // ...and the project's .superagent stays out of its git.
    expect(git(proj, 'status', '--porcelain')).not.toContain('.superagent')
  })

  it('the dry run lists every finished folder with size and verdict, and touches nothing', async () => {
    const ok = agent(worktree('dry-ok'), { closedDaysAgo: 0 })
    const bad = agent(worktree('dry-bad', true), { closedDaysAgo: 0 })
    const plan = await planFolders(db, null, deps())
    expect(Object.fromEntries(plan.map((p) => [p.chatId, p.verdict.safe]))).toEqual({
      [ok]: true,
      [bad]: true
    })
    expect(removed).toEqual([])
    expect(detached).toEqual([])
  })

  it('the slow layer later removes the record of a Done agent whose folder the fast layer took', async () => {
    const wt = worktree('two-step')
    const id = agent(wt, { closedDaysAgo: null, idleDaysAgo: 40 })
    await folders(null)
    expect(cwdOf(id)).toBeNull()
    const slow = await applyCleanup(db, 30, { ...deps(), wasCleaned: (c) => c === id }, null)
    expect(slow.removed.map((x) => x.chatId)).toEqual([id])
  })
})

describe('the sandbox (the cleanup’s own e2e): nothing outside it is looked at', () => {
  it('refuses before lsof, a size or removal when the folder is not allowed', async () => {
    const wt = worktree('outside')
    const id = agent(wt, { closedDaysAgo: 0 })
    git(proj, 'merge', '-q', '--ff-only', 'outside')
    let looked = 0
    const d: Deps = {
      ...deps(),
      cwdsInUse: async () => {
        looked++
        return []
      },
      sizeOf: async () => {
        looked++
        return 1
      },
      allowPath: () => false
    }
    const r = await applyFolderCleanup(db, 0, d, null)
    expect(r.cleaned).toEqual([])
    expect(r.kept[0]).toMatchObject({ chatId: id, reason: 'outside-worktrees' })
    expect(await discardAgent(db, id, d)).toEqual({ ok: false, reason: 'outside-worktrees' })
    expect(looked).toBe(0)
    expect(removed).toEqual([])
    expect(existsSync(wt)).toBe(true)
  })
})

// 2026-12-28: a folder is never removed while any other chat works in it (folder-use.ts).
describe('a folder another chat works in', () => {
  const insert = (cwd: string): void =>
    void db
      .prepare("INSERT INTO chats (id, workspaceId, title, updatedAt, cwd) VALUES (?, 'w1', 'Plain', 1, ?)")
      .run(`plain${++n}`, cwd)
  const dirty = (name: string): string => {
    const wt = worktree(name)
    mkdirSync(join(wt, 'sub'))
    writeFileSync(join(wt, 'sub', 'unsaved.txt'), 'only here')
    return wt
  }
  const safe = (wt: string): void =>
    expect(readFileSync(join(wt, 'sub', 'unsaved.txt'), 'utf8')).toBe('only here')

  it('two closed agents due together: the first leaves it, the last one takes it, saved', async () => {
    const wt = dirty('both-due')
    const [a, b] = [agent(wt), agent(wt)]
    const onlyA = await run(30, [a])
    expect(onlyA.removed.map((x) => x.chatId)).toEqual([a])
    safe(wt)
    expect((await run()).removed.map((x) => x.chatId)).toEqual([b])
    expect(existsSync(wt)).toBe(false)
    expect(git(proj, 'branch', '--format=%(refname:short)')).toContain('rescue/')
  })

  it('one due beside a running one, or a plain chat in a folder inside it: it stays', async () => {
    const wt = dirty('beside-running')
    const a = agent(wt)
    running.add(agent(wt))
    expect((await run()).removed.map((x) => x.chatId)).toEqual([a])
    safe(wt)
    const wt2 = dirty('sub-chat')
    const c = agent(wt2)
    insert(join(wt2, 'sub'))
    expect((await run()).removed.map((x) => x.chatId)).toContain(c)
    safe(wt2)
  })

  it('a chat that comes while its size is read, or while git removes it, keeps it', async () => {
    const wt = dirty('late-size')
    const a = agent(wt)
    const late = { ...deps(), sizeOf: async () => (insert(wt), 1) }
    expect((await applyCleanup(db, 30, late, [a])).removed).toEqual([])
    // Its work was committed to a rescue branch by then; the files are where they were.
    safe(wt)
    // Next run: only the record.
    expect((await run(30, [a])).removed.map((x) => x.chatId)).toEqual([a])
    safe(wt)
    const wt2 = dirty('late-git')
    const b = agent(wt2)
    const d = deps()
    const atLast: Deps = {
      ...d,
      removeCopy: async (p, w, o) => {
        insert(w)
        return d.removeCopy(p, w, o)
      }
    }
    await applyCleanup(db, 30, atLast, [b])
    safe(wt2)
  })

  it('the fast layer: a finished agent keeps it, a closed one lets go of it, nothing is said cleaned', async () => {
    const wt = worktree('fast-shared')
    const done = agent(wt, { closedDaysAgo: null, idleDaysAgo: 3 })
    insert(wt)
    const r = await applyFolderCleanup(db, null, deps(), [done])
    expect(r.cleaned).toEqual([])
    expect(r.kept).toMatchObject([{ chatId: done, reason: 'shared' }])
    const shut = agent(wt)
    const r2 = await applyFolderCleanup(db, null, deps(), [shut])
    expect(r2.cleaned).toEqual([])
    expect(db.prepare('SELECT cwd FROM chats WHERE id = ?').get(shut)).toEqual({ cwd: null })
    expect(existsSync(wt)).toBe(true)
  })

  it('Discard: the agent goes, the folder stays', async () => {
    const wt = dirty('discard-shared')
    const a = agent(wt)
    insert(wt)
    expect(await discardAgent(db, a, deps())).toEqual({ ok: true })
    expect(deleted).toContain(a)
    safe(wt)
  })
})

describe('a folder that could not be read is never cleaned up (2027-01-01)', () => {
  beforeEach(() => void db.exec('ALTER TABLE chats ADD COLUMN claudeSessionId TEXT'))
  const flag = (id: string): void => {
    db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)')
    db.prepare('INSERT INTO kv VALUES (?, ?)').run(`closeGuard.unread:${id}`, '1')
  }
  const breakIt = (name: string): void =>
    rmSync(join(proj, '.git', 'worktrees', name), { recursive: true })

  it('the scheduled clean-up, Discard and a ticked delete all leave it on disk', async () => {
    const wt = worktree('unread', true)
    const id = agent(wt)
    breakIt('unread')
    expect((await run()).removed).toEqual([])
    const plan = await planBulk(db, 'w1', { kind: 'chats', ids: [id] } as never, deps())
    expect(plan.items[0]).toMatchObject({ outcome: 'tick', hasFolder: false, folderStays: 'unknown' })
    expect((await applyBulk(db, 'w1', [id], new Set(), deps())).kept.map((k) => k.reason)).toEqual(['unknown'])
    expect((await applyBulk(db, 'w1', [id], new Set([id]), deps())).removed.map((r) => r.chatId)).toEqual([id])
    const other = agent(wt)
    expect(await discardAgent(db, other, deps())).toEqual({ ok: true })
    expect(removed).toEqual([])
    expect(existsSync(join(wt, 'unread.txt'))).toBe(true)
    expect(git(proj, 'branch', '--list', 'unread')).toContain('unread')
  })

  it('closed unread, readable later: kept and flagged while it holds work, gone once it is clean', async () => {
    const wt = worktree('later', true)
    const id = agent(wt)
    flag(id)
    expect((await run()).removed).toEqual([])
    expect((await applyFolderCleanup(db, null, deps(), null)).cleaned).toEqual([])
    const plan = await planBulk(db, 'w1', { kind: 'chats', ids: [id] } as never, deps())
    expect(plan.items[0]).toMatchObject({ outcome: 'tick', reason: 'unmerged' })
    expect(existsSync(join(wt, 'later.txt'))).toBe(true)
    git(proj, 'merge', '-q', 'later')
    expect((await run()).removed.map((r) => r.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
  })

  it('a copy of several repositories that cannot be listed is unknown, not empty', async () => {
    const several = join(root, 'several')
    const copy = join(several, '.worktrees', 'wt-x')
    mkdirSync(copy, { recursive: true })
    db.prepare("UPDATE workspaces SET path = ? WHERE id = 'w1'").run(several)
    agent(copy)
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    chmodSync(copy, 0o000)
    try {
      expect((await run()).removed).toEqual([])
      expect(existsSync(copy)).toBe(true)
    } finally {
      chmodSync(copy, 0o755)
    }
    // Readable and only links: nothing in it is the agent's, so it goes.
    expect((await run()).removed).toHaveLength(1)
  })
})
