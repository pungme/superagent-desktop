import type Database from 'better-sqlite3'
import { bareKept, bareSaved, bareSearch, bareText } from '../shared/bare-address'

/** An address with a login, or a Google search for one (its @ as %40, or %2540 inside another address). */
const maybe = (column: string): string =>
  `(${column} LIKE '%://%@%' OR (${column} LIKE '%google.%' AND (${column} LIKE '%!%40%' ESCAPE '!' OR ${column} LIKE '%!%2540%' ESCAPE '!')))`

/**
 * Addresses saved before the name and password were taken out of them lose exactly that: no row
 * goes, and counts, dates and everything else stay. Returns how many rows changed.
 *
 * History keeps an address once. Where the page is there already without the password, the row
 * gets an empty "#", which opens the same page, rather than being removed or merged.
 */
export function stripStoredPasswords(db: Database.Database): number {
  const has = (table: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
  let changed = 0
  const kept = db.pragma('secure_delete', { simple: true })
  // The old text is overwritten in the file, not only let go of.
  db.pragma('secure_delete = ON')
  try {
    db.transaction(() => {
      if (has('history')) {
        const taken = db.prepare('SELECT 1 FROM history WHERE url = ?')
        const put = db.prepare('UPDATE history SET url = ?, title = ? WHERE url = ?')
        const rows = db
          .prepare(`SELECT url, title FROM history WHERE ${maybe('url')} OR title LIKE '%://%@%' ORDER BY rowid`)
          .all() as { url: string; title: string | null }[]
        for (const { url, title } of rows) {
          let bare = bareKept(url)
          // The title of a search is the words searched for.
          const searched = bare !== url && /google\./.test(url)
          const name = title && (searched ? bareSearch(title) : bareText(title))
          if (bare === url && name === title) continue
          if (bare !== url) while (taken.get(bare)) bare += '#'
          put.run(bare, name, url)
          changed++
        }
      }
      if (has('workspaces')) {
        const put = db.prepare('UPDATE workspaces SET browserUrl = ? WHERE id = ?')
        const rows = db
          .prepare(`SELECT id, browserUrl FROM workspaces WHERE ${maybe('browserUrl')}`)
          .all() as { id: string; browserUrl: string }[]
        for (const { id, browserUrl } of rows) {
          const bare = bareKept(browserUrl)
          if (bare !== browserUrl) changed += put.run(bare, id).changes
        }
      }
      if (has('kv')) {
        const put = db.prepare('UPDATE kv SET value = ? WHERE key = ?')
        const rows = db
          .prepare(
            `SELECT key, value FROM kv WHERE ${maybe('value')}
             AND (key LIKE 'paneUrl:%' OR key LIKE 'browserTabs:%' OR key = 'cove.desktopTabs')`
          )
          .all() as { key: string; value: string }[]
        for (const { key, value } of rows) {
          const bare = bareSaved(key, value)
          if (bare !== value) changed += put.run(bare, key).changes
        }
      }
    })()
    if (changed) db.pragma('wal_checkpoint(TRUNCATE)')
  } finally {
    db.pragma(`secure_delete = ${Number(kept)}`)
  }
  return changed
}
