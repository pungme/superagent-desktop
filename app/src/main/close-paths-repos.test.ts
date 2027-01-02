import { beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
const core = await import('./conductor-cleanup-core')
const { triageAgents } = await import('./conductor-triage-core')
const { removeAndSay, removeCopy, shrinkCopy, unkeptWork } = await import('./chat-copy')
const { settleForClose } = await import('./close-guard-core')
const { sweepProject, pruneRepos } = await import('./folder-sweep-core')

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

/**
 * Review #912 (review-912.test.ts has its own cases, as it wrote them): a repository nobody can read was taken
 * for loose files once the project's own one had moved, and its folder deleted with the only copy of an edit.
 */
describe('a repository that cannot be read is never removed, by any way there is', () => {
  const ONLY = 'the only copy\n'
  const kinds: Record<string, (c: string) => void> = {
    "git's record of it is gone": () => breakRepo('api'),
    "the project's own repository was moved": () => renameSync(join(proj, 'api'), join(proj, '..', 'api-moved')),
    'its .git file is gone': (c) => rmSync(join(c, 'api', '.git'))
  }
  let n = 0
  /** Unread `api` with an edit, `web` clean and on main: everything else about it says it may go. */
  const lost = async (kind: string, webToo = false): Promise<string> => {
    const id = agent(`lost-${n++}`, ['api', 'web'], (c) => {
      writeFileSync(join(c, 'api', 'a.txt'), ONLY)
      if (webToo) writeFileSync(join(c, 'web', 'a.txt'), ONLY)
      kinds[kind](c)
    })
    return id
  }
  const deps = (rescue = true): never =>
    ({
      now: () => Date.now() + 400 * 86_400_000,
      isRunning: () => false,
      cwdsInUse: async () => [],
      sizeOf: async () => 1,
      removeCopy,
      deleteChat: (id: string) => void db().prepare('DELETE FROM chats WHERE id = ?').run(id),
      rescue: async (c: { cwd: string; projectPath: string; title: string; ticket: number }) =>
        rescue && (await settleForClose({ ...c, reviewer: false }, { write: true })).verdict === 'close'
    }) as never
  const flags = (): void => {
    db().exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)')
    for (const [k, v] of h.kv) db().prepare('INSERT OR REPLACE INTO kv VALUES (?, ?)').run(k, v)
  }
  const there = (id: string, repo = 'api'): void =>
    expect(readFileSync(join(folder(id), repo, 'a.txt'), 'utf8')).toBe(ONLY)
  const gone = (id: string): boolean => !db().prepare('SELECT 1 FROM chats WHERE id = ?').get(id)

  beforeEach(() => {
    db().exec("ALTER TABLE chats ADD COLUMN claudeSessionId TEXT; ALTER TABLE workspaces ADD COLUMN name TEXT DEFAULT 'several'")
    said('main', 'close the finished ones', Date.now() - 60_000, 'user')
  })

  describe.each(Object.keys(kinds))('%s', (kind) => {
    it('closes with the quiet line; then the schedule, "delete all" with and without a tick, Discard and the sweep keep it', async () => {
      const id = await lost(kind)
      expect(await close(id)).toMatch(/^Closed .*Its folder could not be read, so the folder and its branch stay as they are\./)
      flags()
      await core.applyCleanup(db() as never, 7, deps(), null)
      await core.applyFolderCleanup(db() as never, 0, deps(), null)
      there(id)
      expect(gone(id)).toBe(false)

      const plan = await core.planBulk(db() as never, 'w1', { kind: 'closed' } as never, deps())
      const item = plan.items.find((i) => i.chatId === id)!
      // What the dialog says: only the chat goes.
      expect(item).toMatchObject({ hasFolder: false, folderStays: 'unknown' })
      expect(item.flag).toContain('(only the chat goes)')
      const [save] = await triageAgents(db() as never, 'w1', [id], deps(), { write: true } as never)
      expect(save).toMatchObject({ folderStays: 'unknown' })
      expect(save.words).toContain('so it stays on disk')
      // The delete itself, as if nobody had passed on that it stays.
      const r = await core.applyBulk(db() as never, 'w1', [id], new Set([id]), deps())
      expect(r.removed.map((x) => x.chatId)).toEqual([id])
      there(id)

      // No chat knows it any more: the sweep of what was left behind.
      await sweepProject('w1', proj, { used: [], cwds: [] }, { ...(deps() as object), free: () => true, projects: () => [], chatCwds: () => [], worktrees: true } as never)
      there(id)
      // And whoever asks for the removal itself.
      expect(await removeCopy(proj, folder(id))).toBe(false)
      expect((await removeAndSay(proj, folder(id))).stays).toContain('could not be read')
      there(id)
    })

    it('the clean-up\'s Discard takes the agent and leaves the folder', async () => {
      const id = await lost(kind)
      await close(id)
      flags()
      expect(await core.discardAgent(db() as never, id, deps())).toEqual({ ok: true })
      expect(gone(id)).toBe(true)
      there(id)
    })

    it('"discard its changes": nothing of it goes, also not the edits beside it', async () => {
      const id = await lost(kind, true)
      const now = Date.now()
      said('main', `close #${num(id)} and discard its changes`, now - 8_000, 'user')
      expect(await close(id, { how: 'discard', unsaved_ok: true })).toMatch(/^Closed .*could not be read, so the folder and its branch stay as they are/)
      there(id)
      there(id, 'web')
      expect(h.kv.has(`closeGuard.unread:${id}`)).toBe(true)
    })

    it('with work beside it: it stays open, and "Close anyway" keeps and flags it', async () => {
      const id = await lost(kind, true)
      const asked = await close(id)
      expect(asked).toMatch(/^Not closed: .*unsaved work.*web/)
      said('main', `\`\`\`ask\n${/\{"question".*\}/.exec(asked)![0]}\n\`\`\``, Date.now())
      said('main', 'Close anyway', Date.now() + 1, 'user')
      expect(await close(id)).toMatch(/^Closed .*could not be read/)
      expect(h.kv.has(`closeGuard.unread:${id}`)).toBe(true)
      there(id)
    })

    it('a merge, with the go: refused, and nothing is moved into the project', async () => {
      const id = agent(`merge-${n++}`, ['api', 'web'], (c) => {
        writeFileSync(join(c, 'api', 'a.txt'), ONLY)
        writeFileSync(join(c, 'web', 'b.txt'), 'new\n')
        commit(join(c, 'web'), 'work')
        kinds[kind](c)
      })
      said('main', `merge #${num(id)}`, Date.now() - 5_000, 'user')
      const text = (await server.get('conductor_merge_session')!({ ticket: num(id) })).content[0].text
      expect(text).toContain('api: its copy could not be read, so nothing was merged.')
      expect(await tools.conductorMergeFor('w1', id)).toMatchObject({ ok: false })
      there(id)
      expect(git(join(proj, 'web'), 'log', '--format=%s', 'main').trim()).toBe('start of web')
      expect(await unkeptWork(proj, folder(id))).toMatchObject({ state: 'unknown' })
      expect((await shrinkCopy(folder(id), { inUse: async () => [], stop: () => false, leaving: [id] } as never)).linked).toEqual([])
    })
  })

  it('a clone whose git is damaged counts as unread too', async () => {
    const id = agent('clone-broken', ['web'], (c) => {
      git(c, 'clone', '-q', join(proj, 'api'), join(c, 'mine'))
      writeFileSync(join(c, 'mine', 'a.txt'), ONLY)
      rmSync(join(c, 'mine', '.git', 'HEAD'))
    })
    expect(await close(id)).toMatch(/^Closed .*could not be read/)
    flags()
    await core.applyBulk(db() as never, 'w1', [id], new Set([id]), deps())
    there(id, 'mine')
  })

  it('a stale record is pruned, but never the one of a folder that only lost its .git file', async () => {
    const id = agent('prune', ['api', 'web'], (c) => writeFileSync(join(c, 'api', 'a.txt'), ONLY))
    rmSync(join(folder(id), 'api', '.git'))
    rmSync(join(folder(id), 'web'), { recursive: true })
    expect(await pruneRepos(proj)).toBe(1)
    expect(existsSync(join(proj, 'api', '.git', 'worktrees', 'api', 'index'))).toBe(true)
    expect(existsSync(join(proj, 'web', '.git', 'worktrees', 'web'))).toBe(false)
  })

  describe('closed unread, readable again later, and it holds an edit', () => {
    const back = async (): Promise<string> => {
      const id = agent(`back-${n++}`, ['api'], (c) => writeFileSync(join(c, 'api', 'a.txt'), ONLY))
      renameSync(join(proj, 'api'), join(proj, 'away'))
      expect(await close(id)).toMatch(/could not be read/)
      renameSync(join(proj, 'away'), join(proj, 'api'))
      flags()
      return id
    }
    const saved = (): string => git(join(proj, 'api'), 'grep', '-l', 'the only copy', ...git(join(proj, 'api'), 'branch', '--list', 'rescue/*', '--format=%(refname:short)').split('\n').filter(Boolean))

    it('stays at its countdown; ticked or discarded, the edit is saved before the folder goes', async () => {
      const a = await back()
      await core.applyCleanup(db() as never, 7, deps(), null)
      there(a)
      await core.applyBulk(db() as never, 'w1', [a], new Set([a]), deps())
      expect(existsSync(folder(a))).toBe(false)
      expect(saved()).toContain('a.txt')
      const b = await back()
      await core.discardAgent(db() as never, b, deps())
      expect(existsSync(folder(b))).toBe(false)
      expect(saved()).toContain(b)
    })

    it('when it cannot be saved the folder stays', async () => {
      const [a, b] = [await back(), await back()]
      await core.applyBulk(db() as never, 'w1', [a], new Set([a]), deps(false))
      await core.discardAgent(db() as never, b, deps(false))
      expect([gone(a), gone(b)]).toEqual([true, true])
      there(a)
      there(b)
    })
  })
})

