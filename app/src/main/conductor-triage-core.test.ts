import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
  getDb: () => db,
  chatIdByCwd: () => null,
  getChat: () => undefined,
  setChatCwd: () => undefined,
  takePendingBranch: () => true
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))

import { type Deps } from './conductor-cleanup-core'
import { bookkeepingOnly, contentOnMain, triageAgents } from './conductor-triage-core'
import type { TriageItem } from '../shared/conductor-triage'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
const commit = (cwd: string, msg: string): void => {
  git(cwd, 'add', '-A')
  git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', msg)
}

let root: string
let proj: string
let db: Database.Database
let running = new Set<string>()
let removed: string[] = []

const deps = (extra: Partial<Deps> = {}): Deps => ({
  now: () => Date.UTC(2026, 11, 4),
  isRunning: (id) => running.has(id),
  cwdsInUse: async () => [],
  sizeOf: async () => 0,
  removeCopy: async (_p, w) => {
    removed.push(w)
    return false
  },
  deleteChat: () => undefined,
  ...extra
})

let n = 0
function agent(name: string): { id: string; wt: string } {
  const wt = join(proj, '.worktrees', name)
  git(proj, 'worktree', 'add', '-q', '-b', name, wt)
  const id = `chat${++n}`
  db.prepare(
    `INSERT INTO chats (id, workspaceId, title, updatedAt, incognito, conductorParentId, ticketNumber,
       conductorClosedAt, conductorSummary, cwd, pinned) VALUES (?, 'w1', ?, ?, 0, 'main', ?, ?, 'Did it.', ?, 0)`
  ).run(id, `Task ${name}`, 1, 200 + n, 1, wt)
  return { id, wt }
}

const run = async (ids: string[], write = true): Promise<Record<string, TriageItem>> =>
  Object.fromEntries(
    (await triageAgents(db, 'w1', ids, deps(), { write })).map((i) => [i.chatId, i])
  )

const rescueDir = (name: string): string =>
  join(proj, '.superagent', 'from-agents', `${name}-unsaved`)

