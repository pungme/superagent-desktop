import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import {
  ensureArchiveColumn,
  setChatsArchived,
  chatIsArchived,
  listArchivedChats,
  setProjectArchived,
  projectIsArchived,
  listArchivedProjects,
  projectArchiveRefusal
} from './chat-archive'
import { ensureChatSpaceColumn, visibleChatIds } from './chat-spaces'

const DESK = '__desktop_chat__'

describe('archived chats', () => {
  let db: Database.Database

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec('CREATE TABLE workspaces (id TEXT PRIMARY KEY, spaceId TEXT)')
    db.exec(
      'CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, cwd TEXT, updatedAt INTEGER DEFAULT 0, pinned INTEGER DEFAULT 0, data TEXT)'
    )
    db.prepare('INSERT INTO workspaces VALUES (?, ?)').run(DESK, null)
    db.prepare('INSERT INTO workspaces VALUES (?, ?)').run('p-work', 'work')
    db.prepare('INSERT INTO workspaces VALUES (?, ?)').run('p-home', 'home')
    for (const [id, ws] of [
      ['a', 'p-work'],
      ['b', 'p-work'],
      ['c', 'p-home'],
      ['loose', DESK]
    ])
      db.prepare('INSERT INTO chats (id, workspaceId, title, pinned, data) VALUES (?, ?, ?, 1, ?)').run(
        id,
        ws,
        `chat ${id}`,
        '[{"text":"hello"}]'
      )
    ensureChatSpaceColumn(db, DESK, 'work')
    ensureArchiveColumn(db)
  })

  it('migrating twice changes nothing and starts with nothing archived', () => {
    ensureArchiveColumn(db)
    expect(listArchivedChats(db, 'work', DESK)).toEqual([])
  })

  it('archives and brings back, and only reports what changed', () => {
    expect(setChatsArchived(db, ['a', 'b', 'a', 'missing'], true, 100)).toEqual(['a', 'b'])
    expect(setChatsArchived(db, ['a'], true, 200)).toEqual([])
    expect(chatIsArchived(db, 'a')).toBe(true)
    expect(chatIsArchived(db, 'c')).toBe(false)
    expect(setChatsArchived(db, ['a', 'c'], false)).toEqual(['a'])
    expect(chatIsArchived(db, 'a')).toBe(false)
  })

  it('never deletes anything: transcript, pin and row stay', () => {
    setChatsArchived(db, ['a'], true)
    const row = db.prepare('SELECT * FROM chats WHERE id = ?').get('a') as Record<string, unknown>
    expect(row.data).toBe('[{"text":"hello"}]')
    expect(row.pinned).toBe(1)
    setChatsArchived(db, ['a'], false)
    expect((db.prepare('SELECT pinned FROM chats WHERE id = ?').get('a') as { pinned: number }).pinned).toBe(1)
  })

  it('the Archived view is the active workspace only, newest archived first', () => {
    setChatsArchived(db, ['a'], true, 100)
    setChatsArchived(db, ['loose'], true, 300)
    setChatsArchived(db, ['c'], true, 200)
    expect(listArchivedChats(db, 'work', DESK).map((c) => c.id)).toEqual(['loose', 'a'])
    expect(listArchivedChats(db, 'home', DESK).map((c) => c.id)).toEqual(['c'])
  })
})

describe('archived projects', () => {
  let db: Database.Database
  beforeEach(() => {
    db = new Database(':memory:')
    db.exec('CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT, path TEXT, kind TEXT, spaceId TEXT, conductorChatId TEXT)')
    db.exec('CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, cwd TEXT, updatedAt INTEGER DEFAULT 0, data TEXT)')
    db.prepare("INSERT INTO workspaces VALUES (?, ?, ?, 'app', ?, ?)").run(DESK, 'Chats', '', null, null)
    db.prepare("INSERT INTO workspaces VALUES (?, ?, ?, 'app', ?, ?)").run('p1', 'wepush', '/w', 'work', 'main1')
    db.prepare("INSERT INTO workspaces VALUES (?, ?, ?, 'app', ?, ?)").run('p2', 'hobby', '/h', 'home', null)
    for (const [id, ws] of [['m', 'p1'], ['a', 'p1'], ['b', 'p2']])
      db.prepare('INSERT INTO chats (id, workspaceId, data) VALUES (?, ?, ?)').run(id, ws, '[]')
    ensureChatSpaceColumn(db, DESK, 'work')
    ensureArchiveColumn(db)
  })

  it('archives and brings back a project, keeps its chats, never the Chats row', () => {
    expect(setProjectArchived(db, 'p1', true, DESK, 50)).toBe(true)
    expect(setProjectArchived(db, 'p1', true, DESK)).toBe(false)
    expect(projectIsArchived(db, 'p1')).toBe(true)
    expect(setProjectArchived(db, DESK, true, DESK)).toBe(false)
    expect(listArchivedProjects(db, 'work')).toEqual([
      { id: 'p1', name: 'wepush', path: '/w', kind: 'app', archivedAt: 50, chats: 2, hasConductor: true }
    ])
    expect(listArchivedProjects(db, 'home')).toEqual([])
    expect((db.prepare('SELECT COUNT(*) n FROM chats').get() as { n: number }).n).toBe(3)
    expect(setProjectArchived(db, 'p1', false, DESK)).toBe(true)
    expect(listArchivedProjects(db, 'work')).toEqual([])
  })

  it("an archived project's chats leave the window's lists, and come back with it", () => {
    const seen = (): string[] => visibleChatIds(db, 'work', DESK).sort()
    expect(seen()).toEqual(['a', 'm'])
    setProjectArchived(db, 'p1', true, DESK)
    expect(seen()).toEqual([])
    setProjectArchived(db, 'p1', false, DESK)
    expect(seen()).toEqual(['a', 'm'])
  })

  it('says why it will not archive a project with something running', () => {
    expect(projectArchiveRefusal('wepush', [])).toBeNull()
    expect(projectArchiveRefusal('wepush', [{ title: 'Fix login', ticket: 142 }])).toBe(
      "Can't archive wepush yet: #142 Fix login is working. Archive it once it's done, or stop it first."
    )
    expect(
      projectArchiveRefusal('wepush', [
        { title: 'A', ticket: 1 },
        { title: 'B', ticket: 2 }
      ])
    ).toBe(
      "Can't archive wepush yet: 2 agents are working (#1 A, #2 B). Archive it once they're done, or stop them first."
    )
    expect(projectArchiveRefusal('x', [{ title: null, main: true }, { title: 'Notes' }])).toContain(
      '2 chats are working (its Conductor, “Notes”)'
    )
  })
})
