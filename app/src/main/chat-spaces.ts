import type Database from 'better-sqlite3'

/**
 * Which workspace (Space) a chat belongs to. A project's chats follow the
 * project (`workspaces.spaceId`). A chat with no project lives under the one
 * shared desktop row, which no Space owns, so those chats carry their own
 * `chats.spaceId`: the Space they were made in; older ones sit in the first
 * (Default). Plain functions over a handle, no Electron, so tests run them on
 * a real SQLite.
 */
type Db = Database.Database

export function ensureChatSpaceColumn(db: Db, desktopWorkspaceId: string, firstSpaceId: string): void {
  const cols = db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]
  if (cols.length === 0) return
  if (!cols.some((c) => c.name === 'spaceId')) db.exec('ALTER TABLE chats ADD COLUMN spaceId TEXT')
  db.prepare('UPDATE chats SET spaceId = ? WHERE spaceId IS NULL AND workspaceId = ?').run(
    firstSpaceId,
    desktopWorkspaceId
  )
}

/** SQL (named @space and @desk) for the chats a window shows. */
export const VISIBLE_CHATS_WHERE = `(
  CASE WHEN chats.workspaceId = @desk
    THEN COALESCE(chats.spaceId, @space) = @space
    ELSE chats.workspaceId IN (SELECT id FROM workspaces WHERE (spaceId = @space OR spaceId IS NULL)
      AND archivedAt IS NULL)
  END)`

export function visibleChatIds(db: Db, activeSpace: string, desktopWorkspaceId: string): string[] {
  return (
    db
      .prepare(`SELECT id FROM chats WHERE ${VISIBLE_CHATS_WHERE}`)
      .all({ space: activeSpace, desk: desktopWorkspaceId }) as { id: string }[]
  ).map((r) => r.id)
}

export function chatInSpace(
  db: Db,
  chatId: string,
  activeSpace: string,
  desktopWorkspaceId: string
): boolean {
  const r = db
    .prepare(`SELECT 1 AS x FROM chats WHERE id = @id AND ${VISIBLE_CHATS_WHERE}`)
    .get({ space: activeSpace, desk: desktopWorkspaceId, id: chatId })
  return Boolean(r)
}
