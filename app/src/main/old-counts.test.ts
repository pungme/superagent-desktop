import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { COUNT_RULES, countTranscript, ensureOldCounts, keepOldCounts, oldCounts } from './old-counts'

/** The kept counts of the old transcripts are always those of the text saved now. */
let db: Database.Database
const said = (role: string, at?: number, system?: boolean): object => ({ kind: 'msg', msg: { role, at, system } })
const save = (id: string, items: unknown): void =>
  void db.prepare('UPDATE chat_data SET data = ? WHERE id = ?').run(JSON.stringify(items), id)
/** What the page would use now, and how many transcripts had to be read for it. */
const look = (): { counts: unknown[]; read: number } => {
  const { counts, counted } = oldCounts(db)
  keepOldCounts(db, counted)
  return { counts: counts.map((c) => [c.id, c.messages, c.turns]), read: counted.length }
}
const first = [said('user', 1), said('assistant', 2), { kind: 'tool' }, said('assistant', 3, true)]

beforeEach(() => {
  db = new Database(':memory:')
  db.exec(`CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT NOT NULL);
    CREATE TABLE chat_data (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    INSERT INTO chats VALUES ('b', 'w1'), ('a', 'w2');`)
  // There before the counts were: the person's store on the first start of this version.
  const put = db.prepare('INSERT INTO chat_data VALUES (?, ?)')
  put.run('b', JSON.stringify(first))
  put.run('a', JSON.stringify([said('assistant', 9)]))
  ensureOldCounts(db)
})

describe('kept counts of the old transcripts', () => {
  it('counted once, in the stored order, and kept over a restart', () => {
    const counts = [['b', 2, [2]], ['a', 1, [9]]]
    expect(look()).toEqual({ counts, read: 2 })
    ensureOldCounts(db)
    expect(look()).toEqual({ counts, read: 0 })
  })

  it('a transcript that grew, was cut or was rewritten at the same length is counted again, only that one', () => {
    look()
    save('b', [...first, said('assistant', 4)])
    expect(look()).toEqual({ counts: [['b', 3, [2, 4]], ['a', 1, [9]]], read: 1 })
    save('b', first.slice(0, 1))
    expect(look()).toEqual({ counts: [['b', 1, []], ['a', 1, [9]]], read: 1 })
    save('a', [said('assistant', 8)])
    expect(look()).toEqual({ counts: [['b', 1, []], ['a', 1, [8]]], read: 1 })
    db.prepare('INSERT OR REPLACE INTO chat_data VALUES (?, ?)').run('a', '[]')
    expect(look().counts).toContainEqual(['a', 0, []])
  })

  it('a deleted one is gone, and one that comes back or gets another id is not mixed up', () => {
    look()
    db.exec("DELETE FROM chat_data WHERE id = 'b'")
    expect(look()).toEqual({ counts: [['a', 1, [9]]], read: 0 })
    expect(db.prepare('SELECT id FROM chat_counts').pluck().all()).toEqual(['a'])
    db.exec("INSERT OR IGNORE INTO chat_data VALUES ('b', '[]')")
    expect(look()).toEqual({ counts: [['a', 1, [9]], ['b', 0, []]], read: 1 })
    db.exec("DELETE FROM chat_data WHERE id = 'b'; UPDATE chat_data SET id = 'b' WHERE id = 'a'")
    expect(look()).toEqual({ counts: [['b', 1, [9]]], read: 1 })
  })

  it('a chat that was deleted alone is left out, as before', () => {
    look()
    db.exec("DELETE FROM chats WHERE id = 'b'")
    expect(look().counts).toEqual([['a', 1, [9]]])
  })

  it('changed between counting and keeping: the old counts are not kept', () => {
    const { counted } = oldCounts(db)
    save('b', [said('assistant', 7)])
    db.exec("DELETE FROM chat_data WHERE id = 'a'")
    keepOldCounts(db, counted)
    expect(look()).toEqual({ counts: [['b', 1, [7]]], read: 1 })
  })

  it('an app update that counts differently makes every count again', () => {
    look()
    db.prepare('UPDATE chat_counts SET rules = ?, messages = 99').run(COUNT_RULES + 1)
    expect(look()).toEqual({ counts: [['b', 2, [2]], ['a', 1, [9]]], read: 2 })
  })

  it('without the table every transcript is counted, and nothing is asked to be kept', () => {
    db.exec('DROP TRIGGER chat_counts_new; DROP TRIGGER chat_counts_changed; DROP TRIGGER chat_counts_gone')
    db.exec('DROP TABLE chat_counts')
    expect(look()).toEqual({ counts: [['b', 2, [2]], ['a', 1, [9]]], read: 0 })
  })

  it('a set-up that fails half-way leaves nothing behind', () => {
    db.exec('DROP TRIGGER chat_counts_new; DROP TRIGGER chat_counts_changed; DROP TRIGGER chat_counts_gone')
    db.exec('DROP TABLE chat_counts')
    db.exec('ALTER TABLE chat_data RENAME TO kept_aside')
    expect(() => ensureOldCounts(db)).toThrow()
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'chat_counts'").all()).toEqual([])
  })

  it('an unreadable transcript counts as nothing', () => {
    for (const bad of ['{broken', '{}', 'null']) expect(countTranscript(bad)).toEqual({ messages: 0, turns: [] })
  })
})
