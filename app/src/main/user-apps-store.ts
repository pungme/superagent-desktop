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
  /** Who wrote its files: your agent, us, or someone who sent it to you. */
  origin: AppOrigin
  catalogId: string | null
  /** Of the catalog page it was copied from, and that copy's fingerprint: an edited copy is left alone. */
  version: number
  sourceHash: string | null
}

export type AppOrigin = 'made' | 'ours' | 'received'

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
  const have = new Set((db.prepare('PRAGMA table_info(user_apps)').all() as { name: string }[]).map((c) => c.name))
  const add = (name: string, type: string): void => {
    if (!have.has(name)) db.exec(`ALTER TABLE user_apps ADD COLUMN ${name} ${type}`)
  }
  add('origin', "TEXT NOT NULL DEFAULT 'made'")
  add('catalogId', 'TEXT')
  add('version', 'INTEGER NOT NULL DEFAULT 0')
  add('sourceHash', 'TEXT')
  // Never cleared: deleting the app does not take a stranger's words out of its chat.
  db.exec('CREATE TABLE IF NOT EXISTS received_chats (chatId TEXT PRIMARY KEY)')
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
export function addAppRow(
  db: Db,
  a: Omit<AppRow, 'position' | 'origin' | 'catalogId' | 'version' | 'sourceHash'> &
    Partial<Pick<AppRow, 'origin' | 'sourceHash'>>
): void {
  const { p } = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM user_apps').get() as {
    p: number
  }
  const origin = a.origin ?? 'made'
  if (origin === 'received') markReceivedChat(db, a.chatId)
  db.prepare(
    'INSERT INTO user_apps (id, name, icon, color, chatId, spaceId, position, createdAt, origin, sourceHash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(a.id, a.name, a.icon, a.color, a.chatId, a.spaceId, p, a.createdAt, origin, a.sourceHash ?? null)
}
export function setAppRow(
  db: Db,
  id: string,
  set: Partial<Omit<AppRow, 'id' | 'spaceId' | 'position' | 'createdAt'>>
): void {
  const a = appRow(db, id)
  if (!a) return
  const n = { ...a, ...set }
  db.prepare(
    'UPDATE user_apps SET name = ?, icon = ?, color = ?, chatId = ?, origin = ?, catalogId = ?, version = ?, sourceHash = ? WHERE id = ?'
  ).run(n.name, n.icon, n.color, n.chatId, n.origin, n.catalogId, n.version, n.sourceHash, id)
  if (n.origin === 'received') markReceivedChat(db, n.chatId)
}
export function markReceivedChat(db: Db, chatId: string): void {
  db.prepare('INSERT OR IGNORE INTO received_chats (chatId) VALUES (?)').run(chatId)
}
export function isReceivedChat(db: Db, chatId: string): boolean {
  return !!db.prepare('SELECT 1 FROM received_chats WHERE chatId = ?').get(chatId)
}
export function dropAppRow(db: Db, id: string): void {
  db.prepare('DELETE FROM user_apps WHERE id = ?').run(id)
}
