import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'

/**
 * A message a phone held to send once the chat's current turn ends (see
 * `addQueuedSend`/`listQueuedSends`/`cancelQueuedSend` in store.ts). Tested
 * against the literal schema and queries rather than importing store.ts,
 * which needs Electron at import time — the same convention chat-save.test.ts
 * uses. What matters here is FIFO order, and that reading a row does not
 * delete it: that happens once an agent has the message (phone-queue.test.ts).
 */
describe('queued sends', () => {
  let db: Database.Database
  let seq = 0
  const add = (chatId: string, text: string): string => {
    const id = `q${++seq}`
    db.prepare('INSERT INTO queued_sends (id, chatId, text, createdAt) VALUES (?, ?, ?, ?)').run(
      id,
      chatId,
      text,
      seq // stand-in for Date.now(), strictly increasing
    )
    return id
  }
  const list = (chatId: string): { id: string; text: string }[] =>
    db
      .prepare('SELECT id, text FROM queued_sends WHERE chatId = ? ORDER BY createdAt ASC, rowid ASC')
      .all(chatId) as { id: string; text: string }[]
  const cancel = (chatId: string, id: string): boolean =>
    db.prepare('DELETE FROM queued_sends WHERE id = ? AND chatId = ?').run(id, chatId).changes > 0

  beforeEach(() => {
    seq = 0
    db = new Database(':memory:')
    db.exec(
      'CREATE TABLE queued_sends (id TEXT PRIMARY KEY, chatId TEXT NOT NULL, text TEXT NOT NULL, createdAt INTEGER NOT NULL)'
    )
  })

  it('returns nothing for a chat with no queued messages', () => {
    expect(list('c1')).toEqual([])
  })

  it('returns queued messages oldest first', () => {
    add('c1', 'first')
    add('c1', 'second')
    expect(list('c1').map((r) => r.text)).toEqual(['first', 'second'])
  })

  it('reading keeps the row until it is deleted', () => {
    const id = add('c1', 'only one')
    list('c1')
    expect(list('c1').map((r) => r.id)).toEqual([id])
    cancel('c1', id)
    expect(list('c1')).toEqual([])
  })

  it('never leaks a message queued for a different chat', () => {
    add('c1', 'for c1')
    add('c2', 'for c2')
    expect(list('c1').map((r) => r.text)).toEqual(['for c1'])
    expect(list('c2').map((r) => r.text)).toEqual(['for c2'])
  })

  it('cancel removes just that message, leaving the rest queued', () => {
    const keep = add('c1', 'keep me')
    const drop = add('c1', 'drop me')
    expect(cancel('c1', drop)).toBe(true)
    expect(list('c1').map((r) => r.id)).toEqual([keep])
  })

  it('cancel is a no-op for a message under a different chat', () => {
    const id = add('c1', 'mine')
    expect(cancel('c2', id)).toBe(false)
    expect(list('c1').map((r) => r.id)).toEqual([id])
  })
})
