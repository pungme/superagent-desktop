import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { TranscriptDatabase } from './transcript-db'

let dir: string, cove: Database.Database, store: TranscriptDatabase
type Item = { kind: string; msg?: Record<string, unknown>; tool?: unknown }
const user = (id: string, text: string, more = {}): Item => ({
  kind: 'msg',
  msg: { id, role: 'user', text, ...more }
})
const said = (id: string, text: string): Item => ({
  kind: 'msg',
  msg: { id, role: 'assistant', text }
})
const items = (): Item[] => JSON.parse(store.load('c').json!) as Item[]

function fill(saved: Item[], log: [string, string, string][]): void {
  cove.prepare('INSERT INTO chats VALUES (?,?)').run('c', JSON.stringify(saved))
  log.forEach(([kind, id, text], i) =>
    cove
      .prepare('INSERT INTO chat_events VALUES (?,?,?,?,?)')
      .run('c', i + 1, 1000 + i, kind, JSON.stringify({ kind, id, text }))
  )
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'marks-test-'))
  cove = new Database(join(dir, 'cove.db'))
  cove.pragma('journal_mode=WAL')
  cove.exec(
    'CREATE TABLE chats(id TEXT PRIMARY KEY, data TEXT NOT NULL);' +
      'CREATE TABLE chat_events(chatId TEXT, seq INTEGER, ts INTEGER, kind TEXT, data TEXT, PRIMARY KEY(chatId, seq))'
  )
  store = new TranscriptDatabase(join(dir, 'transcripts.sqlite'), join(dir, 'cove.db'))
})
afterEach(() => {
  store.close()
  cove.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('pins from a phone', () => {
  it('finds a reply by its words, and the right one of two that say the same', () => {
    fill(
      [user('u1', 'go'), said('a-1', 'Done.'), user('u2', 'more'), said('a-2', 'Done.')],
      [
        ['user', 'u1', 'go'],
        ['assistant', 'm1-0', 'Done.'],
        ['user', 'u2', 'more'],
        ['assistant', 'm2-0', 'Done. ']
      ]
    )
    expect(store.pin('c', { seq: 2, on: true })).toBe('a-1')
    expect(items().map((i) => !!i.msg!.pinned)).toEqual([false, true, false, false])
    expect(store.pins('c')).toEqual([{ id: 'a-1', role: 'assistant', text: 'Done.', seq: 2 }])
    expect(store.pin('c', { id: 'a-1', on: false })).toBe('a-1')
    expect(store.pins('c')).toEqual([])
  })
  it('makes an open window read again before it saves its own copy', () => {
    fill([user('u1', 'go')], [['user', 'u1', 'go']])
    const { revision } = store.load('c')
    store.pin('c', { seq: 1, on: true })
    expect(() => store.save('c', { revision, operation: 'x', length: 1, changes: [] })).toThrow(
      'another window'
    )
  })
  it('says so when the message is not there', () => {
    fill([user('u1', 'go')], [['assistant', 'm1', 'gone']])
    expect(store.pin('c', { seq: 1, on: true })).toBeNull()
    expect(store.pin('c', { seq: 9, on: true })).toBeNull()
    expect(store.pins('nope')).toEqual([])
  })
  it('keeps odd characters whole', () => {
    const text = 'She said "yes" \\ 100% 🐝\nnext'
    fill([said('a', text)], [['assistant', 'm', text]])
    expect(store.pin('c', { seq: 1, on: true })).toBe('a')
    expect(store.pins('c')[0]).toMatchObject({ text, seq: 1 })
  })
  it('finds one with an emoji where the search words end', () => {
    const text = `${'a'.repeat(39)}🐝 and more`
    fill([said('a', text)], [['assistant', 'm', text]])
    expect(store.pin('c', { seq: 1, on: true })).toBe('a')
    expect(store.pins('c')).toEqual([{ id: 'a', role: 'assistant', text, seq: 1 }])
  })
})

describe('cutting back for Edit & resend', () => {
  const log: [string, string, string][] = [
    ['user', 'u1', 'first'],
    ['assistant', 'm1', 'ok'],
    ['user', 'u2', 'second'],
    ['assistant', 'm2', 'wrong']
  ]
  it('takes the last message and all after it, notices included, and leaves what was before', () => {
    fill(
      [
        user('u1', 'first'),
        said('a1', 'ok'),
        user('u2', 'second'),
        said('a2', 'wrong'),
        user('n', '[Superagent] heartbeat', { system: true })
      ],
      log
    )
    expect(store.cut('c', { seq: 3, to: 5 })).toEqual({ id: 'u2', removed: 3 })
    expect(items().map((i) => i.msg!.id)).toEqual(['u1', 'a1'])
    // Again: the last message is another one now, and nothing goes.
    expect(store.cut('c', { seq: 3, to: 5 })).toBeNull()
    expect(items()).toHaveLength(2)
  })
  it('touches nothing when the window has a newer message, or it is not the person’s', () => {
    fill([user('u1', 'first'), said('a1', 'ok'), user('u2', 'second'), user('u3', 'just now')], log)
    expect(store.cut('c', { seq: 3, to: 5 })).toBeNull()
    expect(store.cut('c', { seq: 1, to: 5 })).toBeNull()
    expect(store.cut('c', { seq: 2, to: 5 })).toBeNull()
    expect(items()).toHaveLength(4)
  })
  it('touches nothing when a message was logged after the check, before the window saved it', () => {
    fill(
      [user('u1', 'first'), said('a1', 'ok'), user('u2', 'second')],
      [...log, ['user', 'u3', 'just now']]
    )
    expect(store.cut('c', { seq: 3, to: 5 })).toBeNull()
    expect(items()).toHaveLength(3)
  })
  it('does not offer the Conductor’s own words', () => {
    fill([user('u1', 'brief', { via: 'conductor' })], [['user', 'u1', 'brief']])
    expect(store.cut('c', { seq: 1, to: 5 })).toBeNull()
  })
})
