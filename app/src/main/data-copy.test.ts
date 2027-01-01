import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, appendFileSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { copyStores, describeCopy, REUSE_MS } from './data-copy'
import { noteIncognito, resetIncognito } from './incognito-ids'

const SQLITE = '/usr/bin/sqlite3'

describe.skipIf(!existsSync(SQLITE))('a copy of the live stores, taken by the app', () => {
  let dir: string, live: string, root: string
  let cove: Database.Database, tr: Database.Database
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'data-copy-'))
    live = join(dir, 'live')
    root = join(dir, 'copies')
    mkdirSync(live)
    cove = new Database(join(live, 'cove.db'))
    cove.pragma('journal_mode = WAL')
    // Nothing reaches the main file by itself: the newest rows are only in the WAL.
    cove.pragma('wal_autocheckpoint = 0')
    cove.exec('CREATE TABLE k (n INTEGER PRIMARY KEY, v TEXT)')
    tr = new Database(join(live, 'transcripts.sqlite'))
    tr.pragma('journal_mode = WAL')
    tr.exec('CREATE TABLE t (v TEXT)')
  })
  afterEach(() => {
    cove.close()
    tr.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('has every committed row (WAL included), one plain file per store, and the live store keeps writing', async () => {
    const put = cove.prepare('INSERT INTO k (v) VALUES (?)')
    for (let i = 0; i < 500; i++) put.run('row ' + i)
    tr.prepare('INSERT INTO t VALUES (?)').run('hello')
    expect(existsSync(join(live, 'cove.db-wal'))).toBe(true)
    // Writes go on while the copy is taken.
    let writes = 0
    const timer = setInterval(() => {
      put.run('during ' + writes++)
    }, 2)
    const copy = await copyStores(live, root)
    clearInterval(timer)
    expect(copy.reused).toBe(false)
    expect(copy.files.sort()).toEqual(['cove.db', 'transcripts.sqlite'])
    expect(readdirSync(copy.folder).sort()).toEqual(['copy.json', 'cove.db', 'transcripts.sqlite'])
    const c = new Database(join(copy.folder, 'cove.db'), { readonly: true })
    const n = c.prepare('SELECT count(*) FROM k').pluck().get() as number
    expect(n).toBeGreaterThanOrEqual(500)
    expect(c.pragma('integrity_check', { simple: true })).toBe('ok')
    c.close()
    const t = new Database(join(copy.folder, 'transcripts.sqlite'), { readonly: true })
    expect(t.prepare('SELECT v FROM t').pluck().get()).toBe('hello')
    t.close()
    expect(put.run('after').changes).toBe(1)
    expect(describeCopy(copy)).toContain(copy.folder)
  })

  it('strips phone keys and companion settings only in the copy, and never copies identity files', async () => {
    cove.exec("CREATE TABLE devices (id TEXT, secret BLOB, nextSecret BLOB, approvalKey BLOB, pushToken TEXT); CREATE TABLE kv (key TEXT, value TEXT)")
    cove.prepare('INSERT INTO devices VALUES (?, ?, ?, ?, ?)').run('phone', Buffer.from('secret'), Buffer.from('next'), Buffer.from('approval'), 'push')
    cove.exec("INSERT INTO kv VALUES ('companion.relay', 'wss://example.test'), ('companion.direct.phones', '[phone]'), ('cove.companion.workActivity', 'old card key'), ('theme', 'dark')")
    mkdirSync(join(live, 'companion'))
    writeFileSync(join(live, 'companion', 'identity.bin'), 'stand-in identity')
    const a = await copyStores(live, root)
    const db = new Database(join(a.folder, 'cove.db'), { readonly: true })
    expect(db.prepare('SELECT count(*) FROM devices').pluck().get()).toBe(0)
    expect(db.prepare('SELECT * FROM kv').all()).toEqual([{ key: 'theme', value: 'dark' }])
    db.close()
    expect(existsSync(join(a.folder, 'companion'))).toBe(false)
    expect(cove.prepare('SELECT count(*) FROM devices').pluck().get()).toBe(1)
    expect(cove.prepare('SELECT count(*) FROM kv').pluck().get()).toBe(4)
    expect(readFileSync(join(live, 'companion', 'identity.bin'), 'utf8')).toBe('stand-in identity')
    // Pre-fix cached snapshots must not be handed out on the next request.
    const manifest = JSON.parse(readFileSync(join(a.folder, 'copy.json'), 'utf8'))
    delete manifest.companionStripped
    writeFileSync(join(a.folder, 'copy.json'), JSON.stringify(manifest))
    const b = await copyStores(live, root)
    expect(b.reused).toBe(false)
    expect(b.folder).not.toBe(a.folder)
  })

  it('has nothing of an incognito chat, in rows or in bytes, and every row of the ordinary chats', async () => {
    cove.pragma('foreign_keys = ON')
    cove.exec(`
      CREATE TABLE chats (id TEXT PRIMARY KEY, title TEXT, claudeSessionId TEXT, incognito INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE chat_data (id TEXT PRIMARY KEY, data TEXT);
      CREATE TABLE chat_events (seq INTEGER PRIMARY KEY, chatId TEXT NOT NULL REFERENCES chats(id), data TEXT);
      CREATE TABLE drafts (chatId TEXT PRIMARY KEY, text TEXT);
      CREATE TABLE queued_sends (id INTEGER PRIMARY KEY, chatId TEXT, text TEXT);
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)`)
    tr.exec(`
      CREATE TABLE transcripts (id TEXT PRIMARY KEY, revision INTEGER);
      CREATE TABLE transcript_items (chatId TEXT, position INTEGER, data TEXT, PRIMARY KEY (chatId, position)) WITHOUT ROWID`)
    const fill = (id: string, word: string, incognito: number): void => {
      cove.prepare('INSERT INTO chats VALUES (?, ?, ?, ?)').run(id, `${word} title`, `${word}-session`, incognito)
      cove.prepare('INSERT INTO chat_data VALUES (?, ?)').run(id, `${word} old`)
      cove.prepare('INSERT INTO drafts VALUES (?, ?)').run(id, `${word} draft`)
      cove.prepare('INSERT INTO queued_sends (chatId, text) VALUES (?, ?)').run(id, `${word} waits`)
      cove.prepare('INSERT INTO kv VALUES (?, ?)').run(`cove.sent.${id}`, `${word} sent`)
      tr.prepare('INSERT INTO transcripts VALUES (?, 1)').run(id)
      for (let i = 0; i < 200; i++) {
        cove.prepare('INSERT INTO chat_events (chatId, data) VALUES (?, ?)').run(id, `${word} said ${i}`)
        tr.prepare('INSERT INTO transcript_items VALUES (?, ?, ?)').run(id, i, `${word} wrote ${i}`)
      }
    }
    fill('chat-plain', 'plainword', 0)
    fill('chat-secret', 'zorvexquill', 1)
    cove.prepare('INSERT INTO kv VALUES (?, ?)').run('incognito.leftovers', '[{"id":"zorvexquill-session"}]')
    // Made while the copy was taken: only the second store has it.
    tr.prepare('INSERT INTO transcripts VALUES (?, 1)').run('chat-later')
    tr.prepare('INSERT INTO transcript_items VALUES (?, 0, ?)').run('chat-later', 'plimthorpe wrote')
    noteIncognito('chat-later')
    try {
      const copy = await copyStores(live, root)
      for (const f of readdirSync(copy.folder)) {
        const bytes = readFileSync(join(copy.folder, f))
        for (const word of ['zorvexquill', 'plimthorpe', 'chat-secret', 'chat-later'])
          expect(bytes.includes(word), `${word} in ${f}`).toBe(false)
      }
      const all = (db: Database.Database, sql: string): unknown => db.prepare(sql).all()
      const c = new Database(join(copy.folder, 'cove.db'), { readonly: true })
      const t = new Database(join(copy.folder, 'transcripts.sqlite'), { readonly: true })
      for (const table of ['chat_events', 'drafts', 'queued_sends']) {
        const sql = `SELECT * FROM ${table} WHERE chatId = 'chat-plain'`
        expect(all(c, sql)).toEqual(all(cove, sql))
      }
      expect(all(c, 'SELECT * FROM chats')).toEqual(all(cove, "SELECT * FROM chats WHERE id = 'chat-plain'"))
      expect(all(c, 'SELECT * FROM kv')).toEqual(all(cove, "SELECT * FROM kv WHERE key = 'cove.sent.chat-plain'"))
      expect(all(t, 'SELECT * FROM transcript_items')).toEqual(
        all(tr, "SELECT * FROM transcript_items WHERE chatId = 'chat-plain'")
      )
      expect(c.pragma('integrity_check', { simple: true })).toBe('ok')
      c.close()
      t.close()
      // The live stores keep the open chat.
      expect(cove.prepare("SELECT count(*) FROM chat_events WHERE chatId = 'chat-secret'").pluck().get()).toBe(200)
      expect(tr.prepare("SELECT count(*) FROM transcript_items WHERE chatId = 'chat-secret'").pluck().get()).toBe(200)
      // A copy from before this is not handed out.
      const manifest = JSON.parse(readFileSync(join(copy.folder, 'copy.json'), 'utf8'))
      delete manifest.incognitoStripped
      writeFileSync(join(copy.folder, 'copy.json'), JSON.stringify(manifest))
      expect((await copyStores(live, root)).folder).not.toBe(copy.folder)
    } finally {
      resetIncognito()
    }
  })

  it('has no scrap of an incognito chat deleted in an earlier run, which nobody knows of any more', async () => {
    tr.exec('CREATE TABLE transcript_items (chatId TEXT, position INTEGER, data TEXT, PRIMARY KEY (chatId, position)) WITHOUT ROWID')
    const put = tr.prepare('INSERT INTO transcript_items VALUES (?, ?, ?)')
    for (let i = 0; i < 300; i++) {
      put.run('a-plain', i, 'plain '.repeat(1 + (i % 40)))
      put.run('b-gone', i, 'gravnockity '.repeat(1 + ((i * 7) % 40)))
      put.run('c-plain', i, 'plain '.repeat(1 + (i % 30)))
    }
    tr.prepare("DELETE FROM transcript_items WHERE chatId = 'b-gone'").run()
    tr.pragma('wal_checkpoint(TRUNCATE)')
    const scraps = (f: string): boolean => readFileSync(f).includes('gravnockity')
    expect(scraps(join(live, 'transcripts.sqlite'))).toBe(true)
    const copy = await copyStores(live, root)
    expect(scraps(join(copy.folder, 'transcripts.sqlite'))).toBe(false)
    const t = new Database(join(copy.folder, 'transcripts.sqlite'), { readonly: true })
    const all = 'SELECT * FROM transcript_items ORDER BY 1, 2'
    expect(t.prepare(all).all()).toEqual(tr.prepare(all).all())
    t.close()
    // The live file is not rewritten.
    expect(scraps(join(live, 'transcripts.sqlite'))).toBe(true)
  })

  it('shares one copy between callers and for an hour, unless it was written to or fresh is asked', async () => {
    let t = Date.parse('2026-12-01T10:00:00Z')
    const now = (): number => t
    const [a, b] = await Promise.all([
      copyStores(live, root, { now }),
      copyStores(live, root, { now })
    ])
    expect(b.folder).toBe(a.folder)
    t += 10 * 60_000
    const c = await copyStores(live, root, { now })
    expect(c).toMatchObject({ folder: a.folder, reused: true })
    const fresh = await copyStores(live, root, { now, fresh: true })
    expect(fresh.folder).not.toBe(a.folder)
    // A copy something wrote to is not handed out again.
    appendFileSync(join(fresh.folder, 'cove.db'), Buffer.alloc(4096))
    t += 1000
    const d = await copyStores(live, root, { now })
    expect(d.folder).toBe(a.folder)
    t += REUSE_MS
    const e = await copyStores(live, root, { now })
    expect(e.reused).toBe(false)
  })
})
