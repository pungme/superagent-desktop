import { randomUUID } from 'crypto'
import type Database from 'better-sqlite3'
import { BrowserWindow, ipcMain } from 'electron'
import {
  CLEAR_RANGES,
  MAX_FOLDER,
  MAX_TITLE,
  clearSince,
  dayEnd,
  dayStart,
  savedAddress,
  savedTitle,
  type Bookmark,
  type BookmarkFolder,
  type Bookmarks,
  type VisitRow
} from '../shared/browser-library'
import { desktopState } from './desktop'
import { agentActing } from './self-guard'
import { namesIncognito } from './incognito-ids'
import { isId, isOneOf, speaksFor, type Caller } from './pane-caller'
import { broadcastToWindows } from './util'

/**
 * The person's browsing history and bookmarks. `history` has one row per address with how often and when last
 * (suggestions, the new tab's list); `history_visits` has each visit, for the days and for clearing a time.
 *
 * No agent tool reads or writes either, and a data copy (data-copy.ts) goes out without them. An incognito
 * chat writes nothing here: `mayKeep` is asked on every write that comes from a page.
 */
type Db = Database.Database

/** In one piece, so a start that is cut short leaves nothing half done for the next one to take as finished. */
export function ensureBrowserLibrary(db: Db): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS history_visits (
        id INTEGER PRIMARY KEY,
        url TEXT NOT NULL,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_history_visits_at ON history_visits(at);
      CREATE INDEX IF NOT EXISTS idx_history_visits_url ON history_visits(url);
      CREATE TABLE IF NOT EXISTS bookmarks (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        folderId TEXT,
        createdAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bookmark_folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        createdAt INTEGER NOT NULL
      );
    `)
    takeOver(db)
  })()
}

/**
 * What an older version wrote, at every start (one can run in between): it keeps only each page's last visit, and
 * addresses with a user name, a password or a sign-in in them.
 */
function takeOver(db: Db): void {
  const suspect = db
    .prepare(
      `SELECT url, title, visitCount, lastVisit FROM history
       WHERE url LIKE '%://%@%' OR url LIKE '%access\\_token=%' ESCAPE '\\' OR url LIKE '%id\\_token=%' ESCAPE '\\'
         OR (url LIKE '%google.%' AND url LIKE '%\\%%40%' ESCAPE '\\')`
    )
    .all() as { url: string; title: string | null; visitCount: number; lastVisit: number }[]
  for (const h of suspect) {
    const url = savedAddress(h.url)
    if (url === h.url) continue
    db.prepare('DELETE FROM history WHERE url = ?').run(h.url)
    if (!url) {
      db.prepare('DELETE FROM history_visits WHERE url = ?').run(h.url)
      continue
    }
    db.prepare('UPDATE history_visits SET url = ? WHERE url = ?').run(url, h.url)
    db.prepare(
      `INSERT INTO history (url, title, visitCount, lastVisit) VALUES (?, ?, ?, ?)
       ON CONFLICT(url) DO UPDATE SET visitCount = visitCount + excluded.visitCount,
         lastVisit = MAX(lastVisit, excluded.lastVisit)`
    ).run(url, h.title && savedTitle(h.url, h.title), h.visitCount, h.lastVisit)
  }
  db.exec(`INSERT INTO history_visits (url, at) SELECT url, lastVisit FROM history h
    WHERE NOT EXISTS (SELECT 1 FROM history_visits v WHERE v.url = h.url AND v.at >= h.lastVisit) ORDER BY lastVisit`)
}

const PRIVATE_TABS = 'browser.privateTabs'
function privateTabs(db: Db): string[] {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(PRIVATE_TABS) as { value: string } | undefined
  const list: unknown = row ? JSON.parse(row.value) : []
  return Array.isArray(list) ? list.filter(isId) : []
}
/**
 * A tab of the Computer's browser that an incognito chat's agent works in: nothing from it is saved from now on,
 * also after a restart, until it is closed (a new tab has a new id).
 */
export function keepTabPrivate(db: Db, id: string): void {
  const list = privateTabs(db)
  if (!list.includes(id)) setPrivateTabs(db, [...list, id])
}
/** Those tabs are closed: their ids never come back. */
export function forgetTabs(db: Db, ids: string[]): void {
  const list = privateTabs(db)
  const left = list.filter((id) => !ids.includes(id))
  if (left.length !== list.length) setPrivateTabs(db, left)
}
function setPrivateTabs(db: Db, ids: string[]): void {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    PRIVATE_TABS,
    JSON.stringify(ids)
  )
}

/**
 * May this page's address be written down? Only a page known to be the person's: a chat that is there and not
 * incognito, a project, or an open tab of the Computer's browser no incognito chat worked in. An id nobody knows, a
 * chat just deleted (its page can still speak a moment later) or a store that cannot be asked: no.
 */
export function mayKeep(db: Db, paneId: unknown): boolean {
  if (!isId(paneId)) return false
  // Known also after the chat was deleted, and whatever its row says.
  if (namesIncognito(paneId)) return false
  const [scope, chat] = paneId.split('::')
  try {
    if (!scope) return false
    if (paneId.includes('::')) {
      const row = db.prepare('SELECT incognito FROM chats WHERE id = ?').get(chat) as { incognito: number } | undefined
      return !!row && row.incognito !== 1
    }
    if (desktopState().tabs.some((t) => t.id === scope)) return !privateTabs(db).includes(scope)
    // The Computer has no page of its own, only its tabs.
    return scope !== '__desktop_chat__' && !!db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(scope)
  } catch {
    return false
  }
}

/** The page a project opens with next time: a page of that project's own, and never an incognito chat's. */
export const mayStartWith = (db: Db, workspaceId: string, paneId: unknown): boolean =>
  mayKeep(db, paneId) && (paneId as string).split('::')[0] === workspaceId

/**
 * A page says where it is. `visited`: it just got there; otherwise only its title changed, which must not count
 * again, nor bring back a page the person removed.
 */
export function recordPage(
  db: Db,
  p: { url: unknown; title: unknown; at: number; paneId: unknown; visited: boolean }
): void {
  const url = savedAddress(p.url)
  if (!url || !mayKeep(db, p.paneId)) return
  const title = typeof p.title === 'string' ? savedTitle(p.url as string, p.title) : ''
  if (!p.visited) {
    if (title) db.prepare('UPDATE history SET title = ? WHERE url = ?').run(title, url)
    return
  }
  db.transaction(() => {
    db.prepare(
      `INSERT INTO history (url, title, visitCount, lastVisit) VALUES (?, ?, 1, ?)
       ON CONFLICT(url) DO UPDATE SET
         visitCount = visitCount + 1,
         lastVisit = excluded.lastVisit,
         title = COALESCE(NULLIF(excluded.title, ''), title)`
    ).run(url, title, p.at)
    db.prepare('INSERT INTO history_visits (url, at) VALUES (?, ?)').run(url, p.at)
  })()
}

/** What is typed, anywhere in the text; % and _ are the person's own characters. */
const anywhere = (q: string): string => `%${q.trim().replace(/[\\%_]/g, '\\$&')}%`

const PAGE = 200
/** Visits, newest first, `before` the last one shown. */
export function visits(db: Db, query = '', before?: { at: number; id: number }): VisitRow[] {
  const q = anywhere(query)
  return db
    .prepare(
      `SELECT v.id, v.url, v.at, COALESCE(h.title, '') AS title
       FROM history_visits v LEFT JOIN history h ON h.url = v.url
       WHERE (v.at < @at OR (v.at = @at AND v.id < @id))
         AND (@all OR v.url LIKE @q ESCAPE '\\' OR h.title LIKE @q ESCAPE '\\')
       ORDER BY v.at DESC, v.id DESC LIMIT ${PAGE}`
    )
    .all({
      at: before?.at ?? Number.MAX_SAFE_INTEGER,
      id: before?.id ?? Number.MAX_SAFE_INTEGER,
      all: query.trim() ? 0 : 1,
      q
    }) as VisitRow[]
}

/** The pages opened most, for a new tab and for what is typed in the address bar. */
export function topPages(db: Db, query = '', limit = 6): { url: string; title: string }[] {
  const q = anywhere(query)
  return db
    .prepare(
      `SELECT url, title FROM history WHERE url LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\'
       ORDER BY visitCount DESC, lastVisit DESC LIMIT ?`
    )
    .all(q, q, limit) as { url: string; title: string }[]
}

export const visitsSince = (db: Db, since: number): number =>
  (db.prepare('SELECT COUNT(DISTINCT url) AS n FROM history_visits WHERE at >= ?').get(since) as { n: number }).n

/** Takes the visits in [from, to) out, of one page or of all; a page with none left goes from the suggestions too. */
export function removeVisits(db: Db, from: number, to: number, url?: string): void {
  db.transaction(() => {
    const where = `at >= @from AND at < @to${url === undefined ? '' : ' AND url = @url'}`
    const args = { from, to, ...(url === undefined ? {} : { url }) }
    const gone = db.prepare(`SELECT url, COUNT(*) AS n FROM history_visits WHERE ${where} GROUP BY url`).all(args) as {
      url: string
      n: number
    }[]
    db.prepare(`DELETE FROM history_visits WHERE ${where}`).run(args)
    const left = db.prepare('SELECT COUNT(*) AS n, MAX(at) AS last FROM history_visits WHERE url = ?')
    const drop = db.prepare('DELETE FROM history WHERE url = ?')
    const keep = db.prepare('UPDATE history SET visitCount = MAX(?, visitCount - ?), lastVisit = ? WHERE url = ?')
    for (const g of gone) {
      const l = left.get(g.url) as { n: number; last: number | null }
      if (l.n) keep.run(l.n, g.n, l.last, g.url)
      else drop.run(g.url)
    }
    // A page kept without a visit goes by its last time.
    db.prepare(
      `DELETE FROM history WHERE lastVisit >= @from AND lastVisit < @to${url === undefined ? '' : ' AND url = @url'}
       AND NOT EXISTS (SELECT 1 FROM history_visits v WHERE v.url = history.url)`
    ).run(args)
  })()
}

export function clearHistory(db: Db, since: number): void {
  if (since > 0) return removeVisits(db, since, Number.MAX_SAFE_INTEGER)
  db.transaction(() => {
    db.exec('DELETE FROM history_visits')
    db.exec('DELETE FROM history')
  })()
}

export function allBookmarks(db: Db): Bookmarks {
  return {
    bookmarks: db.prepare('SELECT * FROM bookmarks ORDER BY createdAt DESC, rowid DESC').all() as Bookmark[],
    folders: db.prepare('SELECT id, name FROM bookmark_folders ORDER BY name COLLATE NOCASE').all() as BookmarkFolder[]
  }
}

export function searchBookmarks(db: Db, query: string, limit = 3): { url: string; title: string }[] {
  if (!query.trim()) return []
  const q = anywhere(query)
  return db
    .prepare(
      "SELECT url, title FROM bookmarks WHERE title LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\' ORDER BY createdAt DESC LIMIT ?"
    )
    .all(q, q, limit) as { url: string; title: string }[]
}

/**
 * Adds a page, or changes the bookmark with this id. One bookmark per address: the same page again is the same one.
 * An id that is gone was removed, and a late change does not bring it back; only Undo does (`restore`).
 */
export function saveBookmark(
  db: Db,
  b: { id?: unknown; url: unknown; title: unknown; folderId?: unknown; createdAt?: unknown; restore?: unknown },
  now = Date.now()
): { ok: true; bookmark: Bookmark } | { ok: false; error: string } {
  const url = savedAddress(b.url)
  if (!url) return { ok: false, error: 'That is not a web address.' }
  const title = (typeof b.title === 'string' ? savedTitle(b.url as string, b.title).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) : '') || url
  const folderId =
    isId(b.folderId) && db.prepare('SELECT 1 FROM bookmark_folders WHERE id = ?').get(b.folderId) ? b.folderId : null
  const get = (sql: string, v: string): Bookmark | undefined => db.prepare(sql).get(v) as Bookmark | undefined
  const same = get('SELECT * FROM bookmarks WHERE url = ?', url)
  const old = isId(b.id) ? get('SELECT * FROM bookmarks WHERE id = ?', b.id) : same
  if (isId(b.id) && !old && b.restore !== true) return { ok: false, error: 'That bookmark was removed.' }
  if (same && old && same.id !== old.id) return { ok: false, error: 'You already have a bookmark for that address.' }
  const bookmark: Bookmark = {
    id: old?.id ?? (isId(b.id) ? b.id : randomUUID()),
    url,
    title,
    folderId,
    // Its own when an undo brings it back.
    createdAt: old?.createdAt ?? (typeof b.createdAt === 'number' && b.createdAt < now ? b.createdAt : now)
  }
  db.prepare(
    `INSERT INTO bookmarks (id, url, title, folderId, createdAt) VALUES (@id, @url, @title, @folderId, @createdAt)
     ON CONFLICT(id) DO UPDATE SET url = excluded.url, title = excluded.title, folderId = excluded.folderId`
  ).run(bookmark)
  return { ok: true, bookmark }
}

export const removeBookmark = (db: Db, id: string): void =>
  void db.prepare('DELETE FROM bookmarks WHERE id = ?').run(id)

/** A new folder, or a new name for one. A name that is taken gives that folder. */
export function saveFolder(db: Db, name: unknown, id?: unknown, now = Date.now()): BookmarkFolder | null {
  const n = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, MAX_FOLDER) : ''
  if (!n) return null
  const taken = db.prepare('SELECT id, name FROM bookmark_folders WHERE name = ? COLLATE NOCASE').get(n) as
    BookmarkFolder | undefined
  if (isId(id)) {
    if (taken && taken.id !== id) return null
    return db.prepare('UPDATE bookmark_folders SET name = ? WHERE id = ?').run(n, id).changes ? { id, name: n } : null
  }
  if (taken) return taken
  const folder = { id: randomUUID(), name: n }
  db.prepare('INSERT INTO bookmark_folders (id, name, createdAt) VALUES (?, ?, ?)').run(folder.id, n, now)
  return folder
}

/** The folder goes; its bookmarks stay, outside any folder. */
export function removeFolder(db: Db, id: string): void {
  db.transaction(() => {
    db.prepare('UPDATE bookmarks SET folderId = NULL WHERE folderId = ?').run(id)
    db.prepare('DELETE FROM bookmark_folders WHERE id = ?').run(id)
  })()
}

export function registerBrowserLibraryIpc(getDb: () => Db): void {
  /** Only the app's own window, its main frame: no page, frame or pop-up. */
  const ours = (e: Caller): boolean => speaksFor(e, BrowserWindow.fromWebContents(e.sender))
  const changed = (): void => broadcastToWindows('browser-library:changed', null)
  const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 1000) : '')

  ipcMain.on('history:record', (e, url: unknown, title: unknown, at: unknown, paneId: unknown, visited: unknown) => {
    if (ours(e) && isTime(at)) recordPage(getDb(), { url, title, at, paneId, visited: visited === true })
  })
  // What an agent types in the address bar is matched with nothing the person visited or kept: it could read the
  // answer there. (All of them, for '', is the new tab's list: that one is covered, see Unseen.)
  const agents = (query: unknown): boolean => text(query) !== '' && agentActing()
  ipcMain.handle('history:search', (e, query: unknown) =>
    ours(e) && !agents(query) ? topPages(getDb(), text(query)) : []
  )
  ipcMain.on('browser-library:private-tab', (e, id: unknown) => {
    if (ours(e) && isId(id)) keepTabPrivate(getDb(), id)
  })
  ipcMain.on('browser-library:tabs-closed', (e, ids: unknown) => {
    if (ours(e) && Array.isArray(ids)) forgetTabs(getDb(), ids.filter(isId))
  })
  ipcMain.handle('browser-library:visits', (e, query: unknown, before: unknown) => {
    if (!ours(e)) return []
    const b = before as { at?: unknown; id?: unknown } | undefined
    return visits(getDb(), text(query), b && isTime(b.at) && isTime(b.id) ? { at: b.at, id: b.id } : undefined)
  })
  ipcMain.handle('browser-library:remove-visit', (e, url: unknown, at: unknown) => {
    if (!ours(e) || typeof url !== 'string' || !isTime(at)) return
    removeVisits(getDb(), dayStart(at), dayEnd(at), url)
    changed()
  })
  const RANGES = CLEAR_RANGES.map((r) => r.id)
  ipcMain.handle('browser-library:count', (e, range: unknown) =>
    ours(e) && isOneOf(RANGES, range) ? visitsSince(getDb(), clearSince(range)) : 0
  )
  ipcMain.handle('browser-library:clear', (e, range: unknown) => {
    if (!ours(e) || !isOneOf(RANGES, range)) return
    clearHistory(getDb(), clearSince(range))
    changed()
  })

  ipcMain.handle('browser-library:bookmarks', (e): Bookmarks =>
    ours(e) ? allBookmarks(getDb()) : { bookmarks: [], folders: [] }
  )
  ipcMain.handle('browser-library:search-bookmarks', (e, query: unknown) =>
    ours(e) && !agents(query) ? searchBookmarks(getDb(), text(query)) : []
  )
  ipcMain.handle('browser-library:may-keep', (e, paneId: unknown) => ours(e) && mayKeep(getDb(), paneId))
  ipcMain.handle('browser-library:save-bookmark', (e, b: unknown, paneId: unknown) => {
    if (!ours(e) || !b || typeof b !== 'object') return { ok: false, error: 'Not saved.' }
    // `null`: the panel opened where no page is. A page's own id is looked at.
    if (paneId !== null && !mayKeep(getDb(), paneId))
      return { ok: false, error: 'Incognito chats save no bookmarks.' }
    const r = saveBookmark(getDb(), b as Parameters<typeof saveBookmark>[1])
    if (r.ok) changed()
    return r
  })
  ipcMain.handle('browser-library:remove-bookmark', (e, id: unknown) => {
    if (!ours(e) || !isId(id)) return
    removeBookmark(getDb(), id)
    changed()
  })
  ipcMain.handle('browser-library:save-folder', (e, name: unknown, id: unknown) => {
    if (!ours(e)) return null
    const f = saveFolder(getDb(), name, id)
    if (f) changed()
    return f
  })
  ipcMain.handle('browser-library:remove-folder', (e, id: unknown) => {
    if (!ours(e) || !isId(id)) return
    removeFolder(getDb(), id)
    changed()
  })
}
