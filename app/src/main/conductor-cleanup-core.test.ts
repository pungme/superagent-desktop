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
  chatIdByCwd: () => null,
  getChat: () => undefined,
  setChatCwd: () => undefined,
  takePendingBranch: () => true
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))

import { removeCopy } from './chat-copy'
import {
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
  removeCopy: async (p, w) => {
    removed.push(w)
    return removeCopy(p, w)
  },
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
      conductorClosedAt INTEGER, conductorSummary TEXT, cwd TEXT, pinned INTEGER DEFAULT 0);
  `)
  db.prepare("INSERT INTO workspaces VALUES ('w1', 'Proj', ?, 'main')").run(proj)
  db.prepare(
    "INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', 'Main', 1)"
  ).run()
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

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

describe('what is NEVER removed', () => {
  async function kept(id: string, reason: string, wt: string | null): Promise<void> {
    const r = await run()
    expect(r.removed).toEqual([])
    expect(r.kept).toEqual([expect.objectContaining({ chatId: id, reason })])
    expect(deleted).toEqual([])
    expect(removed).toEqual([])
    if (wt) expect(existsSync(wt)).toBe(true)
    expect(db.prepare('SELECT id FROM chats WHERE id = ?').get(id)).toBeTruthy()
  }

  it('a dirty tree (changed or untracked files)', async () => {
    const wt = worktree('dirty')
    const id = agent(wt)
    writeFileSync(join(wt, 'wip.txt'), 'not committed')
    await kept(id, 'dirty', wt)
  })

  it('a modified tracked file', async () => {
    const wt = worktree('mod')
    const id = agent(wt)
    writeFileSync(join(wt, 'a.txt'), 'changed')
    await kept(id, 'dirty', wt)
  })

  it('unmerged commits', async () => {
    const wt = worktree('ahead', true)
    const id = agent(wt)
    await kept(id, 'unmerged', wt)
    expect(git(proj, 'branch', '--list', 'ahead').trim()).toContain('ahead')
  })

  it("the project's own folder", async () => {
    const id = agent(proj)
    await kept(id, 'project-folder', proj)
  })

  it('a folder that holds a project, or sits above it', async () => {
    const id = agent(root)
    await kept(id, 'project-folder', root)
  })

  it('a folder some process works in', async () => {
    const wt = worktree('busy')
    const id = agent(wt)
    busyCwds = [join(wt, 'sub')]
    await kept(id, 'running', wt)
  })

  it('an agent that is still running', async () => {
    const wt = worktree('alive')
    const id = agent(wt)
    running.add(id)
    await kept(id, 'running', wt)
  })

  it('when it cannot look at the processes', async () => {
    const wt = worktree('blind')
    const id = agent(wt)
    busyCwds = null
    await kept(id, 'unknown', wt)
  })

  it('a worktree path outside .worktrees', async () => {
    const wt = join(root, 'elsewhere')
    git(proj, 'worktree', 'add', '-q', '-b', 'elsewhere', wt)
    const id = agent(wt)
    await kept(id, 'outside-worktrees', wt)
  })

  it("another project's .worktrees", async () => {
    const other = join(root, 'other')
    mkdirSync(other)
    git(other, 'init', '-q', '-b', 'main')
    writeFileSync(join(other, 'b'), 'b')
    git(other, 'add', '.')
    git(other, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'i')
    const wt = join(other, '.worktrees', 'theirs')
    git(other, 'worktree', 'add', '-q', '-b', 'theirs', wt)
    const id = agent(wt)
    await kept(id, 'outside-worktrees', wt)
  })

  it('a link in .worktrees (nothing behind it is followed)', async () => {
    const target = join(root, 'precious')
    mkdirSync(target)
    writeFileSync(join(target, 'keep.txt'), 'mine')
    mkdirSync(join(proj, '.worktrees'), { recursive: true })
    const link = join(proj, '.worktrees', 'sneaky')
    symlinkSync(target, link)
    const id = agent(link)
    const r = await run()
    expect(r.removed).toEqual([])
    expect(r.kept[0]).toMatchObject({ chatId: id, reason: 'link' })
    expect(existsSync(join(target, 'keep.txt'))).toBe(true)
    expect(removed).toEqual([])
  })

  it('a folder another chat that stays also uses', async () => {
    const wt = worktree('shared')
    const id = agent(wt)
    agent(wt, { closedDaysAgo: 1 })
    await kept(id, 'shared', wt)
  })

  it('a folder that is not a git worktree at all', async () => {
    const wt = join(proj, '.worktrees', 'plain')
    mkdirSync(wt, { recursive: true })
    writeFileSync(join(wt, 'x'), 'x')
    const id = agent(wt)
    await kept(id, 'unknown', wt)
  })

  it('a pinned agent, Main, and one the person chose to Keep are not even candidates', async () => {
    const wt = worktree('pinned')
    agent(wt, { pinned: 1 })
    const wt2 = worktree('exempt')
    const ex = agent(wt2)
    const r = await applyCleanup(db, 30, deps(), null, new Set([ex]))
    expect(r.removed).toEqual([])
    expect(r.kept).toEqual([])
    expect(existsSync(wt) && existsSync(wt2)).toBe(true)
  })

  it('a Done agent with unmerged work is left alone without a fuss', async () => {
    const wt = worktree('done-ahead', true)
    agent(wt, { closedDaysAgo: null, idleDaysAgo: 60 })
    const r = await run()
    expect(r.removed).toEqual([])
    expect(r.kept).toEqual([])
    expect(existsSync(wt)).toBe(true)
  })

  it('judges again at the moment of removal: a plan never authorises more than is safe now', async () => {
    const wt = worktree('late')
    const id = agent(wt)
    const plan = await planCleanup(db, 30, deps())
    expect(plan[0].verdict.safe).toBe(true)
    writeFileSync(join(wt, 'surprise.txt'), 'written after the preview')
    const r = await run(30, [id])
    expect(r.removed).toEqual([])
    expect(r.kept[0].reason).toBe('dirty')
    expect(existsSync(wt)).toBe(true)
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
        [bad, false, 1024 * 1024]
      ].sort()
    )
    expect(deleted).toEqual([])
    expect(removed).toEqual([])
  })
})

describe('a repo set (a folder of repos)', () => {
  it('is not removed while a repo in it has uncommitted work', async () => {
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
    expect(r.removed).toEqual([])
    expect(r.kept[0]).toMatchObject({ chatId: id, reason: 'dirty' })
    expect(existsSync(join(wt, 'api', 'wip'))).toBe(true)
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

  it('an open Done agent keeps its warm folder on a scheduled run; Clean up now takes it', async () => {
    const wt = worktree('done-idle')
    const id = agent(wt, { closedDaysAgo: null, idleDaysAgo: 1 })
    expect((await folders(30 * 60_000)).cleaned).toEqual([])
    expect((await folders(0)).cleaned).toEqual([])
    expect(existsSync(wt)).toBe(true)
    expect(cwdOf(id)).toBe(wt)
    expect((await folders(null)).cleaned.map((c) => c.chatId)).toEqual([id])
  })

  it('a Done agent loses its folder once it is closed (and the grace has passed)', async () => {
    const wt = worktree('done-then-closed')
    const id = agent(wt, { closedDaysAgo: null, idleDaysAgo: 1 })
    expect((await folders(0)).cleaned).toEqual([])
    db.prepare('UPDATE chats SET conductorClosedAt = ? WHERE id = ?').run(NOW - 31 * 60_000, id)
    expect((await folders(30 * 60_000)).cleaned.map((c) => c.chatId)).toEqual([id])
    expect(existsSync(wt)).toBe(false)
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

  async function stays(id: string, wt: string, reason: string): Promise<void> {
    const r = await folders()
    expect(r.cleaned).toEqual([])
    expect(r.kept).toEqual([expect.objectContaining({ chatId: id, reason })])
    expect(existsSync(wt)).toBe(true)
    expect(cwdOf(id)).toBe(wt)
    expect(removed).toEqual([])
  }

  it('never: uncommitted changes ("kept: unsaved work")', async () => {
    const wt = worktree('wip')
    const id = agent(wt, { closedDaysAgo: 0 })
    writeFileSync(join(wt, 'a.txt'), 'edited')
    await stays(id, wt, 'dirty')
  })

  it('never: an ignored file that is not rebuildable (a .env)', async () => {
    const wt = worktree('env')
    const id = agent(wt, { closedDaysAgo: 0 })
    writeFileSync(join(wt, '.git-info-exclude-test'), '')
    const ex = join(git(wt, 'rev-parse', '--git-common-dir').trim(), 'info', 'exclude')
    writeFileSync(ex, readFileSync(ex, 'utf8') + '\n.env\n.git-info-exclude-test\n')
    writeFileSync(join(wt, '.env'), 'SECRET=1')
    await stays(id, wt, 'dirty')
  })

  it('never: commits not in main', async () => {
    const wt = worktree('ahead-one', true)
    const id = agent(wt, { closedDaysAgo: 0 })
    await stays(id, wt, 'unmerged')
  })

  it("ignored files the repo's .gitignore documents as compiled go; an undocumented one stays", async () => {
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
    expect(r.cleaned.map((c) => c.chatId)).toEqual([a])
    expect(r.kept).toEqual([expect.objectContaining({ chatId: b, reason: 'dirty' })])
    expect(existsSync(join(mine, 'local.txt'))).toBe(true)
  })

  it('a commit landed by a rebase/cherry-pick counts as merged', async () => {
    const wt = worktree('picked', true)
    const id = agent(wt, { closedDaysAgo: 0 })
    const sha = git(wt, 'rev-parse', 'HEAD').trim()
    git(proj, 'commit', '--allow-empty', '-q', '-m', 'other', '--author', 't <t@t>')
    git(proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'cherry-pick', sha)
    expect((await folders()).cleaned.map((c) => c.chatId)).toEqual([id])
  })

  it('never: a process working in it', async () => {
    const wt = worktree('lsof')
    const id = agent(wt, { closedDaysAgo: 0 })
    busyCwds = [wt]
    await stays(id, wt, 'running')
  })

  it("never: the project's own folder, a link, or a folder outside .worktrees", async () => {
    const a = agent(proj, { closedDaysAgo: 0 })
    const target = join(root, 'mine')
    mkdirSync(target)
    mkdirSync(join(proj, '.worktrees'), { recursive: true })
    symlinkSync(target, join(proj, '.worktrees', 'ln'))
    const b = agent(join(proj, '.worktrees', 'ln'), { closedDaysAgo: 0 })
    const out = join(root, 'out-wt')
    git(proj, 'worktree', 'add', '-q', '-b', 'out-wt', out)
    const c = agent(out, { closedDaysAgo: 0 })
    const r = await folders()
    expect(r.cleaned).toEqual([])
    const why = Object.fromEntries(r.kept.map((k) => [k.chatId, k.reason]))
    expect(why).toEqual({ [a]: 'project-folder', [b]: 'link', [c]: 'outside-worktrees' })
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
      [bad]: false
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
