import { describe, it, expect, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import {
  ensureFavoriteColumns,
  isFavorite,
  setFavorite,
  sweepFavorites,
  workedIn
} from './favorites'
import {
  FAV_AUTO,
  FAV_HAND,
  FAV_NONE,
  daysBefore,
  dayStart,
  favAutoOn,
  favKeepDays,
  pruneBefore,
  sweepWindow
} from '../shared/favorites'

/**
 * Favorites: the daily sweep adds the chats the person wrote in the day before,
 * keeps them while they are worked in, drops them once untouched for the set
 * days, and never brings back one taken out by hand. Run on a real SQLite.
 */
let db: Database.Database
let seq = 0

// Wednesday 2 December 2026, 15:00 local.
const NOW = new Date(2026, 11, 2, 15, 0).getTime()
const TODAY = dayStart(NOW)
const at = (daysAgo: number, hour = 12): number => {
  const d = new Date(TODAY)
  d.setDate(d.getDate() - daysAgo)
  d.setHours(hour)
  return d.getTime()
}

function chat(
  id: string,
  extra: Partial<{ conductorParentId: string; incognito: number }> = {}
): void {
  db.prepare(
    'INSERT INTO chats (id, workspaceId, conductorParentId, incognito) VALUES (?, ?, ?, ?)'
  ).run(id, 'ws1', extra.conductorParentId ?? null, extra.incognito ?? 0)
}
function said(chatId: string, ts: number, data: Record<string, unknown> = {}): void {
  db.prepare('INSERT INTO chat_events (chatId, seq, ts, kind, data) VALUES (?, ?, ?, ?, ?)').run(
    chatId,
    ++seq,
    ts,
    'user',
    JSON.stringify({ kind: 'user', id: `u-${seq}`, text: 'hi', from: 'desktop', ...data })
  )
}
function replied(chatId: string, ts: number): void {
  db.prepare('INSERT INTO chat_events (chatId, seq, ts, kind, data) VALUES (?, ?, ?, ?, ?)').run(
    chatId,
    ++seq,
    ts,
    'assistant',
    JSON.stringify({ kind: 'assistant', text: 'ok' })
  )
}
function fav(id: string): { favorite: number; favoriteAt: number | null; favoriteOff: number } {
  return db.prepare('SELECT favorite, favoriteAt, favoriteOff FROM chats WHERE id = ?').get(id) as {
    favorite: number
    favoriteAt: number | null
    favoriteOff: number
  }
}
const sweep = (
  o: Partial<{ now: number; lastSweepDay: number | null; auto: boolean; keepDays: number }> = {}
): ReturnType<typeof sweepFavorites> =>
  sweepFavorites(db, { now: NOW, lastSweepDay: null, auto: true, keepDays: 7, ...o })

beforeEach(() => {
  db = new Database(':memory:')
  db.exec(`
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, conductorChatId TEXT);
    CREATE TABLE chats (id TEXT PRIMARY KEY, workspaceId TEXT, title TEXT, pinned INTEGER NOT NULL DEFAULT 0,
      conductorParentId TEXT, incognito INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE chat_events (chatId TEXT NOT NULL, seq INTEGER NOT NULL, ts INTEGER NOT NULL,
      kind TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (chatId, seq));
  `)
  ensureFavoriteColumns(db)
  db.prepare('INSERT INTO workspaces (id, conductorChatId) VALUES (?, ?)').run('ws1', 'main')
})

describe('the rules', () => {
  it('reads the settings with safe defaults', () => {
    // Off unless turned on: nothing becomes a favorite by itself by default.
    expect(favAutoOn(undefined)).toBe(false)
    expect(favAutoOn(null)).toBe(false)
    expect(favAutoOn('')).toBe(false)
    expect(favAutoOn('0')).toBe(false)
    expect(favAutoOn('1')).toBe(true)
    expect(favKeepDays(undefined)).toBe(7)
    expect(favKeepDays('14')).toBe(14)
    expect(favKeepDays('0')).toBe(0)
    expect(favKeepDays('5')).toBe(7)
    expect(favKeepDays('')).toBe(7)
  })

  it('looks at yesterday the first time, then from the last sweep, never today', () => {
    expect(sweepWindow(NOW, null, 7)).toEqual({ from: daysBefore(TODAY, 1), to: TODAY })
    expect(sweepWindow(NOW, daysBefore(TODAY, 3), 7)).toEqual({
      from: daysBefore(TODAY, 3),
      to: TODAY
    })
    expect(sweepWindow(NOW, TODAY, 7)).toBeNull()
    // Away for three weeks: no further back than an added chat would be kept.
    expect(sweepWindow(NOW, daysBefore(TODAY, 21), 7)?.from).toBe(daysBefore(TODAY, 7))
    expect(sweepWindow(NOW, daysBefore(TODAY, 90), 0)?.from).toBe(daysBefore(TODAY, 30))
    expect(pruneBefore(NOW, 0)).toBeNull()
  })

  it('counts calendar days across a clock change', () => {
    // 29 March 2026: Europe's clocks go forward; a day is still a day.
    const d = new Date(2026, 2, 30, 0, 0).getTime()
    expect(new Date(daysBefore(d, 1)).getDate()).toBe(29)
    expect(new Date(daysBefore(d, 1)).getHours()).toBe(0)
  })
})

describe('worked in', () => {
  it('only counts the person, only chats under Projects & Chats', () => {
    chat('mine')
    chat('notice')
    chat('nudged')
    chat('worker', { conductorParentId: 'main' })
    chat('main')
    chat('secret', { incognito: 1 })
    chat('quiet')
    said('mine', at(1))
    said('notice', at(1), { source: 'superagent', text: '[Superagent] Finished: #12' })
    said('nudged', at(1), { text: '[Conductor] Continue from where you stopped' })
    said('worker', at(1))
    said('main', at(1))
    said('secret', at(1))
    replied('quiet', at(1))
    expect(workedIn(db, daysBefore(TODAY, 1), TODAY).map((r) => r.chatId)).toEqual(['mine'])
  })
})

describe('the daily sweep', () => {
  it('adds yesterday’s chats once, not today’s, and only once a day', () => {
    chat('a')
    chat('b')
    chat('c')
    said('a', at(1, 9))
    said('a', at(1, 18))
    said('b', at(0, 10)) // today: tomorrow's sweep
    said('c', at(3)) // before the first sweep's window
    const r = sweep()
    expect(r.added).toEqual(['a'])
    expect(r.sweptDay).toBe(TODAY)
    expect(fav('a')).toMatchObject({ favorite: FAV_AUTO, favoriteAt: at(1, 18) })
    expect(fav('b').favorite).toBe(0)
    expect(sweep({ lastSweepDay: TODAY }).sweptDay).toBeNull()
    // Next morning, b comes in.
    const tomorrow = new Date(NOW)
    tomorrow.setDate(tomorrow.getDate() + 1)
    expect(sweep({ now: tomorrow.getTime(), lastSweepDay: TODAY }).added).toEqual(['b'])
  })

  it('keeps one you work in, drops one untouched for the set days', () => {
    chat('busy')
    chat('stale')
    said('busy', at(9))
    said('stale', at(9))
    sweep({ now: at(8, 15), lastSweepDay: null })
    expect(fav('busy').favorite).toBe(FAV_AUTO)
    expect(fav('stale').favorite).toBe(FAV_AUTO)
    said('busy', at(1))
    const r = sweep({ lastSweepDay: dayStart(at(8)) })
    expect(r.touched).toEqual(['busy'])
    expect(r.removed).toEqual(['stale'])
    expect(fav('busy')).toMatchObject({ favorite: FAV_AUTO, favoriteAt: at(1) })
    expect(fav('stale').favorite).toBe(0)
    // Dropped by the sweep is not "taken out by hand": work in it and it comes back.
    expect(fav('stale').favoriteOff).toBe(0)
  })

  it('never brings back one taken out by hand, until it is starred again', () => {
    chat('a')
    said('a', at(1))
    sweep()
    setFavorite(db, 'a', false, NOW)
    expect(fav('a')).toMatchObject({ favorite: 0, favoriteOff: 1 })
    said('a', at(0, 16))
    const tomorrow = new Date(NOW)
    tomorrow.setDate(tomorrow.getDate() + 1)
    expect(sweep({ now: tomorrow.getTime(), lastSweepDay: TODAY }).added).toEqual([])
    setFavorite(db, 'a', true, NOW)
    expect(fav('a')).toMatchObject({ favorite: FAV_HAND, favoriteAt: NOW, favoriteOff: 0 })
    expect(isFavorite(db, 'a')).toBe(true)
  })

  it('never removes a starred chat, however old', () => {
    chat('starred')
    setFavorite(db, 'starred', true, at(60))
    expect(sweep({ keepDays: 3 }).removed).toEqual([])
    expect(fav('starred').favorite).toBe(FAV_HAND)
  })

  it('off: adds nothing and clears every added one, stars stay', () => {
    chat('a')
    chat('b')
    chat('c')
    said('a', at(1))
    setFavorite(db, 'c', true, at(60))
    db.prepare('UPDATE chats SET favorite = ?, favoriteAt = ? WHERE id = ?').run(
      FAV_AUTO,
      at(1),
      'b'
    )
    const res = sweep({ auto: false, keepDays: 0 })
    expect(res.added).toEqual([])
    expect(res.removed).toEqual(['b'])
    expect(fav('b').favorite).toBe(FAV_NONE)
    // Not "taken out by hand": turning adding on later may add it again.
    expect(fav('b').favoriteOff).toBe(0)
    expect(fav('c').favorite).toBe(FAV_HAND)
  })

  it('on with Never: keeps added ones', () => {
    chat('b')
    db.prepare('UPDATE chats SET favorite = ?, favoriteAt = ? WHERE id = ?').run(
      FAV_AUTO,
      at(40),
      'b'
    )
    expect(sweep({ keepDays: 0 }).removed).toEqual([])
    expect(sweep({ keepDays: 30 }).removed).toEqual(['b'])
  })

  it('holds with hundreds of chats', () => {
    for (let i = 0; i < 400; i++) {
      chat(`c${i}`)
      if (i % 3 === 0) said(`c${i}`, at(1, 8 + (i % 10)))
      replied(`c${i}`, at(1))
    }
    const t = performance.now()
    const r = sweep()
    expect(performance.now() - t).toBeLessThan(500)
    expect(r.added).toHaveLength(134)
  })
})
