import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'

/**
 * "Its folder stays" is a promise (review of e97130e3, 2026-12-31): whoever read it in the delete dialog
 * gets exactly that, whatever changed since. The real plan, question, check and delete, on made-up
 * repositories in a temporary folder.
 */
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
import { applyBulk, planBulk, type Deps } from './conductor-cleanup-core'
import { triageAgents } from './conductor-triage-core'
import { createBulkFlow, type BulkEvent, type BulkFlow } from './conductor-bulk-flow'
import { BulkAsks } from './conductor-bulk-asks'
import { foldersThatStay, stayedNote, type BulkPlan } from '../shared/conductor-bulk-delete'
import type { TriageItem } from '../shared/conductor-triage'
import type { WireBulkEvent } from '../shared/companion-protocol'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })

let root: string
let proj: string
let db: Database.Database
let n = 0
let cwds: string[] | null = []

const deps = (): Deps => ({
  now: () => 1_000_000,
  isRunning: () => false,
  cwdsInUse: async () => cwds,
  sizeOf: async () => 0,
  removeCopy: (p, w, o) => removeCopy(p, w, o),
  deleteChat: (id) => void db.prepare('DELETE FROM chats WHERE id = ?').run(id)
})

/** A copy with a file that is nowhere else. */
const dirtyCopy = (name: string): string => {
  const wt = join(proj, '.worktrees', name)
  git(proj, 'worktree', 'add', '-q', '-b', name, wt)
  writeFileSync(join(wt, 'unsaved.txt'), 'only here')
  return wt
}
const agent = (cwd: string, closed = false): string => {
  const id = `chat${++n}`
  db.prepare(
    `INSERT INTO chats (id, workspaceId, title, updatedAt, conductorParentId, ticketNumber,
       conductorClosedAt, conductorSummary, cwd) VALUES (?, 'w1', ?, 1, 'main', ?, ?, 'Did it.', ?)`
  ).run(id, `Task ${n}`, 100 + n, closed ? 500_000 : null, cwd)
  return id
}
const plainChat = (cwd: string): void =>
  void db
    .prepare("INSERT INTO chats (id, workspaceId, title, updatedAt, cwd) VALUES ('plain', 'w1', 'Plain', 1, ?)")
    .run(cwd)
const gone = (id: string): void => void db.prepare('DELETE FROM chats WHERE id = ?').run(id)
const left = (): string[] =>
  (db.prepare("SELECT id FROM chats WHERE id <> 'main' ORDER BY id").all() as { id: string }[]).map((r) => r.id)
const untouched = (wt: string): void =>
  expect(existsSync(wt) && readFileSync(join(wt, 'unsaved.txt'), 'utf8')).toBe('only here')

/** The dialog: plan, the check, Delete on everything that may go, the Undo window, the delete. */
async function dialog(
  ids: string[],
  on: { check?: () => void; answered?: () => void } = {}
): Promise<{ plan: BulkPlan; said: TriageItem[]; end: string; phones: WireBulkEvent[] }> {
  const phones: WireBulkEvent[] = []
  let plan!: BulkPlan
  let said: TriageItem[] = []
  const asks: BulkAsks = new BulkAsks({
    windows: (channel, payload) => {
      if (channel !== 'conductor:bulk-ask') return
      const { requestId } = payload as { requestId: string }
      void (async () => {
        on.check?.()
        const tick = plan.items.filter((i) => i.outcome === 'tick').map((i) => i.chatId)
        said = await triageAgents(db, 'w1', tick, deps(), { write: true })
        asks.triage({ type: 'done', requestId, items: said })
        expect(asks.answer(requestId, tick)).toBe('ok')
        on.answered?.()
      })()
    },
    phones: (e) => void phones.push(e),
    over: () => undefined
  })
  const flow = createBulkFlow({
    plan: async (ws, filter) => (plan = await planBulk(db, ws, filter, deps())),
    ask: (...a) => asks.ask(...a),
    apply: (ws, i, force, keep) => applyBulk(db, ws, i, force, deps(), keep),
    announce: (e) => asks.event(e),
    undoMs: 20
  })
  const end = await flow.start('w1', { kind: 'chats', ids })
  return { plan, said, end, phones }
}

beforeEach(() => {
  n = 0
  cwds = []
  root = realpathSync(mkdtempSync(join(tmpdir(), 'promise-')))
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
  db.prepare("INSERT INTO chats (id, workspaceId, title, updatedAt) VALUES ('main', 'w1', 'Main', 1)").run()
})
afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