describe('a main line with another name', () => {
  const trunk = (id: string, work: boolean): string => {
    git(join(proj, 'relay'), 'branch', '-m', 'main', 'trunk')
    return agent(id, ['relay'], (c) => {
      if (!work) return
      writeFileSync(join(c, 'relay', 'b.txt'), 'new\n')
      commit(join(c, 'relay'), 'not on trunk')
    })
  }
  it('closes when all is on it, and asks as before when it is not', async () => {
    said('main', 'close the finished ones', Date.now() - 60_000, 'user')
    expect(await close(trunk('on-trunk', false))).not.toContain('could not be read')
    expect(closed('on-trunk')).toBe(true)
    git(join(proj, 'relay'), 'branch', '-m', 'trunk', 'main')
    expect(await close(trunk('off-trunk', true))).toMatch(/^Not closed: .*unmerged work.*relay/)
  })
  it('with none at all, commits still hold it open', async () => {
    said('main', 'close the finished ones', Date.now() - 60_000, 'user')
    const id = trunk('no-line', true)
    git(join(proj, 'relay'), 'checkout', '-q', '--detach')
    git(join(proj, 'relay'), 'branch', '-q', '-D', 'trunk')
    expect(await close(id)).toMatch(/^Not closed: .*unmerged work.*relay/)
  })
})

