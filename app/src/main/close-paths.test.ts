import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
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
  /** What the cached git reading says of a folder; nothing = not read yet. */
  git: new Map<string, { unmerged: number }>(),
  sent: [] as { chatId: string; text: string }[]
}))
vi.mock('electron', () => ({ ipcMain: { handle: (c: string, f: (...a: unknown[]) => unknown) => void h.ipc.set(c, f), on: () => undefined } }))
vi.mock('./session-git', () => ({
  cachedGit: (cwd: string) => h.git.get(cwd) ?? {},
  freshGit: async () => ({ branch: 'b', unmerged: 0 }),
  forgetGit: () => undefined,
  setGitUpdateHandler: () => undefined
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./prompts', () => ({ setConductorProbe: () => undefined }))
vi.mock('./companion/rpc', () => ({
  askFromDot: async (chatId: string, text: string) => {
    h.sent.push({ chatId, text })
    return { ok: true }
  },
  stopFromDot: async () => undefined
}))
vi.mock('./agent-log', () => ({ agentLog: () => undefined }))
vi.mock('./companion/log', () => ({ record: () => undefined }))
vi.mock('./store', () => ({
  onChatsCleared: () => undefined,
  getDb: () => h.db,
  getChat: (id: string) =>
    (h.db as Database.Database).prepare('SELECT cwd, title FROM chats WHERE id = ?').get(id),
  getWorkspace: () => ({ name: 'proj', path: h.proj }),
  createChat: () => 'x',
  listChatEvents: () => [],
  lastChatPreview: () => null,
  recentChatTexts: () => [],
  markPendingBranch: () => undefined,
  setChatTitle: () => undefined,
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

const tools = await import('./conductor-tools')
const { enableConductor, connectChat } = await import('./conductor-store')
const { STATE_RULES_VERSION } = await import('../shared/conductor-state')

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
const commit = (cwd: string, msg: string): void => {
  git(cwd, 'add', '-A')
  git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', msg)
}

let root: string
const db = (): Database.Database => h.db as Database.Database
const closed = (id: string): boolean =>
  (db().prepare('SELECT conductorClosedAt AS c FROM chats WHERE id = ?').get(id) as { c: number | null }).c != null
const said = (chatId: string, text: string, ts: number, kind = 'assistant'): void => {
  const list = h.events.get(chatId) ?? []
  list.push({ kind, ts, data: JSON.stringify({ kind, text }) })
  h.events.set(chatId, list)
}

/** A reviewer of a closed author, verdict delivered an hour ago, its copy holding `dirt`. */
function reviewer(name: string, dirt: (wt: string) => void): string {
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
function finished(name: string, dirt: (wt: string) => void): string {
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
/** The first sweep only starts reading git for a finished agent (ship-facts is async); the second acts. */
async function sweepTwice(at?: number): Promise<void> {
  await tools.autoCloseSweep(at)
  await new Promise((r) => setTimeout(r, 700))
  await tools.autoCloseSweep(at)
}
const pin = (wt: string): void => writeFileSync(join(wt, 'screener', '.pin'), '4821\n')
const conflict = (wt: string): void => {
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
const noteOf = (id: string): string | null =>
  (db().prepare('SELECT conductorStateNote AS n FROM chats WHERE id = ?').get(id) as { n: string | null }).n
const ahead = (wt: string): void => {
  writeFileSync(join(wt, 'b.txt'), 'new commit\n')
  commit(wt, 'work not on main')
}
const edits = (wt: string): void => writeFileSync(join(wt, 'a.txt'), 'edited, never committed\n')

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
      conductorStateNote TEXT, conductorStateAt INTEGER, conductorIcon TEXT, keepUntilDone INTEGER NOT NULL DEFAULT 0, keepRunCount INTEGER NOT NULL DEFAULT 0, keepRunStartedAt INTEGER, keepRunNote TEXT, conductorSeenAt INTEGER, conductorReported TEXT);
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
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the heartbeat tidy (the path that closed #230)', () => {
  it('a reviewer whose test run wrote a PIN file is NOT closed: it stays open, Not finished, folder untouched', async () => {
    const id = reviewer('review-mx8vfawa', pin)
    await tools.tidyProject('w1', { personAsked: false })
    expect(closed(id)).toBe(false)
    // A reviewer is never turned back into "Not finished" by its test leftovers (2026-12-13): it stays Done and is told to tidy.
    expect(noteOf(id) ?? '').not.toMatch(/Not finished/)
    expect(readFileSync(join(h.proj, '.worktrees', 'review-mx8vfawa', 'screener', '.pin'), 'utf8')).toBe('4821\n')
    expect(existsSync(join(h.proj, '.superagent'))).toBe(false)
  })

  it('never closes a reviewer it cannot settle: it stays open and Main is told once to settle it, not to ask the person', async () => {
    const id = reviewer('review-conflict', conflict)
    const r = await tools.tidyProject('w1', { personAsked: false })
    expect(closed(id)).toBe(false)
    expect(r.closedReviewers).toBe(0)
    await new Promise((res) => setTimeout(res, 50))
    const asks = h.sent.filter((s) => s.chatId === 'main')
    expect(asks).toHaveLength(1)
    expect(asks[0].text).toMatch(/combining changes.*Do not ask the person/)
    expect(asks[0].text).not.toContain('```ask')
    // The next tick does not ask again.
    await tools.tidyProject('w1', { personAsked: false })
    expect(h.sent.filter((s) => s.chatId === 'main')).toHaveLength(1)
  })

  it('in an instance that may not write, an unsaved reviewer stays open and its folder is untouched', async () => {
    tools.setCloseGuardWrite(() => false)
    const id = reviewer('review-readonly', pin)
    await tools.tidyProject('w1', { personAsked: false })
    expect(closed(id)).toBe(false)
    expect(existsSync(join(h.proj, '.superagent'))).toBe(false)
  })
})

describe('conductor_tidy (Main, the person asked to clean up)', () => {
  it('does not close an agent with unsaved work it may not save', async () => {
    tools.setCloseGuardWrite(() => false)
    const id = reviewer('review-tidy', pin)
    const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[] }>>()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
    const out = await server.get('conductor_tidy')!({ person_asked: true })
    expect(closed(id)).toBe(false)
    expect(out.content[0].text).not.toMatch(/closed 1 finished reviewer/)
  })
})

describe('the finish sweep (auto-close)', () => {
  it('a reviewer with files it left is kept open; one that cannot be read stays too', async () => {
    const left = reviewer('review-sweep', pin)
    const stuck = reviewer('review-sweep-conflict', conflict)
    await tools.autoCloseSweep()
    expect(closed(left)).toBe(false)
    expect(closed(stuck)).toBe(false)
  })

  it('a finished agent with uncommitted edits is never auto-closed (the #194 #195 #199 case)', async () => {
    const id = finished('sweep-edits', edits)
    await sweepTwice()
    expect(closed(id)).toBe(false)
    expect(noteOf(id)).toMatch(/^Not finished: unsaved work/)
    expect(git(join(h.proj, '.worktrees', 'sweep-edits'), 'status', '--porcelain')).toMatch(/a\.txt/)
  })

  it('a finished agent with commits not on main is never auto-closed', async () => {
    const id = finished('sweep-ahead', ahead)
    await sweepTwice()
    expect(closed(id)).toBe(false)
    expect(noteOf(id)).toMatch(/^Not finished: unmerged work/)
  })

  it('a clean, merged agent is still closed; a copy that only carries the project\'s own edits too is clean', async () => {
    const clean = reviewer('sweep-clean', () => undefined)
    writeFileSync(join(h.proj, 'a.txt'), 'the project folder has this edit\n')
    const inherited = reviewer('sweep-inherited', (wt) => writeFileSync(join(wt, 'a.txt'), 'the project folder has this edit\n'))
    await tools.autoCloseSweep()
    expect(closed(clean)).toBe(true)
    expect(closed(inherited)).toBe(true)
  })

  it('once the work is saved and merged the note goes and the agent closes by itself', async () => {
    const id = finished('sweep-release', edits)
    await sweepTwice()
    expect(closed(id)).toBe(false)
    const wt = join(h.proj, '.worktrees', 'sweep-release')
    commit(wt, 'saved by the person')
    git(h.proj, 'merge', '-q', '--ff-only', 'sweep-release')
    // looked at again after the recheck delay: a later sweep
    await sweepTwice(Date.now() + 11 * 60_000)
    expect(noteOf(id) ?? '').not.toMatch(/Not finished/)
    await sweepTwice(Date.now() + 25 * 60_000)
    expect(closed(id)).toBe(true)
  })
})

describe('conductor_tidy (the person asked to clean up)', () => {
  it('does not close a reviewer or agent with edits or unmerged commits', async () => {
    const a = reviewer('tidy-edits', edits)
    const b = reviewer('tidy-ahead', ahead)
    const r = await tools.tidyProject('w1', { personAsked: true })
    expect(closed(a)).toBe(false)
    expect(closed(b)).toBe(false)
    expect(r.closedReviewers + r.closedAgents).toBe(0)
  })
})

describe("Main's conductor_close_session", () => {
  const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>()
  beforeEach(() => {
    server.clear()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
  })

  const ticketOf = (id: string): number =>
    (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t

  it('does not close an agent with uncommitted edits, with or without how; it hands Main the confirm', async () => {
    const id = finished('edits', edits)
    said('main', 'close the finished ones', Date.now() - 1_000, 'user')
    for (const how of [undefined, 'keep', 'discard'] as const) {
      const out = await server.get('conductor_close_session')!({ ticket: ticketOf(id), ...(how ? { how } : {}) })
      expect(out.isError).toBe(true)
      expect(out.content[0].text).toMatch(/^Not closed/)
      expect(closed(id)).toBe(false)
    }
    const out = await server.get('conductor_close_session')!({ ticket: ticketOf(id), how: 'keep' })
    expect(out.content[0].text).toContain('Close anyway')
    const wt = join(h.proj, '.worktrees', 'edits')
    expect(git(wt, 'status', '--porcelain')).toMatch(/a\.txt/)
    expect(git(h.proj, 'branch', '--list', 'rescue/*')).toBe('')
  })

  it("does not close an agent with commits not on main on Main's `how: keep` (the #167 case)", async () => {
    const id = finished('ahead', ahead)
    said('main', 'also folded into WD-79', Date.now() - 1_000, 'user')
    db().prepare('UPDATE chats SET conductorSeenAt = ? WHERE id = ?').run(Date.now(), id)
    const out = await server.get('conductor_close_session')!({ ticket: ticketOf(id), how: 'keep' })
    expect(out.isError).toBe(true)
    expect(closed(id)).toBe(false)
    expect(out.content[0].text).toMatch(/unmerged work/)
  })

  it('closes it only after the person\'s own "Close it" and leaves the folder as it is', async () => {
    const id = finished('goahead', ahead)
    said('main', 'Close it', Date.now(), 'user')
    const out = await server.get('conductor_close_session')!({ ticket: ticketOf(id), how: 'keep', unsaved_ok: true })
    expect(out.content[0].text).toMatch(/^Closed/)
    expect(closed(id)).toBe(true)
    expect(existsSync(join(h.proj, '.worktrees', 'goahead', 'b.txt'))).toBe(true)
  })

  it('a message from the person that does not ask to close is no go', async () => {
    const id = finished('nogo', ahead)
    db().prepare('UPDATE chats SET conductorSeenAt = ? WHERE id = ?').run(Date.now(), id)
    said('main', 'folded into WD-79', Date.now(), 'user')
    const out = await server.get('conductor_close_session')!({ ticket: ticketOf(id), how: 'keep', unsaved_ok: true })
    expect(out.isError).toBe(true)
    expect(closed(id)).toBe(false)
  })

  it('refuses when it cannot tell, hands Main the one question, and unsaved_ok needs the person', async () => {
    const id = finished('stuck', conflict)
    said('main', 'close the finished ones', Date.now() - 1_000, 'user')
    const ticket = (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
    const out = await server.get('conductor_close_session')!({ ticket, how: 'keep' })
    expect(out.isError).toBe(true)
    expect(out.content[0].text).toMatch(/^Not closed/)
    expect(out.content[0].text).toContain('Leave it open')
    expect(closed(id)).toBe(false)
    // The person answered "Close it" just now: the close goes ahead, the folder stays as it is.
    said('main', 'Close it', Date.now(), 'user')
    const ok = await server.get('conductor_close_session')!({ ticket, how: 'keep', unsaved_ok: true })
    expect(ok.content[0].text).toMatch(/^Closed/)
    expect(closed(id)).toBe(true)
  })


  it('unsaved_ok without a fresh answer from the person is refused', async () => {
    const id = finished('no-answer', conflict)
    said('main', 'close the finished ones', Date.now() - 60 * 60_000, 'user')
    h.kv.set('x', 'y')
    const ticket = (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
    db().prepare('UPDATE chats SET conductorSeenAt = ? WHERE id = ?').run(Date.now(), id)
    const out = await server.get('conductor_close_session')!({ ticket, how: 'keep', unsaved_ok: true })
    expect(out.isError).toBe(true)
    expect(closed(id)).toBe(false)
  })
})

describe('a finished reviewer that made nothing itself (2026-12-25, 14 refused closes)', { timeout: 90_000 }, () => {
  const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>()
  beforeEach(() => {
    server.clear()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
    git(h.proj, 'checkout', '-q', '-b', 'authors-branch')
    writeFileSync(join(h.proj, 'a.txt'), 'the work\n')
    commit(h.proj, 'the author made this')
    git(h.proj, 'checkout', '-q', 'main')
  })
  const onAuthors = (wt: string): void => void git(wt, 'reset', '-q', '--hard', 'authors-branch')
  const close = (id: string, extra = {}): Promise<{ content: { text: string }[]; isError?: boolean }> =>
    server.get('conductor_close_session')!({ chatId: id, ...extra })

  it('closes in the sweep, in the heartbeat tidy and by the tool, with no question for the person', async () => {
    const [a, b, c] = ['by-sweep', 'by-tidy', 'by-tool'].map((n) => reviewer(n, onAuthors))
    expect((await close(c, { how: 'merge' })).content[0].text).toMatch(/^Closed/)
    // `merge` landed nothing: the author's work is not the reviewer's to land.
    expect(readFileSync(join(h.proj, 'a.txt'), 'utf8')).toBe('a\n')
    db().prepare("UPDATE chats SET conductorReviewOf = NULL WHERE id = ?").run(a)
    await tools.tidyProject('w1', { personAsked: false })
    expect([closed(a), closed(b)]).toEqual([false, true])
    await tools.autoCloseSweep()
    expect(closed(a)).toBe(true)
    expect(h.sent).toEqual([])
    expect(existsSync(join(h.proj, '.worktrees', 'by-sweep', 'a.txt'))).toBe(true)
  })

  it('own work: refused with what to do next, never a question, the same reason again', async () => {
    const id = reviewer('own', (wt) => {
      onAuthors(wt)
      ahead(wt)
    })
    await tools.autoCloseSweep()
    for (let i = 0; i < 2; i++) {
      const out = await close(id, { how: 'keep' })
      expect(out.isError).toBe(true)
      expect(out.content[0].text).toMatch(/^Not closed: Not finished: unmerged work .*Next: .*commits of its own/)
      expect(out.content[0].text).not.toMatch(/ask block|moment ago/)
    }
    // Taken back: the next call looks again at once, not after ten minutes.
    git(join(h.proj, '.worktrees', 'own'), 'reset', '-q', '--hard', 'authors-branch')
    expect((await close(id)).content[0].text).toMatch(/^Closed/)
  })

  it('unsaved edits: it is told itself, the person is not asked', async () => {
    const id = reviewer('own-edits', edits)
    // `unsaved_ok` without a word from the person changes nothing.
    for (const extra of [{}, { how: 'keep', unsaved_ok: true, person_quote: 'Close anyway' }]) {
      const out = await close(id, extra)
      expect(out.content[0].text).toMatch(/was told to save or discard/)
      expect(out.content[0].text).not.toMatch(/ask block/)
    }
    await new Promise((r) => setTimeout(r, 50))
    expect(h.sent.map((s) => s.chatId)).toEqual([id])
    expect(closed(id)).toBe(false)
    // Told, it is not Done for a while: still no question.
    db().prepare("UPDATE chats SET conductorState = 'idle' WHERE id = ?").run(id)
    const later = await close(id, { how: 'keep', unsaved_ok: true, person_quote: 'Close anyway' })
    expect(later.content[0].text).toMatch(/Do not ask the person/)
    expect(later.content[0].text).not.toMatch(/ask block/)
  })
})

describe('the person picked "Close anyway" for named agents (2026-12-25, asked twice, refused twice)', { timeout: 90_000 }, () => {
  const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>()
  beforeEach(() => {
    server.clear()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
  })
  const num = (id: string): number =>
    (db().prepare('SELECT ticketNumber AS t FROM chats WHERE id = ?').get(id) as { t: number }).t
  const close = async (id: string, extra = {}): Promise<{ text: string; isError?: boolean }> => {
    const r = await server.get('conductor_close_session')!({ ticket: num(id), ...extra })
    return { text: r.content[0].text, isError: r.isError }
  }
  /** What Main sent after the pick, word for word. */
  const asMain = { how: 'keep', unsaved_ok: true, person_quote: 'Close anyway' }
  const ask = (question: string, ts: number, labels = ['Keep them open', 'Close anyway']): void =>
    said('main', `One thing:\n\n\`\`\`ask\n${JSON.stringify({ question, multiple: false, options: labels.map((label) => ({ label })) })}\n\`\`\``, ts)
  /** Post the question a refusal handed over, word for word, and tap "Close anyway". Returns the question. */
  let clock = 0
  const answer = (refusal: string): string => {
    expect(refusal).toMatch(/^Not closed/)
    const q = /\{[\s\S]*\}/.exec(refusal)![0]
    const at = Date.now() + ++clock
    said('main', `\`\`\`ask\n${q}\n\`\`\``, at)
    said('main', 'Close anyway', at, 'user')
    return (JSON.parse(q) as { question: string }).question
  }
  const kept = (name: string): void => {
    expect(git(h.proj, 'log', '-1', '--format=%s', name).trim()).toBe('work not on main')
    expect(existsSync(join(h.proj, '.worktrees', name, 'b.txt'))).toBe(true)
  }

  it('refused, asked, picked: the same call closes it the first time, and only the agents named', async () => {
    const [a, b, other] = ['pick-a', 'pick-b', 'pick-other'].map((n) => finished(n, ahead))
    const now = Date.now()
    said('main', 'close the finished ones', now - 60 * 60_000, 'user')
    for (const id of [a, b]) expect((await close(id, { how: 'keep' })).isError).toBe(true)
    ask(`Close both old agents (#${num(a)}, #${num(b)})? Their folders and branches stay.`, now - 9_000)
    said('main', 'Close anyway', now - 8_000, 'user')
    // What the person really wrote twelve seconds later: a question, not a change of mind.
    said('main', 'U sure no problems left to fix with all the agents?', now - 7_000, 'user')
    // It did not say what they hold: one recorded question for both, and its answer closes them.
    answer((await close(a, asMain)).text)
    expect((await close(a, asMain)).text).toMatch(/^Closed/)
    // Also without the flag, and `discard` never throws the work away on this answer.
    expect((await close(b, { how: 'discard' })).text).toMatch(/^Closed/)
    kept('pick-a')
    kept('pick-b')
    expect((await close(other, asMain)).text).toMatch(/^Not closed/)
    expect(closed(other)).toBe(false)
  })

  it('one pick covers all 12 agents of the question, reviewers and a range included', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => (i % 2 ? finished : reviewer)(`many-${i}`, i % 3 ? ahead : edits))
    const n = ids.map(num)
    const now = Date.now()
    ask(`Close all 12 (${n.slice(0, 8).map((x) => `#${x}`).join(', ')} and #${n[8]} to #${n[11]})?`, now - 9_000)
    said('main', 'Close anyway', now - 8_000, 'user')
    const q = answer((await close(ids[0], asMain)).text)
    for (const x of n) expect(q).toContain(`#${x} (`)
    const out: string[] = []
    for (const id of ids) out.push((await close(id, asMain)).text)
    expect(out.filter((t) => !/^Closed/.test(t))).toEqual([])
    expect(ids.every(closed)).toBe(true)
    kept('many-1')
    expect(readFileSync(join(h.proj, '.worktrees', 'many-0', 'a.txt'), 'utf8')).toBe('edited, never committed\n')
    expect(h.sent).toEqual([])
  })

  it('is no go after a new order to the agent, after "keep it open", or on "Keep them open"', async () => {
    const id = finished('pick-void', ahead)
    const now = Date.now()
    ask(`Close #${num(id)}?`, now - 9_000)
    said('main', 'Keep them open', now - 8_000, 'user')
    expect((await close(id, asMain)).isError).toBe(true)
    ask(`Close #${num(id)}?`, now - 7_000)
    said('main', 'Close anyway', now - 6_000, 'user')
    said('main', 'wait, keep it open', now - 5_000, 'user')
    expect((await close(id, asMain)).isError).toBe(true)
    ask(`Close #${num(id)}?`, now - 4_000)
    said('main', 'Close anyway', now - 3_000, 'user')
    said(id, 'Please also fix the footer', now - 2_000, 'user')
    expect((await close(id, asMain)).isError).toBe(true)
    expect(closed(id)).toBe(false)
  })

  type Opt = { label: string; hint?: string }
  const post = (spec: { question: string; multiple?: boolean; options: Opt[] }, ts: number): void =>
    said('main', `One thing:\n\n\`\`\`ask\n${JSON.stringify(spec)}\n\`\`\``, ts)
  const tap = (text: string, ts: number): void => said('main', text, ts, 'user')
  const specIn = (text: string): { question: string; options: Opt[] } => JSON.parse(/\{[\s\S]*\}/.exec(text)![0])

  // The independent review's table: #B holds an edit nobody saved, and nobody said to close it.
  it.each([
    ['#B is still working on the fixes. Close its old review #A?', 'Close anyway', true],
    ['Close #A anyway? #B still has unsaved work.', 'Close anyway', true],
    ["#B's work is merged. Close the review #A?", 'Close anyway', true],
    ['What should happen to #A and #B?', 'Close the others, keep #B', false],
    ['#A and #B are finished. When should they go?', 'Close after merging', false],
    ['Close #A and #B?', 'Close nothing', false],
    ['Close #A and #B?', 'Close later', false],
    ['Close #A and #B?', 'Close when released', false],
    ['Close #A and #B?', 'Close the passed ones', false],
    ['Close #A and #B?', 'Close them later', false]
  ])('"%s" / %s: #B stays open', async (question, pick, closesA) => {
    const [a, b] = [finished('tab-a', ahead), finished('tab-b', edits)]
    const w = (t: string): string => t.replace(/#A/g, `#${num(a)}`).replace(/#B/g, `#${num(b)}`)
    const now = Date.now()
    post({ question: w(question), options: [{ label: 'Keep both open' }, { label: w(pick) }] }, now - 9_000)
    tap(w(pick), now - 8_000)
    for (const extra of [{ ...asMain, person_quote: w(pick) }, { how: 'discard', unsaved_ok: true }])
      expect((await close(b, extra)).isError).toBe(true)
    expect(closed(b)).toBe(false)
    expect(git(join(h.proj, '.worktrees', 'tab-b'), 'status', '--porcelain')).toMatch(/a\.txt/)
    // #A holds commits the question did not mention: said first, for #A alone, then it closes.
    const first = (await close(a, asMain)).text
    expect(first).toMatch(/^Not closed/)
    if (!closesA) return
    expect(answer(first)).toMatch(new RegExp(`^Close #${num(a)} \\(unmerged work\\)\\?`))
    expect((await close(a, asMain)).text).toMatch(/^Closed/)
    expect(closed(b)).toBe(false)
  })

  // The re-review's table: nobody told the person that #B holds an edit.
  it.each([
    ['Close #A and #B?', 'Close both'],
    ['Close #A and #B?', 'Close anyway'],
    ['Close all 2 finished agents #A, #B?', 'Close them']
  ])('not told: "%s" / %s does not close #B, the refusal says what it holds', async (question, pick) => {
    const [a, b] = [finished('un-a', ahead), finished('un-b', edits)]
    const w = question.replace('#A', `#${num(a)}`).replace('#B', `#${num(b)}`)
    const now = Date.now()
    post({ question: w, options: [{ label: 'Keep them open' }, { label: pick }] }, now - 9_000)
    tap(pick, now - 8_000)
    for (const extra of [{}, { how: 'keep' }, { ...asMain, person_quote: pick }]) {
      const out = await close(b, extra)
      expect(out.text).toMatch(/^Not closed: Not finished: unsaved work/)
      expect(specIn(out.text).question).toContain(`#${num(b)} (unsaved work)`)
      expect(specIn(out.text).question).toContain(`#${num(a)} (unmerged work)`)
    }
    expect(closed(b)).toBe(false)
  })

  it('not told: an out-of-date question (told about commits, then a new order and an unsaved edit)', async () => {
    const id = finished('stale', ahead)
    const text = (await close(id, { how: 'keep' })).text
    expect(text).toMatch(/unmerged work/)
    const at = Date.now()
    said(id, 'Please also change the footer', at + 5, 'user')
    edits(join(h.proj, '.worktrees', 'stale'))
    post(specIn(text), at + 1)
    tap('Close anyway', at + 10)
    const again = await close(id, asMain)
    expect(again.text).toMatch(/^Not closed/)
    expect(specIn(again.text).question).toMatch(/unsaved and unmerged work, new work since you were last asked/)
    expect(closed(id)).toBe(false)
    await new Promise((r) => setTimeout(r, 20))
    answer(again.text)
    expect((await close(id, asMain)).text).toMatch(/^Closed/)
  })

  it('not told: another kind of work since the question, without any order', async () => {
    const id = finished('other-kind', ahead)
    const text = (await close(id, { how: 'keep' })).text
    edits(join(h.proj, '.worktrees', 'other-kind'))
    answer(text)
    const again = await close(id, asMain)
    expect(again.text).toMatch(/^Not closed/)
    expect(specIn(again.text).question).toContain('unsaved and unmerged work')
  })

  it('the loop: "Close anyway" on any wording, then on the recorded question, closes all; no question comes twice', async () => {
    const ids = [finished('loop-a', ahead), finished('loop-b', edits), reviewer('loop-c', edits), finished('loop-d', () => undefined)]
    const now = Date.now()
    const own = `Close these 4 agents: ${ids.map((i) => `#${num(i)}`).join(', ')}?`
    post({ question: own, options: [{ label: 'Keep them open' }, { label: 'Close anyway' }] }, now - 9_000)
    tap('Close anyway', now - 8_000)
    const round = async (): Promise<string[]> => {
      const texts: string[] = []
      for (const id of ids) if (!closed(id)) texts.push((await close(id, asMain)).text)
      return texts.filter((t) => /^Not closed/.test(t))
    }
    const first = await round()
    // The clean one is gone; the three others are ONE question between them.
    expect(closed(ids[3])).toBe(true)
    const questions = new Set(first.map((t) => specIn(t).question))
    expect([first.length, questions.size]).toEqual([3, 1])
    expect(questions.has(own)).toBe(false)
    answer(first[0])
    expect(await round()).toEqual([])
    expect(ids.every(closed)).toBe(true)
  })

  it('conductor_ask_close: an agent it cannot read is asked about, a working one is said to work', async () => {
    const [stuck, busy, clean] = [finished('ask-stuck', conflict), finished('ask-busy', edits), finished('ask-clean', () => undefined)]
    tools.setGeneratingProbe((id) => id === busy)
    const q = specIn((await server.get('conductor_ask_close')!({ numbers: [stuck, busy, clean].map(num) })).content[0].text)
    expect(q.question).toContain(`#${num(stuck)} (stopped halfway through combining changes)`)
    expect(q.question).toContain(`#${num(busy)} (unsaved work, still working)`)
    expect(q.question).toContain('Closing stops the ones still working.')
    tools.setGeneratingProbe(() => false)
    post(q, Date.now() + 1)
    tap('Close anyway', Date.now() + 2)
    expect((await close(stuck, asMain)).text).toMatch(/^Closed/)
  })

  it('a reviewer stuck halfway through a merge is never put to the person', async () => {
    const id = reviewer('rev-stuck', conflict)
    await sweepTwice()
    await new Promise((r) => setTimeout(r, 50))
    expect(h.sent.length).toBe(1)
    expect(h.sent[0].text).toMatch(/Do not ask the person/)
    expect(h.sent[0].text).not.toMatch(/```ask/)
    expect((await close(id)).text).toMatch(/Do not ask the person/)
    expect(closed(id)).toBe(false)
  })

  it('the refusal\'s own question is written down: posted, tapped, closed the first time, for that agent only', async () => {
    const [a, b] = [finished('rec-a', ahead), finished('rec-b', edits)]
    const now = Date.now()
    const q = specIn((await close(a, { how: 'keep' })).text)
    post(q, now + 1_000)
    tap('Close anyway', now + 2_000)
    expect((await close(b, asMain)).isError).toBe(true)
    expect((await close(a, asMain)).text).toMatch(/^Closed/)
  })

  it('conductor_ask_close: one question for 12, reviewers and clean agents left out, exactly those close', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => finished(`set-${i}`, i % 2 ? ahead : edits))
    const [rev, clean, other] = [reviewer('set-rev', () => undefined), finished('set-clean', () => undefined), finished('set-other', edits)]
    const out = await server.get('conductor_ask_close')!({ numbers: [...ids, rev, clean].map(num) })
    expect(out.content[0].text).toMatch(new RegExp(`Left out: #${num(rev)} is a reviewer.*#${num(clean)} holds nothing`))
    const q = specIn(out.content[0].text)
    expect(q.question).toContain('these 12 agents')
    post(q, Date.now() + 1_000)
    tap('Close anyway', Date.now() + 2_000)
    expect((await close(other, asMain)).isError).toBe(true)
    const said12: string[] = []
    for (const id of ids) said12.push((await close(id, asMain)).text)
    expect(said12.filter((t) => !/^Closed/.test(t))).toEqual([])
    expect(readFileSync(join(h.proj, '.worktrees', 'set-0', 'a.txt'), 'utf8')).toBe('edited, never committed\n')
  })

  it('answered on the phone or a card: no quote, the click kept for its own question decides', async () => {
    const { ledger } = await import('./asks')
    const [a, b] = [finished('ph-a', edits), finished('ph-b', edits)]
    const now = Date.now()
    const q = (id: string): { question: string; options: Opt[] } => ({ question: `Close #${num(id)}?`, options: [{ label: 'Keep it open' }, { label: 'Close anyway' }] })
    post(q(a), now - 9_000)
    post(q(b), now - 8_000)
    // The older question is the one tapped on the phone.
    await ledger.answer({ chatId: 'main', at: now - 9_000, spec: q(a) }, 'Close anyway', { via: 'phone' })
    tap('Close anyway', Date.now() + 50)
    expect((await close(b, asMain)).isError).toBe(true)
    const q1 = answer((await close(a, asMain)).text)
    expect(q1).toContain(`#${num(a)} (`)
    expect(q1).not.toContain(`#${num(b)}`)
    expect((await close(a, asMain)).text).toMatch(/^Closed/)
  })

  it('tapped together with a second button: that other job changes nothing, "Keep" does', async () => {
    const [a, b] = [finished('two-a', ahead), finished('two-b', ahead)]
    const now = Date.now()
    const q = (id: string): { question: string; multiple: boolean; options: Opt[] } => ({
      question: `Close #${num(id)}, and release what's on main?`,
      multiple: true,
      options: [{ label: 'Close anyway' }, { label: 'Release to TestFlight' }, { label: 'Keep it open' }]
    })
    post(q(b), now - 9_000)
    tap('Close anyway, Keep it open', now - 8_000)
    expect((await close(b, asMain)).isError).toBe(true)
    post(q(a), now - 7_000)
    tap('Close anyway, Release to TestFlight', now - 6_000)
    answer((await close(a, asMain)).text)
    expect((await close(a, asMain)).text).toMatch(/^Closed/)
    expect((await close(b, asMain)).isError).toBe(true)
  })
})

describe('a failed review whose problems are still there stays open', { timeout: 90_000 }, () => {
  const server = new Map<string, (i: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>()
  let author: string
  beforeEach(() => {
    server.clear()
    tools.registerConductorTools(
      { registerTool: (n: string, _d: unknown, fn: never) => void server.set(n, fn) } as never,
      { chatId: 'main' }
    )
    db().exec('CREATE TABLE chat_events (chatId TEXT, seq INTEGER, ts INTEGER, kind TEXT, data TEXT)')
    author = finished('maker', ahead)
    db().prepare("UPDATE chats SET conductorState = 'waiting' WHERE id = ?").run(author)
  })
  let seq = 0
  /** A reviewer of `author` standing on the author's commits, with its brief and verdict. */
  const review = (name: string, verdict: string, brief: string, agoMin: number): string => {
    const id = reviewer(name, (wt) => void git(wt, 'reset', '-q', '--hard', 'maker'))
    db().prepare('UPDATE chats SET conductorReviewOf = ?, conductorStateWhy = ? WHERE id = ?').run(author, `verdict: ${verdict}`, id)
    const put = db().prepare('INSERT INTO chat_events VALUES (?, ?, ?, ?, ?)')
    const at = Date.now() - agoMin * 60_000
    put.run(id, ++seq, at, 'user', JSON.stringify({ kind: 'user', text: brief }))
    put.run(id, ++seq, at + 60_000, 'assistant', JSON.stringify({ kind: 'assistant', text: `VERDICT: ${verdict}\nSUMMARY: s` }))
    return id
  }
  const all = async (): Promise<void> => {
    await sweepTwice()
    await tools.tidyProject('w1', { personAsked: false })
    await tools.tidyProject('w1', { personAsked: true })
  }
  const tool = async (id: string): Promise<string> =>
    (await server.get('conductor_close_session')!({ chatId: id, how: 'keep' })).content[0].text

  it('not by the sweep, the tidy or the tool, also after a day; a passed one goes', async () => {
    const bad = review('bad', 'fail', 'Check the screens.', 60)
    const good = review('good-first', 'pass', 'Check the words.', 90)
    await all()
    await tools.autoCloseSweep(Date.now() + 26 * 3_600_000)
    const text = await tool(bad)
    expect(text).toMatch(/^Not closed: .* found problems .*Next: nothing/)
    expect(text).not.toMatch(/ask block/)
    expect([closed(bad), closed(good)]).toEqual([false, true])
  })

  it('"Done" is not landed: only when the author\'s commits are on main, or it is closed', async () => {
    const bad = review('bad2', 'fail', 'Check the screens.', 60)
    db().prepare("UPDATE chats SET conductorState = 'done' WHERE id = ?").run(author)
    // Git not read yet, then one commit off main.
    await sweepTwice()
    expect(closed(bad)).toBe(false)
    h.git.set(join(h.proj, '.worktrees', 'maker'), { unmerged: 1 })
    await sweepTwice()
    expect(closed(bad)).toBe(false)
    db().prepare('UPDATE chats SET conductorClosedAt = 1 WHERE id = ?').run(author)
    await tools.autoCloseSweep()
    expect(closed(bad)).toBe(true)
  })

  it("closes once the author's work is on main", async () => {
    const bad = review('bad3', 'fail', 'Check the screens.', 60)
    git(h.proj, 'merge', '-q', '--ff-only', 'maker')
    h.git.set(join(h.proj, '.worktrees', 'maker'), { unmerged: 0 })
    said(author, 'Fixed the findings. It is on main.\n\nDONE', Date.now() - 20 * 60_000)
    db().prepare("UPDATE chats SET conductorState = 'done' WHERE id = ?").run(author)
    await sweepTwice()
    await tools.autoCloseSweep()
    expect(closed(bad)).toBe(true)
  })

  it('a verdict seconds old on work already on main stays, and so does its author, until the author answers it', async () => {
    git(h.proj, 'merge', '-q', '--ff-only', 'maker')
    h.git.set(join(h.proj, '.worktrees', 'maker'), { unmerged: 0 })
    db().prepare("UPDATE chats SET conductorState = 'done' WHERE id = ?").run(author)
    const bad = review('fresh', 'fail', 'Check the screens.', 1)
    db().prepare("UPDATE chat_events SET ts = ? WHERE chatId = ? AND kind = 'assistant'").run(Date.now() - 6_000, bad)
    await sweepTwice()
    await all()
    await tools.autoCloseSweep(Date.now() + 26 * 3_600_000)
    expect([closed(bad), closed(author)]).toEqual([false, false])
    // The author finishes a turn after the verdict, its commits on main: answered.
    said(author, 'Fixed the findings. It is on main.\n\nDONE', Date.now())
    await tools.autoCloseSweep(Date.now() + 10 * 60_000)
    expect(closed(bad)).toBe(true)
  })

  it('a review of something else never takes its place, a re-review of the same points does', async () => {
    const bad = review('ui', 'fail', 'Check the screens.', 90)
    review('sec', 'pass', 'Security review: check the endpoint.', 60)
    await all()
    expect(closed(bad)).toBe(false)
    review('ui-again', 'pass', `This is the one re-review, after #${(db().prepare('SELECT ticketNumber t FROM chats WHERE id = ?').get(bad) as { t: number }).t} returned FAIL.`, 30)
    await tools.autoCloseSweep(Date.now() + 40_000)
    expect(closed(bad)).toBe(true)
  })

  it('the Conductor has to say which failed review a new one checks again', async () => {
    const bad = review('ask-which', 'fail', 'Check the screens.', 60)
    const t = (id: string): number => (db().prepare('SELECT ticketNumber t FROM chats WHERE id = ?').get(id) as { t: number }).t
    const out = await server.get('conductor_review')!({ ticket: t(author), asked: 'a', criteria: 'c' })
    expect(out.isError).toBe(true)
    expect(out.content[0].text).toContain(`rereview_of: ${t(bad)}`)
  })

  it('"close #N" in the person\'s own words still closes it', async () => {
    const bad = review('bad4', 'fail', 'Check the screens.', 60)
    said('main', 'close the finished ones', Date.now() - 2_000, 'user')
    expect(await tool(bad)).toMatch(/^Not closed/)
    said('main', `close #${(db().prepare('SELECT ticketNumber t FROM chats WHERE id = ?').get(bad) as { t: number }).t}`, Date.now() - 1_000, 'user')
    expect(await tool(bad)).toMatch(/^Closed/)
  })
})

describe("the person's own doors", () => {
  let probeAsked: { title: string; detail: string }[] = []
  beforeEach(() => {
    probeAsked = []
    tools.registerConductorIpc()
  })
  const click = (id: string): Promise<unknown> => h.ipc.get('conductor:close')!({}, 'w1', id) as Promise<unknown>

  it("the card's Close asks first, naming the work, and a No keeps it open as Not finished", async () => {
    tools.setConfirmCloseProbe(async (c) => {
      probeAsked.push(c)
      return false
    })
    const id = finished('click-no', edits)
    await click(id)
    expect(probeAsked).toHaveLength(1)
    expect(probeAsked[0].detail).toMatch(/unsaved work/)
    expect(closed(id)).toBe(false)
    expect(noteOf(id)).toMatch(/^Not finished: unsaved work/)
  })

  it("the card's Close with a Yes closes it, the folder stays", async () => {
    tools.setConfirmCloseProbe(async () => true)
    const id = finished('click-yes', ahead)
    await click(id)
    expect(closed(id)).toBe(true)
    expect(existsSync(join(h.proj, '.worktrees', 'click-yes', 'b.txt'))).toBe(true)
  })

  it("with no way to ask (a test run) the card's Close on work keeps it open", async () => {
    tools.setConfirmCloseProbe(async () => false)
    const id = finished('click-quiet', edits)
    await click(id)
    expect(closed(id)).toBe(false)
  })

  it("a clean agent closes on the click without any question", async () => {
    tools.setConfirmCloseProbe(async (c) => {
      probeAsked.push(c)
      return false
    })
    const id = finished('click-clean', () => undefined)
    await click(id)
    expect(probeAsked).toHaveLength(0)
    expect(closed(id)).toBe(true)
  })

  it("the phone's Close is refused for an agent with work, and works for a clean one", async () => {
    const dirty = finished('phone-dirty', edits)
    const clean = finished('phone-clean', () => undefined)
    expect(await tools.conductorSessionAction('w1', dirty, 'close')).toBe(false)
    expect(closed(dirty)).toBe(false)
    expect(await tools.conductorSessionAction('w1', clean, 'close')).toBe(true)
    expect(closed(clean)).toBe(true)
  })
})

describe('every close goes through the one gate', () => {
  it('conductor-tools has no bare closeSession outside closeIfSafe and the person-only doors', () => {
    const src = readFileSync(join(__dirname, 'conductor-tools.ts'), 'utf8')
    const calls = [...src.matchAll(/closeSession\((?:db|getDb\(\)), (?:r\.chatId|s\.chatId|chatId|String\(chatId\))\)/g)]
    const lines = calls.map((m) => src.slice(0, m.index).split('\n').length)
    const ctx = (l: number): string => src.split('\n').slice(Math.max(0, l - 14), l).join('\n')
    const gated = lines.filter((l) => /closeIfSafe/.test(ctx(l)))
    // The rest: Main's close after the person's own "Close it" (personsGo), the card's click after its
    // confirm (heldWork + confirmCloseProbe), the phone's after heldWork.
    const person = lines.filter(
      (l) => !gated.includes(l) && /personsGo|heldWork|confirmCloseProbe|override/.test(ctx(l))
    )
    expect(lines.length - gated.length).toBeLessThanOrEqual(3)
    expect(gated.length).toBeGreaterThanOrEqual(2)
    expect(person.length + gated.length).toBe(lines.length)
  })
})