describe('finding 1: two open agents in one folder, deleted together', () => {
  it('both are told the folder stays, both go, and the folder with its unsaved work stays', async () => {
    const wt = dirtyCopy('pair')
    const ids = [agent(wt), agent(wt)]
    const { said } = await dialog(ids)
    expect(said.map((s) => s.words)).toEqual([
      'Only the chat goes; another chat still uses its folder, so it stays.',
      'Only the chat goes; another chat still uses its folder, so it stays.'
    ])
    expect(left()).toEqual([])
    untouched(wt)
    expect(git(proj, 'branch', '--list', 'pair')).toContain('pair')
  })
})

describe('finding 2, the Conductor dialog: what was said holds though the other chat goes meanwhile', () => {
  it.each(['check', 'answered'] as const)('the other chat is deleted (%s)', async (when) => {
    const wt = dirtyCopy('since')
    const id = agent(wt)
    plainChat(wt)
    const { plan } = await dialog([id], { [when]: () => gone('plain') })
    expect(left()).toEqual([])
    untouched(wt)
    expect(plan.items[0]).toMatchObject({ hasFolder: false, folderStays: 'shared' })
  })

  it('"cannot tell" stays that, though the Mac can tell again by the delete', async () => {
    const wt = dirtyCopy('unsure')
    cwds = null
    const { said } = await dialog([agent(wt)], { answered: () => void (cwds = []) })
    expect(said[0].words).toContain('it stays on disk')
    expect(left()).toEqual([])
    untouched(wt)
  })
})

describe('finding 3: a folder git could not read', () => {
  /** git status fails on a broken index; the worktree itself can still be removed. */
  const breakIndex = (name: string): (() => void) => {
    const index = join(proj, '.git', 'worktrees', name, 'index')
    renameSync(index, `${index}.good`)
    writeFileSync(index, 'not an index')
    return () => renameSync(`${index}.good`, index)
  }

  it('is said to stay, by the plan and by the check, and stays', async () => {
    const wt = dirtyCopy('unread')
    breakIndex('unread')
    const { plan, said } = await dialog([agent(wt)])
    expect(said[0].words).toContain('could not be read, so it stays on disk')
    expect(left()).toEqual([])
    untouched(wt)
    expect(plan.items[0]).toMatchObject({
      hasFolder: false,
      flag: 'its folder could not be checked (only the chat goes)'
    })
  })

  it('stays though git can read it again by the delete', async () => {
    const wt = dirtyCopy('unread-then')
    const mend = breakIndex('unread-then')
    await dialog([agent(wt)], { answered: mend })
    expect(left()).toEqual([])
    untouched(wt)
  })
})

describe('minor 4: closed agents in one folder', () => {
  it('the line over the list says a folder stays, and it does', async () => {
    const wt = dirtyCopy('closed')
    const { plan } = await dialog([agent(wt, true), agent(wt, true)])
    expect(foldersThatStay(plan.items)).toBe(', except a folder another chat works in')
    expect(left()).toEqual([])
    untouched(wt)
  })
})

it('an agent alone in its folder: its work is saved first and the folder goes, as before', async () => {
  const wt = dirtyCopy('alone')
  const { plan, said } = await dialog([agent(wt)])
  expect(plan.items[0].hasFolder).toBe(true)
  expect(said[0].verdict).toBe('ask')
  expect(left()).toEqual([])
  expect(existsSync(wt)).toBe(false)
})

it('a promise that comes only from the check holds too', async () => {
  const wt = dirtyCopy('check-only')
  const { plan, said, end } = await dialog([agent(wt)], {
    check: () => plainChat(wt),
    answered: () => gone('plain')
  })
  expect(plan.items[0].hasFolder).toBe(true)
  expect(plan.items[0].folderStays).toBeUndefined()
  expect(said[0]).toMatchObject({ folderStays: 'shared' })
  expect(left()).toEqual([])
  untouched(wt)
  // The check said it already.
  expect(end).toBe('Deleted 1 agent.')
})