describe('merging needs the person\'s go', () => {
  const ready = (id: string): string =>
    agent(id, ['web'], (c) => {
      writeFileSync(join(c, 'web', `${id}.txt`), 'new\n')
      commit(join(c, 'web'), `work of ${id}`)
      writeFileSync(join(readFileSync(join(c, 'web', '.git'), 'utf8').trim().slice(8), 'superagent-base'), 'main')
    })
  const merge = async (id: string): Promise<string> =>
    (await server.get('conductor_merge_session')!({ ticket: num(id) })).content[0].text
  const onMain = (id: string): boolean => git(join(proj, 'web'), 'ls-tree', '--name-only', 'main').includes(`${id}.txt`)

  it.each(['conductor_merge_session', 'conductor_close_session'])('%s: refused with the question to ask, and goes after the tap', async (tool) => {
    const id = ready('asks')
    said('main', 'close the finished ones', Date.now() - 60_000, 'user')
    const call = async (): Promise<string> =>
      tool === 'conductor_merge_session' ? merge(id) : close(id, { how: 'merge' })
    const no = await call()
    expect(no).toContain(`Merge #${num(id)}`)
    expect([onMain(id), closed(id)]).toEqual([false, false])
    const ask = JSON.parse(/\{"question".*\}/.exec(no)![0]) as { question: string; options: { label: string }[] }
    expect(ask.question).toMatch(/into the main branch \(1 commit\)\?$/)
    said('main', `\`\`\`ask\n${JSON.stringify(ask)}\n\`\`\``, Date.now() - 9_000)
    said('main', ask.options[1].label, Date.now() - 8_000, 'user')
    expect(await call()).toContain('own go')
    said('main', ask.options[0].label, Date.now() - 7_000, 'user')
    expect(await call()).toMatch(tool === 'conductor_merge_session' ? /^Merged .* into the main branch/ : /^Closed/)
    expect(onMain(id)).toBe(true)
  })

  // Check of 458b39b1, notes 1 and 2, and a picture without words.
  it.each([
    ['ok', 'I will hold #N until Anna has looked.'],
    ['ok', 'Anna wants to look first.'],
    ['Yes', '```ask\\n{"question":"Hold #N for now","options":[{"label":"Yes"},{"label":"No"}]}\\n```'],
    ['thanks', 'I will hold #N until Anna has looked.'],
    ['hold #99', 'I will hold #N until Anna has looked.|On it.'],
    ['ok', 'I will merge only #777 for now.'],
    ['yes', '#777 first, then the rest.'],
    ['merge #777', 'On hold.'],
    ['close #778', 'I will hold that one.'],
    ['thanks', 'I will hold #777 until Anna has looked at both.'],
    ['Yes', '```ask\\n{"question":"Merge #777 into main?","scope":{"header2":"parked"},"options":[{"label":"Yes","hint":"header-parked-v2"},{"label":"No"}]}\\n```'],
    ['yes', 'Merge #777 and wait with the header agent?'],
    ['Yes', '```ask\\n{"question":"Merge #777 into main?","scope":"the header one waits","options":[{"label":"Yes"},{"label":"No"}]}\\n```'],
    ['', 'On it.']
  ])('after the go, "%s" to other words of the Conductor asks again: %s', async (answer, before) => {
    const id = ready('first')
    const ago = (ms: number): number => Date.now() - ms
    said('main', `merge #${num(id)}`, ago(9_000), 'user')
    before.split('|').forEach((t, i) => said('main', t.replaceAll('\\n', '\n').replace('#N', `#${num(id)}`), ago(8_000 - i)))
    if (answer) said('main', answer, ago(7_000), 'user')
    else h.events.get('main')!.push({ kind: 'user', ts: ago(7_000), data: JSON.stringify({ kind: 'user', text: '', images: [{ mediaType: 'image/png', size: 9 }] }) })
    expect(await merge(id)).toMatch(/^Not merged/)
    expect(onMain(id)).toBe(false)
    said('main', `merge #${num(id)}`, ago(6_000), 'user')
    said('main', 'thanks', ago(5_000), 'user')
    expect(await merge(id)).toMatch(/^Merged/)
  })

  it.each(['On it.', 'I will hold #99 until Anna has looked.'])('"thanks" after words that do not hold it back keeps the go: %s', async (before) => {
    const id = ready('first')
    said('main', `merge #${num(id)}`, Date.now() - 9_000, 'user')
    said('main', before, Date.now() - 8_000)
    said('main', 'thanks', Date.now() - 7_000, 'user')
    expect(await merge(id)).toMatch(/^Merged/)
  })

  it('an order for the agent another one is titled after is not for that one', async () => {
    const id = ready('first')
    db().prepare("UPDATE chats SET title = 'Review of #777' WHERE id = ?").run(id)
    said('main', 'merge #777', Date.now() - 9_000, 'user')
    expect(await merge(id)).toMatch(/^Not merged/)
    said('main', `merge #${num(id)}`, Date.now() - 8_000, 'user')
    expect(await merge(id)).toMatch(/^Merged/)
  })

  it('a go is for that agent, and for one merge', async () => {
    const [a, b] = [ready('first'), ready('second')]
    said('main', `merge #${num(a)}`, Date.now() - 8_000, 'user')
    expect(await merge(b)).toMatch(/^Not merged/)
    expect(await merge(a)).toMatch(/^Merged/)
    // The folder went with the merge; the agent works on and makes more.
    db().prepare('UPDATE chats SET cwd = (SELECT cwd FROM chats WHERE id = ?) WHERE id = ?').run(b, a)
    expect(await merge(a)).toMatch(/^Not merged/)
    expect(onMain(b)).toBe(false)
  })

  it('two merges called at once on one "merge it": one goes', async () => {
    const [a, b] = [ready('first'), ready('second')]
    said('main', 'merge it', Date.now() - 8_000, 'user')
    const answers = await Promise.all([merge(a), merge(b)])
    expect(answers.filter((t) => t.startsWith('Merged'))).toHaveLength(1)
    expect([onMain(a), onMain(b)].filter(Boolean)).toHaveLength(1)
  })

  it('"merge them all" covers each; a merge that did not go through gives "merge it" back', async () => {
    const [a, b, c] = [ready('first'), ready('second'), ready('third')]
    said('main', 'merge them all', Date.now() - 8_000, 'user')
    expect([await merge(a), await merge(b)].every((t) => t.startsWith('Merged'))).toBe(true)
    said('main', 'stop', Date.now() - 7_000, 'user')
    expect(await merge(c)).toMatch(/^Not merged/)
    said('main', 'merge it', Date.now() - 6_000, 'user')
    // The project has an edit of the person's in the way.
    writeFileSync(join(proj, 'web', 'third.txt'), 'mine\n')
    expect(await merge(c)).not.toMatch(/^Merged/)
    rmSync(join(proj, 'web', 'third.txt'))
    expect(await merge(ready('fourth'))).toMatch(/^Merged/)
    expect(await merge(c)).toMatch(/^Not merged/)
  })

  it('moves no clone that git cannot read: refused, all of it stays', async () => {
    const id = agent('with-clone', ['web'], (c) => {
      writeFileSync(join(c, 'web', 'n.txt'), 'new\n')
      commit(join(c, 'web'), 'work')
      git(c, 'clone', '-q', join(proj, 'api'), join(c, 'mine'))
      writeFileSync(join(c, 'mine', 'a.txt'), 'only here\n')
      rmSync(join(c, 'mine', '.git', 'HEAD'))
    })
    said('main', `merge #${num(id)}`, Date.now() - 8_000, 'user')
    expect(await merge(id)).toContain('could not be read, so nothing was merged')
    expect(readFileSync(join(proj, '.worktrees', id, 'mine', 'a.txt'), 'utf8')).toBe('only here\n')
    expect(existsSync(join(proj, 'mine'))).toBe(false)
    expect(git(join(proj, 'web'), 'log', '--format=%s', 'main').trim()).toBe('start of web')
  })

  it('says where it lands when that is not main', async () => {
    const id = agent('feature', ['web'], (c) => {
      writeFileSync(join(c, 'web', 'feature.txt'), 'new\n')
      commit(join(c, 'web'), 'work')
    })
    git(join(proj, 'web'), 'checkout', '-q', '-b', 'persons-feature')
    expect(await merge(id)).toContain('into the branch persons-feature (1 commit)?')
    said('main', 'merge it', Date.now() - 1_000, 'user')
    expect(await merge(id)).toMatch(/^Merged .* into the branch persons-feature\./)
  })
})
