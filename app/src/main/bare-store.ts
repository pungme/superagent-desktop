import type Database from 'better-sqlite3'
import { bareAddress, bareSaved, bareText } from '../shared/bare-address'

const MAYBE = "LIKE '%://%@%'"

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
          .prepare(`SELECT url, title FROM history WHERE url ${MAYBE} OR title ${MAYBE} ORDER BY rowid`)
          .all() as { url: string; title: string | null }[]
        for (const { url, title } of rows) {
          let bare = bareAddress(url)
          const name = title && bareText(title)
          if (bare === url && name === title) continue
          if (bare !== url) while (taken.get(bare)) bare += '#'
          put.run(bare, name, url)
          changed++
        }
      }
      if (has('workspaces')) {
        const put = db.prepare('UPDATE workspaces SET browserUrl = ? WHERE id = ?')
        const rows = db
          .prepare(`SELECT id, browserUrl FROM workspaces WHERE browserUrl ${MAYBE}`)
          .all() as { id: string; browserUrl: string }[]
        for (const { id, browserUrl } of rows) {
          const bare = bareAddress(browserUrl)
          if (bare !== browserUrl) changed += put.run(bare, id).changes
        }
      }
      if (has('kv')) {
        const put = db.prepare('UPDATE kv SET value = ? WHERE key = ?')
        const rows = db
          .prepare(
            `SELECT key, value FROM kv WHERE value ${MAYBE}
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
