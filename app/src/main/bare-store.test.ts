import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { stripStoredPasswords } from './bare-store'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

function store(): { db: Database.Database; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'bare-store-'))
  dirs.push(dir)
  const db = new Database(join(dir, 'cove.db'))
  db.pragma('journal_mode = WAL')
  db.exec(`CREATE TABLE history (url TEXT PRIMARY KEY, title TEXT, visitCount INTEGER, lastVisit INTEGER);
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, browserUrl TEXT);
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)`)
  return { db, dir }
}
const PASS = 'made-up-password'

describe('addresses saved with a name and password, before we took them out', () => {
  it.each(['joe:12345/PW@host', 'joe:PW%40host', 'CORP/joe:PW@host', 'http//joe:PW@host', 'joe:PW@', 'joe:PW@host.test'])(
    'a saved search for %s loses it in the address and in the title',
    (typed) => {
      const { db } = store()
      const words = typed.replace('PW', PASS)
      db.prepare('INSERT INTO history VALUES (?, ?, 3, 4)').run(
        `https://www.google.com/search?q=${encodeURIComponent(words)}`,
        `${words} - Google Search`
      )
      expect(stripStoredPasswords(db)).toBe(1)
      const row = db.prepare('SELECT * FROM history').get()
      expect(JSON.stringify(row)).not.toContain(PASS)
      expect(row).toMatchObject({ title: expect.stringContaining('Google Search'), visitCount: 3, lastVisit: 4 })
      expect(stripStoredPasswords(db)).toBe(0)
      db.close()
    }
  )

  it('loses only the name and password: every row, count and date stays', () => {
    const { db } = store()
    const add = db.prepare('INSERT INTO history VALUES (?, ?, ?, ?)')
    add.run('http://a.test/x', 'Plain', 5, 50)
    add.run(`http://u:${PASS}@a.test/x`, 'Signed in', 3, 30)
    add.run(`http://v:${PASS}@a.test/x`, `http://v:${PASS}@a.test/x`, 2, 20)
    add.run(`http://u:${PASS}@b.test/`, 'Only one', 1, 10)
    add.run('http://c.test/@name?m=a@b.test', 'Kept', 7, 70)
    db.prepare('INSERT INTO workspaces VALUES (?, ?)').run('w1', `https://u:${PASS}@a.test/`)
    db.prepare('INSERT INTO workspaces VALUES (?, ?)').run('w2', null)
    const kv = db.prepare('INSERT INTO kv VALUES (?, ?)')
    kv.run('paneUrl:w::c', `http://u:${PASS}@a.test/x`)
    kv.run('browserTabs:w::c', JSON.stringify([{ id: 'w::c', initialUrl: `http://u:${PASS}@a.test/` }]))
    kv.run('note', 'http://u:v@a.test/ is not an address we saved')
    expect(stripStoredPasswords(db)).toBe(6)
    expect(db.prepare('SELECT * FROM kv ORDER BY key').all()).toEqual([
      { key: 'browserTabs:w::c', value: '[{"id":"w::c","initialUrl":"http://a.test/"}]' },
      { key: 'note', value: 'http://u:v@a.test/ is not an address we saved' },
      { key: 'paneUrl:w::c', value: 'http://a.test/x' }
    ])
    const rows = db.prepare('SELECT * FROM history ORDER BY lastVisit DESC').all()
    expect(rows).toEqual([
      { url: 'http://c.test/@name?m=a@b.test', title: 'Kept', visitCount: 7, lastVisit: 70 },
      { url: 'http://a.test/x', title: 'Plain', visitCount: 5, lastVisit: 50 },
      // The same page is there already and an address is kept once: an empty "#" opens the same page.
      { url: 'http://a.test/x#', title: 'Signed in', visitCount: 3, lastVisit: 30 },
      { url: 'http://a.test/x##', title: 'http://a.test/x', visitCount: 2, lastVisit: 20 },
      { url: 'http://b.test/', title: 'Only one', visitCount: 1, lastVisit: 10 }
    ])
    expect(db.prepare('SELECT * FROM workspaces ORDER BY id').all()).toEqual([
      { id: 'w1', browserUrl: 'https://a.test/' },
      { id: 'w2', browserUrl: null }
    ])
    expect(stripStoredPasswords(db)).toBe(0)
    db.close()
  })

  it('leaves no trace of it in the files either', () => {
    const { db, dir } = store()
    db.prepare('INSERT INTO history VALUES (?, ?, 1, 1)').run(`http://u:${PASS}@a.test/`, 'x')
    const inFiles = (): boolean => readdirSync(dir).some((f) => readFileSync(join(dir, f)).includes(PASS))
    expect(inFiles()).toBe(true)
    stripStoredPasswords(db)
    expect(inFiles()).toBe(false)
    db.close()
  })

  it('and from a search for such a login: only the login, in the address, the title and the tabs', () => {
    const { db } = store()
    const q = encodeURIComponent(`u:${PASS}@localhost:80/x`)
    const search = `https://www.google.com/search?q=${q}`
    const add = db.prepare('INSERT INTO history VALUES (?, ?, 4, 40)')
    add.run(search, `u:${PASS}@localhost:80/x - Google Search`)
    add.run(`https://www.google.com/sorry/index?continue=${encodeURIComponent(search)}`, 'Sorry')
    add.run('https://www.google.com/search?q=%40me', '@me - Google Search')
    db.prepare('INSERT INTO kv VALUES (?, ?)').run('paneUrl:w::c', search)
    db.prepare('INSERT INTO kv VALUES (?, ?)').run('browserTabs:w::c', JSON.stringify([{ id: 'a', initialUrl: search }]))
    db.prepare('INSERT INTO workspaces VALUES (?, ?)').run('w', search)
    expect(stripStoredPasswords(db)).toBe(5)
    const all = ['history', 'kv', 'workspaces'].flatMap((t) => db.prepare(`SELECT * FROM ${t}`).all())
    expect(all).toHaveLength(6)
    expect(JSON.stringify(all)).not.toContain(PASS)
    expect(all).toContainEqual({
      url: 'https://www.google.com/search?q=localhost%3A80%2Fx',
      title: 'localhost:80/x - Google Search',
      visitCount: 4,
      lastVisit: 40
    })
    expect(all).toContainEqual({ url: 'https://www.google.com/search?q=%40me', title: '@me - Google Search', visitCount: 4, lastVisit: 40 })
    expect(stripStoredPasswords(db)).toBe(0)
    db.close()
  })
})
