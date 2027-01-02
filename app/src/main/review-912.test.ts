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

describe('finding 1: closed with "the folder stays", deleted later', () => {
  const closedUnread = async (id: string): Promise<string> => {
    agent(id, ['api', 'web'], (c) => edit(c, 'api', SECRET))
    breakOrigin('api')
    asked()
    const text = await close(id, { how: 'keep' })
    expect(text).toContain('the folder and its branch stay as they are')
    flagsToDb()
    return text
  }
  it('1a "Delete all closed": plan, its save step, then the ticked delete', async () => {
    const id = 'f1a'
    const text = await closedUnread(id)
    const plan = await core.planBulk(db() as never, 'w1', { kind: 'closed' } as never, deps())
    const ticks = plan.items.filter((i) => i.outcome === 'tick').map((i) => i.chatId)
    const items = await triageAgents(db() as never, 'w1', ticks, deps(), { write: true } as never)
    // What conductor-bulk-flow.ts hands over: whoever the plan or the save step said stays.
    const stay = new Set([...plan.items, ...items].filter((i) => i.folderStays).map((i) => i.chatId))
    await core.applyBulk(db() as never, 'w1', [id], new Set([id]), deps(), stay)
    seen('1a', { text, plan: plan.items.find((i) => i.chatId === id), save: items, after: where() })
    expect(where()).not.toBe('NOWHERE')
  })
  it('1b the Discard button of the clean-up', async () => {
    const text = await closedUnread('f1b')
    await core.discardAgent(db() as never, 'f1b', deps())
    seen('1b', { text, after: where() })
    expect(where()).not.toBe('NOWHERE')
  })
})

describe('finding 2: discard beside an unreadable repository', () => {
  for (const broken of ['member', 'origin'] as const)
    for (const other of [false, true])
      it(`2 ${broken}, edits in another repository: ${other}`, async () => {
        const id = agent(`f2-${broken}-${other}`, ['api', 'web'], (c) => {
          edit(c, 'api', SECRET)
          if (other) edit(c, 'web')
          if (broken === 'member') breakMember(c, 'api')
        })
        if (broken === 'origin') breakOrigin('api')
        discardGo(id)
        const text = await close(id, { how: 'discard', unsaved_ok: true })
        seen(`2 ${broken} other=${other}`, { text, after: where() })
        expect(where()).not.toBe('NOWHERE')
      })
})

describe('finding 3: merging without the person\'s go', () => {
  it('3 conductor_merge_session, nobody said merge', async () => {
    const id = agent('f3', ['web'], (c) => (mark(c, 'web', 'main'), ahead(c, 'web')))
    // The project stands on another branch: with a recorded base the work still goes to main.
    git(join(proj, 'web'), 'checkout', '-q', '-b', 'persons-feature')
    const text = await call('conductor_merge_session', id)
    seen('3', { text, main: head('web'), feature: head('web', 'persons-feature') })
    expect(head('web', 'persons-feature')).toBe('start web')
    expect(head('web')).toBe('start web')
  })
})

describe('minor', () => {
  it('4 a merge moves an unreadable repository into the project', async () => {
    const id = agent('f4', ['api', 'web'], (c) => (ahead(c, 'web'), edit(c, 'api', SECRET)))
    breakOrigin('api')
    const text = await call('conductor_merge_session', id)
    seen('4', { text, after: where() })
    expect(where()).toContain('/.worktrees/f4/api/a.txt')
  })
  it('5 a worktree whose .git file is gone', async () => {
    const id = agent('f5', ['api'], (c) => (edit(c, 'api', SECRET), rmSync(join(c, 'api', '.git'))))
    asked()
    const text = await close(id)
    seen('5', { text, closed: closed(id), after: where() })
    expect(!closed(id) || /could not be read/.test(text)).toBe(true)
  })
  for (const recorded of [false, true])
    it(`6 commits not on a main line called trunk, base recorded: ${recorded}`, async () => {
      const id = agent(`f6-${recorded}`, ['relay'], (c) => {
        if (recorded) mark(c, 'relay', 'trunk')
        ahead(c, 'relay')
      })
      git(join(proj, 'relay'), 'branch', '-m', 'main', 'trunk')
      asked()
      const text = await close(id)
      seen(`6 recorded=${recorded}`, { text, closed: closed(id) })
      expect(closed(id)).toBe(false)
    })
})

describe('held, must stay as it is: work beside a readable or unreadable repository', () => {
  const clash = (c: string): string => {
    edit(c, 'web')
    commit(join(c, 'web'), 'mine')
    writeFileSync(join(proj, 'web', 'a.txt'), 'theirs\n')
    commit(join(proj, 'web'), 'theirs')
    return join(c, 'web')
  }
  const kinds: Record<string, (c: string) => void> = {
    untracked: (c) => writeFileSync(join(c, 'web', 'new.ts'), 'x\n'),
    staged: (c) => (edit(c, 'web'), void git(join(c, 'web'), 'add', '-A')),
    commits: (c) => ahead(c, 'web'),
    detached: (c) => (git(join(c, 'web'), 'checkout', '-q', '--detach'), ahead(c, 'web')),
    merge: (c) => { const w = clash(c); quiet(() => git(w, ...ID, 'merge', 'main')) },
    rebase: (c) => { const w = clash(c); quiet(() => git(w, ...ID, 'rebase', 'main')) },
    cherryPick: (c) => { const w = clash(c); quiet(() => git(w, ...ID, 'cherry-pick', 'main')) }
  }
  for (const [kind, dirt] of Object.entries(kinds))
    for (const other of ['readable', 'member', 'origin'] as const)
      it(`${kind}, the other repository: ${other}`, async () => {
        const id = agent(`h-${kind}-${other}`, ['api', 'web'], (c) => {
          dirt(c)
          if (other !== 'readable') edit(c, 'api', SECRET)
          if (other === 'member') breakMember(c, 'api')
        })
        if (other === 'origin') breakOrigin('api')
        asked()
        expect(await close(id)).not.toMatch(/^Closed/)
        expect(await close(id, { how: 'keep' })).toMatch(/^Not closed/)
        await tools.tidyProject('w1', { personAsked: true })
        expect(closed(id)).toBe(false)
      })
})
