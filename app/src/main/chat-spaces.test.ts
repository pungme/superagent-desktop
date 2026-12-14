import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { ensureChatSpaceColumn, visibleChatIds, chatInSpace } from './chat-spaces'

const DESK = '__desktop_chat__'

describe('chats and workspaces', () => {
  let db: Database.Database
  const seeAs = (space: string): string[] => visibleChatIds(db, space, DESK).sort()

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec('CREATE TABLE workspaces (id TEXT PRIMARY KEY, spaceId TEXT)')
    db.exec('CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, favorite INTEGER DEFAULT 0)')
    db.prepare('INSERT INTO workspaces VALUES (?, ?)').run(DESK, null)
    db.prepare('INSERT INTO workspaces VALUES (?, ?)').run('p-default', 'default')
    db.prepare('INSERT INTO workspaces VALUES (?, ?)').run('p-new', 'new')
    for (const [id, ws] of [
      ['loose-old', DESK],
      ['proj-default', 'p-default'],
      ['proj-new', 'p-new']
    ])
      db.prepare('INSERT INTO chats (id, workspaceId, favorite) VALUES (?, ?, 1)').run(id, ws)
    ensureChatSpaceColumn(db, DESK, 'default')
  })

  it('an empty new workspace shows no chats and no favorites of the others', () => {
    db.prepare('DELETE FROM chats WHERE id = ?').run('proj-new')
    expect(seeAs('new')).toEqual([])
  })

  it('existing loose chats land in Default and stay out of the others', () => {
    expect(seeAs('default')).toEqual(['loose-old', 'proj-default'])
    expect(seeAs('new')).toEqual(['proj-new'])
    expect(chatInSpace(db, 'loose-old', 'new', DESK)).toBe(false)
  })

  it('a loose chat made in a workspace stays there', () => {
    db.prepare('INSERT INTO chats (id, workspaceId, spaceId) VALUES (?, ?, ?)').run('loose-new', DESK, 'new')
    expect(seeAs('new')).toEqual(['loose-new', 'proj-new'])
    expect(seeAs('default')).not.toContain('loose-new')
  })

  it('migrating twice changes nothing', () => {
    ensureChatSpaceColumn(db, DESK, 'default')
    expect(seeAs('default')).toEqual(['loose-old', 'proj-default'])
  })
})
