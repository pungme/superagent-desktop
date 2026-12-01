import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { isHeldByAnother, retryAsync, retrySync, rideOutOtherPrograms } from './sqlite-retry'

const SQLITE = '/usr/bin/sqlite3'
const held = (code: string, message = 'attempt to write a readonly database'): Error =>
  Object.assign(new Error(message), { code })

describe('retry rules', () => {
  it('knows another program from a real error', () => {
    for (const c of [
      'SQLITE_BUSY',
      'SQLITE_BUSY_RECOVERY',
      'SQLITE_READONLY',
      'SQLITE_READONLY_RECOVERY',
      'SQLITE_READONLY_DBMOVED'
    ])
      expect(isHeldByAnother(held(c))).toBe(true)
    expect(isHeldByAnother(new Error('attempt to write a readonly database'))).toBe(true)
    expect(isHeldByAnother(held('SQLITE_CONSTRAINT_PRIMARYKEY', 'UNIQUE constraint failed'))).toBe(
      false
    )
    expect(isHeldByAnother(held('SQLITE_CORRUPT', 'database disk image is malformed'))).toBe(false)
  })

  it('tries again until it works, within the budget, and never retries a real error', () => {
    let n = 0
    const slept: number[] = []
    expect(
      retrySync(
        () => {
          if (n++ < 3) throw held('SQLITE_READONLY_RECOVERY')
          return 'ok'
        },
        { sleep: (ms) => slept.push(ms) }
      )
    ).toBe('ok')
    expect(slept).toEqual([25, 50, 100])
    n = 0
    expect(() =>
      retrySync(() => {
        n++
        throw held('SQLITE_CONSTRAINT', 'UNIQUE')
      })
    ).toThrow('UNIQUE')
    expect(n).toBe(1)
    let t = 0
    expect(() =>
      retrySync(
        () => {
          throw held('SQLITE_BUSY')
        },
        { budgetMs: 500, now: () => t, sleep: (ms) => (t += ms) }
      )
    ).toThrow('readonly')
    expect(t).toBeLessThanOrEqual(500)
  })

  it('start-up: an open that fails while the file is held succeeds when it is let go', async () => {
    let n = 0
    const r = await retryAsync(
      async () => {
        if (n++ < 2) throw new Error('Transcript storage is unavailable')
        return 7
      },
      { sleep: async () => undefined }
    )
    expect(r).toBe(7)
  })
})

describe('a connection that rides out other programs', () => {
  let dir: string
  let db: Database.Database
  const kids: ChildProcess[] = []
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sqlite-retry-'))
    db = rideOutOtherPrograms(new Database(join(dir, 'cove.db')))
    db.pragma('journal_mode = WAL')
    db.exec('CREATE TABLE k (n INTEGER PRIMARY KEY, b BLOB)')
  })
  afterEach(() => {
    for (const k of kids) k.kill('SIGKILL')
    kids.length = 0
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('has a busy timeout and retries a statement, a pragma and a whole transaction in place', () => {
    expect(db.pragma('busy_timeout', { simple: true })).toBeGreaterThanOrEqual(5000)
    let fails = 2
    db.function('flaky', () => {
      if (fails-- > 0) throw held('SQLITE_READONLY_RECOVERY')
      return 1
    })
    const ins = db.prepare('INSERT INTO k (n, b) VALUES (?, flaky())')
    expect(ins.run(1).changes).toBe(1)
    fails = 1
    expect(db.prepare('SELECT flaky() AS f').pluck().get()).toBe(1)
    // A transaction is tried again whole (it was rolled back), never a statement inside it.
    fails = 2
    let runs = 0
    const tx = db.transaction(() => {
      runs++
      ins.run(2)
      ins.run(3)
    })
    tx()
    expect(runs).toBe(3)
    expect(db.prepare('SELECT count(*) FROM k').pluck().get()).toBe(3)
    // A real error still throws at once.
    expect(() => ins.run(1)).toThrow(/UNIQUE/)
  })

  it.skipIf(!existsSync(SQLITE))(
    'keeps writing while another process runs sqlite3 .backup and holds a long read',
    async () => {
      const blob = Buffer.alloc(64 * 1024, 1)
      const fill = db.prepare('INSERT INTO k (b) VALUES (?)')
      db.transaction(() => {
        for (let i = 0; i < 400; i++) fill.run(blob)
      })()
      // A long read transaction from another process, held for 2.5 s.
      const reader = spawn(SQLITE, [join(dir, 'cove.db')], { stdio: ['pipe', 'ignore', 'pipe'] })
      kids.push(reader)
      reader.stdin!.write('BEGIN; SELECT count(*) FROM k;\n')
      // And the incident's command, on the same file, at the same time.
      const backup = spawn(SQLITE, [join(dir, 'cove.db'), `.backup ${join(dir, 'copy.db')}`], {
        stdio: 'ignore'
      })
      kids.push(backup)
      const backupDone = new Promise<number | null>((r) => backup.on('exit', r))
      const write = db.prepare('INSERT INTO k (b) VALUES (?)')
      let writes = 0
      const errors: string[] = []
      const until = Date.now() + 2500
      while (Date.now() < until) {
        try {
          write.run(Buffer.from(String(writes)))
          writes++
        } catch (e) {
          errors.push((e as Error).message)
        }
        await new Promise((r) => setTimeout(r, 10))
      }
      reader.stdin!.end('COMMIT;\n')
      expect(errors).toEqual([])
      expect(writes).toBeGreaterThan(50)
      // The backup finishes once the writes stop (it restarts while another process writes).
      expect(await backupDone).toBe(0)
      const copy = new Database(join(dir, 'copy.db'), { readonly: true })
      expect(copy.prepare('SELECT count(*) FROM k').pluck().get()).toBeGreaterThanOrEqual(400)
      copy.close()
      // And the app's connection still writes afterwards.
      expect(write.run(Buffer.from('after')).changes).toBe(1)
    },
    20_000
  )
})
