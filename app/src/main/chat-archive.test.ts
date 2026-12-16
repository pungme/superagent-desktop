import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { ensureArchiveColumn, setChatsArchived, chatIsArchived, listArchivedChats } from './chat-archive'
import { ensureChatSpaceColumn } from './chat-spaces'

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
