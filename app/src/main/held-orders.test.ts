import Database from 'better-sqlite3'
import { beforeEach, expect, it } from 'vitest'
import { heldIsStale } from './held-orders'

let db: Database.Database
const held = { since: 1000, task: 'Review passed with notes. Fix these.' }
const said = (ts: number, text: string): void =>
  void db
    .prepare("INSERT INTO chat_events VALUES ('a', ?, ?, 'user', ?)")
    .run(ts, ts, JSON.stringify({ kind: 'user', text }))
beforeEach(() => {
  db = new Database(':memory:')
  db.exec(`CREATE TABLE chats (id TEXT, conductorClosedAt INTEGER);
    CREATE TABLE chat_events (chatId TEXT, seq INTEGER, ts INTEGER, kind TEXT, data TEXT);
    INSERT INTO chats VALUES ('a', NULL), ('closed', 5000);`)
})

it('an order still to be sent is kept over a restart', () => {
  said(500, held.task) // the same words, before it was held: another order
  said(2000, 'something else')
  expect(heldIsStale(db, 'a', held)).toBe(false)
})
it('one already in the chat is not sent again', () => {
  said(2000, `${held.task}\n`)
  expect(heldIsStale(db, 'a', held)).toBe(true)
})
it('nor one for a closed or deleted agent, nor an empty one', () => {
  expect(heldIsStale(db, 'closed', held)).toBe(true)
  expect(heldIsStale(db, 'gone', held)).toBe(true)
  expect(heldIsStale(db, 'a', { since: 1000 })).toBe(true)
})