beforeEach(() => {
  n = 0
  running = new Set()
  removed = []
  root = realpathSync(mkdtempSync(join(tmpdir(), 'triage-')))
  proj = join(root, 'proj')
  mkdirSync(proj)
  git(proj, 'init', '-q', '-b', 'main')
  writeFileSync(join(proj, 'a.txt'), 'a\n')
  writeFileSync(join(proj, '.gitignore'), '.env*\ndata/\n.worktrees/\n')
  commit(proj, 'init')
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
  db.prepare(
    "INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', 'Main', 1)"
  ).run()
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

describe('commits that look unmerged', () => {
  it('a squash-merged branch is already on main: cleared, nothing saved', async () => {
    const a = agent('squashed')
    writeFileSync(join(a.wt, 'feature.txt'), 'feature\n')
    commit(a.wt, 'feature')
    // main gets the same content as ONE new commit (a squash merge): different SHA, no cherry match
    writeFileSync(join(proj, 'feature.txt'), 'feature\n')
    commit(proj, 'feature (#12)')
    writeFileSync(join(proj, 'later.txt'), 'later\n')
    commit(proj, 'later work')
    expect(await contentOnMain(a.wt)).toBe(true)
    const r = (await run([a.id]))[a.id]
    expect(r.verdict).toBe('clear')
    expect(git(proj, 'branch', '--list', 'rescue/*').trim()).toBe('')
  })

  it('only .preview/ and .superagent/ files off main is no work of its own (WD-534, 2026-12-15)', async () => {
    const a = agent('pictures')
    mkdirSync(join(a.wt, '.preview'))
    writeFileSync(join(a.wt, '.preview', 'SUMMARY.md'), 'shots\n')
    commit(a.wt, 'preview pictures')
    expect(await bookkeepingOnly(a.wt)).toBe(true)
    expect(await contentOnMain(a.wt)).toBe(true)
    // one product file beside them is work again
    writeFileSync(join(a.wt, 'real.txt'), 'x\n')
    commit(a.wt, 'code')
    expect(await bookkeepingOnly(a.wt)).toBe(false)
    expect(await contentOnMain(a.wt)).toBe(false)
  })

  it('a truly unmerged branch is saved on a rescue branch first, then asked about in plain words', async () => {
    const a = agent('unmerged')
    writeFileSync(join(a.wt, 'one.txt'), '1\n')
    writeFileSync(join(a.wt, 'two.txt'), '2\n')
    commit(a.wt, 'two files')
    const r = (await run([a.id]))[a.id]
    expect(r.verdict).toBe('ask')
    expect(r.recommend).toBe('delete')
    expect(r.words).toContain('2 files')
    // says where it was saved, in one line (2026-12-15)
    expect(r.words).toContain('Saved first on the branch rescue/201-task-unmerged')
    expect(r.words).not.toMatch(/commit|\.env/i)
    const branches = git(proj, 'branch', '--list', 'rescue/*')
    expect(branches).toMatch(/rescue\/201-task-unmerged/)
    // the rescue branch holds the work and outlives the agent's own branch
    git(proj, 'worktree', 'remove', '--force', a.wt)
    git(proj, 'branch', '-D', 'unmerged')
    expect(git(proj, 'log', '--format=%s', '-n1', 'rescue/201-task-unmerged').trim()).toBe(
      'two files'
    )
    // asking twice reuses the branch
    await run([a.id])
    expect(git(proj, 'branch', '--list', 'rescue/*').trim().split('\n')).toHaveLength(1)
  })

  it('a branch whose work was rebased onto main (cherry-picked) is cleared', async () => {
    const a = agent('picked')
    writeFileSync(join(a.wt, 'p.txt'), 'p\n')
    commit(a.wt, 'p')
    git(proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'cherry-pick', 'picked')
    expect((await run([a.id]))[a.id].verdict).toBe('clear')
  })

  it('write: false saves nothing, with the same verdict', async () => {
    const a = agent('dry')
    writeFileSync(join(a.wt, 'x.txt'), 'x\n')
    commit(a.wt, 'x')
    writeFileSync(join(a.wt, '.env.local'), 'SECRET=1\n')
    const r = (await run([a.id], false))[a.id]
    expect(r.verdict).toBe('ask')
    expect(git(proj, 'branch', '--list', 'rescue/*').trim()).toBe('')
    expect(existsSync(join(proj, '.superagent'))).toBe(false)
  })
})

describe('files git does not keep (.env, data)', () => {
  it("an .env identical to the project's own is cleared and not copied", async () => {
    const a = agent('sameenv')
    writeFileSync(join(proj, '.env.fest'), 'KEY=abc\n')
    writeFileSync(join(a.wt, '.env.fest'), 'KEY=abc\n')
    const r = (await run([a.id]))[a.id]
    expect(r.verdict).toBe('clear')
    expect(existsSync(rescueDir('sameenv'))).toBe(false)
  })

  it('a different .env is saved to the project, never shown, and cleared', async () => {
    const a = agent('diffenv')
    writeFileSync(join(proj, '.env.fest'), 'KEY=abc\n')
    writeFileSync(join(a.wt, '.env.fest'), 'KEY=NEWSECRET\n')
    const r = (await run([a.id]))[a.id]
    expect(r.verdict).toBe('clear')
    expect(readFileSync(join(rescueDir('diffenv'), '', '.env.fest'), 'utf8')).toBe(
      'KEY=NEWSECRET\n'
    )
    expect(JSON.stringify(r)).not.toContain('NEWSECRET')
    expect(git(proj, 'status', '--porcelain')).not.toContain('.superagent')
  })

  it('an .env the project does not have is saved and cleared', async () => {
    const a = agent('missingenv')
    writeFileSync(join(a.wt, '.env.local'), 'TOKEN=zzz\n')
    const r = (await run([a.id]))[a.id]
    expect(r.verdict).toBe('clear')
    expect(readFileSync(join(rescueDir('missingenv'), '.env.local'), 'utf8')).toBe('TOKEN=zzz\n')
  })

  it('a data folder: identical files skipped, different or new ones saved, folder layout kept', async () => {
    const a = agent('datadir')
    mkdirSync(join(proj, 'data'))
    writeFileSync(join(proj, 'data', 'same.json'), '{}')
    mkdirSync(join(a.wt, 'data', 'sub'), { recursive: true })
    writeFileSync(join(a.wt, 'data', 'same.json'), '{}')
    writeFileSync(join(a.wt, 'data', 'sub', 'new.json'), '[1]')
    const r = (await run([a.id]))[a.id]
    expect(r.verdict).toBe('clear')
    expect(readFileSync(join(rescueDir('datadir'), 'data', 'sub', 'new.json'), 'utf8')).toBe('[1]')
    expect(existsSync(join(rescueDir('datadir'), 'data', 'same.json'))).toBe(false)
  })

  it('too much to copy is said and skipped; the rest is saved and the agent can go', async () => {
    const a = agent('huge')
    mkdirSync(join(a.wt, 'data'))
    for (let i = 0; i < 5_001; i++) writeFileSync(join(a.wt, 'data', `f${i}`), 'x')
    writeFileSync(join(a.wt, '.env'), 'KEY=mine\n')
    const r = (await run([a.id]))[a.id]
    // never "it stays": the person's Delete deletes (2026-12-15)
    expect(r.verdict).toBe('clear')
    expect(r.words).toMatch(/^Not saved: data\/: too big to copy \(over [\d,]+ files/)
    expect(r.words).toContain('Delete still deletes the agent')
    expect(readFileSync(join(rescueDir('huge'), '.env'), 'utf8')).toBe('KEY=mine\n')
    expect(existsSync(join(rescueDir('huge'), 'data'))).toBe(false)
  }, 60_000)
})

describe('uncommitted work and the rest', () => {
  it('edits to a tracked file are saved as a patch and asked about', async () => {
    const a = agent('edited')
    writeFileSync(join(a.wt, 'a.txt'), 'changed\n')
    const r = (await run([a.id]))[a.id]
    expect(r.verdict).toBe('ask')
    expect(readFileSync(join(rescueDir('edited'), 'unsaved-edits.patch'), 'utf8')).toContain(
      '+changed'
    )
  })

  it('a new source file is saved and asked about; a copy never touches the project folder', async () => {
    const a = agent('newfile')
    writeFileSync(join(a.wt, 'idea.ts'), 'export {}\n')
    const r = (await run([a.id]))[a.id]
    expect(r.verdict).toBe('ask')
    expect(readFileSync(join(rescueDir('newfile'), 'idea.ts'), 'utf8')).toBe('export {}\n')
    expect(existsSync(join(proj, 'idea.ts'))).toBe(false)
    expect(git(proj, 'status', '--porcelain').trim()).toBe('')
  })

  it('a running agent is kept; nothing is created', async () => {
    const a = agent('busy')
    writeFileSync(join(a.wt, '.env.x'), 'a')
    running.add(a.id)
    const r = (await run([a.id]))[a.id]
    expect(r.verdict).toBe('keep')
    expect(r.words).toMatch(/still working/)
    expect(existsSync(rescueDir('busy'))).toBe(false)
  })

  it('never deletes: no folder is removed and the agent is still in the database', async () => {
    const a = agent('stays')
    writeFileSync(join(a.wt, 'f.txt'), 'f')
    commit(a.wt, 'f')
    await run([a.id])
    expect(removed).toEqual([])
    expect(existsSync(a.wt)).toBe(true)
    expect(db.prepare('SELECT 1 FROM chats WHERE id = ?').get(a.id)).toBeTruthy()
  })

  it('reports progress per agent and stops when told to', async () => {
    const a = agent('p1')
    const b = agent('p2')
    const seen: number[] = []
    const sig = { aborted: false }
    const out = await triageAgents(db, 'w1', [a.id, b.id], deps(), {
      write: true,
      signal: sig,
      onProgress: (d) => {
        seen.push(d)
        sig.aborted = true
      }
    })
    expect(seen).toEqual([1])
    expect(out).toHaveLength(1)
  })
})

describe('a link git lists as new', () => {
  it('a symlinked node_modules is not work: cleared, never asked', async () => {
    const a = agent('linked')
    mkdirSync(join(root, 'elsewhere'))
    symlinkSync(join(root, 'elsewhere'), join(a.wt, 'node_modules'))
    const r = (await run([a.id]))[a.id]
    expect(r.verdict).toBe('clear')
  })
})

describe('#109: a copy of several repos with a worktree the agent made itself (2026-12-15)', () => {
  it('saves that worktree as a repo (its node_modules never walked) and lets the agent go', async () => {
    // wepush: the project is not a repo; its repos sit in it, the agent's copy in .worktrees.
    const ws = join(root, 'ws')
    const front = join(ws, 'songpushapp', 'songpush-frontend')
    mkdirSync(front, { recursive: true })
    git(front, 'init', '-q', '-b', 'master')
    writeFileSync(join(front, '.gitignore'), 'node_modules/\n')
    writeFileSync(join(front, 'app.ts'), 'v1\n')
    commit(front, 'init')
    const wt = join(ws, '.worktrees', 'wt-x')
    mkdirSync(wt, { recursive: true })
    // its own release worktree of a nested repo, under a name the project does not have
    const rel = join(wt, 'fe-release')
    git(front, 'worktree', 'add', '-q', '-b', 'release/wd79', rel)
    writeFileSync(join(rel, 'app.ts'), 'v2\n')
    commit(rel, 'invite page')
    mkdirSync(join(rel, 'node_modules', 'pkg'), { recursive: true })
    for (let i = 0; i < 5_200; i++) writeFileSync(join(rel, 'node_modules', 'pkg', `f${i}.js`), 'x')
    db.prepare("INSERT INTO workspaces VALUES ('w2', 'wepush', ?, 'main2')").run(ws)
    db.prepare(
      `INSERT INTO chats (id, workspaceId, title, updatedAt, incognito, conductorParentId, ticketNumber,
         conductorClosedAt, conductorSummary, cwd, pinned)
       VALUES ('c109', 'w2', 'Discovery apps store status', 1, 0, 'main2', 109, NULL, 'Done.', ?, 0)`
    ).run(wt)
    const [r] = await triageAgents(db, 'w2', ['c109'], deps(), { write: true })
    expect(r.verdict).toBe('ask')
    expect(r.words).not.toMatch(/stays|Not saved/)
    expect(r.words).toContain('rescue/109-discovery-apps-store-status-fe-release')
    // the commit lives on in the nested repo itself, after the worktree is gone
    git(front, 'worktree', 'remove', '--force', rel)
    git(front, 'branch', '-D', 'release/wd79')
    expect(
      git(
        front,
        'log',
        '--format=%s',
        '-n1',
        'rescue/109-discovery-apps-store-status-fe-release'
      ).trim()
    ).toBe('invite page')
    expect(existsSync(join(ws, '.superagent', 'from-agents', 'wt-x-unsaved', 'fe-release'))).toBe(
      false
    )
  }, 60_000)
})
