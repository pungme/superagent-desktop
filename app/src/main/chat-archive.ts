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
  // Chats and whole projects (workspaces) both carry the mark.
  for (const table of ['chats', 'workspaces']) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
    if (cols.length > 0 && !cols.some((c) => c.name === 'archivedAt'))
      db.exec(`ALTER TABLE ${table} ADD COLUMN archivedAt INTEGER`)
  }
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

/**
 * Archived projects: the same idea one level up. The project leaves the sidebar, Recents,
 * Favorites, ⌘K, the Conductor list and its heartbeats; its folder, chats, Conductor and agents
 * all stay. The full tree (disk sweeps, the phone) still has it, marked.
 */
export function setProjectArchived(
  db: Db,
  workspaceId: string,
  archived: boolean,
  desktopWorkspaceId: string,
  now = Date.now()
): boolean {
  // The no-project row (Chats) is not a project of the person's: never archived.
  if (workspaceId === desktopWorkspaceId) return false
  const r = archived
    ? db
        .prepare('UPDATE workspaces SET archivedAt = ? WHERE id = ? AND archivedAt IS NULL')
        .run(now, workspaceId)
    : db
        .prepare('UPDATE workspaces SET archivedAt = NULL WHERE id = ? AND archivedAt IS NOT NULL')
        .run(workspaceId)
  return r.changes > 0
}

export function projectIsArchived(db: Db, workspaceId: string): boolean {
  const r = db.prepare('SELECT archivedAt FROM workspaces WHERE id = ?').get(workspaceId) as
    | { archivedAt: number | null }
    | undefined
  return r?.archivedAt != null
}

export interface ArchivedProject {
  id: string
  name: string
  path: string
  kind: string
  archivedAt: number
  /** Its conversations (Conductor agents included), kept with it. */
  chats: number
  hasConductor: boolean
}

/** The Archived view's Projects: the active workspace's, newest archived first. */
export function listArchivedProjects(db: Db, activeSpace: string): ArchivedProject[] {
  const cols = db.prepare('PRAGMA table_info(workspaces)').all() as { name: string }[]
  const conductor = cols.some((c) => c.name === 'conductorChatId')
    ? 'w.conductorChatId IS NOT NULL'
    : '0'
  return (
    db
      .prepare(
        `SELECT w.id, w.name, w.path, w.kind, w.archivedAt,
                (SELECT COUNT(*) FROM chats c WHERE c.workspaceId = w.id) AS chats,
                ${conductor} AS hasConductor
           FROM workspaces w
          WHERE w.archivedAt IS NOT NULL AND (w.spaceId = @space OR w.spaceId IS NULL)
          ORDER BY w.archivedAt DESC`
      )
      .all({ space: activeSpace }) as (Omit<ArchivedProject, 'hasConductor'> & {
      hasConductor: number
    })[]
  ).map((r) => ({ ...r, hasConductor: Boolean(r.hasConductor) }))
}

/** A chat of the project that is doing something right now (a turn, a background task, a sub-agent). */
export interface BusyChat {
  title: string | null
  /** The Conductor's number, for an agent (#142). */
  ticket?: number | null
  /** The Conductor's own chat. */
  main?: boolean
}

/**
 * Why a project cannot be archived now, or null when it can. Archiving hides the project's
 * desks, which would stop a running agent, and nobody would see the work it is doing: so a
 * project with anything running waits until it is done, and the person is told which.
 */
export function projectArchiveRefusal(name: string, busy: readonly BusyChat[]): string | null {
  if (busy.length === 0) return null
  const label = (b: BusyChat): string =>
    b.main ? 'its Conductor' : b.ticket ? `#${b.ticket} ${b.title ?? 'an agent'}` : `“${b.title || 'New chat'}”`
  const agents = busy.filter((b) => b.ticket != null).length
  const what =
    busy.length === 1
      ? `${label(busy[0])} is working`
      : agents === busy.length
        ? `${busy.length} agents are working`
        : `${busy.length} chats are working`
  const which = busy.length > 1 && busy.length <= 3 ? ` (${busy.map(label).join(', ')})` : ''
  const done = busy.length === 1 ? "once it's done, or stop it first" : "once they're done, or stop them first"
  return `Can't archive ${name} yet: ${what}${which}. Archive it ${done}.`
}
