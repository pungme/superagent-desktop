import { describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { stripAppsStartup } from './strip-apps-startup'
import { STRIP_APPS_KEY } from '../shared/strip-apps'

function store() {
  const db = new Database(':memory:')
  db.exec(
    'CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE chats (id TEXT)'
  )
  return db
}
const four = ['files', 'board', 'term', 'browser']
describe('main-owned strip startup', () => {
  it('keeps existing tools without an onboarding marker, even with no settings', () => {
    const db = store()
    db.prepare('INSERT INTO chats VALUES (?)').run('existing-chat')
    expect(JSON.parse(stripAppsStartup(db, true, null)).builtins).toEqual(
      expect.arrayContaining(four)
    )
    db.close()
  })
  it('persists zero only for a confirmed fresh store and retains it on subsequent starts', () => {
    const db = store()
    expect(JSON.parse(stripAppsStartup(db, false, null)).builtins).toEqual([])
    expect(JSON.parse(stripAppsStartup(db, true, null)).builtins).toEqual([])
    db.close()
  })
  it('preserves intentionally emptied durable membership over a stale renderer', () => {
    const db = store()
    db.prepare('INSERT INTO kv VALUES (?, ?)').run(
      STRIP_APPS_KEY,
      JSON.stringify({ builtins: [], removed: ['own'] })
    )
    expect(
      JSON.parse(stripAppsStartup(db, true, JSON.stringify({ builtins: four, removed: [] })))
    ).toEqual({ builtins: [], removed: ['own'] })
    db.close()
  })
  it('writes nothing on a failed read and recovers on the next startup', () => {
    const db = store()
    const prepare = vi.spyOn(db, 'prepare').mockImplementationOnce(() => {
      throw new Error('temporarily unavailable')
    })
    expect(() => stripAppsStartup(db, true, null)).toThrow('temporarily unavailable')
    prepare.mockRestore()
    expect(db.prepare('SELECT * FROM kv').all()).toEqual([])
    expect(JSON.parse(stripAppsStartup(db, true, null)).builtins).toEqual(
      expect.arrayContaining(four)
    )
    db.close()
  })
})
