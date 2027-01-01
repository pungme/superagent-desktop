// @ts-nocheck: the review's file word for word; its shared setup declares helpers these five do not use.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { h, tools, git, commit, db, closed, said } from '../test/close-paths-project'

/** Hostile cases of review #912 on b249248e. Made-up repositories in a temporary folder only. */
const sessionGit = await import('./session-git')
const real = await vi.importActual<typeof import('./session-git')>('./session-git')
const { connectChat } = await import('./conductor-store')
const { STATE_RULES_VERSION } = await import('../shared/conductor-state')
const core = await import('./conductor-cleanup-core')
const { triageAgents } = await import('./conductor-triage-core')
const { removeCopy } = await import('./chat-copy')
const { settleForClose } = await import('./close-guard-core')

const REPOS = ['api', 'web', 'relay']
const SECRET = 'the only copy of this edit\n'
const ID = ['-c', 'user.email=t@t', '-c', 'user.name=t']
let proj = ''
const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[] }>>()

/** An agent with worktrees of `own` and links to the rest. */
function agent(name: string, own: string[], dirt: (copy: string) => void = () => undefined): string {
  const copy = join(proj, '.worktrees', name)
  mkdirSync(copy, { recursive: true })
  for (const r of REPOS)
    if (own.includes(r)) git(join(proj, r), 'worktree', 'add', '-q', '-b', name, join(copy, r))
    else symlinkSync(join(proj, r), join(copy, r))
  dirt(copy)
  db()
    .prepare(
      `INSERT INTO chats (id, workspaceId, title, updatedAt, cwd, conductorState, conductorStateWhy,
         conductorStateBy, conductorStateVersion) VALUES (?, 'w1', ?, 1, ?, 'done', 'done', 'agent', ?)`
    )
    .run(name, name, copy, STATE_RULES_VERSION)
  connectChat(db() as never, 'w1', name)
  said(name, 'Done. Everything is on main.\n\nDONE', Date.now() - 30 * 3_600_000)
  return name
}
const num = (id: string): number =>
  (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
const call = async (tool: string, id: string, extra = {}): Promise<string> =>
  (await server.get(tool)!({ ticket: num(id), ...extra })).content[0].text
const close = (id: string, extra = {}): Promise<string> => call('conductor_close_session', id, extra)
const asked = (): void => said('main', 'close the finished ones', Date.now() - 60_000, 'user')
/** The person's own "close it and discard its changes". */
const discardGo = (id: string): void => {
  const now = Date.now()
  const ask = { question: `Close #${num(id)}?`, options: [{ label: 'Keep' }, { label: 'Close it' }] }
  said('main', `\`\`\`ask\n${JSON.stringify(ask)}\n\`\`\``, now - 9_000)
  said('main', `close #${num(id)} and discard its changes`, now - 8_000, 'user')
}
const edit = (c: string, r: string, text = 'edited\n'): void => writeFileSync(join(c, r, 'a.txt'), text)
const ahead = (c: string, r: string): void => {
  writeFileSync(join(c, r, 'b.txt'), 'new\n')
  commit(join(c, r), 'work not on main')
}
const gitDirOf = (c: string, r: string): string => readFileSync(join(c, r, '.git'), 'utf8').trim().slice('gitdir: '.length)
/** Git's record of the worktree is gone: still a "member", and unreadable. */
const breakMember = (c: string, r: string): void => renameSync(gitDirOf(c, r), join(proj, '..', `away-${Math.random()}`))
/** The project's own repository was renamed away: the copy is no "member" any more, and unreadable. */
const breakOrigin = (r: string): void => renameSync(join(proj, r), join(proj, '..', `${r}-moved`))
/** What the app writes when it cuts a worktree. */
const mark = (c: string, r: string, base: string): void => writeFileSync(join(gitDirOf(c, r), 'superagent-base'), base)
const quiet = (f: () => void): void => {
  try {
    f()
  } catch {
    // the conflict is the point
  }
}
/** Every place the unsaved edit still exists. */
const where = (): string =>
  execFileSync('sh', ['-c', `grep -rl "the only copy" "${join(proj, '..')}" 2>/dev/null || true`], { encoding: 'utf8' })
    .trim()
    .replaceAll(join(proj, '..'), '') || 'NOWHERE'
const head = (r: string, b = 'main'): string => git(join(proj, r), 'log', '-1', '--format=%s', b).trim()
const seen = (k: string, v: unknown): void => {
  if (process.env.REVIEW_OUT) appendFileSync(process.env.REVIEW_OUT, `${k}: ${JSON.stringify(v)}\n`)
}
const deps = (): never =>
  ({
    now: () => Date.now() + 40 * 86_400_000,
    isRunning: () => false,
    cwdsInUse: async () => [],
    sizeOf: async () => 1,
    removeCopy,
    deleteChat: (id: string) => void db().prepare('DELETE FROM chats WHERE id = ?').run(id),
    rescue: async (c: { cwd: string; projectPath: string; title: string; ticket: number }) =>
      (await settleForClose({ ...c, reviewer: false }, { write: true })).verdict === 'close'
  }) as never
/** The clean-up reads the flag from the database; the harness keeps kv in a map. */
const flagsToDb = (): void => {
  db().exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)')
  for (const [k, v] of h.kv) db().prepare('INSERT OR REPLACE INTO kv VALUES (?, ?)').run(k, v)
}

