import type Database from 'better-sqlite3'
import { VISIBLE_CHATS_WHERE } from './chat-spaces'

/**
 * Archived chats: out of every list (Recents, Pinned, Favorites, a project's chats, Chats) and
 * kept whole. Nothing is deleted: the transcript, the session, the branch, the pin and the star
 * all stay, so unarchiving puts the chat back exactly where it was. A chat comes back by itself
 * when a message is sent to it (sendToAgent), from this Mac, the phone or the Conductor.
 *
 * The rows still reach the window (chat:list carries `archivedAt`), so the chat on screen keeps
 * its desk and an archived chat can be opened from the Archived view without bringing it back;
 * the lists leave it out (renderer lib/archived.ts). Plain functions over a handle, no Electron,
 * so tests run them on a real SQLite.
 */
type Db = Database.Database

export function ensureArchiveColumn(db: Db): void {
  const cols = db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]
  if (cols.length > 0 && !cols.some((c) => c.name === 'archivedAt'))
    db.exec('ALTER TABLE chats ADD COLUMN archivedAt INTEGER')
}

/** Archive or bring back these chats. Returns the ids that changed (already in that state: left out). */
export function setChatsArchived(
  db: Db,
  chatIds: readonly string[],
  archived: boolean,
  now = Date.now()
): string[] {
  const changed: string[] = []
  const archive = db.prepare('UPDATE chats SET archivedAt = ? WHERE id = ? AND archivedAt IS NULL')
  const restore = db.prepare(
    'UPDATE chats SET archivedAt = NULL WHERE id = ? AND archivedAt IS NOT NULL'
  )
  db.transaction(() => {
    for (const id of new Set(chatIds)) {
      const r = archived ? archive.run(now, id) : restore.run(id)
      if (r.changes > 0) changed.push(id)
    }
  })()
  return changed
}

export function chatIsArchived(db: Db, chatId: string): boolean {
  const r = db.prepare('SELECT archivedAt FROM chats WHERE id = ?').get(chatId) as
    | { archivedAt: number | null }
    | undefined
  return r?.archivedAt != null
}

export interface ArchivedChat {
  id: string
  workspaceId: string
  title: string | null
  cwd: string | null
  updatedAt: number
  archivedAt: number
}

/** The Archived view: the active workspace's archived chats, newest archived first. */
export function listArchivedChats(
  db: Db,
  activeSpace: string,
  desktopWorkspaceId: string
): ArchivedChat[] {
  return db
    .prepare(
      `SELECT id, workspaceId, title, cwd, updatedAt, archivedAt FROM chats
        WHERE archivedAt IS NOT NULL AND ${VISIBLE_CHATS_WHERE}
        ORDER BY archivedAt DESC`
    )
    .all({ space: activeSpace, desk: desktopWorkspaceId }) as ArchivedChat[]
}
