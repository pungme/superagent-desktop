import type Database from 'better-sqlite3'
import { FAV_AUTO, FAV_HAND, FAV_NONE, pruneBefore, sweepWindow } from '../shared/favorites'

/**
 * Favorites in the database (rules: shared/favorites.ts). Three columns on
 * `chats`: `favorite` (none / hand / auto), `favoriteAt` (starred, or for an
 * auto one the last time you worked in it: what "untouched" is measured from),
 * `favoriteOff` (you took it out by hand: the sweep leaves it alone). Plain
 * functions over a handle, no Electron, so the tests run them on a real SQLite.
 */
type Db = Database.Database

export const LAST_SWEEP_KEY = 'favorites.lastSweepDay'

export function ensureFavoriteColumns(db: Db): void {
  const cols = db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]
  if (cols.length === 0) return
  for (const [col, def] of [
    ['favorite', 'INTEGER NOT NULL DEFAULT 0'],
    ['favoriteAt', 'INTEGER'],
    ['favoriteOff', 'INTEGER NOT NULL DEFAULT 0']
  ] as const)
    if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE chats ADD COLUMN ${col} ${def}`)
}

/** The star, by hand. Taking one out by hand keeps the sweep from adding it back. */
export function setFavorite(db: Db, chatId: string, on: boolean, now = Date.now()): void {
  if (on)
    db.prepare('UPDATE chats SET favorite = ?, favoriteAt = ?, favoriteOff = 0 WHERE id = ?').run(
      FAV_HAND,
      now,
      chatId
    )
  else
    db.prepare(
      'UPDATE chats SET favorite = ?, favoriteAt = NULL, favoriteOff = 1 WHERE id = ?'
    ).run(FAV_NONE, chatId)
}

/** All that is kept about it: none / by hand / by itself, since when, and taken out by hand. */
export interface FavoriteRow {
  favorite: number
  favoriteAt: number | null
  favoriteOff: number
}
export function favoriteRow(db: Db, chatId: string): FavoriteRow | null {
  return (
    (db.prepare('SELECT favorite, favoriteAt, favoriteOff FROM chats WHERE id = ?').get(chatId) as
      FavoriteRow | undefined) ?? null
  )
}

/** Exactly as it was: one the sweep added stays the sweep's, and may go or come back by itself as before. */
export function restoreFavorite(db: Db, chatId: string, was: FavoriteRow): void {
  db.prepare('UPDATE chats SET favorite = ?, favoriteAt = ?, favoriteOff = ? WHERE id = ?').run(
    was.favorite,
    was.favoriteAt,
    was.favoriteOff,
    chatId
  )
}

export function isFavorite(db: Db, chatId: string): boolean {
  const row = db.prepare('SELECT favorite FROM chats WHERE id = ?').get(chatId) as
    { favorite: number } | undefined
  return Boolean(row?.favorite)
}

/**
 * The chats the person wrote in between `from` and `to`, with the time of their
 * last message there. Only chats that live under Projects & Chats: a Conductor's
 * Main and its agents have their own section, and their "user" messages are
 * mostly the Conductor's briefs. Notices and nudges (`source`, or the
 * `[Superagent]` / `[Conductor]` prefix of older ones) are not the person.
 *
 * Driven from `chats` so each chat is one index range on chat_events (its
 * primary key starts with chatId): 40 ms on a real 830 MB store, where a scan of
 * every event by time took 1.8 s.
 */
export function workedIn(db: Db, from: number, to: number): { chatId: string; at: number }[] {
  return db
    .prepare(
      `SELECT id AS chatId, at FROM (
           SELECT c.id,
             (SELECT MAX(e.ts) FROM chat_events e
               WHERE e.chatId = c.id AND e.kind = 'user' AND e.ts >= @from AND e.ts < @to
                 AND json_extract(e.data, '$.source') IS NULL
                 AND COALESCE(json_extract(e.data, '$.text'), '') NOT LIKE '[Superagent]%'
                 AND COALESCE(json_extract(e.data, '$.text'), '') NOT LIKE '[Conductor]%') AS at
           FROM chats c
           WHERE c.conductorParentId IS NULL
             AND COALESCE(c.incognito, 0) = 0
             AND c.id NOT IN (SELECT conductorChatId FROM workspaces WHERE conductorChatId IS NOT NULL)
         ) WHERE at IS NOT NULL`
    )
    .all({ from, to }) as { chatId: string; at: number }[]
}

export interface SweepResult {
  added: string[]
  touched: string[]
  removed: string[]
  /** The day this sweep covered up to (store it as the last sweep day); null when it only pruned. */
  sweptDay: number | null
}

/**
 * Once a day: add the chats worked in since the last sweep, bring the ones
 * already there up to date, then drop auto favorites untouched for `keepDays`.
 * With adding off (the default) every auto favorite goes: only stars stay.
 * Safe to call any number of times: adding happens once per day, pruning each
 * time (so a shorter setting takes effect at once).
 */
export function sweepFavorites(
  db: Db,
  opts: { now: number; lastSweepDay: number | null; auto: boolean; keepDays: number }
): SweepResult {
  const out: SweepResult = { added: [], touched: [], removed: [], sweptDay: null }
  const win = opts.auto ? sweepWindow(opts.now, opts.lastSweepDay, opts.keepDays) : null
  db.transaction(() => {
    if (win) {
      const state = db.prepare('SELECT favorite, favoriteAt, favoriteOff FROM chats WHERE id = ?')
      const add = db.prepare('UPDATE chats SET favorite = ?, favoriteAt = ? WHERE id = ?')
      const touch = db.prepare('UPDATE chats SET favoriteAt = ? WHERE id = ?')
      for (const { chatId, at } of workedIn(db, win.from, win.to)) {
        const s = state.get(chatId) as
          { favorite: number; favoriteAt: number | null; favoriteOff: number } | undefined
        if (!s || s.favoriteOff) continue
        if (s.favorite === FAV_NONE) {
          add.run(FAV_AUTO, at, chatId)
          out.added.push(chatId)
        } else if (s.favorite === FAV_AUTO && (s.favoriteAt ?? 0) < at) {
          touch.run(at, chatId)
          out.touched.push(chatId)
        }
      }
      out.sweptDay = win.to
    }
    // Off: the ones it added go too (they were never the person's). On: the untouched ones.
    const before = opts.auto ? pruneBefore(opts.now, opts.keepDays) : Number.MAX_SAFE_INTEGER
    if (before != null) {
      const gone = db
        .prepare('SELECT id FROM chats WHERE favorite = ? AND COALESCE(favoriteAt, 0) < ?')
        .all(FAV_AUTO, before) as { id: string }[]
      const drop = db.prepare('UPDATE chats SET favorite = ?, favoriteAt = NULL WHERE id = ?')
      for (const { id } of gone) {
        drop.run(FAV_NONE, id)
        out.removed.push(id)
      }
    }
  })()
  return out
}
