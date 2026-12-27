import type Database from 'better-sqlite3'
import { toAppColor, toAppIcon, type AppColor, type AppIcon } from '../shared/user-apps'

/** The list of apps, in cove.db. Plain functions over a handle, so tests run them on a real SQLite. */
type Db = Database.Database

export interface AppRow {
  id: string
  name: string
  icon: AppIcon
  color: AppColor
  chatId: string
  spaceId: string | null
  position: number
  createdAt: number
}

export function ensureUserApps(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS user_apps (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'app',
    color TEXT NOT NULL DEFAULT 'graphite',
    chatId TEXT NOT NULL,
    spaceId TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    createdAt INTEGER NOT NULL
  )`)
}

const row = (r: unknown): AppRow => {
  const a = r as AppRow
  return { ...a, icon: toAppIcon(a.icon), color: toAppColor(a.color) }
}

export function allAppRows(db: Db): AppRow[] {
  return db.prepare('SELECT * FROM user_apps ORDER BY position, createdAt').all().map(row)
}
/** The ones of the workspace on screen; an app whose workspace was deleted shows everywhere. */
export function appRowsIn(db: Db, space: string): AppRow[] {
  return db
    .prepare(
      `SELECT * FROM user_apps WHERE spaceId = ? OR spaceId IS NULL
         OR spaceId NOT IN (SELECT id FROM spaces) ORDER BY position, createdAt`
    )
    .all(space)
    .map(row)
}
export function appRow(db: Db, id: string): AppRow | undefined {
  const r = db.prepare('SELECT * FROM user_apps WHERE id = ?').get(id)
  return r ? row(r) : undefined
}
export function appRowByChat(db: Db, chatId: string): AppRow | undefined {
  const r = db.prepare('SELECT * FROM user_apps WHERE chatId = ?').get(chatId)
  return r ? row(r) : undefined
}
export function addAppRow(db: Db, a: Omit<AppRow, 'position'>): void {
  const { p } = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM user_apps').get() as {
    p: number
  }
  db.prepare(
    'INSERT INTO user_apps (id, name, icon, color, chatId, spaceId, position, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(a.id, a.name, a.icon, a.color, a.chatId, a.spaceId, p, a.createdAt)
}
export function setAppRow(
  db: Db,
  id: string,
  set: Partial<Pick<AppRow, 'name' | 'icon' | 'color' | 'chatId'>>
): void {
  const a = appRow(db, id)
  if (!a) return
  const n = { ...a, ...set }
  db.prepare('UPDATE user_apps SET name = ?, icon = ?, color = ?, chatId = ? WHERE id = ?').run(
    n.name,
    n.icon,
    n.color,
    n.chatId,
    id
  )
}
export function dropAppRow(db: Db, id: string): void {
  db.prepare('DELETE FROM user_apps WHERE id = ?').run(id)
}
