import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, appendFileSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { copyStores, describeCopy, REUSE_MS } from './data-copy'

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
