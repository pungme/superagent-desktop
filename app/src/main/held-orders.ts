import type Database from 'better-sqlite3'

/**
 * A held order (a brief or message kept while the Mac was busy) that must not be sent any more: its agent
 * is gone or closed (closing forgets the order), it holds no words, or its words are already in the chat
 * since the moment it was held. Such a row is a stale copy (shared/kv-owned.ts): between 2026-12-18 and 25
 * the same orders were sent again after every restart, and finished agents did the work again.
 */
export function heldIsStale(
  db: Database.Database,
  chatId: string,
  held: { since?: number; task?: string }
): boolean {
  const chat = db.prepare('SELECT conductorClosedAt AS closed FROM chats WHERE id = ?').get(chatId) as
    | { closed: number | null }
    | undefined
  const task = held.task?.trim()
  if (!chat || chat.closed != null || !task) return true
  const sent = db
    .prepare("SELECT data FROM chat_events WHERE chatId = ? AND kind = 'user' AND ts >= ?")
    .all(chatId, held.since ?? 0) as { data: string }[]
  return sent.some((r) => {
    try {
      return (JSON.parse(r.data) as { text?: string }).text?.trim() === task
    } catch {
      return false
    }
  })
}
