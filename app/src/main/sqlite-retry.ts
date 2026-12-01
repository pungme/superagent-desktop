import type Database from 'better-sqlite3'

/**
 * Riding out another program on the app's own SQLite files (a `sqlite3 .backup`, a long read, a
 * copy tool, Spotlight): those show up as SQLITE_BUSY* (a lock held) or SQLITE_READONLY* (the WAL
 * index being rebuilt or unwritable for a moment, the file swapped), and used to end the app with
 * "could not open its data". At start-up the open is tried again for a few seconds; while it runs a
 * failing statement is tried again in place for a moment instead of throwing. No Electron.
 */

const TRANSIENT_CODES = new Set([
  'SQLITE_BUSY',
  'SQLITE_BUSY_RECOVERY',
  'SQLITE_BUSY_SNAPSHOT',
  'SQLITE_BUSY_TIMEOUT',
  'SQLITE_LOCKED',
  'SQLITE_LOCKED_SHAREDCACHE',
  'SQLITE_READONLY',
  'SQLITE_READONLY_RECOVERY',
  'SQLITE_READONLY_CANTINIT',
  'SQLITE_READONLY_CANTLOCK',
  'SQLITE_READONLY_DBMOVED',
  'SQLITE_READONLY_ROLLBACK',
  'SQLITE_PROTOCOL'
])
const TRANSIENT_TEXT =
  /database is locked|database table is locked|readonly database|locking protocol|Transcript storage is unavailable|Transcript worker stopped/i

/** Another program holding the file, most likely: worth trying again. */
export function isHeldByAnother(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null
  if (e && typeof e.code === 'string' && TRANSIENT_CODES.has(e.code)) return true
  return TRANSIENT_TEXT.test(String(e?.message ?? err ?? ''))
}

/** Waits between tries, ms: quick at first, then a few hundred. */
export const BACKOFF = [25, 50, 100, 200, 400, 800, 1000]
const delay = (i: number): number => BACKOFF[Math.min(i, BACKOFF.length - 1)]

const sleeper = new Int32Array(new SharedArrayBuffer(4))
/** A real pause on a thread that has nothing else to do while the statement waits anyway. */
export function sleepSync(ms: number): void {
  Atomics.wait(sleeper, 0, 0, ms)
}

export interface RetryOpts {
  /** Give up after this long (ms). */
  budgetMs?: number
  now?: () => number
  sleep?: (ms: number) => void
  onRetry?: (err: unknown, attempt: number) => void
  /** Also required for a retry, with how long the failed try took (ms). */
  retryIf?: (err: unknown, tookMs: number) => boolean
}

/** Run `fn`, trying again while it fails with a lock / read-only error, up to `budgetMs`. */
export function retrySync<T>(fn: () => T, opts: RetryOpts = {}): T {
  const { budgetMs = 2000, now = Date.now, sleep = sleepSync, onRetry, retryIf } = opts
  const start = now()
  for (let i = 0; ; i++) {
    const t0 = now()
    try {
      return fn()
    } catch (err) {
      if (!isHeldByAnother(err) || now() - start + delay(i) > budgetMs) throw err
      if (retryIf && !retryIf(err, now() - t0)) throw err
      onRetry?.(err, i + 1)
      sleep(delay(i))
    }
  }
}

/** The same, for work that may wait without holding the thread (start-up). */
export async function retryAsync<T>(
  fn: () => T | Promise<T>,
  opts: Omit<RetryOpts, 'sleep'> & { sleep?: (ms: number) => Promise<void> } = {}
): Promise<T> {
  const {
    budgetMs = 8000,
    now = Date.now,
    sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    onRetry
  } = opts
  const start = now()
  for (let i = 0; ; i++) {
    try {
      return await fn()
    } catch (err) {
      if (!isHeldByAnother(err) || now() - start + delay(i) > budgetMs) throw err
      onRetry?.(err, i + 1)
      await sleep(delay(i))
    }
  }
}

const HARDENED = Symbol('sqlite-retry')

/**
 * Make one connection ride out another program: a busy timeout (better-sqlite3's 5 s, set again in
 * case it was opened with less), and every statement, exec, pragma and transaction tried again in
 * place for up to `budgetMs` when it fails with a lock or read-only error. Inside a transaction
 * nothing is retried on its own: the error goes up to the transaction, which is tried again whole
 * (better-sqlite3 has already rolled it back). `iterate` is not wrapped (a half-read iterator cannot
 * be replayed). Returns the same connection.
 */
export function rideOutOtherPrograms(
  db: Database.Database,
  opts: { budgetMs?: number; busyTimeoutMs?: number; log?: (line: string) => void } = {}
): Database.Database {
  const anyDb = db as unknown as Record<PropertyKey, unknown>
  if (anyDb[HARDENED]) return db
  anyDb[HARDENED] = true
  const { budgetMs = 2000, busyTimeoutMs = 5000, log } = opts
  try {
    if ((db.pragma('busy_timeout', { simple: true }) as number) < busyTimeoutMs)
      db.pragma(`busy_timeout = ${busyTimeoutMs}`)
  } catch {
    // a closed or odd connection: leave it as it is
  }
  let logged = 0
  const retry = <T>(fn: () => T): T =>
    db.inTransaction
      ? fn()
      : retrySync(fn, {
          budgetMs,
          // A plain SQLITE_BUSY after the busy timeout already waited: waiting more only freezes longer.
          retryIf: (err, took) =>
            !(
              /^SQLITE_BUSY(_TIMEOUT)?$/.test(String((err as { code?: unknown })?.code)) &&
              took >= 1000
            ),
          onRetry: (err, n) => {
            if (log && n === 1 && logged++ < 20)
              log(`sqlite ${db.name}: ${(err as Error)?.message ?? err}; trying again`)
          }
        })

  const wrapStatement = (st: Database.Statement): Database.Statement => {
    const s = st as unknown as Record<string, (...a: unknown[]) => unknown>
    for (const m of ['run', 'get', 'all'] as const) {
      const orig = s[m].bind(st)
      s[m] = (...a: unknown[]) => retry(() => orig(...a))
    }
    return st
  }
  const prepare = db.prepare.bind(db)
  anyDb.prepare = (sql: string) => wrapStatement(retry(() => prepare(sql)))
  const exec = db.exec.bind(db)
  anyDb.exec = (sql: string) => retry(() => exec(sql))
  const pragma = db.pragma.bind(db) as (...a: unknown[]) => unknown
  anyDb.pragma = (...a: unknown[]) => retry(() => pragma(...a))
  const transaction = db.transaction.bind(db)
  anyDb.transaction = (fn: (...a: unknown[]) => unknown) => {
    const t = transaction(fn) as unknown as Record<string, (...a: unknown[]) => unknown>
    type Fn = (...a: unknown[]) => unknown
    const wrap =
      (f: Fn): Fn =>
      (...a: unknown[]): unknown =>
        retry(() => f(...a))
    const out = wrap(t as unknown as (...a: unknown[]) => unknown) as unknown as Record<
      string,
      unknown
    >
    for (const k of ['deferred', 'immediate', 'exclusive'] as const) out[k] = wrap(t[k])
    out.default = out
    return out
  }
  return db
}
