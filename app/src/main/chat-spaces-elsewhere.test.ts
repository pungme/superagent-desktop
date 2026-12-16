import { describe, it, expect } from 'vitest'
import Database from 'better-sqlite3'
import { ensureChatSpaceColumn, elsewhere } from './chat-spaces'

const DESK = '__desktop_chat__'

// ⌘K in the WePush workspace finds the levantto projects of Default and their chats.
describe('elsewhere (⌘K across workspaces)', () => {
  const db = new Database(':memory:')
  db.exec('CREATE TABLE spaces (id TEXT PRIMARY KEY, name TEXT, position INTEGER)')
  db.exec(
    'CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT, kind TEXT, position INTEGER, spaceId TEXT, archivedAt INTEGER)'
  )
  db.exec(
    'CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, updatedAt INTEGER, conductorParentId TEXT, favorite INTEGER DEFAULT 0, archivedAt INTEGER)'
  )
  db.prepare('INSERT INTO spaces VALUES (?, ?, ?)').run('default', 'Default', 0)
  db.prepare('INSERT INTO spaces VALUES (?, ?, ?)').run('wp', 'WePush', 1)
  const ws = db.prepare('INSERT INTO workspaces (id, name, kind, position, spaceId) VALUES (?, ?, ?, ?, ?)')
  ws.run(DESK, 'Chats', 'app', 0, null)
  ws.run('lev', 'levantto', 'app', 1, 'default')
  ws.run('wepush', 'wepush', 'app', 2, 'wp')
  const chat = db.prepare(
    'INSERT INTO chats (id, workspaceId, title, updatedAt, conductorParentId) VALUES (?, ?, ?, ?, ?)'
  )
  chat.run('c-lev', 'lev', 'Shop checkout', 2, null)
  chat.run('c-wp', 'wepush', 'Ticket 541', 3, null)
  chat.run('c-loose', DESK, 'Recipe idea', 1, null)
  chat.run('c-gone', 'lev', 'Archived one', 4, null)
  db.prepare('UPDATE chats SET archivedAt = 1 WHERE id = ?').run('c-gone')
  ws.run('old', 'old-project', 'app', 3, 'default')
  db.prepare('UPDATE workspaces SET archivedAt = 1 WHERE id = ?').run('old')
  chat.run('c-old', 'old', 'In an archived project', 5, null)
  ensureChatSpaceColumn(db, DESK, 'default')

  it('lists the other workspace’s projects and chats with their workspace, not the one on screen nor archived ones', () => {
    const e = elsewhere(db, 'wp', DESK)
    expect(e.projects.map((p) => [p.name, p.spaceName])).toEqual([['levantto', 'Default']])
    expect(e.chats.map((c) => [c.id, c.spaceId, c.spaceName])).toEqual([
      ['c-lev', 'default', 'Default'],
      ['c-loose', 'default', 'Default']
    ])
  })

  it('from Default it is the other way round', () => {
    const e = elsewhere(db, 'default', DESK)
    expect(e.projects.map((p) => p.name)).toEqual(['wepush'])
    expect(e.chats.map((c) => c.id)).toEqual(['c-wp'])
  })
})