beforeEach(() => {
  proj = h.proj = join(h.proj, '..', 'several')
  mkdirSync(proj)
  for (const r of REPOS) {
    mkdirSync(join(proj, r))
    git(join(proj, r), 'init', '-q', '-b', 'main')
    writeFileSync(join(proj, r, 'a.txt'), 'a\n')
    commit(join(proj, r), `start ${r}`)
  }
  db().prepare("UPDATE workspaces SET path = ? WHERE id = 'w1'").run(proj)
  db().exec("ALTER TABLE chats ADD COLUMN claudeSessionId TEXT; ALTER TABLE workspaces ADD COLUMN name TEXT DEFAULT 'several'")
  vi.spyOn(sessionGit, 'freshGit').mockImplementation(real.freshGit)
  vi.spyOn(sessionGit, 'headOnBase').mockImplementation(real.headOnBase)
  server.clear()
  tools.registerConductorTools(
    { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
    { chatId: 'main' }
  )
  return () => vi.restoreAllMocks()
})

const { copyStatus, removeAndSay } = await import('./chat-copy')
const ready = (name: string): string =>
  agent(name, ['web'], (c) => {
    mark(c, 'web', 'main')
    writeFileSync(join(c, 'web', name), 'x')
    commit(join(c, 'web'), `work of ${name}`)
  })
const merge = (id: string): Promise<string> => call('conductor_merge_session', id)

describe('re-check A: whose go is it', () => {
  it.each([['names nobody', 'All tests pass.'], ['names both', '#102 and #103 are ready.']])(
    'one "merge it" never merges two agents (the message before %s)',
    async (_what, before) => {
      const [a, b] = [ready('first'), ready('second')]
      said('main', before, Date.now() - 9_000)
      said('main', 'merge it', Date.now() - 8_000, 'user')
      const answers = [await merge(a), await merge(b)]
      seen(`A ${before}`, answers)
      expect(answers.filter((t) => t.startsWith('Merged')).length).toBeLessThan(2)
    }
  )
  it('"stop, wait" after a go takes it back', async () => {
    const id = ready('stopped')
    said('main', `merge #${num(id)}`, Date.now() - 9_000, 'user')
    said('main', 'stop, wait', Date.now() - 5_000, 'user')
    const text = await merge(id)
    seen('A stop', text)
    expect(text).toMatch(/^Not merged/)
  })
})

describe('re-check B: a chat deleted in the Mac sidebar (worktree:status, then worktree:remove)', () => {
  it('a broken index', async () => {
    const id = agent('index', ['api', 'web'], (c) => {
      edit(c, 'api', SECRET)
      writeFileSync(join(gitDirOf(c, 'api'), 'index'), 'garbage')
    })
    const copy = join(proj, '.worktrees', id)
    const status = await copyStatus(proj, copy)
    const removed = await removeAndSay(proj, copy, [id])
    seen('B index', { status, removed, after: where() })
    expect(where()).not.toBe('NOWHERE')
  })
  it('a clone of its own that lost its HEAD', async () => {
    const id = agent('clone', ['web'], (c) => {
      rmSync(join(c, 'api'))
      git(c, 'clone', '-q', join(proj, 'api'), 'api')
      edit(c, 'api', SECRET)
      rmSync(join(c, 'api', '.git', 'HEAD'))
    })
    const copy = join(proj, '.worktrees', id)
    const status = await copyStatus(proj, copy)
    const removed = await removeAndSay(proj, copy, [id])
    seen('B clone', { status, removed, after: where() })
    expect(where()).not.toBe('NOWHERE')
  })
})