describe('a folder that stays without a word before the delete is said after it', () => {
  /** Deleted from its card: no dialog. The end of each batch, as the windows and phones hear it. */
  const cards = (): { flow: BulkFlow; ends: () => Promise<Extract<BulkEvent, { type: 'done' }>[]> } => {
    const events: BulkEvent[] = []
    const flow = createBulkFlow({
      plan: (ws, filter) => planBulk(db, ws, filter, deps()),
      ask: async () => {
        throw new Error('no dialog expected')
      },
      apply: (ws, i, force, keep) => applyBulk(db, ws, i, force, deps(), keep),
      announce: (e) => void events.push(e),
      undoMs: 300
    })
    const done = (): Extract<BulkEvent, { type: 'done' }>[] =>
      events.flatMap((e) => (e.type === 'done' ? [e] : []))
    const ends = async (): ReturnType<ReturnType<typeof cards>['ends']> => {
      const all = events.filter((e) => e.type === 'pending').length
      await vi.waitFor(() => expect(done()).toHaveLength(all), 5000)
      return done()
    }
    return { flow, ends }
  }

  it('two closed agents in one folder, deleted from their cards within the Undo time', async () => {
    const wt = dirtyCopy('cards')
    const ids = [agent(wt, true), agent(wt, true)]
    const { flow, ends } = cards()
    for (const id of ids) expect(await flow.deleteOne('w1', id)).toEqual({ kind: 'started' })
    expect((await ends()).map((e) => e.note)).toEqual([
      'Its folder stays, with everything in it.',
      'Its folder stays, with everything in it.'
    ])
    expect(left()).toEqual([])
    untouched(wt)
  })

  it('an agent whose folder goes, or who was told Keep Branch, hears nothing more', async () => {
    const wt = join(proj, '.worktrees', 'clean')
    git(proj, 'worktree', 'add', '-q', '-b', 'clean', wt)
    const kept = join(proj, '.worktrees', 'kept')
    git(proj, 'worktree', 'add', '-q', '-b', 'kept', kept)
    git(kept, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x')
    writeFileSync(join(kept, 'b.txt'), 'b')
    git(kept, 'add', '.')
    git(kept, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'more')
    const { flow, ends } = cards()
    await flow.deleteOne('w1', agent(wt, true))
    expect(await flow.deleteOne('w1', agent(kept), 'keep')).toEqual({ kind: 'started' })
    expect((await ends()).map((e) => [e.removed, e.note])).toEqual([
      [1, undefined],
      [1, undefined]
    ])
    expect([existsSync(wt), existsSync(kept)]).toEqual([false, true])
  })

  it('git would not remove it (locked): said, on the phone too, though the dialog said it goes', async () => {
    const wt = dirtyCopy('locked')
    git(proj, 'worktree', 'lock', wt)
    const { end, phones } = await dialog([agent(wt)])
    expect(end).toBe('Deleted 1 agent. Its folder stays: git would not remove it.')
    expect(phones.at(-1)).toMatchObject({
      type: 'done',
      note: 'Its folder stays: git would not remove it.'
    })
    expect(left()).toEqual([])
    untouched(wt)
  })
})

describe('several agents: the words claim only what is true', () => {
  it.each([
    [[{ refused: false }, { refused: false }], '2 folders stay, with everything in them.'],
    [[{ refused: true }], 'One folder stays: git would not remove it.'],
    [
      [{ refused: false }, { refused: true, gone: ['web'] }],
      'One folder stays, with everything in it. One more folder stays: git would not remove it. The copy of web in it is gone.'
    ],
    [
      [{ refused: true, gone: ['web'] }, { refused: true, gone: ['api', 'web'] }],
      '2 folders stay: git would not remove them. The copy of web and api in them is gone.'
    ]
  ])('%j', (stays, words) => expect(stayedNote(stays, false)).toBe(words))
})

it('one repo of a copy is locked: the delete says which one went, not that everything is there', async () => {
  // A project that is a folder of repos.
  const many = join(root, 'many')
  const set = join(many, '.worktrees', 'both')
  mkdirSync(set, { recursive: true })
  for (const r of ['api', 'web']) {
    const repo = join(many, r)
    mkdirSync(repo)
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init')
    git(repo, 'worktree', 'add', '-q', '-b', 'both', join(set, r))
  }
  writeFileSync(join(set, 'api', 'unsaved.txt'), 'only here')
  git(join(many, 'api'), 'worktree', 'lock', join(set, 'api'))
  db.prepare("UPDATE workspaces SET path = ? WHERE id = 'w1'").run(many)
  const { end } = await dialog([agent(set)])
  expect(end).toBe(
    'Deleted 1 agent. Its folder stays: git would not remove it. Its copy of web is gone.'
  )
  untouched(join(set, 'api'))
})

it('the phone gets whose folder goes and whose stays, with the question and with the check', async () => {
  const [shared, own] = [dirtyCopy('wire-shared'), dirtyCopy('wire-own')]
  const [a, b] = [agent(shared), agent(own)]
  plainChat(shared)
  const { phones } = await dialog([a, b])
  const asked = phones.find((e) => e.type === 'ask')
  const items = asked?.type === 'ask' ? asked.ask.items : []
  expect(items.find((i) => i.chatId === a)).toMatchObject({ hasFolder: false, folderStays: 'shared' })
  expect(items.find((i) => i.chatId === b)).toMatchObject({ hasFolder: true })
  expect(items.find((i) => i.chatId === b)).not.toHaveProperty('folderStays')
  const sorted = phones.find((e) => e.type === 'sorted')
  expect(sorted?.type === 'sorted' && sorted.items.find((i) => i.chatId === a)).toMatchObject({
    folderStays: 'shared'
  })
})
