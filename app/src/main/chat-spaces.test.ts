import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import {
  ensureChatSpaceColumn,
  visibleChatIds,
  chatInSpace,
  chatRefs,
  VISIBLE_CHATS_WHERE
} from './chat-spaces'

const DESK = '__desktop_chat__'

describe('chats and workspaces', () => {
  let db: Database.Database
  const seeAs = (space: string): string[] => visibleChatIds(db, space, DESK).sort()

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec('CREATE TABLE workspaces (id TEXT PRIMARY KEY, spaceId TEXT, archivedAt INTEGER)')
    db.exec('CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, favorite INTEGER DEFAULT 0)')
    db.prepare('INSERT INTO workspaces (id, spaceId) VALUES (?, ?)').run(DESK, null)
    db.prepare('INSERT INTO workspaces (id, spaceId) VALUES (?, ?)').run('p-default', 'default')
    db.prepare('INSERT INTO workspaces (id, spaceId) VALUES (?, ?)').run('p-new', 'new')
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

  it('chat:list of the desktop row (New chat) stays scoped to the active workspace', () => {
    db.prepare('INSERT INTO chats (id, workspaceId, spaceId) VALUES (?, ?, ?)').run('loose-new', DESK, 'new')
    // the exact query chat:list runs for one project row
    const list = (space: string): string[] =>
      (
        db
          .prepare(`SELECT id FROM chats WHERE workspaceId = @ws AND ${VISIBLE_CHATS_WHERE} ORDER BY id`)
          .all({ ws: DESK, space, desk: DESK }) as { id: string }[]
      ).map((r) => r.id)
    expect(list('new')).toEqual(['loose-new'])
    expect(list('default')).toEqual(['loose-old'])
    // before and after "New chat" the other workspace's chats never reappear
    db.prepare('INSERT INTO chats (id, workspaceId, spaceId) VALUES (?, ?, ?)').run('made-now', DESK, 'new')
    expect(list('new')).toEqual(['loose-new', 'made-now'])
    expect(list('default')).toEqual(['loose-old'])
  })
})

describe('chatRefs (Today: a to-do or a permission ask of any workspace)', () => {
  it('finds a chat of another workspace and an archived one, by chat or session id', () => {
    const db = new Database(':memory:')
    db.exec('CREATE TABLE workspaces (id TEXT PRIMARY KEY, spaceId TEXT, archivedAt INTEGER)')
    db.exec(
      'CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, claudeSessionId TEXT, spaceId TEXT, archivedAt INTEGER)'
    )
    db.exec(`
      INSERT INTO workspaces VALUES ('p-home', 'default', NULL), ('p-work', 'work', NULL), ('p-gone', 'default', 1);
      INSERT INTO chats VALUES
        ('w', 'p-work', 'Nightly import', 's-1', NULL, NULL),
        ('a', 'p-home', 'Old plan', NULL, NULL, 5),
        ('g', 'p-gone', 'In an archived project', NULL, NULL, NULL),
        ('loose', '${DESK}', 'Loose', NULL, 'work', NULL)`)
    const got = chatRefs(db, ['w', 's-1', 'a', 'g', 'loose', 'nobody'], DESK, 'default')
    expect(got.map((r) => [r.key, r.id, r.title, r.spaceId, r.archived, r.projectArchived])).toEqual([
      ['w', 'w', 'Nightly import', 'work', false, false],
      ['s-1', 'w', 'Nightly import', 'work', false, false],
      ['a', 'a', 'Old plan', 'default', true, false],
      ['g', 'g', 'In an archived project', 'default', true, true],
      ['loose', 'loose', 'Loose', 'work', false, false]
    ])
  })
})
