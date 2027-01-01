import { beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { h, tools, git, commit, db, closed, said } from '../test/close-paths-project'

/**
 * Closing agents of a project that is a folder of several repositories (2027-01-01, "Why u always asking me
 * this?"). The copy's own folder is no git repository, so the close gate and the done check could not read
 * any of them; and a copy whose untouched worktrees had become links again counted as an unreadable folder.
 */
const sessionGit = await import('./session-git')
const real = await vi.importActual<typeof import('./session-git')>('./session-git')
const { connectChat } = await import('./conductor-store')
const { STATE_RULES_VERSION } = await import('../shared/conductor-state')

const REPOS = ['api', 'web', 'relay']
let proj = ''
const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>()

/** An agent of it: worktrees of `own`, links to the rest. */
function agent(name: string, own: string[], dirt: (copy: string) => void = () => undefined, review = false): string {
  const copy = join(proj, '.worktrees', name)
  mkdirSync(copy, { recursive: true })
  for (const r of REPOS)
    if (own.includes(r)) git(join(proj, r), 'worktree', 'add', '-q', '-b', name, join(copy, r))
    else symlinkSync(join(proj, r), join(copy, r))
  symlinkSync(join(proj, 'notes.md'), join(copy, 'notes.md'))
  dirt(copy)
  db()
    .prepare(
      `INSERT INTO chats (id, workspaceId, title, updatedAt, cwd, conductorReviewOf, conductorState, conductorStateWhy,
         conductorStateBy, conductorStateVersion) VALUES (?, 'w1', ?, 1, ?, ?, 'done', ?, 'agent', ?)`
    )
    .run(name, review ? `Review: ${name}` : name, copy, review ? 'author' : null, review ? 'verdict: pass' : 'done', STATE_RULES_VERSION)
  connectChat(db() as never, 'w1', name)
  said(name, review ? 'VERDICT: pass\nSUMMARY: fine.\nFINDINGS: none' : 'Done. Everything is on main.\n\nDONE', Date.now() - 30 * 3_600_000)
  return name
}
const folder = (id: string): string => join(proj, '.worktrees', id)
const num = (id: string): number =>
  (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
const close = async (id: string, extra = {}): Promise<string> =>
  (await server.get('conductor_close_session')!({ ticket: num(id), ...extra })).content[0].text
const verify = async (id: string): Promise<string> =>
  tools.verifyAgent({ ticket: num(id), title: id, chatId: id, saved: null } as never)
/** Git no longer knows the worktree of this repository: its record there is gone. */
const breakRepo = (repo: string): void =>
  renameSync(join(proj, repo, '.git', 'worktrees', repo), join(proj, repo, '.git', 'worktrees-away'))

beforeEach(() => {
  proj = h.proj = join(h.proj, '..', 'several')
  mkdirSync(proj)
  writeFileSync(join(proj, 'notes.md'), 'notes\n')
  for (const r of REPOS) {
    mkdirSync(join(proj, r))
    git(join(proj, r), 'init', '-q', '-b', 'main')
    writeFileSync(join(proj, r, 'a.txt'), 'a\n')
    commit(join(proj, r), `start of ${r}`)
  }
  db().prepare("UPDATE workspaces SET path = ? WHERE id = 'w1'").run(proj)
  vi.spyOn(sessionGit, 'freshGit').mockImplementation(real.freshGit)
  vi.spyOn(sessionGit, 'headOnBase').mockImplementation(real.headOnBase)
  server.clear()
  tools.registerConductorTools(
    { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
    { chatId: 'main' }
  )
  return () => vi.restoreAllMocks()
})

describe('a finished agent of a project of several repositories', () => {
  it('closes at once, without a question, when its repositories are on main', async () => {
    const id = agent('merged', ['api', 'web'])
    expect(await close(id)).toMatch(/^Closed/)
    expect(closed(id)).toBe(true)
  })

  it('closes at once when its folder holds only links (it changed nothing: #894, #827)', async () => {
    const id = agent('links', [])
    expect(await close(id)).toMatch(/^Closed/)
    const rev = agent('links-review', [], undefined, true)
    expect(await close(rev)).toMatch(/^Closed/)
    expect([id, rev].every(closed)).toBe(true)
  })

  it('after "close the finished ones": no "could not read", no question', async () => {
    said('main', 'close the finished ones', Date.now() - 60_000, 'user')
    const ids = [agent('two', ['api', 'web']), agent('none', [])]
    for (const id of ids) {
      expect(await verify(id)).not.toContain('could not read')
      expect(await close(id)).toMatch(/^Closed/)
    }
    // `keep` on a folder of links was the one that still asked.
    expect(await close(agent('none-keep', []), { how: 'keep' })).toMatch(/^Closed/)
  })

  it('the done check names each repository it changed', async () => {
    const id = agent('said', ['api', 'web'], (c) => {
      writeFileSync(join(c, 'web', 'b.txt'), 'new\n')
      commit(join(c, 'web'), 'work not on main')
    })
    const line = await verify(id)
    expect(line).toMatch(/api on main \(latest \w+ "start of api"\)/)
    expect(line).toMatch(/web 1 commit NOT on main \(latest \w+ "work not on main", branch said\)/)
    expect(await verify(agent('said-none', []))).toContain('it changed no repository')
  })
})

describe('what it still holds is asked about as before', () => {
  const asked = (): void => said('main', 'close the finished ones', Date.now() - 60_000, 'user')
  const stays = async (id: string, words: RegExp): Promise<void> => {
    asked()
    for (const extra of [{}, { how: 'keep' }]) expect(await close(id, extra)).toMatch(words)
    await tools.tidyProject('w1', { personAsked: true })
    expect(closed(id)).toBe(false)
    expect(h.kv.has(`closeGuard.unread:${id}`)).toBe(false)
  }
  const edit = (repo: string) => (c: string): void => writeFileSync(join(c, repo, 'a.txt'), 'edited, never committed\n')
  const ahead = (repo: string) => (c: string): void => {
    writeFileSync(join(c, repo, 'b.txt'), 'new\n')
    commit(join(c, repo), 'work not on main')
  }

  it('unsaved edits in one of its repositories', async () => {
    const id = agent('edits', ['api', 'web'], edit('web'))
    await stays(id, /^Not closed: .*unsaved work.*web/)
    expect(readFileSync(join(folder(id), 'web', 'a.txt'), 'utf8')).toBe('edited, never committed\n')
  })

  it('commits not on main in one of them', async () => {
    await stays(agent('ahead', ['api', 'web'], ahead('web')), /commit\(s\) not in the main branch|unmerged work/)
  })

  it('a half-done merge', async () => {
    const id = agent('half', ['api'], (c) => {
      edit('api')(c)
      commit(join(c, 'api'), 'mine')
      writeFileSync(join(proj, 'api', 'a.txt'), 'theirs\n')
      commit(join(proj, 'api'), 'theirs')
      expect(() => git(join(c, 'api'), '-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', 'main')).toThrow()
    })
    asked()
    expect(await close(id, { how: 'keep' })).toContain('it stopped in the middle of combining changes. Close it anyway?')
    expect(closed(id)).toBe(false)
  })

  it('a repository of its own beside links, with work in it', async () => {
    const id = agent('clone', [], (c) => {
      git(c, 'clone', '-q', join(proj, 'api'), join(c, 'mine'))
      ahead('mine')(c)
    })
    await stays(id, /^Not closed: .*unmerged work.*mine/)
    expect(existsSync(join(folder(id), 'mine', 'b.txt'))).toBe(true)
  })

  it('one repository that cannot be read never hides what another holds', async () => {
    await stays(agent('hidden', ['api', 'web'], (c) => (edit('web')(c), breakRepo('api'))), /^Not closed: .*unsaved work.*web/)
  })

  it('edits git can list count, also when it cannot say what is on main', async () => {
    const id = agent('no-main', ['relay'], (c) => {
      edit('relay')(c)
      git(join(proj, 'relay'), 'checkout', '-q', '--detach')
      git(join(proj, 'relay'), 'branch', '-q', '-D', 'main')
    })
    await stays(id, /^Not closed: .*unsaved work.*relay/)
  })
})

describe('a folder that cannot be read', () => {
  const broken = (id: string, review = false): string =>
    agent(id, ['api', 'web'], (c) => {
      writeFileSync(join(c, 'api', 'a.txt'), 'nobody can see this edit\n')
      breakRepo('api')
    }, review)
  const untouched = (id: string): void => {
    expect(readFileSync(join(folder(id), 'api', 'a.txt'), 'utf8')).toBe('nobody can see this edit\n')
    expect(git(join(proj, 'api'), 'branch', '--list', id)).toContain(id)
    expect(h.kv.has(`closeGuard.unread:${id}`)).toBe(true)
  }

  it('closes with one quiet line, asks nobody, and is flagged with folder and branch as they were', async () => {
    said('main', 'close the finished ones', Date.now() - 60_000, 'user')
    const id = broken('unread')
    const text = await close(id)
    expect(text).toMatch(/^Closed .*Its folder could not be read, so the folder and its branch stay as they are\./)
    expect(text).not.toContain('ask')
    expect(closed(id)).toBe(true)
    untouched(id)
    expect(h.sent).toEqual([])
  })

  it('the same for a reviewer, in the tidy', async () => {
    const id = broken('unread-review', true)
    const r = await tools.tidyProject('w1', { personAsked: true })
    expect(r.line).toBe('closed 1 finished reviewer. Its folder could not be read, so the folder and its branch stay as they are.')
    expect(closed(id)).toBe(true)
    untouched(id)
    expect(h.sent).toEqual([])
  })

  it('is read again first: a folder that answers on the second look is not "unreadable"', async () => {
    said('main', 'close the finished ones', Date.now() - 60_000, 'user')
    const id = agent('blip', ['api'], (c) => (writeFileSync(join(c, 'api', 'a.txt'), 'edited\n'), breakRepo('api')))
    setTimeout(() => renameSync(join(proj, 'api', '.git', 'worktrees-away'), join(proj, 'api', '.git', 'worktrees', 'api')), 200)
    expect(await close(id, { how: 'keep' })).toMatch(/^Not closed: .*unsaved work/)
    expect(closed(id)).toBe(false)
  })

  it('its changes are never discarded', async () => {
    const id = broken('unread-discard')
    const now = Date.now()
    said('main', `\`\`\`ask\n${JSON.stringify({ question: `Close #${num(id)}?`, options: [{ label: 'Keep' }, { label: 'Close it' }] })}\n\`\`\``, now - 9_000)
    said('main', `close #${num(id)} and discard its changes`, now - 8_000, 'user')
    await close(id, { how: 'discard', unsaved_ok: true })
    expect(closed(id)).toBe(true)
    untouched(id)
  })
})
